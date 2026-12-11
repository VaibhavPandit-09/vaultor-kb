//! Durable highlights derived index, color normalization, exact-jump resolution, and browser queries.
use crate::domain::{error, Workspace};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use uuid::Uuid;

pub const PRESET_COLORS: [&str; 8] = [
    "yellow", "green", "blue", "red", "orange", "purple", "pink", "gray",
];

const MAX_EXCERPT_UTF16: usize = 400;
const MAX_SEARCH_TEXT_UTF16: usize = 4096;
const MAX_HEADING_CHARS: usize = 160;
const MAX_HIGHLIGHTS_PER_NOTE: usize = 5000;

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    List {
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
        #[serde(default = "default_order")]
        order: String,
        cursor: Option<Cursor>,
        limit: Option<u32>,
    },
    Facets {
        collection: Option<String>,
        #[serde(default)]
        include_child_collections: bool,
        resource_id: Option<String>,
        #[serde(default)]
        include_trashed: bool,
    },
    ResolveTarget {
        resource_id: String,
        highlight_id: String,
        expected_revision: Option<i64>,
        #[serde(default)]
        occurrence_idx: Option<usize>,
        #[serde(default)]
        occurrence_id: Option<String>,
    },
    Recolor {
        resource_id: String,
        expected_revision: i64,
        highlight_id: String,
        color: String,
    },
    Remove {
        resource_id: String,
        expected_revision: i64,
        highlight_id: String,
    },
    Rebuild,
}

fn default_order() -> String {
    "newest".to_string()
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Cursor {
    pub generation: i64,
    pub offset: usize,
    pub order: String,
    pub query: String,
    pub colors: Vec<String>,
    pub collection: Option<String>,
    pub include_child_collections: bool,
    pub tag: Option<String>,
    pub tags: Vec<String>,
    pub any_tag: bool,
    pub resource_id: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub include_trashed: bool,
}

#[derive(Debug, Clone)]
pub struct ExtractedHighlight {
    pub highlight_id: String,
    pub occurrence_idx: usize,
    pub is_legacy: bool,
    pub color: String,
    pub created_at: Option<String>,
    pub doc_order: usize,
    pub block_path: String,
    pub node_path: String,
    pub utf16_start: usize,
    pub utf16_end: usize,
    pub excerpt: String,
    pub excerpt_start: usize,
    pub excerpt_end: usize,
    pub highlight_text: String,
    pub heading_context: String,
}

pub fn is_hex_color(value: &str) -> bool {
    value.len() == 7
        && value.starts_with('#')
        && value[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn normalize_highlight_color(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().to_ascii_lowercase();
    if PRESET_COLORS.contains(&trimmed.as_str()) || is_hex_color(&trimmed) {
        return Ok(trimmed);
    }
    Err("INVALID_COLOR_FORMAT: Use a preset highlight color or six-digit #rrggbb hex color".into())
}

pub fn normalize_text_color(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().to_ascii_lowercase();
    if trimmed == "default" || PRESET_COLORS.contains(&trimmed.as_str()) || is_hex_color(&trimmed) {
        return Ok(trimmed);
    }
    Err("INVALID_COLOR_FORMAT: Use default, a preset color, or six-digit #rrggbb hex color".into())
}

/// Resolve a highlight color (preset key or `#rrggbb`) to a readable light-paper hex RGB `#RRGGBB`.
pub fn export_highlight_hex(raw: Option<&str>) -> String {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        None | Some("") | Some("yellow") => "#FEF08A".to_string(),
        Some("green") => "#BBF7D0".to_string(),
        Some("blue") => "#BFDBFE".to_string(),
        Some("red") => "#FECACA".to_string(),
        Some("orange") => "#FED7AA".to_string(),
        Some("purple") => "#E9D5FF".to_string(),
        Some("pink") => "#FBCFE8".to_string(),
        Some("gray") => "#E5E7EB".to_string(),
        Some(other) if is_hex_color(other) => other.to_ascii_uppercase(),
        Some(_) => "#FEF08A".to_string(),
    }
}

/// Resolve a textStyle color (preset key or `#rrggbb`) to a readable light-paper hex RGB `#RRGGBB`.
pub fn export_text_hex(raw: Option<&str>) -> Option<String> {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        None | Some("") | Some("default") => None,
        Some("yellow") => Some("#854D0E".to_string()),
        Some("green") => Some("#166534".to_string()),
        Some("blue") => Some("#1E40AF".to_string()),
        Some("red") => Some("#991B1B".to_string()),
        Some("orange") => Some("#9A3412".to_string()),
        Some("purple") => Some("#6B21A8".to_string()),
        Some("pink") => Some("#9D174D".to_string()),
        Some("gray") => Some("#374151".to_string()),
        Some(other) if is_hex_color(other) => Some(other.to_ascii_uppercase()),
        Some(_) => None,
    }
}

pub(crate) fn initialize(db: &Connection) -> Result<(), String> {
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='note_highlights')",
            [],
            |r| r.get(0),
        )
        .map_err(error)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS note_highlights(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            resource_id TEXT NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
            highlight_id TEXT NOT NULL,
            occurrence_idx INTEGER NOT NULL,
            is_legacy INTEGER NOT NULL DEFAULT 0,
            color TEXT NOT NULL,
            created_at TEXT,
            doc_order INTEGER NOT NULL,
            block_path TEXT NOT NULL,
            node_path TEXT NOT NULL,
            utf16_start INTEGER NOT NULL,
            utf16_end INTEGER NOT NULL,
            excerpt TEXT NOT NULL,
            excerpt_start INTEGER NOT NULL,
            excerpt_end INTEGER NOT NULL,
            highlight_text TEXT NOT NULL,
            heading_context TEXT NOT NULL,
            committed_revision INTEGER NOT NULL,
            UNIQUE(resource_id, highlight_id, occurrence_idx)
        );
        CREATE INDEX IF NOT EXISTS note_highlights_resource ON note_highlights(resource_id, doc_order);
        CREATE INDEX IF NOT EXISTS note_highlights_hid ON note_highlights(highlight_id, resource_id);
        CREATE INDEX IF NOT EXISTS note_highlights_color ON note_highlights(color, created_at);
        CREATE VIRTUAL TABLE IF NOT EXISTS highlight_search USING fts5(
            highlight_text, excerpt, heading_context,
            tokenize='unicode61 remove_diacritics 2', prefix='2 3'
        );
        CREATE TRIGGER IF NOT EXISTS highlight_search_insert AFTER INSERT ON note_highlights BEGIN
            INSERT INTO highlight_search(rowid, highlight_text, excerpt, heading_context)
            VALUES(new.id, new.highlight_text, new.excerpt, new.heading_context);
        END;
        CREATE TRIGGER IF NOT EXISTS highlight_search_delete BEFORE DELETE ON note_highlights BEGIN
            DELETE FROM highlight_search WHERE rowid=old.id;
        END;
        CREATE TABLE IF NOT EXISTS highlight_index_meta(
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );",
    )
    .map_err(error)?;

    if !exists {
        let tx = db.unchecked_transaction().map_err(error)?;
        let _ = rebuild_in_tx(&tx)?;
        tx.commit().map_err(error)?;
    }
    Ok(())
}

fn truncate_utf16(text: &str, max_units: usize) -> String {
    let mut units = 0usize;
    let mut out = String::new();
    for ch in text.chars() {
        let len = ch.len_utf16();
        if units + len > max_units {
            break;
        }
        units += len;
        out.push(ch);
    }
    out
}

fn bounded_excerpt(block_text: &str, hl_start: usize, hl_end: usize) -> (String, usize, usize) {
    let u16: Vec<u16> = block_text.encode_utf16().collect();
    let total = u16.len();
    let s = hl_start.min(total);
    let e = hl_end.clamp(s, total);
    if total <= MAX_EXCERPT_UTF16 {
        return (block_text.to_string(), s, e);
    }
    let hl_len = e - s;
    let window_start = if hl_len >= MAX_EXCERPT_UTF16 {
        s
    } else {
        let context = (MAX_EXCERPT_UTF16 - hl_len) / 2;
        s.saturating_sub(context)
    };
    let mut ws = window_start;
    let mut we = (ws + MAX_EXCERPT_UTF16).min(total);
    if we - ws < MAX_EXCERPT_UTF16 && ws > 0 {
        ws = we.saturating_sub(MAX_EXCERPT_UTF16);
    }
    // Avoid splitting UTF-16 surrogate pairs at window boundaries.
    if ws < total && (0xDC00..=0xDFFF).contains(&u16[ws]) {
        ws += 1;
    }
    if we > ws && we < total && (0xD800..=0xDBFF).contains(&u16[we - 1]) {
        we -= 1;
    }
    let prefix_ellipsis = ws > 0;
    let suffix_ellipsis = we < total;
    let slice = String::from_utf16_lossy(&u16[ws..we]);
    let mut excerpt = String::new();
    let mut shift = 0usize;
    if prefix_ellipsis {
        excerpt.push('…');
        shift = 1;
    }
    excerpt.push_str(&slice);
    if suffix_ellipsis {
        excerpt.push('…');
    }
    let rel_start = (s.saturating_sub(ws) + shift).min(excerpt.encode_utf16().count());
    let rel_end = (e.min(we).saturating_sub(ws) + shift).min(excerpt.encode_utf16().count());
    (excerpt, rel_start, rel_end)
}

#[derive(Clone)]
struct RunMeta {
    id: Option<String>,
    color: String,
    created_at: Option<String>,
}

fn find_highlight_mark(marks: &[Value]) -> Option<RunMeta> {
    for mark in marks {
        if mark.get("type").and_then(Value::as_str) == Some("highlight") {
            let attrs = mark.get("attrs");
            let id = attrs
                .and_then(|a| a.get("id").or_else(|| a.get("highlightId")))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 128)
                .map(str::to_string);
            let raw_color = attrs
                .and_then(|a| a.get("color"))
                .and_then(Value::as_str)
                .unwrap_or("yellow");
            let color = normalize_highlight_color(raw_color).unwrap_or_else(|_| "yellow".into());
            let created_at = attrs
                .and_then(|a| a.get("createdAt"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 64)
                .map(str::to_string);
            return Some(RunMeta {
                id,
                color,
                created_at,
            });
        }
    }
    None
}

fn plain_text_of(node: &Value) -> String {
    let mut out = String::new();
    fn collect(n: &Value, out: &mut String) {
        match n.get("type").and_then(Value::as_str) {
            Some("text") => {
                if let Some(t) = n.get("text").and_then(Value::as_str) {
                    out.push_str(t);
                }
            }
            Some("hardBreak") => out.push(' '),
            _ => {
                if let Some(children) = n.get("content").and_then(Value::as_array) {
                    for child in children {
                        collect(child, out);
                    }
                }
            }
        }
    }
    collect(node, &mut out);
    out
}

struct InlineRun {
    node_path: String,
    utf16_start: usize,
    utf16_end: usize,
    text: String,
    mark: Option<RunMeta>,
}

fn collect_block_runs(
    node: &Value,
    path: &str,
    runs: &mut Vec<InlineRun>,
    block_text: &mut String,
    utf16_cursor: &mut usize,
) {
    let kind = node.get("type").and_then(Value::as_str).unwrap_or("");
    if kind == "text" {
        let text = node.get("text").and_then(Value::as_str).unwrap_or("");
        let u16_len = text.encode_utf16().count();
        let mark = node
            .get("marks")
            .and_then(Value::as_array)
            .and_then(|m| find_highlight_mark(m));
        runs.push(InlineRun {
            node_path: path.to_string(),
            utf16_start: *utf16_cursor,
            utf16_end: *utf16_cursor + u16_len,
            text: text.to_string(),
            mark,
        });
        block_text.push_str(text);
        *utf16_cursor += u16_len;
        return;
    }
    if kind == "hardBreak" {
        block_text.push('\n');
        *utf16_cursor += 1;
        return;
    }
    if matches!(kind, "resourceLink" | "image") {
        // Keep offset space consistent with block plain text without entering highlight runs.
        return;
    }
    if let Some(children) = node.get("content").and_then(Value::as_array) {
        for (idx, child) in children.iter().enumerate() {
            let child_path = if path.is_empty() {
                idx.to_string()
            } else {
                format!("{path}/{idx}")
            };
            collect_block_runs(child, &child_path, runs, block_text, utf16_cursor);
        }
    }
}

/// Extract logical durable highlights from a validated Tiptap JSON document.
/// Ignores `textStyle` (font color) marks completely.
pub fn extract_highlights(resource_id: &str, doc: &Value) -> Result<Vec<ExtractedHighlight>, String> {
    if doc.get("type").and_then(Value::as_str) != Some("doc") {
        return Err("Expected Tiptap document".into());
    }
    let mut results = Vec::new();
    let mut heading_context = String::new();
    let mut seen_ids: HashMap<String, usize> = HashMap::new();
    let mut legacy_counter = 0usize;

    fn visit(
        node: &Value,
        path: &str,
        resource_id: &str,
        heading_context: &mut String,
        seen_ids: &mut HashMap<String, usize>,
        legacy_counter: &mut usize,
        results: &mut Vec<ExtractedHighlight>,
    ) {
        if results.len() >= MAX_HIGHLIGHTS_PER_NOTE {
            return;
        }
        let kind = node.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "codeBlock" {
            return;
        }
        if kind == "heading" {
            let text = plain_text_of(node);
            *heading_context = text.trim().chars().take(MAX_HEADING_CHARS).collect();
        }
        let is_text_container = matches!(kind, "paragraph" | "heading");
        if is_text_container {
            let mut runs = Vec::new();
            let mut block_text = String::new();
            let mut cursor = 0usize;
            collect_block_runs(node, path, &mut runs, &mut block_text, &mut cursor);

            // Group contiguous runs sharing the same explicit highlight ID (or contiguous legacy runs).
            let mut idx = 0usize;
            while idx < runs.len() {
                let Some(first_meta) = &runs[idx].mark else {
                    idx += 1;
                    continue;
                };
                let mut end_idx = idx + 1;
                let mut combined_text = runs[idx].text.clone();
                while end_idx < runs.len() {
                    let Some(next_meta) = &runs[end_idx].mark else {
                        break;
                    };
                    let same_group = match (&first_meta.id, &next_meta.id) {
                        (Some(a), Some(b)) => a == b,
                        (None, None) => first_meta.color == next_meta.color,
                        _ => false,
                    };
                    if !same_group {
                        break;
                    }
                    combined_text.push_str(&runs[end_idx].text);
                    end_idx += 1;
                }
                if !combined_text.trim().is_empty() && results.len() < MAX_HIGHLIGHTS_PER_NOTE {
                    let utf16_start = runs[idx].utf16_start;
                    let utf16_end = runs[end_idx - 1].utf16_end;
                    let (is_legacy, hid) = match &first_meta.id {
                        Some(id) => (false, id.clone()),
                        None => {
                            let id = format!("legacy:{resource_id}:{legacy_counter}");
                            *legacy_counter += 1;
                            (true, id)
                        }
                    };
                    let occ = seen_ids.entry(hid.clone()).or_insert(0);
                    let occurrence_idx = *occ;
                    *occ += 1;
                    let (excerpt, excerpt_start, excerpt_end) =
                        bounded_excerpt(&block_text, utf16_start, utf16_end);
                    results.push(ExtractedHighlight {
                        highlight_id: hid,
                        occurrence_idx,
                        is_legacy,
                        color: first_meta.color.clone(),
                        created_at: if is_legacy {
                            None
                        } else {
                            first_meta.created_at.clone()
                        },
                        doc_order: results.len(),
                        block_path: path.to_string(),
                        node_path: runs[idx].node_path.clone(),
                        utf16_start,
                        utf16_end,
                        excerpt,
                        excerpt_start,
                        excerpt_end,
                        highlight_text: truncate_utf16(&combined_text, MAX_SEARCH_TEXT_UTF16),
                        heading_context: heading_context.clone(),
                    });
                }
                idx = end_idx;
            }
            return;
        }
        if let Some(children) = node.get("content").and_then(Value::as_array) {
            for (i, child) in children.iter().enumerate() {
                let child_path = if path.is_empty() {
                    i.to_string()
                } else {
                    format!("{path}/{i}")
                };
                visit(
                    child,
                    &child_path,
                    resource_id,
                    heading_context,
                    seen_ids,
                    legacy_counter,
                    results,
                );
            }
        }
    }

    visit(
        doc,
        "",
        resource_id,
        &mut heading_context,
        &mut seen_ids,
        &mut legacy_counter,
        &mut results,
    );
    Ok(results)
}

/// Regenerate all highlight IDs in a Tiptap document so duplicated/merged notes receive an
/// independent highlight identity namespace while keeping intra-note grouping and colors intact.
pub fn remap_highlight_ids(doc: &mut Value) {
    let mut map: HashMap<String, String> = HashMap::new();
    fn walk(node: &mut Value, map: &mut HashMap<String, String>) {
        if let Some(marks) = node.get_mut("marks").and_then(Value::as_array_mut) {
            for mark in marks {
                if mark.get("type").and_then(Value::as_str) == Some("highlight") {
                    if let Some(attrs) = mark.get_mut("attrs").and_then(Value::as_object_mut) {
                        let key_name = if attrs.contains_key("id") {
                            Some("id")
                        } else if attrs.contains_key("highlightId") {
                            Some("highlightId")
                        } else {
                            None
                        };
                        if let Some(k) = key_name {
                            if let Some(old) = attrs.get(k).and_then(Value::as_str).map(str::to_string) {
                                let fresh = map
                                    .entry(old)
                                    .or_insert_with(|| format!("hl-{}", Uuid::new_v4()))
                                    .clone();
                                attrs.insert(k.to_string(), Value::String(fresh));
                            }
                        }
                    }
                }
            }
        }
        if let Some(children) = node.get_mut("content").and_then(Value::as_array_mut) {
            for child in children {
                walk(child, map);
            }
        }
    }
    walk(doc, &mut map);
}

/// Reconcile `note_highlights` for a single managed note inside an active transaction.
/// Malformed content never fails `Save`/`CommitDraft`; instead it clears stale highlights for
/// the note and records `complete = 0` in `highlight_index_meta`.
pub(crate) fn reconcile_note_in_tx(
    tx: &Transaction<'_>,
    resource_id: &str,
    revision: i64,
    content_json: &str,
) -> Result<usize, String> {
    if resource_id.starts_with("linked:") {
        return Ok(0);
    }
    tx.execute("DELETE FROM note_highlights WHERE resource_id=?1", [resource_id])
        .map_err(error)?;
    let Ok(doc) = serde_json::from_str::<Value>(content_json) else {
        tx.execute(
            "INSERT INTO highlight_index_meta VALUES('complete','0') ON CONFLICT(key) DO UPDATE SET value='0'",
            [],
        )
        .map_err(error)?;
        return Ok(0);
    };
    let Ok(items) = extract_highlights(resource_id, &doc) else {
        tx.execute(
            "INSERT INTO highlight_index_meta VALUES('complete','0') ON CONFLICT(key) DO UPDATE SET value='0'",
            [],
        )
        .map_err(error)?;
        return Ok(0);
    };
    let count = items.len();
    if count > 0 {
        let mut insert = tx
            .prepare(
                "INSERT INTO note_highlights(
                    resource_id, highlight_id, occurrence_idx, is_legacy, color, created_at,
                    doc_order, block_path, node_path, utf16_start, utf16_end,
                    excerpt, excerpt_start, excerpt_end, highlight_text, heading_context, committed_revision
                ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)",
            )
            .map_err(error)?;
        for item in items {
            insert
                .execute(params![
                    resource_id,
                    item.highlight_id,
                    item.occurrence_idx as i64,
                    item.is_legacy as i64,
                    item.color,
                    item.created_at,
                    item.doc_order as i64,
                    item.block_path,
                    item.node_path,
                    item.utf16_start as i64,
                    item.utf16_end as i64,
                    item.excerpt,
                    item.excerpt_start as i64,
                    item.excerpt_end as i64,
                    item.highlight_text,
                    item.heading_context,
                    revision,
                ])
                .map_err(error)?;
        }
    }
    Ok(count)
}

pub(crate) fn rebuild_in_tx(tx: &Transaction<'_>) -> Result<(usize, usize, usize), String> {
    tx.execute("DELETE FROM note_highlights", []).map_err(error)?;
    tx.execute("DELETE FROM highlight_search", []).map_err(error)?;
    let rows: Vec<(String, i64, String)> = {
        let mut q = tx
            .prepare(
                "SELECT id, revision, content FROM resources
                 WHERE id NOT LIKE 'linked:%'
                   AND NOT EXISTS(SELECT 1 FROM managed_originals o WHERE o.resource_id=resources.id AND o.kind='file')
                 ORDER BY seq",
            )
            .map_err(error)?;
        let iter = q
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(error)?;
        iter.collect::<Result<Vec<_>, _>>().map_err(error)?
    };
    let mut notes = 0usize;
    let mut total_highlights = 0usize;
    let mut skipped_invalid = 0usize;
    for (id, rev, content) in rows {
        let Ok(doc) = serde_json::from_str::<Value>(&content) else {
            skipped_invalid += 1;
            continue;
        };
        let Ok(items) = extract_highlights(&id, &doc) else {
            skipped_invalid += 1;
            continue;
        };
        notes += 1;
        if !items.is_empty() {
            let mut insert = tx
                .prepare(
                    "INSERT INTO note_highlights(
                        resource_id, highlight_id, occurrence_idx, is_legacy, color, created_at,
                        doc_order, block_path, node_path, utf16_start, utf16_end,
                        excerpt, excerpt_start, excerpt_end, highlight_text, heading_context, committed_revision
                    ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)",
                )
                .map_err(error)?;
            for item in items {
                total_highlights += 1;
                insert
                    .execute(params![
                        id,
                        item.highlight_id,
                        item.occurrence_idx as i64,
                        item.is_legacy as i64,
                        item.color,
                        item.created_at,
                        item.doc_order as i64,
                        item.block_path,
                        item.node_path,
                        item.utf16_start as i64,
                        item.utf16_end as i64,
                        item.excerpt,
                        item.excerpt_start as i64,
                        item.excerpt_end as i64,
                        item.highlight_text,
                        item.heading_context,
                        rev,
                    ])
                    .map_err(error)?;
            }
        }
    }
    let complete_flag = if skipped_invalid == 0 { "1" } else { "0" };
    tx.execute(
        "INSERT INTO highlight_index_meta VALUES('complete',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [complete_flag],
    )
    .map_err(error)?;
    Ok((notes, total_highlights, skipped_invalid))
}

fn mutate_highlight_marks(
    node: &mut Value,
    target_id: &str,
    new_color: Option<&str>,
    legacy_counter: &mut usize,
    resource_id: &str,
    changed: &mut bool,
) {
    if node.get("type").and_then(Value::as_str) == Some("text") {
        if let Some(marks) = node.get_mut("marks").and_then(Value::as_array_mut) {
            let mut idx = 0;
            while idx < marks.len() {
                if marks[idx].get("type").and_then(Value::as_str) == Some("highlight") {
                    let explicit_id = marks[idx]
                        .get("attrs")
                        .and_then(|a| a.get("id").or_else(|| a.get("highlightId")))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    let matches = match explicit_id {
                        Some(id) => id == target_id,
                        None => {
                            let synthetic = format!("legacy:{resource_id}:{legacy_counter}");
                            *legacy_counter += 1;
                            synthetic == target_id
                        }
                    };
                    if matches {
                        *changed = true;
                        match new_color {
                            Some(color) => {
                                let attrs = marks[idx]
                                    .as_object_mut()
                                    .unwrap()
                                    .entry("attrs")
                                    .or_insert_with(|| json!({}));
                                if let Some(obj) = attrs.as_object_mut() {
                                    obj.insert("color".to_string(), json!(color));
                                }
                                idx += 1;
                            }
                            None => {
                                marks.remove(idx);
                            }
                        }
                        continue;
                    }
                }
                idx += 1;
            }
            if marks.is_empty() {
                if let Some(obj) = node.as_object_mut() {
                    obj.remove("marks");
                }
            }
        }
        return;
    }
    if let Some(children) = node.get_mut("content").and_then(Value::as_array_mut) {
        for child in children {
            mutate_highlight_marks(child, target_id, new_color, legacy_counter, resource_id, changed);
        }
    }
}

impl Workspace {
    pub(crate) fn highlights(&mut self, request: Request) -> Result<Value, String> {
        match request {
            Request::List {
                query,
                search_title,
                search_headings,
                colors,
                collection,
                include_child_collections,
                tag,
                tags,
                any_tag,
                resource_id,
                date_from,
                date_to,
                include_trashed,
                order,
                cursor,
                limit,
            } => {
                if query.chars().count() > 256 {
                    return Err("Search is limited to 256 characters".into());
                }
                let tokens: Vec<_> = query
                    .split(|c: char| !c.is_alphanumeric())
                    .filter(|s| !s.is_empty())
                    .collect();
                if tokens.len() > 12 {
                    return Err("Use up to 12 search words".into());
                }
                if tags.len() > 12 || tags.iter().any(|t| t.len() > 128) {
                    return Err("Choose up to 12 tags".into());
                }
                let mut norm_colors = Vec::with_capacity(colors.len());
                for c in &colors {
                    norm_colors.push(normalize_highlight_color(c)?);
                }
                if !matches!(
                    order.as_str(),
                    "newest" | "oldest" | "noteTitle" | "documentOrder" | "relevance"
                ) {
                    return Err("Unsupported highlight sort order".into());
                }
                let generation: i64 = self
                    .db
                    .query_row("SELECT value FROM search_generation", [], |r| r.get(0))
                    .map_err(error)?;
                let offset = if let Some(c) = &cursor {
                    if c.generation != generation
                        || c.order != order
                        || c.query != query
                        || c.colors != norm_colors
                        || c.collection != collection
                        || c.include_child_collections != include_child_collections
                        || c.tag != tag
                        || c.tags != tags
                        || c.any_tag != any_tag
                        || c.resource_id != resource_id
                        || c.date_from != date_from
                        || c.date_to != date_to
                        || c.include_trashed != include_trashed
                    {
                        return Err("Highlights changed; refresh results to continue paging".into());
                    }
                    c.offset
                } else {
                    0
                };

                let filtered = !query.trim().is_empty();
                if filtered && tokens.is_empty() {
                    return Ok(json!({
                        "items": [],
                        "next": null,
                        "total": 0,
                        "generation": generation,
                        "indexComplete": self.highlight_index_complete()?
                    }));
                }

                let fts_expr = if filtered {
                    let joined = tokens
                        .iter()
                        .map(|t| format!("\"{}\"*", t.replace('"', "\"\"")))
                        .collect::<Vec<_>>()
                        .join(" AND ");
                    if search_headings {
                        Some(joined)
                    } else {
                        Some(format!("{{highlight_text excerpt}} : ({joined})"))
                    }
                } else {
                    None
                };

                let color_json = serde_json::to_string(&norm_colors).map_err(error)?;
                let tag_list_json = serde_json::to_string(&tags).map_err(error)?;

                let collection_predicate = match (&collection, include_child_collections) {
                    (None, _) => "?2 IS NULL".to_string(),
                    (Some(_), false) => {
                        "r.id IN (SELECT resource_id FROM memberships WHERE collection_id=?2)"
                            .to_string()
                    }
                    (Some(_), true) => "r.id IN (
                        WITH RECURSIVE tree(id) AS (
                            SELECT ?2 UNION ALL
                            SELECT c.id FROM collections c JOIN tree t ON c.parent_id=t.id
                        )
                        SELECT resource_id FROM memberships WHERE collection_id IN (SELECT id FROM tree)
                    )"
                    .to_string(),
                };

                let match_predicate = if filtered {
                    if search_title {
                        "(h.id IN (SELECT rowid FROM highlight_search WHERE highlight_search MATCH ?1) OR instr(lower(r.title), lower(trim(?11))) > 0)"
                    } else {
                        "h.id IN (SELECT rowid FROM highlight_search WHERE highlight_search MATCH ?1)"
                    }
                } else {
                    "?1 IS NULL"
                };

                let where_sql = format!(
                    "r.id NOT LIKE 'linked:%'
                     AND (?3 = 1 OR COALESCE((SELECT trashed FROM resource_state s WHERE s.resource_id=r.id), 0) = 0)
                     AND (?4 IS NULL OR h.resource_id = ?4)
                     AND (json_array_length(?5) = 0 OR h.color IN (SELECT value FROM json_each(?5)))
                     AND ({collection_predicate})
                     AND (?6 IS NULL OR r.id IN (SELECT resource_id FROM resource_tags WHERE tag_id=?6))
                     AND (json_array_length(?7) = 0
                          OR (?8 AND EXISTS(SELECT 1 FROM resource_tags t JOIN json_each(?7) j ON j.value=t.tag_id WHERE t.resource_id=r.id))
                          OR (NOT ?8 AND NOT EXISTS(SELECT 1 FROM json_each(?7) j WHERE NOT EXISTS(SELECT 1 FROM resource_tags t WHERE t.resource_id=r.id AND t.tag_id=j.value))))
                     AND (?9 IS NULL OR COALESCE(h.created_at, r.updated_at) >= ?9)
                     AND (?10 IS NULL OR COALESCE(h.created_at, r.updated_at) <= ?10)
                     AND ?11 IS NOT NULL
                     AND {match_predicate}"
                );

                let total: i64 = self
                    .db
                    .query_row(
                        &format!("SELECT count(*) FROM note_highlights h JOIN resources r ON r.id=h.resource_id WHERE {where_sql}"),
                        params![
                            fts_expr,
                            collection,
                            include_trashed as i64,
                            resource_id,
                            color_json,
                            tag,
                            tag_list_json,
                            any_tag,
                            date_from,
                            date_to,
                            query
                        ],
                        |r| r.get(0),
                    )
                    .map_err(error)?;

                let order_sql = match order.as_str() {
                    "oldest" => "COALESCE(h.created_at, r.updated_at) ASC, h.id ASC",
                    "noteTitle" => "lower(r.title) ASC, r.id ASC, h.doc_order ASC, h.id ASC",
                    "documentOrder" => "h.doc_order ASC, h.id ASC",
                    "relevance" if filtered => "COALESCE((SELECT bm25(highlight_search) FROM highlight_search WHERE rowid=h.id AND highlight_search MATCH ?1), 0.0) ASC, h.id DESC",
                    _ => "COALESCE(h.created_at, r.updated_at) DESC, h.id DESC",
                };

                let limit = limit.unwrap_or(50).clamp(1, 100) as usize;
                let sql = format!(
                    "SELECT h.highlight_id, h.occurrence_idx, h.resource_id, r.title, r.revision, r.updated_at, h.color,
                            h.created_at, h.is_legacy, h.block_path, h.node_path, h.utf16_start, h.utf16_end,
                            h.excerpt, h.excerpt_start, h.excerpt_end, h.heading_context,
                            EXISTS(SELECT 1 FROM drafts d WHERE d.resource_id=r.id)
                     FROM note_highlights h
                     JOIN resources r ON r.id=h.resource_id
                     WHERE {where_sql}
                     ORDER BY {order_sql}
                     LIMIT ?12 OFFSET ?13"
                );
                let mut stmt = self.db.prepare(&sql).map_err(error)?;
                let mut rows = stmt
                    .query_map(
                        params![
                            fts_expr,
                            collection,
                            include_trashed as i64,
                            resource_id,
                            color_json,
                            tag,
                            tag_list_json,
                            any_tag,
                            date_from,
                            date_to,
                            query,
                            (limit + 1) as i64,
                            offset as i64,
                        ],
                        |r| {
                            Ok((
                                r.get::<_, String>(0)?,
                                r.get::<_, i64>(1)?,
                                r.get::<_, String>(2)?,
                                r.get::<_, String>(3)?,
                                r.get::<_, i64>(4)?,
                                r.get::<_, String>(5)?,
                                r.get::<_, String>(6)?,
                                r.get::<_, Option<String>>(7)?,
                                r.get::<_, bool>(8)?,
                                r.get::<_, String>(9)?,
                                r.get::<_, String>(10)?,
                                r.get::<_, i64>(11)?,
                                r.get::<_, i64>(12)?,
                                r.get::<_, String>(13)?,
                                r.get::<_, i64>(14)?,
                                r.get::<_, i64>(15)?,
                                r.get::<_, String>(16)?,
                                r.get::<_, bool>(17)?,
                            ))
                        },
                    )
                    .map_err(error)?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(error)?;

                let more = rows.len() > limit;
                rows.truncate(limit);

                let mut coll_stmt = self
                    .db
                    .prepare("SELECT c.id, c.name FROM collections c JOIN memberships m ON m.collection_id=c.id WHERE m.resource_id=?1 ORDER BY c.normalized, c.id")
                    .map_err(error)?;
                let mut tag_stmt = self
                    .db
                    .prepare("SELECT t.id, t.name, t.color FROM tags t JOIN resource_tags a ON a.tag_id=t.id WHERE a.resource_id=?1 ORDER BY t.normalized, t.id")
                    .map_err(error)?;
                let mut meta_cache: HashMap<String, (Vec<Value>, Vec<Value>)> = HashMap::new();
                let mut items = Vec::with_capacity(rows.len());
                for (
                    highlight_id,
                    occurrence_idx,
                    res_id,
                    resource_title,
                    committed_revision,
                    updated_at,
                    color,
                    created_at,
                    is_legacy,
                    block_path,
                    node_path,
                    utf16_start,
                    utf16_end,
                    excerpt,
                    excerpt_start,
                    excerpt_end,
                    heading_context,
                    has_draft,
                ) in rows
                {
                    let (colls, res_tags) = if let Some(cached) = meta_cache.get(&res_id) {
                        cached.clone()
                    } else {
                        let colls = coll_stmt
                            .query_map([&res_id], |r| {
                                Ok(json!({"id": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)?}))
                            })
                            .map_err(error)?
                            .collect::<Result<Vec<_>, _>>()
                            .map_err(error)?;
                        let res_tags = tag_stmt
                            .query_map([&res_id], |r| {
                                Ok(json!({"id": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)?, "color": r.get::<_, String>(2)?}))
                            })
                            .map_err(error)?
                            .collect::<Result<Vec<_>, _>>()
                            .map_err(error)?;
                        meta_cache.insert(res_id.clone(), (colls.clone(), res_tags.clone()));
                        (colls, res_tags)
                    };
                    let occurrence_id = format!("{committed_revision}:{occurrence_idx}");
                    items.push(json!({
                        "highlightId": highlight_id,
                        "occurrenceIdx": occurrence_idx,
                        "occurrenceId": occurrence_id,
                        "resourceId": res_id,
                        "resourceTitle": resource_title,
                        "committedRevision": committed_revision,
                        "updatedAt": updated_at,
                        "color": color,
                        "createdAt": created_at,
                        "isLegacy": is_legacy,
                        "blockPath": block_path,
                        "nodePath": node_path,
                        "utf16Span": { "start": utf16_start, "end": utf16_end },
                        "excerpt": excerpt,
                        "excerptHighlight": { "start": excerpt_start, "end": excerpt_end },
                        "headingContext": if heading_context.is_empty() { Value::Null } else { json!(heading_context) },
                        "collections": colls,
                        "tags": res_tags,
                        "hasDraft": has_draft,
                    }));
                }

                let next = if more {
                    json!(Cursor {
                        generation,
                        offset: offset + limit,
                        order,
                        query,
                        colors: norm_colors,
                        collection,
                        include_child_collections,
                        tag,
                        tags,
                        any_tag,
                        resource_id,
                        date_from,
                        date_to,
                        include_trashed,
                    })
                } else {
                    Value::Null
                };
                Ok(json!({
                    "items": items,
                    "next": next,
                    "total": total,
                    "generation": generation,
                    "indexComplete": self.highlight_index_complete()?,
                }))
            }
            Request::Facets {
                collection,
                include_child_collections,
                resource_id,
                include_trashed,
            } => {
                let generation: i64 = self
                    .db
                    .query_row("SELECT value FROM search_generation", [], |r| r.get(0))
                    .map_err(error)?;
                let collection_predicate = match (&collection, include_child_collections) {
                    (None, _) => "?1 IS NULL",
                    (Some(_), false) => {
                        "r.id IN (SELECT resource_id FROM memberships WHERE collection_id=?1)"
                    }
                    (Some(_), true) => "r.id IN (
                        WITH RECURSIVE tree(id) AS (
                            SELECT ?1 UNION ALL
                            SELECT c.id FROM collections c JOIN tree t ON c.parent_id=t.id
                        )
                        SELECT resource_id FROM memberships WHERE collection_id IN (SELECT id FROM tree)
                    )",
                };
                let sql = format!(
                    "SELECT h.color, count(*), count(DISTINCT h.resource_id)
                     FROM note_highlights h
                     JOIN resources r ON r.id=h.resource_id
                     WHERE r.id NOT LIKE 'linked:%'
                       AND (?2 = 1 OR COALESCE((SELECT trashed FROM resource_state s WHERE s.resource_id=r.id), 0) = 0)
                       AND (?3 IS NULL OR h.resource_id = ?3)
                       AND ({collection_predicate})
                     GROUP BY h.color
                     ORDER BY count(*) DESC, h.color ASC"
                );
                let mut stmt = self.db.prepare(&sql).map_err(error)?;
                let mut colors = Vec::new();
                let mut total_highlights = 0i64;
                for row in stmt
                    .query_map(
                        params![collection, include_trashed as i64, resource_id],
                        |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
                    )
                    .map_err(error)?
                {
                    let (color, count) = row.map_err(error)?;
                    total_highlights += count;
                    colors.push(json!({"color": color, "count": count}));
                }
                let total_notes: i64 = self
                    .db
                    .query_row(
                        &format!(
                            "SELECT count(DISTINCT h.resource_id)
                             FROM note_highlights h
                             JOIN resources r ON r.id=h.resource_id
                             WHERE r.id NOT LIKE 'linked:%'
                               AND (?2 = 1 OR COALESCE((SELECT trashed FROM resource_state s WHERE s.resource_id=r.id), 0) = 0)
                               AND (?3 IS NULL OR h.resource_id = ?3)
                               AND ({collection_predicate})"
                        ),
                        params![collection, include_trashed as i64, resource_id],
                        |r| r.get(0),
                    )
                    .map_err(error)?;
                Ok(json!({
                    "colors": colors,
                    "totalHighlights": total_highlights,
                    "totalNotes": total_notes,
                    "generation": generation,
                    "indexComplete": self.highlight_index_complete()?,
                }))
            }
            Request::ResolveTarget {
                resource_id,
                highlight_id,
                expected_revision,
                occurrence_idx,
                occurrence_id,
            } => {
                if resource_id.starts_with("linked:") {
                    return Err("HIGHLIGHT_TARGET_UNAVAILABLE: Linked Markdown highlights are unsupported".into());
                }
                let parsed_occ = if let Some(raw) = &occurrence_id {
                    let (rev_s, idx_s) = raw
                        .split_once(':')
                        .ok_or("INVALID_OCCURRENCE_ID: Expected '<revision>:<occurrenceIdx>'")?;
                    let occ_rev = rev_s
                        .parse::<i64>()
                        .map_err(|_| "INVALID_OCCURRENCE_ID: Invalid revision in occurrenceId")?;
                    let occ_idx = idx_s
                        .parse::<usize>()
                        .map_err(|_| "INVALID_OCCURRENCE_ID: Invalid index in occurrenceId")?;
                    if occ_rev < 1 {
                        return Err("INVALID_OCCURRENCE_ID: Revision must be positive".into());
                    }
                    if expected_revision.is_some_and(|exp| exp != occ_rev) {
                        return Err("OCCURRENCE_REVISION_MISMATCH: expectedRevision disagrees with occurrenceId".into());
                    }
                    if occurrence_idx.is_some_and(|idx| idx != occ_idx) {
                        return Err("OCCURRENCE_INDEX_MISMATCH: occurrenceIdx disagrees with occurrenceId".into());
                    }
                    Some((occ_rev, occ_idx))
                } else if let Some(idx) = occurrence_idx {
                    let exp = expected_revision.ok_or(
                        "EXPECTED_REVISION_REQUIRED: Specify expectedRevision or occurrenceId when resolving occurrenceIdx",
                    )?;
                    Some((exp, idx))
                } else {
                    None
                };

                let row: Option<(String, i64, bool, bool)> = self
                    .db
                    .query_row(
                        "SELECT content, revision,
                                COALESCE((SELECT trashed FROM resource_state s WHERE s.resource_id=resources.id), 0),
                                EXISTS(SELECT 1 FROM drafts d WHERE d.resource_id=resources.id)
                         FROM resources WHERE id=?1 AND id NOT LIKE 'linked:%'",
                        [&resource_id],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                    )
                    .optional()
                    .map_err(error)?;
                let Some((content_str, committed_revision, trashed, has_draft)) = row else {
                    return Ok(json!({
                        "status": "missing_resource",
                        "resourceId": resource_id,
                        "committedRevision": null,
                        "highlightId": highlight_id,
                        "occurrenceIdx": null,
                        "occurrenceId": null,
                        "blockPath": null,
                        "nodePath": null,
                        "utf16Span": null,
                        "fallbackReason": "Note no longer exists"
                    }));
                };
                if trashed {
                    return Ok(json!({
                        "status": "trashed",
                        "resourceId": resource_id,
                        "committedRevision": committed_revision,
                        "highlightId": highlight_id,
                        "occurrenceIdx": null,
                        "occurrenceId": null,
                        "blockPath": null,
                        "nodePath": null,
                        "utf16Span": null,
                        "fallbackReason": "Note is in Trash; restore before jumping to highlight"
                    }));
                }
                if has_draft {
                    return Ok(json!({
                        "status": "unsaved_draft",
                        "resourceId": resource_id,
                        "committedRevision": committed_revision,
                        "highlightId": highlight_id,
                        "occurrenceIdx": null,
                        "occurrenceId": null,
                        "blockPath": null,
                        "nodePath": null,
                        "utf16Span": null,
                        "fallbackReason": "Note has an unsaved protected draft; resolve against live editor document"
                    }));
                }
                let effective_expected_rev = parsed_occ.map(|(rev, _)| rev).or(expected_revision);
                if effective_expected_rev.is_some_and(|exp| exp != committed_revision) {
                    return Ok(json!({
                        "status": "stale_revision",
                        "resourceId": resource_id,
                        "committedRevision": committed_revision,
                        "highlightId": highlight_id,
                        "occurrenceIdx": null,
                        "occurrenceId": null,
                        "blockPath": null,
                        "nodePath": null,
                        "utf16Span": null,
                        "fallbackReason": "Note revision changed since browse snapshot; refresh highlights before jumping"
                    }));
                }
                let doc: Value = serde_json::from_str(&content_str).map_err(error)?;
                let items = extract_highlights(&resource_id, &doc)?;
                let found = match parsed_occ {
                    Some((_, target_idx)) => items
                        .into_iter()
                        .find(|h| h.highlight_id == highlight_id && h.occurrence_idx == target_idx),
                    None => items.into_iter().find(|h| h.highlight_id == highlight_id),
                };
                let Some(item) = found else {
                    return Ok(json!({
                        "status": "highlight_missing",
                        "resourceId": resource_id,
                        "committedRevision": committed_revision,
                        "highlightId": highlight_id,
                        "occurrenceIdx": null,
                        "occurrenceId": null,
                        "blockPath": null,
                        "nodePath": null,
                        "utf16Span": null,
                        "fallbackReason": "Highlight occurrence no longer exists in the committed revision; opening note safely"
                    }));
                };
                let resolved_occ_id = format!("{committed_revision}:{}", item.occurrence_idx);
                Ok(json!({
                    "status": "resolved",
                    "resourceId": resource_id,
                    "committedRevision": committed_revision,
                    "highlightId": highlight_id,
                    "occurrenceIdx": item.occurrence_idx,
                    "occurrenceId": resolved_occ_id,
                    "blockPath": item.block_path,
                    "nodePath": item.node_path,
                    "utf16Span": { "start": item.utf16_start, "end": item.utf16_end },
                    "matchedText": item.highlight_text,
                    "fallbackReason": Value::Null
                }))
            }
            Request::Recolor {
                resource_id,
                expected_revision,
                highlight_id,
                color,
            } => {
                let normalized = normalize_highlight_color(&color)?;
                self.mutate_browser_highlight(
                    &resource_id,
                    expected_revision,
                    &highlight_id,
                    Some(&normalized),
                )
            }
            Request::Remove {
                resource_id,
                expected_revision,
                highlight_id,
            } => self.mutate_browser_highlight(
                &resource_id,
                expected_revision,
                &highlight_id,
                None,
            ),
            Request::Rebuild => {
                let tx = self.db.transaction().map_err(error)?;
                let (notes, highlights, skipped) = rebuild_in_tx(&tx)?;
                tx.execute("UPDATE search_generation SET value=value+1", [])
                    .map_err(error)?;
                tx.commit().map_err(error)?;
                Ok(json!({
                    "indexedNotes": notes,
                    "indexedHighlights": highlights,
                    "skippedInvalid": skipped,
                }))
            }
        }
    }

    fn highlight_index_complete(&self) -> Result<bool, String> {
        let value: Option<String> = self
            .db
            .query_row(
                "SELECT value FROM highlight_index_meta WHERE key='complete'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(error)?;
        Ok(value.as_deref() != Some("0"))
    }

    fn mutate_browser_highlight(
        &mut self,
        resource_id: &str,
        expected_revision: i64,
        highlight_id: &str,
        new_color: Option<&str>,
    ) -> Result<Value, String> {
        if resource_id.starts_with("linked:") {
            return Err("UNSUPPORTED_LINKED_MARK: Linked Markdown cannot be edited from the Highlights browser".into());
        }
        let tx = self.db.transaction().map_err(error)?;
        let row: Option<(String, i64, bool, bool)> = tx
            .query_row(
                "SELECT content, revision,
                        COALESCE((SELECT trashed FROM resource_state s WHERE s.resource_id=resources.id), 0),
                        EXISTS(SELECT 1 FROM drafts d WHERE d.resource_id=resources.id)
                 FROM resources WHERE id=?1",
                [resource_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(error)?;
        let Some((content_str, revision, trashed, has_draft)) = row else {
            return Err("HIGHLIGHT_TARGET_UNAVAILABLE: Resource no longer exists".into());
        };
        if trashed {
            return Err("HIGHLIGHT_TARGET_UNAVAILABLE: Resource is in Trash".into());
        }
        if has_draft {
            return Err("DRAFT_PROTECTED: Note has an active draft; edit the highlight inside the note editor".into());
        }
        if revision != expected_revision {
            return Err("NOTE_REVISION_CONFLICT: Note revision changed; refresh before editing highlight".into());
        }
        let mut doc: Value = serde_json::from_str(&content_str).map_err(error)?;
        let mut changed = false;
        let mut legacy_counter = 0usize;
        mutate_highlight_marks(
            &mut doc,
            highlight_id,
            new_color,
            &mut legacy_counter,
            resource_id,
            &mut changed,
        );
        if !changed {
            return Err("HIGHLIGHT_MISSING: Highlight not found in committed note revision".into());
        }
        let updated = crate::editing::document(&doc)?;
        if tx
            .execute(
                "UPDATE resources SET content=?1, revision=revision+1, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?2 AND revision=?3",
                params![updated, resource_id, expected_revision],
            )
            .map_err(error)?
            != 1
        {
            return Err("NOTE_REVISION_CONFLICT: Note revision changed; refresh before editing highlight".into());
        }
        let new_revision = expected_revision + 1;
        reconcile_note_in_tx(&tx, resource_id, new_revision, &updated)?;
        tx.commit().map_err(error)?;
        Ok(json!({
            "resourceId": resource_id,
            "revision": new_revision,
            "highlightId": highlight_id,
            "color": new_color,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::Request as DomainRequest;
    use crate::editing::Proof;
    use crate::organization::Request as OrgRequest;

    fn sample_doc_with_split_and_text_color() -> Value {
        json!({
            "type": "doc",
            "content": [
                {
                    "type": "heading",
                    "attrs": { "level": 2 },
                    "content": [{ "type": "text", "text": "Storage Semantics" }]
                },
                {
                    "type": "paragraph",
                    "content": [
                        { "type": "text", "text": "Intro 😀 " },
                        {
                            "type": "text",
                            "text": "atomic ",
                            "marks": [{
                                "type": "highlight",
                                "attrs": { "id": "hl-1", "color": "blue", "createdAt": "2026-12-11T10:00:00Z" }
                            }]
                        },
                        {
                            "type": "text",
                            "text": "SQLite",
                            "marks": [
                                { "type": "bold" },
                                {
                                    "type": "highlight",
                                    "attrs": { "id": "hl-1", "color": "blue", "createdAt": "2026-12-11T10:00:00Z" }
                                }
                            ]
                        },
                        { "type": "text", "text": " and " },
                        {
                            "type": "text",
                            "text": "red prose",
                            "marks": [{ "type": "textStyle", "attrs": { "color": "#dc2626" } }]
                        },
                        { "type": "text", "text": "." }
                    ]
                }
            ]
        })
    }

    #[test]
    fn commit_draft_indexes_logical_highlight_and_ignores_text_color() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::open(dir.path()).unwrap();
        let created = w
            .execute(DomainRequest::CreateNote {
                title: "Design Note".into(),
                collection: None,
            })
            .unwrap();
        let id = created["id"].as_str().unwrap().to_string();
        let doc = sample_doc_with_split_and_text_color();

        w.execute(DomainRequest::Draft {
            id: id.clone(),
            base_revision: 1,
            token: "tok-1".into(),
            sequence: 1,
            title: "Design Note".into(),
            content: doc,
        })
        .unwrap();

        // Drafts must NOT appear as committed highlights.
        let before = w
            .execute(DomainRequest::Highlights {
                request: Request::List {
                    query: String::new(),
                    search_title: false,
                    search_headings: false,
                    colors: vec![],
                    collection: None,
                    include_child_collections: false,
                    tag: None,
                    tags: vec![],
                    any_tag: false,
                    resource_id: None,
                    date_from: None,
                    date_to: None,
                    include_trashed: false,
                    order: "newest".into(),
                    cursor: None,
                    limit: None,
                },
            })
            .unwrap();
        assert_eq!(before["total"], 0);

        w.execute(DomainRequest::CommitDraft {
            id: id.clone(),
            revision: 1,
            proof: Proof {
                token: "tok-1".into(),
                sequence: 1,
            },
        })
        .unwrap();

        let listed = w
            .execute(DomainRequest::Highlights {
                request: Request::List {
                    query: "atomic".into(),
                    search_title: false,
                    search_headings: false,
                    colors: vec!["blue".into()],
                    collection: None,
                    include_child_collections: false,
                    tag: None,
                    tags: vec![],
                    any_tag: false,
                    resource_id: None,
                    date_from: None,
                    date_to: None,
                    include_trashed: false,
                    order: "newest".into(),
                    cursor: None,
                    limit: None,
                },
            })
            .unwrap();
        assert_eq!(listed["total"], 1);
        let item = &listed["items"][0];
        assert_eq!(item["highlightId"], "hl-1");
        assert_eq!(item["color"], "blue");
        assert_eq!(item["committedRevision"], 2);
        assert_eq!(item["headingContext"], "Storage Semantics");
        assert_eq!(item["isLegacy"], false);
        assert_eq!(item["hasDraft"], false);
        // "Intro 😀 " is 9 UTF-16 units (6 + 2 + 1), "atomic SQLite" is 13 UTF-16 units -> [9, 22)
        assert_eq!(item["utf16Span"]["start"], 9);
        assert_eq!(item["utf16Span"]["end"], 22);
        assert_eq!(item["excerptHighlight"]["start"], 9);
        assert_eq!(item["excerptHighlight"]["end"], 22);

        let facets = w
            .execute(DomainRequest::Highlights {
                request: Request::Facets {
                    collection: None,
                    include_child_collections: false,
                    resource_id: None,
                    include_trashed: false,
                },
            })
            .unwrap();
        assert_eq!(facets["totalHighlights"], 1);
        assert_eq!(facets["totalNotes"], 1);
        assert_eq!(facets["colors"][0]["color"], "blue");
        assert_eq!(facets["colors"][0]["count"], 1);
    }

    #[test]
    fn legacy_highlights_keep_null_created_at_and_yellow_fallback() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::open(dir.path()).unwrap();
        let id = w
            .execute(DomainRequest::CreateNote {
                title: "Legacy".into(),
                collection: None,
            })
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();

        let legacy_doc = json!({
            "type": "doc",
            "content": [{
                "type": "paragraph",
                "content": [{
                    "type": "text",
                    "text": "old yellow mark",
                    "marks": [{ "type": "highlight" }]
                }]
            }]
        });
        w.execute(DomainRequest::Save {
            id: id.clone(),
            revision: 1,
            title: "Legacy".into(),
            content: legacy_doc,
            proof: None,
        })
        .unwrap();

        let listed = w
            .execute(DomainRequest::Highlights {
                request: Request::List {
                    query: String::new(),
                    search_title: false,
                    search_headings: false,
                    colors: vec![],
                    collection: None,
                    include_child_collections: false,
                    tag: None,
                    tags: vec![],
                    any_tag: false,
                    resource_id: Some(id),
                    date_from: None,
                    date_to: None,
                    include_trashed: false,
                    order: "newest".into(),
                    cursor: None,
                    limit: None,
                },
            })
            .unwrap();
        assert_eq!(listed["total"], 1);
        let item = &listed["items"][0];
        assert_eq!(item["isLegacy"], true);
        assert_eq!(item["color"], "yellow");
        assert!(item["createdAt"].is_null());
        assert!(item["highlightId"].as_str().unwrap().starts_with("legacy:"));
    }

    #[test]
    fn exact_jump_disambiguates_repeated_text_and_handles_draft_trash_missing() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::open(dir.path()).unwrap();
        let id = w
            .execute(DomainRequest::CreateNote {
                title: "Repeated".into(),
                collection: None,
            })
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();

        let doc = json!({
            "type": "doc",
            "content": [
                {
                    "type": "paragraph",
                    "content": [{
                        "type": "text",
                        "text": "Same sentence here.",
                        "marks": [{ "type": "highlight", "attrs": { "id": "hl-first", "color": "yellow" } }]
                    }]
                },
                {
                    "type": "paragraph",
                    "content": [{
                        "type": "text",
                        "text": "Same sentence here.",
                        "marks": [{ "type": "highlight", "attrs": { "id": "hl-second", "color": "green" } }]
                    }]
                }
            ]
        });
        w.execute(DomainRequest::Save {
            id: id.clone(),
            revision: 1,
            title: "Repeated".into(),
            content: doc.clone(),
            proof: None,
        })
        .unwrap();

        let target = w
            .execute(DomainRequest::Highlights {
                request: Request::ResolveTarget {
                    resource_id: id.clone(),
                    highlight_id: "hl-second".into(),
                    expected_revision: Some(2),
                    occurrence_idx: None,
                    occurrence_id: None,
                },
            })
            .unwrap();
        assert_eq!(target["status"], "resolved");
        assert_eq!(target["blockPath"], "1");
        assert_eq!(target["occurrenceIdx"], 0);
        assert_eq!(target["occurrenceId"], "2:0");

        let stale = w
            .execute(DomainRequest::Highlights {
                request: Request::ResolveTarget {
                    resource_id: id.clone(),
                    highlight_id: "hl-second".into(),
                    expected_revision: Some(1),
                    occurrence_idx: None,
                    occurrence_id: None,
                },
            })
            .unwrap();
        assert_eq!(stale["status"], "stale_revision");
        assert!(stale["blockPath"].is_null());

        let missing_hl = w
            .execute(DomainRequest::Highlights {
                request: Request::ResolveTarget {
                    resource_id: id.clone(),
                    highlight_id: "hl-gone".into(),
                    expected_revision: Some(2),
                    occurrence_idx: None,
                    occurrence_id: None,
                },
            })
            .unwrap();
        assert_eq!(missing_hl["status"], "highlight_missing");

        // Protected draft blocks direct browser mutation and returns unsaved_draft on resolve.
        w.execute(DomainRequest::Draft {
            id: id.clone(),
            base_revision: 2,
            token: "tok-d".into(),
            sequence: 1,
            title: "Repeated".into(),
            content: doc,
        })
        .unwrap();
        assert!(w
            .execute(DomainRequest::Highlights {
                request: Request::Recolor {
                    resource_id: id.clone(),
                    expected_revision: 2,
                    highlight_id: "hl-second".into(),
                    color: "#112233".into(),
                },
            })
            .unwrap_err()
            .contains("DRAFT_PROTECTED"));
        let unsaved = w
            .execute(DomainRequest::Highlights {
                request: Request::ResolveTarget {
                    resource_id: id.clone(),
                    highlight_id: "hl-second".into(),
                    expected_revision: Some(2),
                    occurrence_idx: None,
                    occurrence_id: None,
                },
            })
            .unwrap();
        assert_eq!(unsaved["status"], "unsaved_draft");

        // Discard draft, then mutate cleanly from browser and test Trash/Restore/Purge.
        w.execute(DomainRequest::DiscardDraft {
            id: id.clone(),
            token: "tok-d".into(),
            sequence: 1,
        })
        .unwrap();
        let recolored = w
            .execute(DomainRequest::Highlights {
                request: Request::Recolor {
                    resource_id: id.clone(),
                    expected_revision: 2,
                    highlight_id: "hl-second".into(),
                    color: "#AABBCC".into(),
                },
            })
            .unwrap();
        assert_eq!(recolored["revision"], 3);
        assert_eq!(recolored["color"], "#aabbcc");

        w.execute(DomainRequest::Organization {
            request: OrgRequest::Trash {
                ids: vec![id.clone()],
                restore: false,
            },
        })
        .unwrap();
        let trashed_resolve = w
            .execute(DomainRequest::Highlights {
                request: Request::ResolveTarget {
                    resource_id: id.clone(),
                    highlight_id: "hl-second".into(),
                    expected_revision: Some(3),
                    occurrence_idx: None,
                    occurrence_id: None,
                },
            })
            .unwrap();
        assert_eq!(trashed_resolve["status"], "trashed");

        w.execute(DomainRequest::Organization {
            request: OrgRequest::Trash {
                ids: vec![id.clone()],
                restore: true,
            },
        })
        .unwrap();
        let removed = w
            .execute(DomainRequest::Highlights {
                request: Request::Remove {
                    resource_id: id.clone(),
                    expected_revision: 3,
                    highlight_id: "hl-first".into(),
                },
            })
            .unwrap();
        assert_eq!(removed["revision"], 4);

        let rebuilt = w
            .execute(DomainRequest::Highlights {
                request: Request::Rebuild,
            })
            .unwrap();
        assert_eq!(rebuilt["indexedNotes"], 1);
        assert_eq!(rebuilt["indexedHighlights"], 1);
    }

    #[test]
    fn duplicate_id_remapping_preserves_intra_note_grouping_with_fresh_namespace() {
        let mut doc = sample_doc_with_split_and_text_color();
        remap_highlight_ids(&mut doc);
        let items = extract_highlights("new-note", &doc).unwrap();
        assert_eq!(items.len(), 1);
        assert_ne!(items[0].highlight_id, "hl-1");
        assert!(items[0].highlight_id.starts_with("hl-"));
    }

    #[test]
    fn colors_preferences_aliases_and_exports_validate_cleanly() {
        assert_eq!(normalize_highlight_color("Blue").unwrap(), "blue");
        assert_eq!(normalize_highlight_color("#AaBbCc").unwrap(), "#aabbcc");
        assert!(normalize_highlight_color("red;position:fixed").is_err());
        assert_eq!(normalize_text_color("default").unwrap(), "default");
        assert_eq!(export_highlight_hex(Some("green")), "#BBF7D0");
        assert_eq!(export_text_hex(Some("blue")).as_deref(), Some("#1E40AF"));

        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::open(dir.path()).unwrap();
        w.execute(DomainRequest::Setting {
            key: "highlightAliases".into(),
            value: json!({ "blue": "Architecture", "red": "Risk" }),
        })
        .unwrap();
        w.execute(DomainRequest::Setting {
            key: "writingConfig".into(),
            value: json!({ "mode": "essential", "dialect": "indian", "disabledRules": ["UseTitleCase"] }),
        })
        .unwrap();
        assert!(w
            .execute(DomainRequest::Setting {
                key: "highlightAliases".into(),
                value: json!({ "invalid": "Nope" }),
            })
            .is_err());

        assert!(crate::desktop::validate(&json!({
            "lastHighlightColor": "green",
            "lastTextColor": "#1d4ed8",
            "recentHighlightColors": ["yellow", "#abcdef"],
            "recentTextColors": ["default", "blue"],
            "writingAssistant": { "mode": "enhanced", "dialect": "indian" }
        }))
        .is_ok());
        assert!(crate::desktop::validate(&json!({
            "recentHighlightColors": ["yellow", "green", "blue", "red", "orange", "purple", "pink"]
        }))
        .is_err());
    }

    #[test]
    fn paging_collection_hierarchy_tags_and_stale_cursor_behave_consistently() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::open(dir.path()).unwrap();
        let parent = w
            .execute(DomainRequest::CreateCollection {
                name: "Parent".into(),
                parent_id: None,
            })
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        let child = w
            .execute(DomainRequest::CreateCollection {
                name: "Child".into(),
                parent_id: Some(parent.clone()),
            })
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        let tag = w
            .execute(DomainRequest::Organization {
                request: OrgRequest::Tag {
                    id: None,
                    name: "Focus".into(),
                    color: "#224466".into(),
                },
            })
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();

        let n1 = w
            .execute(DomainRequest::CreateNote {
                title: "N1".into(),
                collection: Some(child),
            })
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        let doc = json!({
            "type": "doc",
            "content": [
                {
                    "type": "paragraph",
                    "content": [{
                        "type": "text",
                        "text": "First highlight",
                        "marks": [{ "type": "highlight", "attrs": { "id": "hl-a", "color": "orange", "createdAt": "2026-12-10T01:00:00Z" } }]
                    }]
                },
                {
                    "type": "paragraph",
                    "content": [{
                        "type": "text",
                        "text": "Second highlight",
                        "marks": [{ "type": "highlight", "attrs": { "id": "hl-b", "color": "purple", "createdAt": "2026-12-11T01:00:00Z" } }]
                    }]
                }
            ]
        });
        w.execute(DomainRequest::Save {
            id: n1.clone(),
            revision: 1,
            title: "N1".into(),
            content: doc,
            proof: None,
        })
        .unwrap();
        w.execute(DomainRequest::Organization {
            request: OrgRequest::Tagging {
                ids: vec![n1.clone()],
                tag: tag.clone(),
                add: true,
            },
        })
        .unwrap();

        // Direct parent has 0 unless includeChildCollections=true.
        let direct = w
            .execute(DomainRequest::Highlights {
                request: Request::List {
                    query: String::new(),
                    search_title: false,
                    search_headings: false,
                    colors: vec![],
                    collection: Some(parent.clone()),
                    include_child_collections: false,
                    tag: None,
                    tags: vec![],
                    any_tag: false,
                    resource_id: None,
                    date_from: None,
                    date_to: None,
                    include_trashed: false,
                    order: "newest".into(),
                    cursor: None,
                    limit: Some(1),
                },
            })
            .unwrap();
        assert_eq!(direct["total"], 0);

        let page1 = w
            .execute(DomainRequest::Highlights {
                request: Request::List {
                    query: String::new(),
                    search_title: false,
                    search_headings: false,
                    colors: vec!["orange".into(), "purple".into()],
                    collection: Some(parent.clone()),
                    include_child_collections: true,
                    tag: Some(tag),
                    tags: vec![],
                    any_tag: false,
                    resource_id: None,
                    date_from: None,
                    date_to: None,
                    include_trashed: false,
                    order: "newest".into(),
                    cursor: None,
                    limit: Some(1),
                },
            })
            .unwrap();
        assert_eq!(page1["total"], 2);
        assert_eq!(page1["items"][0]["highlightId"], "hl-b");
        let cursor: Cursor = serde_json::from_value(page1["next"].clone()).unwrap();

        let page2 = w
            .execute(DomainRequest::Highlights {
                request: Request::List {
                    query: String::new(),
                    search_title: false,
                    search_headings: false,
                    colors: vec!["orange".into(), "purple".into()],
                    collection: Some(parent.clone()),
                    include_child_collections: true,
                    tag: page1["items"][0]["tags"][0]["id"].as_str().map(str::to_string),
                    tags: vec![],
                    any_tag: false,
                    resource_id: None,
                    date_from: None,
                    date_to: None,
                    include_trashed: false,
                    order: "newest".into(),
                    cursor: Some(cursor.clone()),
                    limit: Some(1),
                },
            })
            .unwrap();
        assert_eq!(page2["items"][0]["highlightId"], "hl-a");
        assert!(page2["next"].is_null());

        let facets = w
            .execute(DomainRequest::Highlights {
                request: Request::Facets {
                    collection: Some(parent.clone()),
                    include_child_collections: true,
                    resource_id: None,
                    include_trashed: false,
                },
            })
            .unwrap();
        assert_eq!(facets["totalHighlights"], 2);

        // Mutating organization advances search_generation and rejects stale cursor.
        w.execute(DomainRequest::CreateNote {
            title: "N2".into(),
            collection: None,
        })
        .unwrap();
        assert!(w
            .execute(DomainRequest::Highlights {
                request: Request::List {
                    query: String::new(),
                    search_title: false,
                    search_headings: false,
                    colors: vec![],
                    collection: Some(parent),
                    include_child_collections: true,
                    tag: None,
                    tags: vec![],
                    any_tag: false,
                    resource_id: None,
                    date_from: None,
                    date_to: None,
                    include_trashed: false,
                    order: "newest".into(),
                    cursor: Some(cursor),
                    limit: Some(1),
                },
            })
            .unwrap_err()
            .contains("Highlights changed"));
    }

    #[test]
    fn shared_mark_id_lists_and_resolves_each_occurrence_independently() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::open(dir.path()).unwrap();
        let id = w
            .execute(DomainRequest::CreateNote {
                title: "Shared Highlight IDs".into(),
                collection: None,
            })
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();

        // One saved note with two occurrences sharing the same highlight ID (`hl-shared`),
        // including non-BMP emoji (`😀` = 2 UTF-16 code units, `🚀` = 2 UTF-16 code units)
        // in distinct blocks/node paths and distinct UTF-16 ranges.
        let doc_rev2 = json!({
            "type": "doc",
            "content": [
                {
                    "type": "paragraph",
                    "content": [
                        { "type": "text", "text": "Lead 😀 " },
                        {
                            "type": "text",
                            "text": "first match",
                            "marks": [{ "type": "highlight", "attrs": { "id": "hl-shared", "color": "blue", "createdAt": "2026-12-12T00:00:00Z" } }]
                        }
                    ]
                },
                {
                    "type": "paragraph",
                    "content": [
                        { "type": "text", "text": "Second paragraph 🚀🚀 " },
                        {
                            "type": "text",
                            "text": "second match",
                            "marks": [{ "type": "highlight", "attrs": { "id": "hl-shared", "color": "blue", "createdAt": "2026-12-12T00:00:00Z" } }]
                        }
                    ]
                }
            ]
        });
        w.execute(DomainRequest::Save {
            id: id.clone(),
            revision: 1,
            title: "Shared Highlight IDs".into(),
            content: doc_rev2.clone(),
            proof: None,
        })
        .unwrap();

        let list = w
            .execute(DomainRequest::Highlights {
                request: Request::List {
                    query: String::new(),
                    search_title: false,
                    search_headings: false,
                    colors: vec![],
                    collection: None,
                    include_child_collections: false,
                    tag: None,
                    tags: vec![],
                    any_tag: false,
                    resource_id: Some(id.clone()),
                    date_from: None,
                    date_to: None,
                    include_trashed: false,
                    order: "documentOrder".into(),
                    cursor: None,
                    limit: None,
                },
            })
            .unwrap();
        assert_eq!(list["total"], 2);
        let row0 = &list["items"][0];
        let row1 = &list["items"][1];
        assert_eq!(row0["highlightId"], "hl-shared");
        assert_eq!(row1["highlightId"], "hl-shared");
        assert_eq!(row0["occurrenceIdx"], 0);
        assert_eq!(row1["occurrenceIdx"], 1);
        assert_eq!(row0["occurrenceId"], "2:0");
        assert_eq!(row1["occurrenceId"], "2:1");
        assert_eq!(row0["blockPath"], "0");
        assert_eq!(row0["nodePath"], "0/1");
        // "Lead 😀 " -> 5 + 2 + 1 = 8 UTF-16 units; "first match" -> 11 => [8, 19)
        assert_eq!(row0["utf16Span"], json!({ "start": 8, "end": 19 }));
        assert_eq!(row1["blockPath"], "1");
        assert_eq!(row1["nodePath"], "1/1");
        // "Second paragraph 🚀🚀 " -> 17 + 4 + 1 = 22 UTF-16 units; "second match" -> 12 => [22, 34)
        assert_eq!(row1["utf16Span"], json!({ "start": 22, "end": 34 }));

        // Resolve first row via occurrenceId round-trip.
        let res0 = w
            .execute(DomainRequest::Highlights {
                request: Request::ResolveTarget {
                    resource_id: id.clone(),
                    highlight_id: "hl-shared".into(),
                    expected_revision: Some(row0["committedRevision"].as_i64().unwrap()),
                    occurrence_idx: Some(row0["occurrenceIdx"].as_u64().unwrap() as usize),
                    occurrence_id: Some(row0["occurrenceId"].as_str().unwrap().into()),
                },
            })
            .unwrap();
        assert_eq!(res0["status"], "resolved");
        assert_eq!(res0["occurrenceIdx"], 0);
        assert_eq!(res0["occurrenceId"], "2:0");
        assert_eq!(res0["blockPath"], row0["blockPath"]);
        assert_eq!(res0["nodePath"], row0["nodePath"]);
        assert_eq!(res0["utf16Span"], row0["utf16Span"]);
        assert_eq!(res0["matchedText"], "first match");

        // Resolve second row independently via occurrenceId round-trip (and via occurrenceIdx+expectedRevision).
        let res1 = w
            .execute(DomainRequest::Highlights {
                request: Request::ResolveTarget {
                    resource_id: id.clone(),
                    highlight_id: "hl-shared".into(),
                    expected_revision: None,
                    occurrence_idx: None,
                    occurrence_id: Some(row1["occurrenceId"].as_str().unwrap().into()),
                },
            })
            .unwrap();
        assert_eq!(res1["status"], "resolved");
        assert_eq!(res1["occurrenceIdx"], 1);
        assert_eq!(res1["occurrenceId"], "2:1");
        assert_eq!(res1["blockPath"], "1");
        assert_eq!(res1["nodePath"], "1/1");
        assert_eq!(res1["utf16Span"], json!({ "start": 22, "end": 34 }));
        assert_eq!(res1["matchedText"], "second match");

        let res1_by_idx = w
            .execute(DomainRequest::Highlights {
                request: Request::ResolveTarget {
                    resource_id: id.clone(),
                    highlight_id: "hl-shared".into(),
                    expected_revision: Some(2),
                    occurrence_idx: Some(1),
                    occurrence_id: None,
                },
            })
            .unwrap();
        assert_eq!(res1_by_idx, res1);

        // Old caller (neither occurrenceId nor occurrenceIdx) still resolves match 0 when revision matches.
        let old_caller = w
            .execute(DomainRequest::Highlights {
                request: Request::ResolveTarget {
                    resource_id: id.clone(),
                    highlight_id: "hl-shared".into(),
                    expected_revision: Some(2),
                    occurrence_idx: None,
                    occurrence_id: None,
                },
            })
            .unwrap();
        assert_eq!(old_caller["status"], "resolved");
        assert_eq!(old_caller["occurrenceIdx"], 0);

        // Unscoped occurrenceIdx without expectedRevision or occurrenceId is refused.
        assert!(w
            .execute(DomainRequest::Highlights {
                request: Request::ResolveTarget {
                    resource_id: id.clone(),
                    highlight_id: "hl-shared".into(),
                    expected_revision: None,
                    occurrence_idx: Some(1),
                    occurrence_id: None,
                },
            })
            .unwrap_err()
            .contains("EXPECTED_REVISION_REQUIRED"));

        // Save revision 3 removing the first occurrence -> the second occurrence shifts to index 0!
        let doc_rev3 = json!({
            "type": "doc",
            "content": [
                {
                    "type": "paragraph",
                    "content": [{ "type": "text", "text": "Lead removed." }]
                },
                {
                    "type": "paragraph",
                    "content": [
                        { "type": "text", "text": "Second paragraph 🚀🚀 " },
                        {
                            "type": "text",
                            "text": "second match",
                            "marks": [{ "type": "highlight", "attrs": { "id": "hl-shared", "color": "blue", "createdAt": "2026-12-12T00:00:00Z" } }]
                        }
                    ]
                }
            ]
        });
        w.execute(DomainRequest::Save {
            id: id.clone(),
            revision: 2,
            title: "Shared Highlight IDs".into(),
            content: doc_rev3.clone(),
            proof: None,
        })
        .unwrap();

        // Stale occurrenceId ("2:1") or stale expectedRevision MUST return stale_revision with null locations.
        let stale_occ = w
            .execute(DomainRequest::Highlights {
                request: Request::ResolveTarget {
                    resource_id: id.clone(),
                    highlight_id: "hl-shared".into(),
                    expected_revision: None,
                    occurrence_idx: None,
                    occurrence_id: Some("2:1".into()),
                },
            })
            .unwrap();
        assert_eq!(stale_occ["status"], "stale_revision");
        assert_eq!(stale_occ["committedRevision"], 3);
        assert!(stale_occ["blockPath"].is_null());
        assert!(stale_occ["nodePath"].is_null());
        assert!(stale_occ["utf16Span"].is_null());
        assert!(stale_occ["occurrenceIdx"].is_null());
        assert!(stale_occ["occurrenceId"].is_null());

        // Missing occurrence at current revision ("3:1") MUST return highlight_missing with null locations
        // and never fall back to occurrence 0!
        let missing_occ = w
            .execute(DomainRequest::Highlights {
                request: Request::ResolveTarget {
                    resource_id: id.clone(),
                    highlight_id: "hl-shared".into(),
                    expected_revision: Some(3),
                    occurrence_idx: Some(1),
                    occurrence_id: Some("3:1".into()),
                },
            })
            .unwrap();
        assert_eq!(missing_occ["status"], "highlight_missing");
        assert!(missing_occ["blockPath"].is_null());
        assert!(missing_occ["utf16Span"].is_null());
        assert!(missing_occ["occurrenceIdx"].is_null());

        // Unsaved draft safeguard still blocks resolution with null locations.
        w.execute(DomainRequest::Draft {
            id: id.clone(),
            base_revision: 3,
            token: "tok-shared-draft".into(),
            sequence: 1,
            title: "Shared Highlight IDs".into(),
            content: doc_rev3,
        })
        .unwrap();
        let draft_occ = w
            .execute(DomainRequest::Highlights {
                request: Request::ResolveTarget {
                    resource_id: id,
                    highlight_id: "hl-shared".into(),
                    expected_revision: None,
                    occurrence_idx: None,
                    occurrence_id: Some("3:0".into()),
                },
            })
            .unwrap();
        assert_eq!(draft_occ["status"], "unsaved_draft");
        assert!(draft_occ["blockPath"].is_null());
        assert!(draft_occ["utf16Span"].is_null());
        assert!(draft_occ["occurrenceIdx"].is_null());
    }
}
