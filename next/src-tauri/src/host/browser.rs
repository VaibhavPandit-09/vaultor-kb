//! Browser-only HTTPS projection. The local desktop connector remains IPC-only.
use super::*;
use axum::{
    extract::{OriginalUri, Request as HttpRequest},
    http::{HeaderValue, Method},
    middleware::{from_fn, Next},
    response::Redirect,
};
use sha2::{Digest, Sha256};
use rusqlite::{params, Connection, OptionalExtension};
use subtle::ConstantTimeEq;

pub(super) const MAX_AGE: i64 = 24 * 60 * 60;
pub(super) const INTERNAL_AUTH: &str = "Vaultor-Browser ";
const COOKIE: &str = "__Host-VaultorClient";
const CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; frame-src blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

include!(concat!(env!("OUT_DIR"), "/browser_assets.rs"));
const ACCESS_HTML: &str = include_str!("../../../../backend/src/main/resources/static/access.html");
const ACCESS_JS: &str = include_str!("../../../../backend/src/main/resources/static/access.js");
const ACCESS_CSS: &str = include_str!("../../../../backend/src/main/resources/static/access.css");

pub(crate) fn initialize(db: &Connection) -> Result<(), String> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS browser_note_creations (
            workspace TEXT NOT NULL, device TEXT NOT NULL, request TEXT NOT NULL,
            intent BLOB NOT NULL, resource_id TEXT NOT NULL,
            PRIMARY KEY(workspace, device, request)
        );
        CREATE TABLE IF NOT EXISTS browser_collection_creations (
            request TEXT NOT NULL, device TEXT NOT NULL, intent TEXT NOT NULL, collection_id TEXT NOT NULL,
            PRIMARY KEY(request, device)
        );
        CREATE TABLE IF NOT EXISTS host_operation_receipts (
            workspace TEXT NOT NULL, device TEXT NOT NULL, operation_id TEXT NOT NULL,
            intent_sha256 BLOB NOT NULL, result_json TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
            PRIMARY KEY(workspace, device, operation_id)
        );",
    ).map_err(crate::domain::error)
}

pub(super) fn workspace_routes() -> Router<Host> {
    mobile::browser_reads()
        .merge(super::browser_organization::router())
        .route("/resources/{id}/preview", get(preview))
        .route("/resources/{id}/organization", put(organize).layer(DefaultBodyLimit::max(4096)))
        .route("/note-creates/{id}", put(create_note).layer(DefaultBodyLimit::max(4096)))
        .route(
            "/notes/{id}",
            put(save_note).layer(DefaultBodyLimit::max(1024 * 1024)),
        )
}

pub(super) fn router() -> Router<Host> {
    let workspace = workspace_routes().layer(from_fn(browser_only));
    Router::new()
        .route("/", get(home))
        .route(
            "/access",
            get(|| async {
                asset(
                    "text/html; charset=utf-8",
                    ACCESS_HTML.replace(
                        "Connections &amp; hosting → Hosting → Devices",
                        "Vaultor Next Settings → Hosting",
                    ),
                )
            }),
        )
        .route(
            "/access.js",
            get(|| async { asset("text/javascript; charset=utf-8", ACCESS_JS) }),
        )
        .route(
            "/access.css",
            get(|| async { asset("text/css; charset=utf-8", ACCESS_CSS) }),
        )
        .route("/browser/assets/{name}", get(browser_asset))
        .route("/api/access/session", get(session))
        .route("/api/access/logout", post(logout))
        .nest("/api/next/browser/v1", workspace)
}

pub(super) fn same_origin(request: &HttpRequest) -> bool {
    let path = request.uri().path();
    let asset = matches!(*request.method(), Method::GET | Method::HEAD)
        && path.starts_with("/browser/assets/");
    if !(path == "/api/pairings"
        || path.starts_with("/api/pairings/")
        || path.starts_with("/api/next/browser/v1/")
        || path == "/api/access/logout"
        || asset)
    {
        return false;
    }
    let authority = request.uri().authority().cloned().or_else(|| {
        request
            .headers()
            .get(header::HOST)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<axum::http::uri::Authority>().ok())
    });
    let Some(authority) = authority else {
        return false;
    };
    let name = authority.host().trim_matches(['[', ']']);
    if !name.parse::<IpAddr>().is_ok_and(private) && name != "localhost" {
        return false;
    }
    let expected = if authority.port_u16() == Some(443) {
        format!("https://{}", authority.host())
    } else {
        format!("https://{authority}")
    };
    request
        .headers()
        .get(header::ORIGIN)
        .is_some_and(|origin| origin.as_bytes() == expected.as_bytes())
}

pub(super) fn cookie(value: &str, max_age: i64) -> ApiResult<HeaderValue> {
    HeaderValue::from_str(&format!(
        "{COOKIE}={value}; Path=/; Max-Age={max_age}; Secure; HttpOnly; SameSite=Strict"
    ))
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}

fn credential(headers: &HeaderMap) -> ApiResult<&str> {
    let prefix = format!("{COOKIE}=");
    let mut matching = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|value| value.trim().strip_prefix(&prefix));
    let value = matching.next().ok_or(StatusCode::UNAUTHORIZED)?;
    if matching.next().is_some()
        || value.len() != 64
        || !value.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(value)
}

pub(super) fn csrf(credential: &str) -> String {
    let mut digest = Sha256::new();
    digest.update(b"vaultor-next/browser-csrf\0");
    digest.update(credential.as_bytes());
    hex::encode(digest.finalize())
}

pub(super) fn verify_mutation(headers: &HeaderMap, credential: &str) -> ApiResult<()> {
    if !headers.contains_key(header::ORIGIN)
        || !headers
            .get("x-vaultor-csrf")
            .is_some_and(|proof| bool::from(proof.as_bytes().ct_eq(csrf(credential).as_bytes())))
    {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(())
}

async fn browser_only(mut request: HttpRequest, next: Next) -> ApiResult<Response> {
    let credential = credential(request.headers())?;
    if !matches!(*request.method(), Method::GET | Method::HEAD) {
        verify_mutation(request.headers(), credential)?;
    }
    let authorization = HeaderValue::from_str(&format!("{INTERNAL_AUTH}{credential}"))
        .map_err(|_| StatusCode::UNAUTHORIZED)?;
    request
        .headers_mut()
        .insert(header::AUTHORIZATION, authorization);
    Ok(next.run(request).await)
}

async fn authenticate(host: &Host, headers: &HeaderMap) -> ApiResult<Grant> {
    if host.stop.is_cancelled() {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    }
    access::authenticate(&host.access, credential(headers)?, true).await
}

async fn session(State(host): State<Host>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    let grant = authenticate(&host, &headers).await?;
    Ok(Json(
        json!({"role":"BROWSER","deviceId":grant.device,"csrf":csrf(credential(&headers)?)}),
    ))
}

async fn logout(State(host): State<Host>, headers: HeaderMap) -> ApiResult<Response> {
    let grant = authenticate(&host, &headers).await?;
    verify_mutation(&headers, credential(&headers)?)?;
    tokio::task::spawn_blocking(move || host.owner_command(&format!("revoke {}", grant.device)))
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok((
        [(header::SET_COOKIE, cookie("", 0)?)],
        StatusCode::NO_CONTENT,
    )
        .into_response())
}

pub(super) fn asset(kind: &'static str, content: impl Into<Body>) -> Response {
    (
        [
            (header::CONTENT_TYPE, kind),
            (header::CONTENT_SECURITY_POLICY, CSP),
            (header::REFERRER_POLICY, "no-referrer"),
        ],
        content.into(),
    )
        .into_response()
}

async fn home(State(host): State<Host>, headers: HeaderMap) -> Response {
    if authenticate(&host, &headers).await.is_err() {
        return Redirect::to("/access").into_response();
    }
    workspace_home()
}

pub(super) fn workspace_home() -> Response {
    match embedded("browser.html") {
        Some(content) => asset("text/html; charset=utf-8", content),
        None => (
            StatusCode::SERVICE_UNAVAILABLE,
            "Browser assets are missing. Use the bundled host build.",
        )
            .into_response(),
    }
}

async fn browser_asset(
    State(host): State<Host>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> ApiResult<Response> {
    authenticate(&host, &headers).await?;
    workspace_asset(uri.path())
}

pub(super) fn workspace_asset(path: &str) -> ApiResult<Response> {
    let path = path
        .strip_prefix("/browser/")
        .ok_or(StatusCode::NOT_FOUND)?;
    let content = embedded(path).ok_or(StatusCode::NOT_FOUND)?;
    let kind = match path.rsplit('.').next() {
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("woff2") => "font/woff2",
        _ => "application/octet-stream",
    };
    Ok(asset(kind, content))
}

async fn preview(
    State(host): State<Host>,
    RoutePath(id): RoutePath<Uuid>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let workspace = mobile::selected(&host, &headers).map_err(|e| e.0)?;
    let (_, resolved) = host.acquire(&headers, workspace, Permission::Read).await?;
    let id = id.to_string();
    let target = id.clone();
    let item = resolved
        .storage
        .call_host(&resolved.root, move |ws| mobile::summary(ws, &target, false))
        .await
        .map_err(|_| StatusCode::NOT_FOUND)?;
    let mime = match item["mimeType"].as_str() {
        Some(
            mime @ ("image/png" | "image/jpeg" | "image/gif" | "image/webp" | "application/pdf"
            | "audio/mpeg" | "audio/wav" | "audio/ogg" | "audio/mp4" | "audio/flac"
            | "video/mp4" | "video/webm"),
        ) => mime,
        _ => return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE),
    };
    let mut response = file(State(host), RoutePath((workspace, id)), headers).await?;
    if response.status().is_success() {
        response.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_str(mime).map_err(|_| StatusCode::UNSUPPORTED_MEDIA_TYPE)?,
        );
        response.headers_mut().insert(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_static("inline"),
        );
    }
    Ok(response)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SaveNote {
    revision: i64,
    title: String,
    content: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateNote {
    title: String,
    collection: Option<Uuid>,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum OrganizationChange {
    Pin { revision: i64, value: bool },
    Membership { revision: i64, collection: Uuid, value: bool },
    Move { revision: i64, from: Uuid, to: Uuid },
    Rename { revision: i64, title: String },
    Tag { revision: i64, tag: Uuid, value: bool },
    Trash { revision: i64, value: bool },
}

impl OrganizationChange {
    pub(super) fn expected_revision(&self) -> i64 {
        match self {
            Self::Pin { revision, .. }
            | Self::Membership { revision, .. }
            | Self::Move { revision, .. }
            | Self::Rename { revision, .. }
            | Self::Tag { revision, .. }
            | Self::Trash { revision, .. } => *revision,
        }
    }
}

pub(super) fn apply_organization_change(
    ws: &mut crate::domain::Workspace,
    id: &str,
    current: &Value,
    revision: i64,
    trashed: bool,
    change: OrganizationChange,
) -> Result<(), String> {
    use crate::organization::Request as Org;
    match change {
        OrganizationChange::Pin { value, .. } if current["favorite"] != value => {
            ws.organization(Org::Pin { ids: vec![id.to_string()], value })?;
        }
        OrganizationChange::Membership { collection, value, .. } => {
            let collection = collection.to_string();
            let (add, remove) = if value { (Some(collection), None) } else { (None, Some(collection)) };
            ws.membership(id.to_string(), add, remove)?;
        }
        OrganizationChange::Move { from, to, .. } if from != to => {
            let from = from.to_string();
            let to = to.to_string();
            let snapshot = ws.memberships(id.to_string())?;
            let ids = snapshot["members"].as_array().ok_or("Missing memberships")?;
            if ids.iter().any(|entry| entry.as_str() == Some(&from)) {
                ws.membership(id.to_string(), Some(to), Some(from))?;
            } else if !ids.iter().any(|entry| entry.as_str() == Some(&to)) {
                return Err("Source collection membership changed".into());
            }
        }
        OrganizationChange::Rename { title, .. } => {
            ws.media(json!({"op":"rename", "id":id, "title":title, "revision":revision}))?;
        }
        OrganizationChange::Tag { tag, value, .. } => {
            ws.organization(Org::Tagging { ids: vec![id.to_string()], tag: tag.to_string(), add: value })?;
        }
        OrganizationChange::Trash { value, .. } if value != trashed => {
            ws.organization(Org::Trash { ids: vec![id.to_string()], restore: !value })?;
        }
        _ => {}
    }
    Ok(())
}

async fn organize(
    State(host): State<Host>,
    RoutePath(id): RoutePath<Uuid>,
    headers: HeaderMap,
    Json(change): Json<OrganizationChange>,
) -> ApiResult<Json<Value>> {
    let workspace = headers
        .get("x-vaultor-workspace")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<Uuid>().ok())
        .ok_or(StatusCode::BAD_REQUEST)?;
    let _permit = host.requests.try_acquire().map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let perm = match &change {
        OrganizationChange::Trash { .. }
        | OrganizationChange::Rename { .. }
        | OrganizationChange::Membership { .. }
        | OrganizationChange::Move { .. }
        | OrganizationChange::Pin { .. }
        | OrganizationChange::Tag { .. } => Permission::Manage,
    };
    let (grant, resolved) = host.acquire(&headers, workspace, perm).await?;
    let access = host.access.clone();
    let stop = host.stop.clone();
    let result = resolved.storage.call_host(&resolved.root, move |ws| {
        if stop.is_cancelled()
            || !grant.current_sync(&access, workspace)
            || ws.review_generation()? != workspace.to_string()
        {
            return Ok(Value::Null);
        }
        let id = id.to_string();
        let current = mobile::summary(ws, &id, true)?;
        let actual = current["revision"].as_str().and_then(|text| text.parse::<i64>().ok());
        let revision = change.expected_revision();
        if actual != Some(revision) {
            return Err("Resource revision changed".into());
        }
        let trashed = !current["trashedAt"].is_null();
        if trashed && !matches!(change, OrganizationChange::Trash { .. }) {
            return Err("Resource is in Trash".into());
        }
        apply_organization_change(ws, &id, &current, revision, trashed, change)?;
        mobile::summary(ws, &id, true)
    }).await.map_err(|_| StatusCode::CONFLICT)?;
    if result.is_null() { return Err(StatusCode::FORBIDDEN); }
    host.workspace_changed(workspace, &resolved.root);
    Ok(Json(result))
}

async fn create_note(
    State(host): State<Host>,
    RoutePath(request): RoutePath<Uuid>,
    headers: HeaderMap,
    Json(input): Json<CreateNote>,
) -> ApiResult<Json<Value>> {
    let workspace = headers
        .get("x-vaultor-workspace")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<Uuid>().ok())
        .ok_or(StatusCode::BAD_REQUEST)?;
    let _permit = host.requests.try_acquire().map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let (grant, resolved) = host.acquire(&headers, workspace, Permission::Write).await?;
    let name = crate::domain::title(&input.title).map_err(|_| StatusCode::BAD_REQUEST)?.to_owned();
    let intent = Sha256::digest(json!([name, input.collection]).to_string());
    let collection = input.collection.map(|id| id.to_string());
    let access = host.access.clone();
    let stop = host.stop.clone();
    let result = resolved.storage.call_host(&resolved.root, move |ws| {
        use crate::domain::{error, insert_note};
        let generation = workspace.to_string();
        if stop.is_cancelled() || !grant.current_sync(&access, workspace) || ws.review_generation()? != generation {
            return Ok(Value::Null);
        }
        let device = grant.device.to_string();
        let request = request.to_string();
        let tx = ws.db.transaction().map_err(error)?;
        let prior: Option<(Vec<u8>, String)> = tx.query_row(
            "SELECT intent,resource_id FROM browser_note_creations WHERE workspace=?1 AND device=?2 AND request=?3",
            params![generation, device, request],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional().map_err(error)?;
        if let Some((prior_intent, id)) = prior {
            if prior_intent.as_slice() != &intent[..] {
                return Ok(json!({"conflict": true}));
            }
            return Ok(json!({"id": id}));
        }
        if let Some(collection) = &collection {
            let exists: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM collections WHERE id=?1)",
                [collection],
                |row| row.get(0),
            ).map_err(error)?;
            if !exists {
                return Ok(json!({"conflict": true}));
            }
        }
        let id = insert_note(&tx, &name, collection.as_deref())?;
        tx.execute(
            "INSERT INTO browser_note_creations VALUES(?1,?2,?3,?4,?5)",
            params![generation, device, request, &intent[..], id],
        ).map_err(error)?;
        tx.commit().map_err(error)?;
        Ok(json!({"id": id}))
    }).await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    if result.is_null() {
        return Err(StatusCode::FORBIDDEN);
    }
    if result["conflict"] == true {
        return Err(StatusCode::CONFLICT);
    }
    host.workspace_changed(workspace, &resolved.root);
    Ok(Json(result))
}

async fn save_note(
    State(host): State<Host>,
    RoutePath(id): RoutePath<Uuid>,
    headers: HeaderMap,
    Json(input): Json<SaveNote>,
) -> ApiResult<Json<Value>> {
    let workspace = headers
        .get("x-vaultor-workspace")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<Uuid>().ok())
        .ok_or(StatusCode::BAD_REQUEST)?;
    let permit = host
        .requests
        .try_acquire()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let (grant, resolved) = host.acquire(&headers, workspace, Permission::Write).await?;
    let access = host.access.clone();
    let stop = host.stop.clone();
    let result = resolved
        .storage
        .call_host(&resolved.root, move |ws| {
            if stop.is_cancelled()
                || !grant.current_sync(&access, workspace)
                || ws.review_generation()? != workspace.to_string()
            {
                return Ok(Value::Null);
            }
            let id = id.to_string();
            let protected = ws
                .db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM drafts WHERE resource_id=?1)",
                    [&id],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(crate::domain::error)?;
            if protected {
                return Err("Local draft retained".into());
            }
            ws.execute(Request::Save {
                id,
                revision: input.revision,
                title: input.title,
                content: input.content,
                proof: None,
            })
        })
        .await
        .map_err(|_| StatusCode::CONFLICT)?;
    drop(permit);
    if result.is_null() {
        return Err(StatusCode::FORBIDDEN);
    }
    host.workspace_changed(workspace, &resolved.root);
    Ok(Json(result))
}
