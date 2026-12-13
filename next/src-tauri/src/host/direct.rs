//! AN-BE-003: Authenticated `/api/next/v2/workspaces/{workspace}` direct editing,
//! idempotent operation receipts, structured revision/protected-draft conflicts, and organization.
use super::*;
use crate::{
    domain::{error, insert_note, title, Request, Workspace},
    organization::Request as Org,
};
use rusqlite::{params, OptionalExtension};
use sha2::{Digest, Sha256};

pub(super) fn router() -> Router<Host> {
    Router::new()
        .route("/notes", post(create_note_post).layer(DefaultBodyLimit::max(8192)))
        .route("/note-creates/{operation}", put(create_note_put).layer(DefaultBodyLimit::max(8192)))
        .route("/notes/{id}", get(note_get).put(save_note).layer(DefaultBodyLimit::max(1024 * 1024)))
        .route("/resources/{id}/organization", put(organize).layer(DefaultBodyLimit::max(8192)))
        .route("/collections", get(list_collections))
        .route("/collections/{id}", put(mutate_collection).layer(DefaultBodyLimit::max(8192)))
        .route("/tags", get(list_tags).put(mutate_tag).layer(DefaultBodyLimit::max(8192)))
        .route("/receipts/{operation}", get(read_receipt))
        .merge(super::direct_highlights::router())
}

#[derive(Debug)]
pub(super) enum DirectError {
    Status(StatusCode),
    Json(StatusCode, Value),
}

impl DirectError {
    pub(super) fn bad_request(code: &str, message: impl Into<String>) -> Self {
        Self::Json(
            StatusCode::BAD_REQUEST,
            json!({ "error": code, "message": message.into() }),
        )
    }
}

impl IntoResponse for DirectError {
    fn into_response(self) -> Response {
        match self {
            Self::Status(status) => status.into_response(),
            Self::Json(status, value) => (status, Json(value)).into_response(),
        }
    }
}

impl From<StatusCode> for DirectError {
    fn from(status: StatusCode) -> Self {
        Self::Status(status)
    }
}

pub(super) type DirectResult<T> = Result<T, DirectError>;

pub(super) enum StorageOutcome {
    Ok(Value),
    Err(StatusCode, Value),
}

pub(super) async fn run_scoped(
    host: &Host,
    headers: &HeaderMap,
    workspace: Uuid,
    perm: Permission,
    action: impl FnOnce(&mut Workspace, Uuid) -> Result<StorageOutcome, String> + Send + 'static,
) -> DirectResult<(Value, bool, PathBuf)> {
    let _permit = host
        .requests
        .try_acquire()
        .map_err(|_| DirectError::Status(StatusCode::SERVICE_UNAVAILABLE))?;
    let (grant, resolved) = host
        .acquire(headers, workspace, perm)
        .await
        .map_err(DirectError::Status)?;
    let access = host.access.clone();
    let stop = host.stop.clone();
    let ws_root = (*resolved.root).clone();
    let outcome = resolved
        .storage
        .call_host(&resolved.root, move |ws| {
            if stop.is_cancelled()
                || !grant.current_sync(&access, workspace)
                || ws.review_generation()? != workspace.to_string()
            {
                return Ok(json!({ "forbidden": true }));
            }
            match action(ws, grant.device)? {
                StorageOutcome::Ok(val) => Ok(json!({ "ok": val })),
                StorageOutcome::Err(code, body) => Ok(json!({ "status": code.as_u16(), "body": body })),
            }
        })
        .await
        .map_err(|_| DirectError::Status(StatusCode::INTERNAL_SERVER_ERROR))?;
    if outcome.get("forbidden") == Some(&Value::Bool(true)) {
        return Err(DirectError::Status(StatusCode::FORBIDDEN));
    }
    if let Some(status_code) = outcome.get("status").and_then(|v| v.as_u64()) {
        let code = StatusCode::from_u16(status_code as u16).unwrap_or(StatusCode::CONFLICT);
        return Err(DirectError::Json(code, outcome["body"].clone()));
    }
    let val = outcome["ok"].clone();
    let replayed = val.get("replayed") == Some(&Value::Bool(true));
    Ok((val, replayed, ws_root))
}

fn read_receipt_row(
    ws: &Workspace,
    workspace: &str,
    device: &str,
    operation: &str,
) -> Result<Option<(Vec<u8>, Value)>, String> {
    let row: Option<(Vec<u8>, String)> = ws
        .db
        .query_row(
            "SELECT intent_sha256,result_json FROM host_operation_receipts WHERE workspace=?1 AND device=?2 AND operation_id=?3",
            params![workspace, device, operation],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    row.map(|(hash, raw)| {
        let parsed: Value = serde_json::from_str(&raw).map_err(error)?;
        Ok((hash, parsed))
    })
    .transpose()
}

pub(super) fn check_replay(
    ws: &Workspace,
    workspace: &str,
    device: &str,
    operation: Uuid,
    intent: &[u8],
) -> Result<Option<StorageOutcome>, String> {
    let Some((prior_intent, mut result)) =
        read_receipt_row(ws, workspace, device, &operation.to_string())?
    else {
        return Ok(None);
    };
    if prior_intent.as_slice() != intent {
        return Ok(Some(StorageOutcome::Err(
            StatusCode::CONFLICT,
            json!({
                "error": "operation_mismatch",
                "message": "Operation ID already committed with a different payload",
                "operationId": operation,
            }),
        )));
    }
    if let Some(obj) = result.as_object_mut() {
        obj.insert("replayed".into(), json!(true));
    }
    Ok(Some(StorageOutcome::Ok(result)))
}

pub(super) fn write_receipt_row(
    db: &rusqlite::Connection,
    workspace: &str,
    device: &str,
    operation: Uuid,
    intent: &[u8],
    result: &Value,
) -> Result<(), String> {
    let serialized = serde_json::to_string(result).map_err(error)?;
    db.execute(
        "INSERT INTO host_operation_receipts(workspace,device,operation_id,intent_sha256,result_json)
         VALUES(?1,?2,?3,?4,?5)
         ON CONFLICT(workspace,device,operation_id) DO NOTHING",
        params![workspace, device, operation.to_string(), intent, serialized],
    )
    .map_err(error)?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateNotePost {
    operation_id: Uuid,
    title: String,
    collection: Option<Uuid>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateNotePut {
    title: String,
    collection: Option<Uuid>,
}

async fn create_note_post(
    State(host): State<Host>,
    RoutePath(workspace): RoutePath<Uuid>,
    headers: HeaderMap,
    Json(input): Json<CreateNotePost>,
) -> DirectResult<Json<Value>> {
    create_note_inner(host, workspace, input.operation_id, headers, input.title, input.collection)
        .await
}

async fn create_note_put(
    State(host): State<Host>,
    RoutePath((workspace, operation_id)): RoutePath<(Uuid, Uuid)>,
    headers: HeaderMap,
    Json(input): Json<CreateNotePut>,
) -> DirectResult<Json<Value>> {
    create_note_inner(host, workspace, operation_id, headers, input.title, input.collection)
        .await
}

async fn create_note_inner(
    host: Host,
    workspace: Uuid,
    operation_id: Uuid,
    headers: HeaderMap,
    raw_title: String,
    collection: Option<Uuid>,
) -> DirectResult<Json<Value>> {
    let name = title(&raw_title)
        .map_err(|msg| DirectError::bad_request("invalid_title", msg))?
        .to_owned();
    let intent = Sha256::digest(json!(["create_note", name, collection]).to_string());
    let (val, replayed, root) = run_scoped(&host, &headers, workspace, Permission::Write, move |ws, device| {
        let generation = workspace.to_string();
        let dev = device.to_string();
        if let Some(replay) = check_replay(ws, &generation, &dev, operation_id, &intent)? {
            return Ok(replay);
        }
        let col_str = collection.map(|c| c.to_string());
        let tx = ws.db.transaction().map_err(error)?;
        if let Some(col) = &col_str {
            let exists: bool = tx
                .query_row("SELECT EXISTS(SELECT 1 FROM collections WHERE id=?1)", [col], |r| r.get(0))
                .map_err(error)?;
            if !exists {
                return Ok(StorageOutcome::Err(
                    StatusCode::CONFLICT,
                    json!({
                        "error": "collection_missing",
                        "message": "Target collection does not exist"
                    }),
                ));
            }
        }
        let id = insert_note(&tx, &name, col_str.as_deref())?;
        let mut read = {
            let row: (String, i64, String, String) = tx
                .query_row(
                    "SELECT title,revision,updated_at,content FROM resources WHERE id=?1",
                    [&id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .map_err(error)?;
            let content: Value = serde_json::from_str(&row.3).map_err(error)?;
            json!({
                "id": id,
                "title": row.0,
                "revision": row.1,
                "updatedAt": row.2,
                "content": content,
                "operationId": operation_id,
                "replayed": false,
            })
        };
        let mut stored = read.clone();
        stored.as_object_mut().unwrap().remove("replayed");
        write_receipt_row(&tx, &generation, &dev, operation_id, &intent, &stored)?;
        tx.commit().map_err(error)?;
        read["operationId"] = json!(operation_id);
        Ok(StorageOutcome::Ok(read))
    })
    .await?;
    if !replayed {
        host.workspace_changed(workspace, &root);
    }
    Ok(Json(val))
}

async fn note_get(
    State(host): State<Host>,
    RoutePath((workspace, id)): RoutePath<(Uuid, String)>,
    headers: HeaderMap,
) -> DirectResult<Json<Value>> {
    super::note(State(host), RoutePath((workspace, id)), headers)
        .await
        .map_err(DirectError::Status)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DirectSaveNote {
    operation_id: Option<Uuid>,
    revision: i64,
    title: String,
    content: Value,
}

async fn save_note(
    State(host): State<Host>,
    RoutePath((workspace, id)): RoutePath<(Uuid, Uuid)>,
    headers: HeaderMap,
    Json(input): Json<DirectSaveNote>,
) -> DirectResult<Json<Value>> {
    let intent = Sha256::digest(
        json!(["save_note", id, input.revision, input.title, input.content]).to_string(),
    );
    let (val, replayed, root) = run_scoped(&host, &headers, workspace, Permission::Write, move |ws, device| {
        let generation = workspace.to_string();
        let dev = device.to_string();
        if let Some(op_id) = input.operation_id {
            if let Some(replay) = check_replay(ws, &generation, &dev, op_id, &intent)? {
                return Ok(replay);
            }
        }
        let id_str = id.to_string();
        if id_str.starts_with("linked:") {
            return Ok(StorageOutcome::Err(
                StatusCode::CONFLICT,
                json!({
                    "error": "linked_resource",
                    "message": "Linked Markdown requires explicit linked save"
                }),
            ));
        }
        let existing: Option<(String, i64, String)> = ws
            .db
            .query_row(
                "SELECT title,revision,updated_at FROM resources WHERE id=?1 AND id NOT LIKE 'linked:%'",
                [&id_str],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(error)?;
        let Some((_, actual_rev, _)) = existing else {
            return Ok(StorageOutcome::Err(
                StatusCode::NOT_FOUND,
                json!({ "error": "not_found", "message": "Note not found" }),
            ));
        };
        let is_file: bool = ws
            .db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM managed_originals WHERE resource_id=?1 AND kind='file')",
                [&id_str],
                |r| r.get(0),
            )
            .map_err(error)?;
        if is_file {
            return Ok(StorageOutcome::Err(
                StatusCode::CONFLICT,
                json!({ "error": "immutable_file", "message": "Managed file bytes are immutable" }),
            ));
        }
        let protected: bool = ws
            .db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM drafts WHERE resource_id=?1)",
                [&id_str],
                |r| r.get(0),
            )
            .map_err(error)?;
        if protected {
            return Ok(StorageOutcome::Err(
                StatusCode::CONFLICT,
                json!({
                    "error": "protected_draft",
                    "message": "Local draft retained on host",
                    "currentRevision": actual_rev,
                }),
            ));
        }
        if actual_rev != input.revision {
            let current = ws.execute(Request::Read { id: id_str.clone() })?;
            return Ok(StorageOutcome::Err(
                StatusCode::CONFLICT,
                json!({
                    "error": "revision_conflict",
                    "message": "Note revision changed before save",
                    "expectedRevision": input.revision,
                    "currentRevision": actual_rev,
                    "current": current,
                }),
            ));
        }
        let save_res = match ws.execute(Request::Save {
            id: id_str.clone(),
            revision: input.revision,
            title: input.title,
            content: input.content,
            proof: None,
        }) {
            Ok(res) => res,
            Err(msg) => {
                let code = if msg.contains("conflict") {
                    StatusCode::CONFLICT
                } else {
                    StatusCode::BAD_REQUEST
                };
                let err_key = if code == StatusCode::CONFLICT {
                    "revision_conflict"
                } else {
                    "invalid_document"
                };
                return Ok(StorageOutcome::Err(
                    code,
                    json!({ "error": err_key, "message": msg }),
                ));
            }
        };
        let new_rev = save_res["revision"].as_i64().unwrap_or(input.revision + 1);
        let (saved_title, updated_at): (String, String) = ws
            .db
            .query_row(
                "SELECT title,updated_at FROM resources WHERE id=?1",
                [&id_str],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(error)?;
        let stored = json!({
            "id": id_str,
            "revision": new_rev,
            "title": saved_title,
            "updatedAt": updated_at,
            "operationId": input.operation_id,
        });
        if let Some(op_id) = input.operation_id {
            write_receipt_row(&ws.db, &generation, &dev, op_id, &intent, &stored)?;
        }
        let mut resp = stored;
        resp.as_object_mut().unwrap().insert("replayed".into(), json!(false));
        Ok(StorageOutcome::Ok(resp))
    })
    .await?;
    if !replayed {
        host.workspace_changed(workspace, &root);
    }
    Ok(Json(val))
}

async fn organize(
    State(host): State<Host>,
    RoutePath((workspace, id)): RoutePath<(Uuid, Uuid)>,
    headers: HeaderMap,
    Json(mut raw): Json<Value>,
) -> DirectResult<Json<Value>> {
    let op_id = match raw.as_object_mut().and_then(|m| m.remove("operationId")) {
        Some(Value::Null) | None => None,
        Some(Value::String(s)) => Some(
            Uuid::parse_str(&s)
                .map_err(|_| DirectError::bad_request("invalid_operation_id", "Invalid operationId UUID"))?,
        ),
        Some(_) => {
            return Err(DirectError::bad_request(
                "invalid_operation_id",
                "operationId must be a UUID string",
            ))
        }
    };
    let intent = Sha256::digest(json!(["organize", id, raw]).to_string());
    let change: super::browser::OrganizationChange = serde_json::from_value(raw)
        .map_err(|e| DirectError::bad_request("invalid_payload", e.to_string()))?;

    let (val, replayed, root) = run_scoped(&host, &headers, workspace, Permission::Manage, move |ws, device| {
        let generation = workspace.to_string();
        let dev = device.to_string();
        if let Some(op) = op_id {
            if let Some(replay) = check_replay(ws, &generation, &dev, op, &intent)? {
                return Ok(replay);
            }
        }
        let id_str = id.to_string();
        let Ok(current) = mobile::summary(ws, &id_str, true) else {
            return Ok(StorageOutcome::Err(
                StatusCode::NOT_FOUND,
                json!({ "error": "not_found", "message": "Resource not found" }),
            ));
        };
        let actual = current["revision"].as_str().and_then(|t| t.parse::<i64>().ok());
        let expected = change.expected_revision();
        if actual != Some(expected) {
            return Ok(StorageOutcome::Err(
                StatusCode::CONFLICT,
                json!({
                    "error": "revision_conflict",
                    "message": "Resource revision changed",
                    "expectedRevision": expected,
                    "currentRevision": actual,
                    "current": current,
                }),
            ));
        }
        let trashed = !current["trashedAt"].is_null();
        if trashed && !matches!(change, super::browser::OrganizationChange::Trash { .. }) {
            return Ok(StorageOutcome::Err(
                StatusCode::CONFLICT,
                json!({
                    "error": "trashed",
                    "message": "Resource is in Trash",
                    "current": current,
                }),
            ));
        }
        if let Err(msg) =
            super::browser::apply_organization_change(ws, &id_str, &current, expected, trashed, change)
        {
            return Ok(StorageOutcome::Err(
                StatusCode::CONFLICT,
                json!({ "error": "organization_conflict", "message": msg }),
            ));
        }
        let mut updated = mobile::summary(ws, &id_str, true)?;
        if let Some(obj) = updated.as_object_mut() {
            obj.insert("operationId".into(), json!(op_id));
        }
        if let Some(op) = op_id {
            write_receipt_row(&ws.db, &generation, &dev, op, &intent, &updated)?;
        }
        updated.as_object_mut().unwrap().insert("replayed".into(), json!(false));
        Ok(StorageOutcome::Ok(updated))
    })
    .await?;
    if !replayed {
        host.workspace_changed(workspace, &root);
    }
    Ok(Json(val))
}

async fn list_collections(
    State(host): State<Host>,
    RoutePath(workspace): RoutePath<Uuid>,
    headers: HeaderMap,
) -> DirectResult<Json<Value>> {
    let (val, _, _) = run_scoped(&host, &headers, workspace, Permission::Read, move |ws, _| {
        let mut stmt = ws
            .db
            .prepare(
                "SELECT c.id,c.name,c.parent_id,COALESCE((SELECT pinned FROM collection_state WHERE collection_id=c.id),0)
                 FROM collections c ORDER BY c.normalized,c.id",
            )
            .map_err(error)?;
        let items = stmt
            .query_map([], |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?,
                    "name": r.get::<_, String>(1)?,
                    "parentId": r.get::<_, Option<String>>(2)?,
                    "pinned": r.get::<_, i64>(3)? != 0,
                }))
            })
            .map_err(error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(error)?;
        Ok(StorageOutcome::Ok(json!({ "items": items })))
    })
    .await?;
    Ok(Json(val))
}

async fn mutate_collection(
    State(host): State<Host>,
    RoutePath((workspace, id)): RoutePath<(Uuid, Uuid)>,
    headers: HeaderMap,
    Json(change): Json<super::browser_organization::CollectionChange>,
) -> DirectResult<Json<Value>> {
    let mutates = !matches!(change, super::browser_organization::CollectionChange::ReviewDeletion);
    let (val, _, root) = run_scoped(&host, &headers, workspace, Permission::Manage, move |ws, device| {
        match super::browser_organization::apply_collection_change(ws, id.to_string(), device, change) {
            Ok(val) => Ok(StorageOutcome::Ok(val)),
            Err(msg) => Ok(StorageOutcome::Err(
                StatusCode::CONFLICT,
                json!({ "error": "collection_conflict", "message": msg }),
            )),
        }
    })
    .await?;
    if mutates {
        host.workspace_changed(workspace, &root);
    }
    Ok(Json(val))
}

async fn list_tags(
    State(host): State<Host>,
    RoutePath(workspace): RoutePath<Uuid>,
    headers: HeaderMap,
    Query(query): Query<super::browser_organization::TagSearch>,
) -> DirectResult<Json<Value>> {
    if query.after.as_ref().is_some_and(|after| after.len() > 960) {
        return Err(DirectError::bad_request("invalid_cursor", "Cursor too long"));
    }
    let (val, _, _) = run_scoped(&host, &headers, workspace, Permission::Read, move |ws, _| {
        let result = ws.organization(Org::Tags {
            query: query.q,
            after: query.after,
        })?;
        Ok(StorageOutcome::Ok(result))
    })
    .await?;
    Ok(Json(val))
}

async fn mutate_tag(
    State(host): State<Host>,
    RoutePath(workspace): RoutePath<Uuid>,
    headers: HeaderMap,
    Json(change): Json<super::browser_organization::TagChange>,
) -> DirectResult<Json<Value>> {
    let (val, _, root) = run_scoped(&host, &headers, workspace, Permission::Manage, move |ws, _| {
        match super::browser_organization::apply_tag_change(ws, change) {
            Ok(val) => Ok(StorageOutcome::Ok(val)),
            Err(msg) => Ok(StorageOutcome::Err(
                StatusCode::CONFLICT,
                json!({ "error": "tag_conflict", "message": msg }),
            )),
        }
    })
    .await?;
    host.workspace_changed(workspace, &root);
    Ok(Json(val))
}

async fn read_receipt(
    State(host): State<Host>,
    RoutePath((workspace, operation_id)): RoutePath<(Uuid, Uuid)>,
    headers: HeaderMap,
) -> DirectResult<Json<Value>> {
    let (val, _, _) = run_scoped(&host, &headers, workspace, Permission::Write, move |ws, device| {
        let generation = workspace.to_string();
        let dev = device.to_string();
        match read_receipt_row(ws, &generation, &dev, &operation_id.to_string())? {
            Some((hash, result)) => Ok(StorageOutcome::Ok(json!({
                "status": "applied",
                "operationId": operation_id,
                "intentSha256": hex::encode(hash),
                "result": result,
            }))),
            None => Ok(StorageOutcome::Err(
                StatusCode::NOT_FOUND,
                json!({
                    "status": "unknown",
                    "operationId": operation_id,
                }),
            )),
        }
    })
    .await?;
    Ok(Json(val))
}
