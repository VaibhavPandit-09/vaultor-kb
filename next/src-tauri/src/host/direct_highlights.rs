//! AN-BE-004: Authenticated `/api/next/v2/workspaces/{workspace}/highlights` and `/writing` endpoints.
use super::direct::{check_replay, run_scoped, write_receipt_row, DirectError, DirectResult, StorageOutcome};
use super::*;
use crate::{
    domain::{error, Request},
    highlights::Request as HlRequest,
    writing::StorageRequest,
};
use rusqlite::OptionalExtension;
use sha2::{Digest, Sha256};

pub(super) fn router() -> Router<Host> {
    Router::new()
        .route("/highlights/query", post(query_highlights).layer(DefaultBodyLimit::max(8192)))
        .route("/highlights/facets", get(highlight_facets))
        .route("/highlights/resolve", post(resolve_highlight).layer(DefaultBodyLimit::max(4096)))
        .route("/highlights/mutate", put(mutate_highlight).layer(DefaultBodyLimit::max(8192)))
        .route(
            "/highlights/aliases",
            get(get_aliases).put(set_aliases).layer(DefaultBodyLimit::max(8192)),
        )
        .route(
            "/writing/config",
            get(get_writing).put(set_writing).layer(DefaultBodyLimit::max(16384)),
        )
        .route(
            "/writing/dictionary",
            post(add_dictionary_word)
                .delete(remove_dictionary_word)
                .layer(DefaultBodyLimit::max(4096)),
        )
        .route("/writing/ignores", post(ignore_lint).layer(DefaultBodyLimit::max(4096)))
        .route("/writing/ignores/{resource}", axum::routing::delete(clear_ignores))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HighlightQuery {
    #[serde(default)]
    query: String,
    #[serde(default)]
    search_title: bool,
    #[serde(default)]
    search_headings: bool,
    #[serde(default)]
    colors: Vec<String>,
    collection: Option<String>,
    #[serde(default)]
    include_child_collections: bool,
    tag: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    any_tag: bool,
    resource_id: Option<String>,
    date_from: Option<String>,
    date_to: Option<String>,
    #[serde(default)]
    include_trashed: bool,
    #[serde(default = "default_hl_order")]
    order: String,
    cursor: Option<crate::highlights::Cursor>,
    limit: Option<u32>,
}

fn default_hl_order() -> String {
    "newest".to_string()
}

async fn query_highlights(
    State(host): State<Host>,
    RoutePath(workspace): RoutePath<Uuid>,
    headers: HeaderMap,
    Json(input): Json<HighlightQuery>,
) -> DirectResult<Json<Value>> {
    let (val, _, _) = run_scoped(&host, &headers, workspace, Permission::Read, move |ws, _| {
        let req = HlRequest::List {
            query: input.query,
            search_title: input.search_title,
            search_headings: input.search_headings,
            colors: input.colors,
            collection: input.collection,
            include_child_collections: input.include_child_collections,
            tag: input.tag,
            tags: input.tags,
            any_tag: input.any_tag,
            resource_id: input.resource_id,
            date_from: input.date_from,
            date_to: input.date_to,
            include_trashed: input.include_trashed,
            order: input.order,
            cursor: input.cursor,
            limit: input.limit,
        };
        match ws.execute(Request::Highlights { request: req }) {
            Ok(val) => Ok(StorageOutcome::Ok(val)),
            Err(msg) => Ok(StorageOutcome::Err(
                StatusCode::BAD_REQUEST,
                json!({ "error": "invalid_highlight_query", "message": msg }),
            )),
        }
    })
    .await?;
    Ok(Json(val))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FacetQuery {
    collection: Option<String>,
    #[serde(default)]
    include_child_collections: bool,
    resource_id: Option<String>,
    #[serde(default)]
    include_trashed: bool,
}

async fn highlight_facets(
    State(host): State<Host>,
    RoutePath(workspace): RoutePath<Uuid>,
    headers: HeaderMap,
    Query(input): Query<FacetQuery>,
) -> DirectResult<Json<Value>> {
    let (val, _, _) = run_scoped(&host, &headers, workspace, Permission::Read, move |ws, _| {
        let req = HlRequest::Facets {
            collection: input.collection,
            include_child_collections: input.include_child_collections,
            resource_id: input.resource_id,
            include_trashed: input.include_trashed,
        };
        match ws.execute(Request::Highlights { request: req }) {
            Ok(val) => Ok(StorageOutcome::Ok(val)),
            Err(msg) => Ok(StorageOutcome::Err(
                StatusCode::BAD_REQUEST,
                json!({ "error": "invalid_facets_query", "message": msg }),
            )),
        }
    })
    .await?;
    Ok(Json(val))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ResolveHighlightInput {
    resource_id: Uuid,
    highlight_id: String,
    expected_revision: Option<i64>,
    occurrence_idx: Option<usize>,
    occurrence_id: Option<String>,
}

async fn resolve_highlight(
    State(host): State<Host>,
    RoutePath(workspace): RoutePath<Uuid>,
    headers: HeaderMap,
    Json(input): Json<ResolveHighlightInput>,
) -> DirectResult<Json<Value>> {
    let (val, _, _) = run_scoped(&host, &headers, workspace, Permission::Read, move |ws, _| {
        let req = HlRequest::ResolveTarget {
            resource_id: input.resource_id.to_string(),
            highlight_id: input.highlight_id,
            expected_revision: input.expected_revision,
            occurrence_idx: input.occurrence_idx,
            occurrence_id: input.occurrence_id,
        };
        match ws.execute(Request::Highlights { request: req }) {
            Ok(val) => Ok(StorageOutcome::Ok(val)),
            Err(msg) => {
                let is_rev = msg.to_ascii_lowercase().contains("revision");
                let status = if is_rev {
                    StatusCode::CONFLICT
                } else {
                    StatusCode::NOT_FOUND
                };
                let code = if is_rev { "revision_conflict" } else { "highlight_not_found" };
                Ok(StorageOutcome::Err(status, json!({ "error": code, "message": msg })))
            }
        }
    })
    .await?;
    Ok(Json(val))
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
enum HighlightMutation {
    Recolor {
        operation_id: Option<Uuid>,
        resource_id: Uuid,
        expected_revision: i64,
        highlight_id: String,
        color: String,
    },
    Remove {
        operation_id: Option<Uuid>,
        resource_id: Uuid,
        expected_revision: i64,
        highlight_id: String,
    },
}

async fn mutate_highlight(
    State(host): State<Host>,
    RoutePath(workspace): RoutePath<Uuid>,
    headers: HeaderMap,
    Json(input): Json<HighlightMutation>,
) -> DirectResult<Json<Value>> {
    let (op_id, resource_id, expected_revision, intent, req) = match input {
        HighlightMutation::Recolor {
            operation_id,
            resource_id,
            expected_revision,
            highlight_id,
            color,
        } => {
            let intent = Sha256::digest(
                json!(["hl_recolor", resource_id, expected_revision, highlight_id, color]).to_string(),
            );
            (
                operation_id,
                resource_id.to_string(),
                expected_revision,
                intent,
                HlRequest::Recolor {
                    resource_id: resource_id.to_string(),
                    expected_revision,
                    highlight_id,
                    color,
                },
            )
        }
        HighlightMutation::Remove {
            operation_id,
            resource_id,
            expected_revision,
            highlight_id,
        } => {
            let intent = Sha256::digest(
                json!(["hl_remove", resource_id, expected_revision, highlight_id]).to_string(),
            );
            (
                operation_id,
                resource_id.to_string(),
                expected_revision,
                intent,
                HlRequest::Remove {
                    resource_id: resource_id.to_string(),
                    expected_revision,
                    highlight_id,
                },
            )
        }
    };

    let (val, replayed, root) = run_scoped(&host, &headers, workspace, Permission::Write, move |ws, device| {
        let generation = workspace.to_string();
        let dev = device.to_string();
        if let Some(op) = op_id {
            if let Some(replay) = check_replay(ws, &generation, &dev, op, &intent)? {
                return Ok(replay);
            }
        }
        let actual_rev: Option<i64> = ws
            .db
            .query_row(
                "SELECT revision FROM resources WHERE id=?1 AND id NOT LIKE 'linked:%'",
                [&resource_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(error)?;
        let Some(actual) = actual_rev else {
            return Ok(StorageOutcome::Err(
                StatusCode::NOT_FOUND,
                json!({ "error": "not_found", "message": "Resource not found" }),
            ));
        };
        let protected: bool = ws
            .db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM drafts WHERE resource_id=?1)",
                [&resource_id],
                |r| r.get(0),
            )
            .map_err(error)?;
        if protected {
            return Ok(StorageOutcome::Err(
                StatusCode::CONFLICT,
                json!({
                    "error": "protected_draft",
                    "message": "Local draft retained on host",
                    "currentRevision": actual,
                }),
            ));
        }
        if actual != expected_revision {
            return Ok(StorageOutcome::Err(
                StatusCode::CONFLICT,
                json!({
                    "error": "revision_conflict",
                    "expectedRevision": expected_revision,
                    "currentRevision": actual,
                }),
            ));
        }
        let mut res = match ws.execute(Request::Highlights { request: req }) {
            Ok(v) => v,
            Err(msg) => {
                return Ok(StorageOutcome::Err(
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "highlight_mutation_failed", "message": msg }),
                ));
            }
        };
        if let Some(obj) = res.as_object_mut() {
            obj.insert("operationId".into(), json!(op_id));
        }
        if let Some(op) = op_id {
            write_receipt_row(&ws.db, &generation, &dev, op, &intent, &res)?;
        }
        res.as_object_mut().unwrap().insert("replayed".into(), json!(false));
        Ok(StorageOutcome::Ok(res))
    })
    .await?;
    if !replayed {
        host.workspace_changed(workspace, &root);
    }
    Ok(Json(val))
}

fn read_setting(ws: &crate::domain::Workspace, key: &str) -> Result<Value, String> {
    let raw: Option<String> = ws
        .db
        .query_row("SELECT value FROM settings WHERE key=?1", [key], |r| r.get(0))
        .optional()
        .map_err(error)?;
    match raw {
        Some(text) => serde_json::from_str(&text).map_err(error),
        None => Ok(json!({})),
    }
}

async fn get_aliases(
    State(host): State<Host>,
    RoutePath(workspace): RoutePath<Uuid>,
    headers: HeaderMap,
) -> DirectResult<Json<Value>> {
    let (val, _, _) = run_scoped(&host, &headers, workspace, Permission::Read, move |ws, _| {
        Ok(StorageOutcome::Ok(read_setting(ws, "highlightAliases")?))
    })
    .await?;
    Ok(Json(val))
}

async fn set_aliases(
    State(host): State<Host>,
    RoutePath(workspace): RoutePath<Uuid>,
    headers: HeaderMap,
    Json(aliases): Json<Value>,
) -> DirectResult<Json<Value>> {
    crate::desktop::validate_highlight_aliases(&aliases)
        .map_err(|msg| DirectError::bad_request("invalid_highlight_aliases", msg))?;
    let (val, _, root) = run_scoped(&host, &headers, workspace, Permission::Manage, move |ws, _| {
        ws.execute(Request::Setting {
            key: "highlightAliases".into(),
            value: aliases.clone(),
        })?;
        Ok(StorageOutcome::Ok(aliases))
    })
    .await?;
    host.workspace_changed(workspace, &root);
    Ok(Json(val))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WritingQuery {
    resource_id: Option<Uuid>,
}

async fn get_writing(
    State(host): State<Host>,
    RoutePath(workspace): RoutePath<Uuid>,
    headers: HeaderMap,
    Query(query): Query<WritingQuery>,
) -> DirectResult<Json<Value>> {
    let (val, _, _) = run_scoped(&host, &headers, workspace, Permission::Read, move |ws, _| {
        let config = read_setting(ws, "writingConfig")?;
        let words = ws.execute(Request::WritingData {
            request: StorageRequest::DictionaryList,
        })?;
        let (note, note_config) = match query.resource_id {
            Some(rid) => {
                let s = rid.to_string();
                let snap = ws.execute(Request::WritingData {
                    request: StorageRequest::SnapshotForCheck { resource_id: s.clone() },
                })?;
                let cfg = ws.execute(Request::WritingData {
                    request: StorageRequest::GetNoteConfig { resource_id: s },
                })?;
                (Some(snap), Some(cfg))
            }
            None => (None, None),
        };
        Ok(StorageOutcome::Ok(json!({
            "config": config,
            "dictionary": words,
            "note": note,
            "noteConfig": note_config,
        })))
    })
    .await?;
    Ok(Json(val))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdateWritingInput {
    config: Option<Value>,
    resource_id: Option<Uuid>,
    mode: Option<String>,
    dialect: Option<String>,
}

async fn set_writing(
    State(host): State<Host>,
    RoutePath(workspace): RoutePath<Uuid>,
    headers: HeaderMap,
    Json(input): Json<UpdateWritingInput>,
) -> DirectResult<Json<Value>> {
    if let Some(cfg) = &input.config {
        crate::desktop::validate_writing_config(cfg)
            .map_err(|msg| DirectError::bad_request("invalid_writing_config", msg))?;
    }
    let (val, _, root) = run_scoped(&host, &headers, workspace, Permission::Manage, move |ws, _| {
        if let Some(cfg) = input.config {
            ws.execute(Request::Setting {
                key: "writingConfig".into(),
                value: cfg,
            })?;
        }
        let note_cfg = if let Some(rid) = input.resource_id {
            match ws.execute(Request::WritingData {
                request: StorageRequest::SetNoteConfig {
                    resource_id: rid.to_string(),
                    mode: input.mode,
                    dialect: input.dialect,
                },
            }) {
                Ok(val) => Some(val),
                Err(msg) => {
                    return Ok(StorageOutcome::Err(
                        StatusCode::BAD_REQUEST,
                        json!({ "error": "invalid_note_writing_config", "message": msg }),
                    ));
                }
            }
        } else {
            None
        };
        Ok(StorageOutcome::Ok(json!({
            "config": read_setting(ws, "writingConfig")?,
            "noteConfig": note_cfg,
        })))
    })
    .await?;
    host.workspace_changed(workspace, &root);
    Ok(Json(val))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DictionaryWordInput {
    word: String,
}

async fn add_dictionary_word(
    State(host): State<Host>,
    RoutePath(workspace): RoutePath<Uuid>,
    headers: HeaderMap,
    Json(input): Json<DictionaryWordInput>,
) -> DirectResult<Json<Value>> {
    let (val, _, root) = run_scoped(&host, &headers, workspace, Permission::Write, move |ws, _| {
        match ws.execute(Request::WritingData {
            request: StorageRequest::DictionaryAdd { word: input.word },
        }) {
            Ok(v) => Ok(StorageOutcome::Ok(v)),
            Err(msg) => Ok(StorageOutcome::Err(
                StatusCode::BAD_REQUEST,
                json!({ "error": "invalid_word", "message": msg }),
            )),
        }
    })
    .await?;
    host.workspace_changed(workspace, &root);
    Ok(Json(val))
}

async fn remove_dictionary_word(
    State(host): State<Host>,
    RoutePath(workspace): RoutePath<Uuid>,
    headers: HeaderMap,
    Json(input): Json<DictionaryWordInput>,
) -> DirectResult<Json<Value>> {
    let (val, _, root) = run_scoped(&host, &headers, workspace, Permission::Write, move |ws, _| {
        match ws.execute(Request::WritingData {
            request: StorageRequest::DictionaryRemove { word: input.word },
        }) {
            Ok(v) => Ok(StorageOutcome::Ok(v)),
            Err(msg) => Ok(StorageOutcome::Err(
                StatusCode::BAD_REQUEST,
                json!({ "error": "invalid_word", "message": msg }),
            )),
        }
    })
    .await?;
    host.workspace_changed(workspace, &root);
    Ok(Json(val))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct IgnoreLintInput {
    resource_id: Uuid,
    context_hash: String,
}

async fn ignore_lint(
    State(host): State<Host>,
    RoutePath(workspace): RoutePath<Uuid>,
    headers: HeaderMap,
    Json(input): Json<IgnoreLintInput>,
) -> DirectResult<Json<Value>> {
    let (val, _, root) = run_scoped(&host, &headers, workspace, Permission::Write, move |ws, _| {
        match ws.execute(Request::WritingData {
            request: StorageRequest::IgnoreLint {
                resource_id: input.resource_id.to_string(),
                context_hash: input.context_hash,
            },
        }) {
            Ok(v) => Ok(StorageOutcome::Ok(v)),
            Err(msg) => Ok(StorageOutcome::Err(
                StatusCode::BAD_REQUEST,
                json!({ "error": "invalid_ignore", "message": msg }),
            )),
        }
    })
    .await?;
    host.workspace_changed(workspace, &root);
    Ok(Json(val))
}

async fn clear_ignores(
    State(host): State<Host>,
    RoutePath((workspace, resource)): RoutePath<(Uuid, Uuid)>,
    headers: HeaderMap,
) -> DirectResult<Json<Value>> {
    let (val, _, root) = run_scoped(&host, &headers, workspace, Permission::Write, move |ws, _| {
        let v = ws.execute(Request::WritingData {
            request: StorageRequest::ClearIgnored {
                resource_id: resource.to_string(),
            },
        })?;
        Ok(StorageOutcome::Ok(v))
    })
    .await?;
    host.workspace_changed(workspace, &root);
    Ok(Json(val))
}
