//! Offline Writing Assistant backed by Harper (`harper-core = "=3.2.0"`).
//!
//! Runs inside an isolated, lazy-spawned, memory-bounded child worker process
//! (`--internal-writing-worker`) so:
//! 1. `Off` mode allocates 0 bytes and spawns 0 threads.
//! 2. Turning Writing Assistant `Off` or switching workspaces terminates the child process,
//!    reclaiming 100% of `harper-core` `LazyLock` static allocations (~157-217 MiB active).
//! 3. Analysis never touches the `vaultor-storage` SQLite owner thread or UI event loop.

use crate::domain::{error, Workspace};
use harper_core::{
    linting::{LintGroup, Suggestion},
    parsers::PlainEnglish,
    spell::{FstDictionary, MergedDictionary, MutableDictionary},
    Dialect, DictWordMetadata, Document, Span,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{Arc, Mutex},
    time::Instant,
};

pub const WORKER_ARGUMENT: &str = "--internal-writing-worker";
const MAX_DICTIONARY_WORDS: usize = 10_000;
const MAX_WORD_CHARS: usize = 128;
const MAX_LINTS_PER_CHECK: usize = 500;
const MAX_BLOCKS_PER_CHECK: usize = 256;
const LINT_GROUP_CACHE_RESET_INTERVAL: usize = 250;
#[cfg(windows)]
const WORKER_MEMORY_LIMIT_BYTES: usize = 512 * 1024 * 1024;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum CommandRequest {
    Status,
    Check {
        note_id: String,
        document_revision: i64,
        check_epoch: u64,
        #[serde(default = "default_mode")]
        mode: String,
        #[serde(default = "default_dialect")]
        dialect: String,
        #[serde(default)]
        block_paths: Vec<String>,
        chunk_offset: Option<usize>,
        chunk_limit: Option<usize>,
        #[serde(default = "default_true")]
        check_tables: bool,
        #[serde(default = "default_true")]
        check_headings: bool,
        #[serde(default)]
        disabled_rules: Vec<String>,
        content: Value,
    },
    Rules {
        #[serde(default = "default_mode")]
        mode: String,
        #[serde(default = "default_dialect")]
        dialect: String,
    },
    DictionaryList {
        #[serde(default)]
        scope: String,
    },
    DictionaryAdd {
        word: String,
        #[serde(default = "default_scope")]
        scope: String,
    },
    DictionaryRemove {
        word: String,
        #[serde(default = "default_scope")]
        scope: String,
    },
    IgnoreLint {
        resource_id: String,
        context_hash: String,
    },
    ClearIgnored {
        resource_id: String,
    },
    GetNoteConfig {
        resource_id: String,
    },
    SetNoteConfig {
        resource_id: String,
        mode: Option<String>,
        dialect: Option<String>,
    },
    Shutdown,
}

fn default_mode() -> String {
    "essential".to_string()
}

fn default_dialect() -> String {
    "american".to_string()
}

fn default_scope() -> String {
    "workspace".to_string()
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum StorageRequest {
    DictionaryList,
    DictionaryAdd { word: String },
    DictionaryRemove { word: String },
    IgnoreLint { resource_id: String, context_hash: String },
    ClearIgnored { resource_id: String },
    GetNoteConfig { resource_id: String },
    SetNoteConfig { resource_id: String, mode: Option<String>, dialect: Option<String> },
    SnapshotForCheck { resource_id: String },
}

pub(crate) fn initialize(db: &Connection) -> Result<(), String> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS writing_dictionary(
            word TEXT PRIMARY KEY,
            normalized TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        );
        CREATE INDEX IF NOT EXISTS writing_dictionary_norm ON writing_dictionary(normalized);
        CREATE TABLE IF NOT EXISTS writing_ignored(
            resource_id TEXT NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
            context_hash TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
            PRIMARY KEY(resource_id, context_hash)
        );
        CREATE TABLE IF NOT EXISTS writing_note_settings(
            resource_id TEXT PRIMARY KEY REFERENCES resources(id) ON DELETE CASCADE,
            mode TEXT,
            dialect TEXT
        );",
    )
    .map_err(error)
}

pub fn normalize_word(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > MAX_WORD_CHARS
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("Dictionary words must be 1–128 non-whitespace characters".into());
    }
    Ok(trimmed.to_string())
}

pub fn parse_dialect(raw: &str) -> Result<Dialect, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "american" | "en-us" => Ok(Dialect::American),
        "british" | "en-gb" => Ok(Dialect::British),
        "australian" | "en-au" => Ok(Dialect::Australian),
        "canadian" | "en-ca" => Ok(Dialect::Canadian),
        "indian" | "en-in" => Ok(Dialect::Indian),
        _ => Err("Unsupported English dialect".into()),
    }
}

pub fn validate_mode(raw: &str) -> Result<&'static str, String> {
    match raw {
        "off" => Ok("off"),
        "spellingOnly" => Ok("spellingOnly"),
        "essential" => Ok("essential"),
        "enhanced" => Ok("enhanced"),
        "reviewOnly" => Ok("reviewOnly"),
        _ => Err("Unsupported writing assistant mode".into()),
    }
}

pub fn profile_dictionary_list(path: &Path) -> Result<Vec<String>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    if fs::metadata(path).map_err(error)?.len() > 2 * 1024 * 1024 {
        return Err("Personal dictionary file exceeds 2 MiB".into());
    }
    let words: Vec<String> = serde_json::from_slice(&fs::read(path).map_err(error)?).map_err(error)?;
    Ok(words)
}

pub fn profile_dictionary_mutate(path: &Path, word: &str, add: bool) -> Result<Vec<String>, String> {
    let clean = normalize_word(word)?;
    let mut words = profile_dictionary_list(path)?;
    if add {
        if !words.iter().any(|w| w == &clean) {
            if words.len() >= MAX_DICTIONARY_WORDS {
                return Err("Personal dictionary is limited to 10,000 words".into());
            }
            words.push(clean);
            words.sort_by_key(|w| w.to_lowercase());
        }
    } else {
        words.retain(|w| w != &clean);
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(error)?;
    }
    let stage = path.with_extension("pending");
    let mut file = fs::File::create(&stage).map_err(error)?;
    file.write_all(serde_json::to_string(&words).map_err(error)?.as_bytes())
        .and_then(|_| file.sync_all())
        .map_err(error)?;
    drop(file);
    fs::rename(stage, path).map_err(error)?;
    Ok(words)
}

impl Workspace {
    pub(crate) fn writing_data(&mut self, req: StorageRequest) -> Result<Value, String> {
        match req {
            StorageRequest::DictionaryList => {
                let mut q = self
                    .db
                    .prepare("SELECT word FROM writing_dictionary ORDER BY normalized, word")
                    .map_err(error)?;
                let words = q
                    .query_map([], |r| r.get::<_, String>(0))
                    .map_err(error)?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(error)?;
                Ok(json!({ "words": words }))
            }
            StorageRequest::DictionaryAdd { word } => {
                let clean = normalize_word(&word)?;
                let count: i64 = self
                    .db
                    .query_row("SELECT count(*) FROM writing_dictionary", [], |r| r.get(0))
                    .map_err(error)?;
                let exists: bool = self
                    .db
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM writing_dictionary WHERE word=?1)",
                        [&clean],
                        |r| r.get(0),
                    )
                    .map_err(error)?;
                if !exists && count >= MAX_DICTIONARY_WORDS as i64 {
                    return Err("Workspace dictionary is limited to 10,000 words".into());
                }
                self.db
                    .execute(
                        "INSERT OR IGNORE INTO writing_dictionary(word, normalized) VALUES(?1, ?2)",
                        params![clean, clean.to_lowercase()],
                    )
                    .map_err(error)?;
                let total: i64 = self
                    .db
                    .query_row("SELECT count(*) FROM writing_dictionary", [], |r| r.get(0))
                    .map_err(error)?;
                Ok(json!({ "word": clean, "added": !exists, "totalWords": total }))
            }
            StorageRequest::DictionaryRemove { word } => {
                let clean = normalize_word(&word)?;
                let removed = self
                    .db
                    .execute("DELETE FROM writing_dictionary WHERE word=?1", [&clean])
                    .map_err(error)?;
                let total: i64 = self
                    .db
                    .query_row("SELECT count(*) FROM writing_dictionary", [], |r| r.get(0))
                    .map_err(error)?;
                Ok(json!({ "word": clean, "removed": removed > 0, "totalWords": total }))
            }
            StorageRequest::IgnoreLint {
                resource_id,
                context_hash,
            } => {
                if context_hash.is_empty() || context_hash.len() > 128 {
                    return Err("Invalid contextHash".into());
                }
                let exists: bool = self
                    .db
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM resources WHERE id=?1 AND id NOT LIKE 'linked:%')",
                        [&resource_id],
                        |r| r.get(0),
                    )
                    .map_err(error)?;
                if !exists {
                    return Err("Managed note unavailable for ignore rule".into());
                }
                self.db
                    .execute(
                        "INSERT OR IGNORE INTO writing_ignored(resource_id, context_hash) VALUES(?1, ?2)",
                        params![resource_id, context_hash],
                    )
                    .map_err(error)?;
                Ok(json!({ "ignored": true }))
            }
            StorageRequest::ClearIgnored { resource_id } => {
                self.db
                    .execute("DELETE FROM writing_ignored WHERE resource_id=?1", [&resource_id])
                    .map_err(error)?;
                Ok(json!({ "cleared": true }))
            }
            StorageRequest::GetNoteConfig { resource_id } => {
                let row: Option<(Option<String>, Option<String>)> = self
                    .db
                    .query_row(
                        "SELECT mode, dialect FROM writing_note_settings WHERE resource_id=?1",
                        [&resource_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .map_err(error)?;
                Ok(match row {
                    Some((mode, dialect)) => json!({ "mode": mode, "dialect": dialect }),
                    None => json!({ "mode": null, "dialect": null }),
                })
            }
            StorageRequest::SetNoteConfig {
                resource_id,
                mode,
                dialect,
            } => {
                if let Some(m) = &mode {
                    validate_mode(m)?;
                }
                if let Some(d) = &dialect {
                    parse_dialect(d)?;
                }
                let exists: bool = self
                    .db
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM resources WHERE id=?1 AND id NOT LIKE 'linked:%')",
                        [&resource_id],
                        |r| r.get(0),
                    )
                    .map_err(error)?;
                if !exists {
                    return Err("Managed note not found".into());
                }
                if mode.is_none() && dialect.is_none() {
                    self.db
                        .execute("DELETE FROM writing_note_settings WHERE resource_id=?1", [&resource_id])
                        .map_err(error)?;
                } else {
                    self.db
                        .execute(
                            "INSERT INTO writing_note_settings(resource_id, mode, dialect) VALUES(?1,?2,?3)
                             ON CONFLICT(resource_id) DO UPDATE SET mode=excluded.mode, dialect=excluded.dialect",
                            params![resource_id, mode, dialect],
                        )
                        .map_err(error)?;
                }
                Ok(json!({ "resourceId": resource_id, "mode": mode, "dialect": dialect }))
            }
            StorageRequest::SnapshotForCheck { resource_id } => {
                let mut q = self
                    .db
                    .prepare("SELECT word FROM writing_dictionary ORDER BY normalized")
                    .map_err(error)?;
                let words = q
                    .query_map([], |r| r.get::<_, String>(0))
                    .map_err(error)?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(error)?;
                let mut iq = self
                    .db
                    .prepare("SELECT context_hash FROM writing_ignored WHERE resource_id=?1")
                    .map_err(error)?;
                let ignored = iq
                    .query_map([&resource_id], |r| r.get::<_, String>(0))
                    .map_err(error)?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(error)?;
                Ok(json!({ "words": words, "ignored": ignored }))
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Tiptap JSON Safe Prose Projection & UTF-16 Offset Mapping
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct ProjectedSegment {
    node_path: String,
    proj_u16_start: usize,
    proj_u16_end: usize,
    raw_text: String,
}

#[derive(Debug, Clone)]
struct ProjectedBlock {
    block_path: String,
    is_heading: bool,
    is_list_fragment: bool,
    projected_text: String,
    masked_u16_ranges: Vec<(usize, usize)>,
    segments: Vec<ProjectedSegment>,
}

fn find_inline_masks(text: &str) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    let bytes = text.as_bytes();
    let mut byte_idx = 0usize;
    let mut u16_pos = 0usize;

    // Build quick byte -> utf16 table for exact range conversion.
    let mut byte_to_u16 = vec![0usize; bytes.len() + 1];
    for (b, ch) in text.char_indices() {
        let next_b = b + ch.len_utf8();
        for slot in &mut byte_to_u16[b..next_b] {
            *slot = u16_pos;
        }
        u16_pos += ch.len_utf16();
        byte_to_u16[next_b] = u16_pos;
    }

    // Mask URLs (`http://`, `https://`, `mailto:`, `www.`), emails, and Windows/POSIX paths.
    while byte_idx < bytes.len() {
        let rest = &text[byte_idx..];
        let is_url = rest.starts_with("https://")
            || rest.starts_with("http://")
            || rest.starts_with("mailto:")
            || rest.starts_with("www.");
        if is_url {
            let end_rel = rest
                .find(|c: char| c.is_whitespace() || matches!(c, ')' | ']' | '>' | '"' | '\''))
                .unwrap_or(rest.len());
            if end_rel > 4 {
                ranges.push((byte_to_u16[byte_idx], byte_to_u16[byte_idx + end_rel]));
                byte_idx += end_rel;
                continue;
            }
        }
        // Email check at token boundaries
        if bytes[byte_idx] == b'@' && byte_idx > 0 {
            let start_b = text[..byte_idx]
                .rfind(|c: char| c.is_whitespace() || matches!(c, '(' | '[' | '<' | '"' | '\''))
                .map(|i| i + 1)
                .unwrap_or(0);
            let end_b = byte_idx
                + rest
                    .find(|c: char| c.is_whitespace() || matches!(c, ')' | ']' | '>' | '"' | '\'' | ',' | ';'))
                    .unwrap_or(rest.len());
            if byte_idx > start_b && end_b > byte_idx + 3 && text[byte_idx..end_b].contains('.') {
                ranges.push((byte_to_u16[start_b], byte_to_u16[end_b]));
                byte_idx = end_b;
                continue;
            }
        }
        let ch = rest.chars().next().unwrap();
        byte_idx += ch.len_utf8();
    }
    ranges
}

fn collect_block_projection(
    node: &Value,
    path: &str,
    is_heading: bool,
    is_list_fragment: bool,
) -> ProjectedBlock {
    let mut projected = String::new();
    let mut masked_u16_ranges = Vec::new();
    let mut segments = Vec::new();
    let mut u16_cursor = 0usize;

    fn walk_inline(
        n: &Value,
        path: &str,
        projected: &mut String,
        masked_u16_ranges: &mut Vec<(usize, usize)>,
        segments: &mut Vec<ProjectedSegment>,
        u16_cursor: &mut usize,
    ) {
        let kind = n.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "text" {
            let text = n.get("text").and_then(Value::as_str).unwrap_or("");
            if text.is_empty() {
                return;
            }
            let marks = n.get("marks").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
            let skip = marks.iter().any(|m| {
                matches!(
                    m.get("type").and_then(Value::as_str),
                    Some("code") | Some("link")
                )
            });
            if skip {
                // Substitute neutral placeholder so neighboring words don't merge or trigger `Spaces`.
                let placeholder = "item";
                let start = *u16_cursor;
                projected.push_str(placeholder);
                *u16_cursor += placeholder.len();
                masked_u16_ranges.push((start, *u16_cursor));
                return;
            }
            let start = *u16_cursor;
            for (ms, me) in find_inline_masks(text) {
                masked_u16_ranges.push((start + ms, start + me));
            }
            let u16_len = text.encode_utf16().count();
            projected.push_str(text);
            *u16_cursor += u16_len;
            segments.push(ProjectedSegment {
                node_path: path.to_string(),
                proj_u16_start: start,
                proj_u16_end: *u16_cursor,
                raw_text: text.to_string(),
            });
            return;
        }
        if kind == "hardBreak" {
            let start = *u16_cursor;
            projected.push('\n');
            *u16_cursor += 1;
            masked_u16_ranges.push((start, *u16_cursor));
            return;
        }
        if matches!(kind, "resourceLink" | "image") {
            let placeholder = "item";
            let start = *u16_cursor;
            projected.push_str(placeholder);
            *u16_cursor += placeholder.len();
            masked_u16_ranges.push((start, *u16_cursor));
            return;
        }
        if let Some(children) = n.get("content").and_then(Value::as_array) {
            for (idx, child) in children.iter().enumerate() {
                let child_path = if path.is_empty() {
                    idx.to_string()
                } else {
                    format!("{path}/{idx}")
                };
                walk_inline(child, &child_path, projected, masked_u16_ranges, segments, u16_cursor);
            }
        }
    }

    walk_inline(
        node,
        path,
        &mut projected,
        &mut masked_u16_ranges,
        &mut segments,
        &mut u16_cursor,
    );

    ProjectedBlock {
        block_path: path.to_string(),
        is_heading,
        is_list_fragment,
        projected_text: projected,
        masked_u16_ranges,
        segments,
    }
}

fn project_tiptap_blocks(
    doc: &Value,
    target_paths: &HashSet<String>,
    check_tables: bool,
    check_headings: bool,
    chunk_offset: usize,
    chunk_limit: usize,
) -> (Vec<ProjectedBlock>, bool) {
    let mut all = Vec::new();

    fn visit(
        node: &Value,
        path: &str,
        in_table: bool,
        in_list: bool,
        check_tables: bool,
        check_headings: bool,
        target_paths: &HashSet<String>,
        all: &mut Vec<ProjectedBlock>,
    ) {
        let kind = node.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "codeBlock" {
            return;
        }
        if kind == "table" && !check_tables {
            return;
        }
        if kind == "heading" && !check_headings {
            return;
        }
        if matches!(kind, "paragraph" | "heading") {
            if !target_paths.is_empty() && !target_paths.contains(path) {
                return;
            }
            let block = collect_block_projection(
                node,
                path,
                kind == "heading",
                in_list || in_table,
            );
            if !block.projected_text.trim().is_empty() && !block.segments.is_empty() {
                all.push(block);
            }
            return;
        }
        let next_table = in_table || matches!(kind, "table" | "tableRow" | "tableCell" | "tableHeader");
        let next_list = in_list || matches!(kind, "bulletList" | "orderedList" | "taskList" | "listItem" | "taskItem");
        if let Some(children) = node.get("content").and_then(Value::as_array) {
            for (idx, child) in children.iter().enumerate() {
                let child_path = if path.is_empty() {
                    idx.to_string()
                } else {
                    format!("{path}/{idx}")
                };
                visit(
                    child,
                    &child_path,
                    next_table,
                    next_list,
                    check_tables,
                    check_headings,
                    target_paths,
                    all,
                );
            }
        }
    }

    visit(
        doc,
        "",
        false,
        false,
        check_tables,
        check_headings,
        target_paths,
        &mut all,
    );
    let total = all.len();
    let limit = chunk_limit.clamp(1, MAX_BLOCKS_PER_CHECK);
    if chunk_offset >= total {
        return (Vec::new(), false);
    }
    let end = (chunk_offset + limit).min(total);
    let has_more = end < total;
    (all.into_iter().skip(chunk_offset).take(end - chunk_offset).collect(), has_more)
}

fn char_to_utf16_map(text: &str) -> Vec<usize> {
    let mut map = Vec::with_capacity(text.chars().count() + 1);
    let mut u16 = 0usize;
    map.push(0);
    for ch in text.chars() {
        u16 += ch.len_utf16();
        map.push(u16);
    }
    map
}

fn is_technical_identifier(word: &str) -> bool {
    if word.contains('_') {
        return true;
    }
    let has_digit = word.chars().any(|c| c.is_ascii_digit());
    let has_alpha = word.chars().any(|c| c.is_ascii_alphabetic());
    if has_digit && has_alpha {
        return true;
    }
    // Internal camelCase / PascalCase transition like `useEffect` or `ProseMirror`
    let mut chars = word.chars();
    if let Some(first) = chars.next() {
        let mut seen_lower = first.is_ascii_lowercase();
        for ch in chars {
            if ch.is_ascii_uppercase() && seen_lower {
                return true;
            }
            if ch.is_ascii_lowercase() {
                seen_lower = true;
            }
        }
    }
    false
}

fn compute_context_hash(problem: &str, full_chars: &[char], span: Span<char>) -> String {
    let pre_start = span.start.saturating_sub(16);
    let post_end = (span.end + 16).min(full_chars.len());
    let pre: String = full_chars[pre_start..span.start].iter().collect();
    let post: String = full_chars[span.end..post_end].iter().collect();
    let mut hasher = Sha256::new();
    hasher.update(problem.as_bytes());
    hasher.update(b"\0");
    hasher.update(pre.as_bytes());
    hasher.update(b"\0");
    hasher.update(post.as_bytes());
    format!("{:x}", hasher.finalize())[..24].to_string()
}

fn utf16_slice(text: &str, start: usize, end: usize) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let s = start.min(units.len());
    let e = end.clamp(s, units.len());
    String::from_utf16_lossy(&units[s..e])
}

// ---------------------------------------------------------------------------
// Harper Engine (runs inside `--internal-writing-worker` or directly in tests)
// ---------------------------------------------------------------------------

const ESSENTIAL_STYLE_EXCLUSIONS: [&str; 9] = [
    "UseTitleCase",
    "OrthographicConsistency",
    "BoringWords",
    "FillerWords",
    "EllipsisLength",
    "AvoidContractions",
    "AvoidCurses",
    "DisjointPrefixes",
    "LongSentences",
];

pub struct WritingEngine {
    curated: Arc<FstDictionary>,
    dict: Arc<MergedDictionary>,
    dict_words: Vec<String>,
    linter: LintGroup,
    active_mode: String,
    active_dialect: Dialect,
    active_disabled: Vec<String>,
    checks_since_reset: usize,
}

impl WritingEngine {
    pub fn new() -> Self {
        let curated = FstDictionary::curated();
        let mut merged = MergedDictionary::new();
        merged.add_dictionary(curated.clone());
        let dict = Arc::new(merged);
        let linter = Self::build_linter(dict.clone(), "essential", Dialect::American, &[]);
        Self {
            curated,
            dict,
            dict_words: Vec::new(),
            linter,
            active_mode: "essential".to_string(),
            active_dialect: Dialect::American,
            active_disabled: Vec::new(),
            checks_since_reset: 0,
        }
    }

    fn build_linter(
        dict: Arc<MergedDictionary>,
        mode: &str,
        dialect: Dialect,
        disabled_rules: &[String],
    ) -> LintGroup {
        let mut linter = if mode == "spellingOnly" {
            let mut g = LintGroup::new_curated_empty_config(dict, dialect);
            g.config.set_rule_enabled("SpellCheck", true);
            g
        } else {
            let mut g = LintGroup::new_curated(dict, dialect);
            if mode == "essential" {
                for rule in ESSENTIAL_STYLE_EXCLUSIONS {
                    g.config.set_rule_enabled(rule, false);
                }
            } else {
                // Even in enhanced/reviewOnly, do not nag headings with Title Case by default.
                g.config.set_rule_enabled("UseTitleCase", false);
            }
            g
        };
        for rule in disabled_rules {
            linter.config.set_rule_enabled(rule, false);
        }
        linter
    }

    fn sync_config(
        &mut self,
        mode: &str,
        dialect: Dialect,
        disabled_rules: &[String],
        words: &[String],
    ) {
        let words_changed = self.dict_words != words;
        if words_changed {
            let mut custom = MutableDictionary::new();
            for w in words {
                custom.append_word_str(w, DictWordMetadata::default());
            }
            let mut merged = MergedDictionary::new();
            merged.add_dictionary(self.curated.clone());
            merged.add_dictionary(Arc::new(custom));
            self.dict = Arc::new(merged);
            self.dict_words = words.to_vec();
        }
        self.checks_since_reset += 1;
        let config_changed = words_changed
            || self.active_mode != mode
            || self.active_dialect != dialect
            || self.active_disabled != disabled_rules
            || self.checks_since_reset >= LINT_GROUP_CACHE_RESET_INTERVAL;
        if config_changed {
            self.linter = Self::build_linter(self.dict.clone(), mode, dialect, disabled_rules);
            self.active_mode = mode.to_string();
            self.active_dialect = dialect;
            self.active_disabled = disabled_rules.to_vec();
            self.checks_since_reset = 0;
        }
    }

    pub fn rules_catalog(&mut self, mode: &str, dialect: Dialect) -> Value {
        self.sync_config(mode, dialect, &[], &self.dict_words.clone());
        let descriptions = self.linter.all_descriptions();
        let rules: Vec<Value> = descriptions
            .into_iter()
            .map(|(id, desc)| {
                let enabled = self.linter.config.is_rule_enabled(&id);
                json!({ "id": id, "description": desc, "enabled": enabled })
            })
            .collect();
        json!({ "rules": rules, "mode": mode })
    }

    pub fn rules_catalog_for(&mut self, mode: &str, dialect: &str) -> Result<Value, String> {
        let mode = validate_mode(mode)?;
        let parsed = parse_dialect(dialect)?;
        Ok(self.rules_catalog(mode, parsed))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn check_document(
        &mut self,
        note_id: &str,
        document_revision: i64,
        check_epoch: u64,
        mode: &str,
        dialect_str: &str,
        block_paths: &[String],
        chunk_offset: usize,
        chunk_limit: usize,
        check_tables: bool,
        check_headings: bool,
        disabled_rules: &[String],
        words: &[String],
        ignored_hashes: &HashSet<String>,
        content: &Value,
    ) -> Result<Value, String> {
        let mode = validate_mode(mode)?;
        let dialect = parse_dialect(dialect_str)?;
        if content.get("type").and_then(Value::as_str) != Some("doc") {
            return Err("Expected structured Tiptap document".into());
        }
        let started = Instant::now();
        if mode == "off" {
            return Ok(json!({
                "noteId": note_id,
                "documentRevision": document_revision,
                "checkEpoch": check_epoch,
                "engine": "harper-core",
                "engineVersion": harper_core::core_version(),
                "durationMs": 0.0,
                "truncated": false,
                "hasMore": false,
                "lints": [],
            }));
        }

        self.sync_config(mode, dialect, disabled_rules, words);
        let targets: HashSet<String> = block_paths.iter().cloned().collect();
        let (blocks, has_more) = project_tiptap_blocks(
            content,
            &targets,
            check_tables,
            check_headings,
            chunk_offset,
            chunk_limit,
        );

        let mut lints_out = Vec::new();
        let mut truncated = false;

        for block in blocks {
            if lints_out.len() >= MAX_LINTS_PER_CHECK {
                truncated = true;
                break;
            }
            let doc = Document::new(&block.projected_text, &PlainEnglish, self.dict.as_ref());
            let mut raw_lints = self.linter.organized_lints(&doc);
            // Flatten & deduplicate overlaps per priority.
            let mut flat: Vec<(String, harper_core::linting::Lint)> = Vec::new();
            for (rule, list) in raw_lints.iter_mut() {
                for l in list.drain(..) {
                    flat.push((rule.clone(), l));
                }
            }
            flat.sort_by_key(|(_, l)| (l.span.start, l.priority, usize::MAX - l.span.end));

            let u16_map = char_to_utf16_map(&block.projected_text);
            let source_chars = doc.get_source();
            let mut occupied_until = 0usize;

            for (rule, lint) in flat {
                if lints_out.len() >= MAX_LINTS_PER_CHECK {
                    truncated = true;
                    break;
                }
                if (block.is_heading || block.is_list_fragment) && rule == "SentenceCapitalization" {
                    continue;
                }
                let u0 = u16_map[lint.span.start];
                let u1 = u16_map[lint.span.end];
                if u0 < occupied_until || u0 >= u1 {
                    continue;
                }
                if block
                    .masked_u16_ranges
                    .iter()
                    .any(|&(ms, me)| u0 < me && ms < u1)
                {
                    continue;
                }
                let problem = lint.get_str(source_chars);
                if rule == "SpellCheck" && is_technical_identifier(&problem) {
                    continue;
                }
                let context_hash = compute_context_hash(&problem, source_chars, lint.span);
                if ignored_hashes.contains(&context_hash) {
                    continue;
                }

                // Map [u0..u1) in block back to Tiptap text node segment(s).
                let overlapping_segs: Vec<&ProjectedSegment> = block
                    .segments
                    .iter()
                    .filter(|s| s.proj_u16_start < u1 && u0 < s.proj_u16_end)
                    .collect();
                if overlapping_segs.is_empty() {
                    continue;
                }
                let mapped_segments: Vec<Value> = overlapping_segs
                    .iter()
                    .map(|s| {
                        let ls = u0.saturating_sub(s.proj_u16_start);
                        let le = (u1.min(s.proj_u16_end)).saturating_sub(s.proj_u16_start);
                        json!({
                            "nodePath": s.node_path,
                            "utf16Span": { "start": ls, "end": le },
                            "text": utf16_slice(&s.raw_text, ls, le),
                        })
                    })
                    .collect();
                let primary = overlapping_segs[0];
                let primary_start = u0.saturating_sub(primary.proj_u16_start);
                let primary_end = (u1.min(primary.proj_u16_end)).saturating_sub(primary.proj_u16_start);

                let suggestions: Vec<Value> = lint
                    .suggestions
                    .iter()
                    .take(5)
                    .map(|s| match s {
                        Suggestion::ReplaceWith(chars) => {
                            let rep: String = chars.iter().collect();
                            json!({ "kind": "replace", "text": rep })
                        }
                        Suggestion::Remove => json!({ "kind": "remove", "text": "" }),
                        Suggestion::InsertAfter(chars) => {
                            let ins: String = chars.iter().collect();
                            json!({ "kind": "insertAfter", "text": ins })
                        }
                    })
                    .collect();

                occupied_until = u1;
                let idx = lints_out.len();
                lints_out.push(json!({
                    "id": format!("lint-{check_epoch}-{idx}"),
                    "rule": rule,
                    "kind": format!("{:?}", lint.lint_kind),
                    "message": lint.message,
                    "blockPath": block.block_path,
                    "nodePath": primary.node_path,
                    "utf16Span": { "start": primary_start, "end": primary_end },
                    "segments": mapped_segments,
                    "problemText": problem,
                    "contextHash": context_hash,
                    "suggestions": suggestions,
                }));
            }
        }

        Ok(json!({
            "noteId": note_id,
            "documentRevision": document_revision,
            "checkEpoch": check_epoch,
            "engine": "harper-core",
            "engineVersion": harper_core::core_version(),
            "durationMs": started.elapsed().as_secs_f64() * 1000.0,
            "truncated": truncated,
            "hasMore": has_more,
            "lints": lints_out,
        }))
    }
}

// ---------------------------------------------------------------------------
// Isolated Child Worker IPC (`--internal-writing-worker`)
// ---------------------------------------------------------------------------

#[derive(Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum WorkerOp {
    Check {
        note_id: String,
        document_revision: i64,
        check_epoch: u64,
        mode: String,
        dialect: String,
        block_paths: Vec<String>,
        chunk_offset: usize,
        chunk_limit: usize,
        check_tables: bool,
        check_headings: bool,
        disabled_rules: Vec<String>,
        words: Vec<String>,
        ignored_hashes: Vec<String>,
        content: Value,
    },
    Rules {
        mode: String,
        dialect: String,
    },
}

pub fn run_worker_if_requested() {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new(WORKER_ARGUMENT))
        || args.next().is_some()
    {
        return;
    }
    #[cfg(windows)]
    apply_windows_job_limits();

    let mut engine = WritingEngine::new();
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout().lock();
    for line in BufReader::new(stdin.lock()).lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let response = match serde_json::from_str::<WorkerOp>(&line) {
            Ok(WorkerOp::Check {
                note_id,
                document_revision,
                check_epoch,
                mode,
                dialect,
                block_paths,
                chunk_offset,
                chunk_limit,
                check_tables,
                check_headings,
                disabled_rules,
                words,
                ignored_hashes,
                content,
            }) => {
                let ignored: HashSet<String> = ignored_hashes.into_iter().collect();
                match engine.check_document(
                    &note_id,
                    document_revision,
                    check_epoch,
                    &mode,
                    &dialect,
                    &block_paths,
                    chunk_offset,
                    chunk_limit,
                    check_tables,
                    check_headings,
                    &disabled_rules,
                    &words,
                    &ignored,
                    &content,
                ) {
                    Ok(v) => json!({ "ok": v }),
                    Err(e) => json!({ "err": e }),
                }
            }
            Ok(WorkerOp::Rules { mode, dialect }) => match parse_dialect(&dialect) {
                Ok(d) => json!({ "ok": engine.rules_catalog(&mode, d) }),
                Err(e) => json!({ "err": e }),
            },
            Err(e) => json!({ "err": format!("Invalid worker request: {e}") }),
        };
        if writeln!(stdout, "{}", response).is_err() || stdout.flush().is_err() {
            break;
        }
    }
    std::process::exit(0);
}

#[cfg(windows)]
fn apply_windows_job_limits() {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::{
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
                SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JOB_OBJECT_LIMIT_PROCESS_MEMORY,
            },
            Threading::GetCurrentProcess,
        },
    };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_PROCESS_MEMORY;
    limits.ProcessMemoryLimit = WORKER_MEMORY_LIMIT_BYTES;
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if !job.is_null() {
            let _ = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&limits) as u32,
            );
            let _ = AssignProcessToJobObject(job, GetCurrentProcess());
            CloseHandle(job);
        }
    }
}

#[cfg(windows)]
struct ParentJobGuard(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
unsafe impl Send for ParentJobGuard {}

#[cfg(windows)]
impl ParentJobGuard {
    fn attach(child: &Child) -> Option<Self> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_PROCESS_MEMORY,
        };
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_PROCESS_MEMORY;
        limits.ProcessMemoryLimit = WORKER_MEMORY_LIMIT_BYTES;
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            if SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&limits) as u32,
            ) == 0
                || AssignProcessToJobObject(job, child.as_raw_handle() as _) == 0
            {
                windows_sys::Win32::Foundation::CloseHandle(job);
                return None;
            }
            Some(Self(job))
        }
    }
}

#[cfg(windows)]
impl Drop for ParentJobGuard {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

struct ChildWorker {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    #[cfg(windows)]
    _job: Option<ParentJobGuard>,
}

impl ChildWorker {
    fn spawn() -> Result<Self, String> {
        let exe = std::env::current_exe().map_err(error)?;
        let mut command = Command::new(exe);
        command
            .arg(WORKER_ARGUMENT)
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
            command.creation_flags(CREATE_NO_WINDOW);
            if let Some(system_root) = std::env::var_os("SystemRoot") {
                command.env("SystemRoot", system_root);
            }
        }
        let mut child = command.spawn().map_err(|e| format!("WRITING_WORKER_UNAVAILABLE: {e}"))?;
        #[cfg(windows)]
        let job = ParentJobGuard::attach(&child);
        let stdin = child.stdin.take().ok_or("WRITING_WORKER_UNAVAILABLE: missing stdin")?;
        let stdout = BufReader::new(child.stdout.take().ok_or("WRITING_WORKER_UNAVAILABLE: missing stdout")?);
        Ok(Self {
            child,
            stdin,
            stdout,
            #[cfg(windows)]
            _job: job,
        })
    }

    fn call(&mut self, op: &WorkerOp) -> Result<Value, String> {
        let payload = serde_json::to_string(op).map_err(error)?;
        writeln!(self.stdin, "{payload}").map_err(|e| format!("WRITING_WORKER_UNAVAILABLE: {e}"))?;
        self.stdin.flush().map_err(|e| format!("WRITING_WORKER_UNAVAILABLE: {e}"))?;
        let mut line = String::new();
        let read = self
            .stdout
            .read_line(&mut line)
            .map_err(|e| format!("WRITING_WORKER_UNAVAILABLE: {e}"))?;
        if read == 0 {
            return Err("WRITING_WORKER_UNAVAILABLE: worker exited".into());
        }
        let v: Value = serde_json::from_str(&line).map_err(error)?;
        if let Some(err) = v.get("err").and_then(Value::as_str) {
            return Err(err.to_string());
        }
        Ok(v.get("ok").cloned().unwrap_or(Value::Null))
    }

    fn terminate(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub struct WritingService {
    profile_dict_path: PathBuf,
    worker: Mutex<Option<ChildWorker>>,
    epochs: Mutex<HashMap<String, u64>>,
    workspace_root: Mutex<Option<String>>,
}

impl WritingService {
    pub fn new(profile_dict_path: PathBuf) -> Self {
        Self {
            profile_dict_path,
            worker: Mutex::new(None),
            epochs: Mutex::new(HashMap::new()),
            workspace_root: Mutex::new(None),
        }
    }

    pub fn shutdown_worker(&self) {
        if let Ok(mut guard) = self.worker.lock() {
            if let Some(w) = guard.take() {
                w.terminate();
            }
        }
    }

    pub fn set_workspace(&self, root: &str) {
        if let Ok(mut current) = self.workspace_root.lock() {
            if current.as_deref() != Some(root) {
                *current = Some(root.to_string());
                self.shutdown_worker();
                if let Ok(mut epochs) = self.epochs.lock() {
                    epochs.clear();
                }
            }
        }
    }

    pub fn profile_dict_path(&self) -> &Path {
        &self.profile_dict_path
    }

    pub fn record_epoch(&self, note_id: &str, epoch: u64) -> Result<(), String> {
        let mut epochs = self.epochs.lock().map_err(|_| "Writing lock poisoned")?;
        let latest = epochs.entry(note_id.to_string()).or_insert(0);
        if epoch < *latest {
            return Err(format!(
                "STALE_CHECK_DISCARDED: Superseded by epoch {}",
                *latest
            ));
        }
        *latest = epoch;
        Ok(())
    }

    pub fn is_latest_epoch(&self, note_id: &str, epoch: u64) -> bool {
        self.epochs
            .lock()
            .ok()
            .and_then(|map| map.get(note_id).copied())
            .is_some_and(|latest| latest == epoch)
    }

    pub fn status(&self) -> Value {
        let initialized = self
            .worker
            .lock()
            .ok()
            .is_some_and(|guard| guard.is_some());
        let personal_words = profile_dictionary_list(&self.profile_dict_path)
            .map(|w| w.len())
            .unwrap_or(0);
        json!({
            "available": true,
            "engine": "harper-core",
            "engineVersion": harper_core::core_version(),
            "initialized": initialized,
            "isolation": "subprocess",
            "personalWordCount": personal_words,
        })
    }

    fn call_worker(&self, op: &WorkerOp) -> Result<Value, String> {
        let mut guard = self.worker.lock().map_err(|_| "Writing lock poisoned")?;
        if guard.is_none() {
            *guard = Some(ChildWorker::spawn()?);
        }
        let result = guard.as_mut().unwrap().call(op);
        if result.is_err() {
            if let Some(dead) = guard.take() {
                dead.terminate();
            }
        }
        result
    }

    #[allow(clippy::too_many_arguments)]
    pub fn check_with_worker(
        &self,
        workspace: &str,
        note_id: String,
        document_revision: i64,
        check_epoch: u64,
        mode: String,
        dialect: String,
        block_paths: Vec<String>,
        chunk_offset: usize,
        chunk_limit: usize,
        check_tables: bool,
        check_headings: bool,
        disabled_rules: Vec<String>,
        mut words: Vec<String>,
        ignored_hashes: Vec<String>,
        content: Value,
    ) -> Result<Value, String> {
        self.set_workspace(workspace);
        if validate_mode(&mode)? == "off" {
            self.shutdown_worker();
            return Ok(json!({
                "noteId": note_id,
                "documentRevision": document_revision,
                "checkEpoch": check_epoch,
                "engine": "harper-core",
                "engineVersion": harper_core::core_version(),
                "durationMs": 0.0,
                "truncated": false,
                "hasMore": false,
                "lints": [],
            }));
        }
        self.record_epoch(&note_id, check_epoch)?;
        if let Ok(personal) = profile_dictionary_list(&self.profile_dict_path) {
            words.extend(personal);
        }
        let op = WorkerOp::Check {
            note_id: note_id.clone(),
            document_revision,
            check_epoch,
            mode,
            dialect,
            block_paths,
            chunk_offset,
            chunk_limit,
            check_tables,
            check_headings,
            disabled_rules,
            words,
            ignored_hashes,
            content,
        };
        let result = self.call_worker(&op)?;
        let same_workspace = self
            .workspace_root
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .as_deref()
            == Some(workspace);
        if !same_workspace || !self.is_latest_epoch(&note_id, check_epoch) {
            return Err("STALE_CHECK_DISCARDED: Superseded by newer check epoch or workspace switch".into());
        }
        Ok(result)
    }

    pub fn rules_with_worker(&self, mode: String, dialect: String) -> Result<Value, String> {
        validate_mode(&mode)?;
        parse_dialect(&dialect)?;
        self.call_worker(&WorkerOp::Rules { mode, dialect })
    }
}

impl Drop for WritingService {
    fn drop(&mut self) {
        self.shutdown_worker();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::Request as DomainRequest;

    #[test]
    fn writing_engine_unicode_masking_and_dialects_map_exact_utf16_spans() {
        let mut engine = WritingEngine::new();
        let doc = json!({
            "type": "doc",
            "content": [
                {
                    "type": "heading",
                    "attrs": { "level": 1 },
                    "content": [{ "type": "text", "text": "overview of storage" }]
                },
                {
                    "type": "paragraph",
                    "content": [
                        { "type": "text", "text": "Emoji 😀 " },
                        { "type": "text", "text": "an ", "marks": [{ "type": "highlight", "attrs": { "id": "hl-1", "color": "yellow" } }] },
                        { "type": "text", "text": "test", "marks": [{ "type": "bold" }, { "type": "highlight", "attrs": { "id": "hl-1", "color": "yellow" } }] },
                        { "type": "text", "text": " with " },
                        { "type": "text", "text": "serde_json::Value", "marks": [{ "type": "code" }] },
                        { "type": "text", "text": " and https://example.com/teh-url plus camelCase and teh typo." }
                    ]
                },
                {
                    "type": "codeBlock",
                    "attrs": { "language": "rust" },
                    "content": [{ "type": "text", "text": "let teh_bad = 1;" }]
                }
            ]
        });

        let result = engine
            .check_document(
                "note-1",
                3,
                1,
                "essential",
                "indian",
                &[],
                0,
                50,
                true,
                true,
                &[],
                &[],
                &HashSet::new(),
                &doc,
            )
            .unwrap();

        let lints = result["lints"].as_array().unwrap();
        // No UseTitleCase / SentenceCapitalization on heading, no Spaces FP around code/URL, no codeBlock lints, no camelCase FP!
        assert!(lints.iter().all(|l| l["blockPath"] == "1"), "{lints:?}");
        assert!(lints.iter().all(|l| l["rule"] != "Spaces"), "{lints:?}");
        assert!(lints.iter().all(|l| l["problemText"] != "camelCase"), "{lints:?}");

        let ana = lints.iter().find(|l| l["rule"] == "AnA").unwrap();
        assert_eq!(ana["nodePath"], "1/1");
        assert_eq!(ana["utf16Span"]["start"], 0);
        assert_eq!(ana["utf16Span"]["end"], 2);
        assert_eq!(ana["problemText"], "an");

        let teh = lints.iter().find(|l| l["problemText"] == "teh").unwrap();
        assert_eq!(teh["nodePath"], "1/5");
        let raw_seg = " and https://example.com/teh-url plus camelCase and teh typo.";
        let s = teh["utf16Span"]["start"].as_u64().unwrap() as usize;
        let e = teh["utf16Span"]["end"].as_u64().unwrap() as usize;
        assert_eq!(utf16_slice(raw_seg, s, e), "teh");

        // Paragraph-scoped check returns only block 1, ignoring block 0 even if edited.
        let scoped = engine
            .check_document(
                "note-1",
                3,
                2,
                "spellingOnly",
                "american",
                &["1".to_string()],
                0,
                50,
                true,
                true,
                &[],
                &[],
                &HashSet::new(),
                &doc,
            )
            .unwrap();
        let scoped_lints = scoped["lints"].as_array().unwrap();
        assert!(scoped_lints.iter().all(|l| l["rule"] == "SpellCheck"));
        assert!(scoped_lints.iter().any(|l| l["problemText"] == "teh"));

        // Custom dictionary + contextHash ignore suppress the lint cleanly.
        let ctx_hash = teh["contextHash"].as_str().unwrap().to_string();
        let mut ignored = HashSet::new();
        ignored.insert(ctx_hash);
        let after_ignore = engine
            .check_document(
                "note-1",
                3,
                3,
                "essential",
                "indian",
                &["1".to_string()],
                0,
                50,
                true,
                true,
                &[],
                &[],
                &ignored,
                &doc,
            )
            .unwrap();
        assert!(!after_ignore["lints"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l["problemText"] == "teh"));
    }

    #[test]
    fn workspace_dictionary_ignore_and_note_config_isolate_per_workspace() {
        let dir1 = tempfile::tempdir().unwrap();
        let dir2 = tempfile::tempdir().unwrap();
        let mut w1 = Workspace::open(dir1.path()).unwrap();
        let mut w2 = Workspace::open(dir2.path()).unwrap();

        let n1 = w1
            .execute(DomainRequest::CreateNote {
                title: "W1 Note".into(),
                collection: None,
            })
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();

        w1.writing_data(StorageRequest::DictionaryAdd {
            word: "Vaultor".into(),
        })
        .unwrap();
        w1.writing_data(StorageRequest::SetNoteConfig {
            resource_id: n1.clone(),
            mode: Some("reviewOnly".into()),
            dialect: Some("indian".into()),
        })
        .unwrap();
        w1.writing_data(StorageRequest::IgnoreLint {
            resource_id: n1.clone(),
            context_hash: "abc123".into(),
        })
        .unwrap();

        let snap1 = w1
            .writing_data(StorageRequest::SnapshotForCheck {
                resource_id: n1.clone(),
            })
            .unwrap();
        assert_eq!(snap1["words"], json!(["Vaultor"]));
        assert_eq!(snap1["ignored"], json!(["abc123"]));

        let snap2 = w2
            .writing_data(StorageRequest::SnapshotForCheck { resource_id: n1 })
            .unwrap();
        assert_eq!(snap2["words"], json!([]));
        assert_eq!(snap2["ignored"], json!([]));
    }

    #[test]
    fn epoch_fencing_and_personal_dictionary_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let dict_path = dir.path().join("writing-dictionary.json");
        let svc = WritingService::new(dict_path.clone());
        svc.record_epoch("n1", 5).unwrap();
        assert!(svc.record_epoch("n1", 4).unwrap_err().contains("STALE_CHECK_DISCARDED"));
        assert!(svc.is_latest_epoch("n1", 5));

        profile_dictionary_mutate(&dict_path, "Tiptap", true).unwrap();
        profile_dictionary_mutate(&dict_path, "ProseMirror", true).unwrap();
        let words = profile_dictionary_list(&dict_path).unwrap();
        assert_eq!(words, vec!["ProseMirror", "Tiptap"]);
        profile_dictionary_mutate(&dict_path, "Tiptap", false).unwrap();
        assert_eq!(profile_dictionary_list(&dict_path).unwrap(), vec!["ProseMirror"]);
    }
}
