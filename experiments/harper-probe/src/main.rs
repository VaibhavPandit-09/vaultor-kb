use harper_core::{
    linting::{LintGroup, LintKind},
    parsers::{Markdown, MarkdownOptions, PlainEnglish},
    spell::{Dictionary, FstDictionary, MergedDictionary, MutableDictionary},
    Dialect, DictWordMetadata, Document, Span,
};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::BTreeMap,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Arc,
    },
    thread,
    time::{Duration, Instant},
};

#[cfg(windows)]
fn process_metrics() -> (u64, u64, u64, f64, f64) {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::ProcessStatus::{
        GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};

    unsafe {
        let proc = GetCurrentProcess();
        let mut mem: PROCESS_MEMORY_COUNTERS_EX = std::mem::zeroed();
        mem.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
        let ok_mem = GetProcessMemoryInfo(
            proc,
            (&mut mem as *mut PROCESS_MEMORY_COUNTERS_EX).cast(),
            mem.cb,
        );
        let (ws, peak_ws, private) = if ok_mem != 0 {
            (
                mem.WorkingSetSize as u64,
                mem.PeakWorkingSetSize as u64,
                mem.PrivateUsage as u64,
            )
        } else {
            (0, 0, 0)
        };

        let mut creation: FILETIME = std::mem::zeroed();
        let mut exit: FILETIME = std::mem::zeroed();
        let mut kernel: FILETIME = std::mem::zeroed();
        let mut user: FILETIME = std::mem::zeroed();
        let ok_time = GetProcessTimes(proc, &mut creation, &mut exit, &mut kernel, &mut user);
        let ft_ms = |ft: FILETIME| -> f64 {
            let ticks = ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64);
            ticks as f64 / 10_000.0
        };
        let (user_ms, kernel_ms) = if ok_time != 0 {
            (ft_ms(user), ft_ms(kernel))
        } else {
            (0.0, 0.0)
        };
        (ws, peak_ws, private, user_ms, kernel_ms)
    }
}

#[cfg(not(windows))]
fn process_metrics() -> (u64, u64, u64, f64, f64) {
    (0, 0, 0, 0.0, 0.0)
}

#[derive(Serialize)]
struct LatencyStats {
    samples: usize,
    min_ms: f64,
    p50_ms: f64,
    p95_ms: f64,
    max_ms: f64,
    mean_ms: f64,
}

fn summarize(mut values: Vec<f64>) -> LatencyStats {
    values.sort_by(|a, b| a.total_cmp(b));
    let n = values.len();
    let pct = |p: f64| -> f64 {
        if n == 0 {
            return 0.0;
        }
        let idx = ((n - 1) as f64 * p).round() as usize;
        values[idx.min(n - 1)]
    };
    let sum: f64 = values.iter().sum();
    LatencyStats {
        samples: n,
        min_ms: values.first().copied().unwrap_or(0.0),
        p50_ms: pct(0.50),
        p95_ms: pct(0.95),
        max_ms: values.last().copied().unwrap_or(0.0),
        mean_ms: if n > 0 { sum / n as f64 } else { 0.0 },
    }
}

struct OffsetIndex {
    char_to_byte: Vec<usize>,
    char_to_utf16: Vec<usize>,
}

impl OffsetIndex {
    fn new(text: &str) -> Self {
        let mut char_to_byte = Vec::with_capacity(text.chars().count() + 1);
        let mut char_to_utf16 = Vec::with_capacity(text.chars().count() + 1);
        let mut byte_pos = 0usize;
        let mut utf16_pos = 0usize;
        char_to_byte.push(0);
        char_to_utf16.push(0);
        for ch in text.chars() {
            byte_pos += ch.len_utf8();
            utf16_pos += ch.len_utf16();
            char_to_byte.push(byte_pos);
            char_to_utf16.push(utf16_pos);
        }
        Self {
            char_to_byte,
            char_to_utf16,
        }
    }

    fn span_to_byte(&self, span: Span<char>) -> (usize, usize) {
        (self.char_to_byte[span.start], self.char_to_byte[span.end])
    }

    fn span_to_utf16(&self, span: Span<char>) -> (usize, usize) {
        (
            self.char_to_utf16[span.start],
            self.char_to_utf16[span.end],
        )
    }
}

fn short_prose_fixture() -> String {
    "Vaultor Next stores structured notes locally in SQLite so your knowledge base stays private and fast.\n\n\
    However, writing long technical drafts often introduces small errors. For example, this sentence has an test \
    and a seperate typo that should be caught quickly. Sometimes people write alot of words when they could of \
    written something clearer. Teh editor should surface suggestions without slowing down typing or modifying text silently.\n\n\
    When everything works smoothly, authors can accept or ignore suggestions one by one with full undo support.\n"
        .to_string()
}

fn medium_tech_fixture() -> String {
    let base = "# Vaultor Next Architecture & Writing Assistant Notes\n\n\
    Vaultor Next runs a local Rust SQLite owner inside Tauri on Windows 11 with WebView2 and React 19 + Tiptap 3. \
    Workspace state lives in `workspace.sqlite3` with WAL mode enabled and `synchronous=FULL`.\n\n\
    ## Data Flow and Revision Fencing\n\n\
    When an author edits a managed note, `EditingSession` debounces draft protection and sends `Request::Draft` \
    followed by `Request::CommitDraft` over Tauri IPC. If a stale revision arrives, SQLite returns an error and retains \
    the protected draft. You can inspect the repository at https://github.com/VaibhavPandit-09/vaultor-kb or test \
    local pairing over https://127.0.0.1:8443/api/next/browser/v1?cursor=abc_123.\n\n\
    ```rust\n\
    pub fn check_revision(expected_rev: i64, actual_rev: i64) -> Result<(), &'static str> {\n\
        if expected_rev != actual_rev {\n\
            return Err(\"NOTE_REVISION_CONFLICT\");\n\
        }\n\
        Ok(())\n\
    }\n\
    ```\n\n\
    ## Known Engineering Issues\n\n\
    During reviews, we occasionally recieve bug reports about an unique edge case in FTS5 indexing or camelCase \
    serialization. Make sure the `camelCase` and `snake_case` field names match across `domain.rs` and `client.ts`. \
    There are alot of subtle details around UTF-16 offsets, because ProseMirror positions count UTF-16 code units while \
    Rust `harper-core` uses `Span<char>` Unicode scalar indices. A seperate issue happens when we dont cancel \
    superseded lint runs, which can cause stale highlights to flash after a fast edit.\n\n\
    ### Checklist for Native vs WASM Evaluation\n\n\
    - Measure cold dictionary load and warm `LintGroup` cache latency on 24 KB and 256 KB notes.\n\
    - Verify that fenced code blocks, inline `code` marks, UUIDs like `550e8400-e29b-41d4-a716-446655440000`, \
      and URLs are not mangled by spellcheck.\n\
    - Confirm that teh first occurence of a custom project term can be added to `MutableDictionary`.\n\n";

    let mut out = String::with_capacity(26_000);
    for idx in 1..=14 {
        out.push_str(&format!("## Section {idx}\n\n"));
        out.push_str(base);
    }
    out
}

fn large_tech_fixture(medium: &str) -> String {
    let mut out = String::with_capacity(270_000);
    let mut idx = 1;
    while out.len() < 256 * 1024 {
        out.push_str(&format!("# Chapter {idx}\n\n"));
        out.push_str(medium);
        idx += 1;
    }
    out
}

fn unicode_edge_fixture() -> String {
    // Mix ASCII, accented BMP, CJK, 4-byte emoji, ZWJ emoji, and errors after each.
    "Prefix café naïve 日本語 😀 🚀 👩‍💻 🇺🇸 end. This has an test after emoji 😀 and teh typo after 👩‍💻 flag 🇺🇸.\n"
        .to_string()
}

fn synthetic_tiptap_doc() -> Value {
    serde_json::json!({
        "type": "doc",
        "content": [
            {
                "type": "heading",
                "attrs": { "level": 1 },
                "content": [{ "type": "text", "text": "Project Overview" }]
            },
            {
                "type": "paragraph",
                "content": [
                    { "type": "text", "text": "Testing 😀 " },
                    { "type": "text", "text": "an test", "marks": [{ "type": "highlight", "attrs": { "color": "#fff2a8", "id": "hl-1" } }] },
                    { "type": "text", "text": " inside " },
                    { "type": "text", "text": "serde_json::Value", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": " and " },
                    { "type": "text", "text": "https://example.com/v1/teh-path", "marks": [{ "type": "link", "attrs": { "href": "https://example.com/v1/teh-path" } }] },
                    { "type": "text", "text": " with " },
                    { "type": "resourceLink", "attrs": { "resourceId": "550e8400-e29b-41d4-a716-446655440000", "label": "teh linked note", "type": "note" } },
                    { "type": "text", "text": " and teh final word." }
                ]
            },
            {
                "type": "codeBlock",
                "attrs": { "language": "rust" },
                "content": [{ "type": "text", "text": "let teh_bad_ident = 1; // recieve inside codeBlock" }]
            }
        ]
    })
}

#[derive(Serialize)]
struct TiptapCheckSegment {
    node_path: String,
    plain_char_start: usize,
    plain_char_end: usize,
    plain_utf16_start: usize,
    plain_utf16_end: usize,
    text: String,
}

/// Extract checkable prose from Tiptap JSON while skipping `codeBlock`, inline `code` marks,
/// `link` marks (URLs), `resourceLink` nodes, and `image` nodes.
fn extract_tiptap_checkable_text(doc: &Value) -> (String, Vec<TiptapCheckSegment>) {
    let mut out = String::new();
    let mut segments = Vec::new();
    let mut char_cursor = 0usize;
    let mut utf16_cursor = 0usize;

    fn walk(
        node: &Value,
        path: &str,
        out: &mut String,
        segments: &mut Vec<TiptapCheckSegment>,
        char_cursor: &mut usize,
        utf16_cursor: &mut usize,
    ) {
        let kind = node.get("type").and_then(Value::as_str).unwrap_or("");
        if matches!(kind, "codeBlock" | "resourceLink" | "image") {
            return;
        }
        if kind == "text" {
            let marks = node
                .get("marks")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let skip = marks.iter().any(|m| {
                matches!(
                    m.get("type").and_then(Value::as_str),
                    Some("code") | Some("link")
                )
            });
            let text = node.get("text").and_then(Value::as_str).unwrap_or("");
            if !skip && !text.is_empty() {
                let c_len = text.chars().count();
                let u16_len: usize = text.chars().map(|c| c.len_utf16()).sum();
                segments.push(TiptapCheckSegment {
                    node_path: path.to_string(),
                    plain_char_start: *char_cursor,
                    plain_char_end: *char_cursor + c_len,
                    plain_utf16_start: *utf16_cursor,
                    plain_utf16_end: *utf16_cursor + u16_len,
                    text: text.to_string(),
                });
                out.push_str(text);
                *char_cursor += c_len;
                *utf16_cursor += u16_len;
            }
            return;
        }
        if let Some(children) = node.get("content").and_then(Value::as_array) {
            for (idx, child) in children.iter().enumerate() {
                let child_path = if path.is_empty() {
                    idx.to_string()
                } else {
                    format!("{path}/{idx}")
                };
                walk(child, &child_path, out, segments, char_cursor, utf16_cursor);
            }
            if matches!(kind, "paragraph" | "heading" | "blockquote" | "listItem")
                && !out.ends_with('\n')
                && !out.is_empty()
            {
                out.push('\n');
                *char_cursor += 1;
                *utf16_cursor += 1;
            }
        }
    }

    walk(
        doc,
        "",
        &mut out,
        &mut segments,
        &mut char_cursor,
        &mut utf16_cursor,
    );
    (out, segments)
}

fn lint_kind_label(kind: LintKind) -> String {
    format!("{kind:?}")
}

fn run_warm_bench<D: Dictionary>(
    text: &str,
    parser: &impl harper_core::parsers::Parser,
    dict: &D,
    linter: &mut LintGroup,
    runs: usize,
) -> (LatencyStats, LatencyStats, LatencyStats, usize) {
    let mut parse_ms = Vec::with_capacity(runs);
    let mut lint_ms = Vec::with_capacity(runs);
    let mut total_ms = Vec::with_capacity(runs);
    let mut last_count = 0usize;

    for _ in 0..runs {
        let t0 = Instant::now();
        let doc = Document::new(text, parser, dict);
        let t1 = Instant::now();
        let grouped = linter.organized_lints(&doc);
        let t2 = Instant::now();
        last_count = grouped.values().map(Vec::len).sum();
        parse_ms.push((t1 - t0).as_secs_f64() * 1000.0);
        lint_ms.push((t2 - t1).as_secs_f64() * 1000.0);
        total_ms.push((t2 - t0).as_secs_f64() * 1000.0);
    }
    (
        summarize(parse_ms),
        summarize(lint_ms),
        summarize(total_ms),
        last_count,
    )
}

fn run_typing_bench<D: Dictionary>(
    base: &str,
    parser: &impl harper_core::parsers::Parser,
    dict: &D,
    linter: &mut LintGroup,
    edits: usize,
) -> LatencyStats {
    let mid = base.len() / 2;
    // Align to char boundary near midpoint.
    let split = base
        .char_indices()
        .find(|(idx, _)| *idx >= mid)
        .map(|(idx, _)| idx)
        .unwrap_or(mid);
    let prefix = &base[..split];
    let suffix = &base[split..];
    let mut samples = Vec::with_capacity(edits);
    let words = ["typing", "typign", "quickly", "qucikly", "accurately"];
    // Prime cache once on initial text.
    let initial = format!("{prefix} initial {suffix}");
    let doc0 = Document::new(&initial, parser, dict);
    let _ = linter.organized_lints(&doc0);

    for i in 0..edits {
        let word = words[i % words.len()];
        let edited = format!("{prefix} {word} #{i} {suffix}");
        let t0 = Instant::now();
        let doc = Document::new(&edited, parser, dict);
        let _ = linter.organized_lints(&doc);
        samples.push(t0.elapsed().as_secs_f64() * 1000.0);
    }
    summarize(samples)
}

fn run_memory_audit() {
    let m0 = process_metrics();
    let curated = FstDictionary::curated();
    let m_dict = process_metrics();

    let mut spell_only = LintGroup::new_curated_empty_config(curated.clone(), Dialect::American);
    spell_only.config.set_rule_enabled("SpellCheck", true);
    let m_spell_group = process_metrics();

    let doc_tiny = Document::new("Testing an test.", &PlainEnglish, curated.as_ref());
    let _ = spell_only.organized_lints(&doc_tiny);
    let m_after_first_doc_brill = process_metrics();

    let mut full_group = LintGroup::new_curated(curated.clone(), Dialect::American);
    let m_full_group = process_metrics();

    let medium = medium_tech_fixture();
    let large = large_tech_fixture(&medium);
    let md_parser = Markdown::new(MarkdownOptions::default());

    let doc_med = Document::new(&medium, &md_parser, curated.as_ref());
    let _ = full_group.organized_lints(&doc_med);
    let m_after_med = process_metrics();

    let doc_large = Document::new(&large, &md_parser, curated.as_ref());
    let _ = full_group.organized_lints(&doc_large);
    let m_after_large = process_metrics();

    drop(doc_tiny);
    drop(doc_med);
    drop(doc_large);
    drop(spell_only);
    drop(full_group);
    let m_after_drop = process_metrics();

    // Paragraph-scoped latency: check 1 paragraph (~512B) + 1 neighbor (~1KB) inside 283KB note
    let mut para_group = LintGroup::new_curated(curated.clone(), Dialect::American);
    let para_text = short_prose_fixture();
    let mut para_ms = Vec::with_capacity(30);
    for i in 0..30 {
        let edited = format!("{para_text}\nEdited paragraph iteration {i} with teh typo.");
        let t0 = Instant::now();
        let d = Document::new(&edited, &PlainEnglish, curated.as_ref());
        let _ = para_group.organized_lints(&d);
        para_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
    }
    let para_stats = summarize(para_ms);

    let fmt = |m: (u64, u64, u64, f64, f64)| serde_json::json!({
        "workingSetBytes": m.0,
        "peakWorkingSetBytes": m.1,
        "privateBytes": m.2,
        "deltaPrivateFromStartMiB": (m.2 as f64 - m0.2 as f64) / (1024.0 * 1024.0),
    });

    println!("{}", serde_json::to_string_pretty(&serde_json::json!({
        "mode": "memory-audit (no-thesaurus)",
        "steps": {
            "0_baseline": fmt(m0),
            "1_afterFstDictionaryCurated": fmt(m_dict),
            "2_afterSpellOnlyLintGroup": fmt(m_spell_group),
            "3_afterFirstDocumentAndBrillTagger": fmt(m_after_first_doc_brill),
            "4_afterFullCuratedLintGroup": fmt(m_full_group),
            "5_afterMedium25KB": fmt(m_after_med),
            "6_afterLarge283KB": fmt(m_after_large),
            "7_afterDropLinterAndDocs_LazyLockRetained": fmt(m_after_drop),
        },
        "paragraphScopedTypingMs_30edits": para_stats,
    })).unwrap());
}

fn main() {
    if std::env::args().any(|a| a == "--memory-audit") {
        run_memory_audit();
        return;
    }
    let (_, _, priv0, u0, k0) = process_metrics();

    // 1. Cold initialization
    let t_cold_start = Instant::now();
    let curated = FstDictionary::curated();
    let t_dict = t_cold_start.elapsed().as_secs_f64() * 1000.0;

    let t_linter_start = Instant::now();
    let mut linter = LintGroup::new_curated(curated.clone(), Dialect::American);
    let t_linter = t_linter_start.elapsed().as_secs_f64() * 1000.0;

    let short = short_prose_fixture();
    let medium = medium_tech_fixture();
    let large = large_tech_fixture(&medium);
    let md_parser = Markdown::new(MarkdownOptions::default());

    let t_first_doc_start = Instant::now();
    let first_doc = Document::new(&short, &md_parser, curated.as_ref());
    let first_lints = linter.organized_lints(&first_doc);
    let t_first_doc = t_first_doc_start.elapsed().as_secs_f64() * 1000.0;
    let total_cold_ms = t_cold_start.elapsed().as_secs_f64() * 1000.0;

    let (ws_after_init, peak_after_init, priv_after_init, u1, k1) = process_metrics();

    // 2. Warm benchmarks across sizes (Markdown parser)
    let (short_parse, short_lint, short_total, short_count) =
        run_warm_bench(&short, &md_parser, curated.as_ref(), &mut linter, 15);
    let (med_parse, med_lint, med_total, med_count) =
        run_warm_bench(&medium, &md_parser, curated.as_ref(), &mut linter, 10);
    let (large_parse, large_lint, large_total, large_count) =
        run_warm_bench(&large, &md_parser, curated.as_ref(), &mut linter, 5);

    // 3. Incremental typing simulation (reusing LintGroup cache)
    let med_typing = run_typing_bench(&medium, &md_parser, curated.as_ref(), &mut linter, 30);
    let large_typing = run_typing_bench(&large, &md_parser, curated.as_ref(), &mut linter, 15);

    let (ws_after_bench, peak_after_bench, priv_after_bench, u2, k2) = process_metrics();

    // 4. Unicode offset verification
    let unicode_text = unicode_edge_fixture();
    let unicode_idx = OffsetIndex::new(&unicode_text);
    let unicode_utf16: Vec<u16> = unicode_text.encode_utf16().collect();
    let unicode_doc = Document::new(&unicode_text, &PlainEnglish, curated.as_ref());
    let unicode_lints = linter.organized_lints(&unicode_doc);
    let mut unicode_checks = Vec::new();
    let mut unicode_roundtrip_ok = true;
    for (rule, lints) in &unicode_lints {
        for lint in lints {
            let (b0, b1) = unicode_idx.span_to_byte(lint.span);
            let (u16_0, u16_1) = unicode_idx.span_to_utf16(lint.span);
            let from_bytes = &unicode_text[b0..b1];
            let from_utf16 = String::from_utf16_lossy(&unicode_utf16[u16_0..u16_1]);
            let from_chars = lint.get_str(unicode_doc.get_source());
            if from_bytes != from_utf16 || from_bytes != from_chars {
                unicode_roundtrip_ok = false;
            }
            unicode_checks.push(serde_json::json!({
                "rule": rule,
                "charSpan": [lint.span.start, lint.span.end],
                "utf8ByteSpan": [b0, b1],
                "utf16Span": [u16_0, u16_1],
                "text": from_chars,
            }));
        }
    }

    // 5. Quality audit on medium_tech.md (curated vs merged domain dictionary)
    let med_doc = Document::new(&medium, &md_parser, curated.as_ref());
    let med_grouped = linter.organized_lints(&med_doc);
    let mut by_rule: BTreeMap<String, usize> = BTreeMap::new();
    let mut by_kind: BTreeMap<String, usize> = BTreeMap::new();
    let mut sample_spelling_words: BTreeMap<String, usize> = BTreeMap::new();
    for (rule, lints) in &med_grouped {
        if !lints.is_empty() {
            by_rule.insert(rule.clone(), lints.len());
        }
        for lint in lints {
            *by_kind.entry(lint_kind_label(lint.lint_kind)).or_default() += 1;
            if matches!(lint.lint_kind, LintKind::Spelling) {
                let w = lint.get_str(med_doc.get_source());
                *sample_spelling_words.entry(w).or_default() += 1;
            }
        }
    }

    // Custom dictionary test (MergedDictionary = curated + MutableDictionary)
    let mut custom = MutableDictionary::new();
    for term in [
        "Vaultor",
        "Tiptap",
        "ProseMirror",
        "WebView2",
        "SQLite",
        "FTS5",
        "Tauri",
        "camelCase",
        "snake_case",
        "EditingSession",
        "CommitDraft",
        "Spellcheck",
    ] {
        custom.append_word_str(term, DictWordMetadata::default());
    }
    let mut merged = MergedDictionary::new();
    merged.add_dictionary(curated.clone());
    merged.add_dictionary(Arc::new(custom));
    let merged = Arc::new(merged);
    let mut merged_linter = LintGroup::new_curated(merged.clone(), Dialect::American);
    let med_doc_custom = Document::new(&medium, &md_parser, merged.as_ref());
    let med_grouped_custom = merged_linter.organized_lints(&med_doc_custom);
    let mut custom_spelling_words: BTreeMap<String, usize> = BTreeMap::new();
    for lints in med_grouped_custom.values() {
        for lint in lints {
            if matches!(lint.lint_kind, LintKind::Spelling) {
                let w = lint.get_str(med_doc_custom.get_source());
                *custom_spelling_words.entry(w).or_default() += 1;
            }
        }
    }

    // 6. Tiptap JSON masking & back-mapping test
    let tiptap = synthetic_tiptap_doc();
    let (tiptap_plain, tiptap_segments) = extract_tiptap_checkable_text(&tiptap);
    let tiptap_idx = OffsetIndex::new(&tiptap_plain);
    let tiptap_doc = Document::new(&tiptap_plain, &PlainEnglish, merged.as_ref());
    let tiptap_lints = merged_linter.organized_lints(&tiptap_doc);
    let mut tiptap_mapped: Vec<Value> = Vec::new();
    for (rule, lints) in &tiptap_lints {
        for lint in lints {
            let (u0, u1) = tiptap_idx.span_to_utf16(lint.span);
            let seg = tiptap_segments
                .iter()
                .find(|s| u0 >= s.plain_utf16_start && u1 <= s.plain_utf16_end);
            tiptap_mapped.push(serde_json::json!({
                "rule": rule,
                "kind": lint_kind_label(lint.lint_kind),
                "plainUtf16Span": [u0, u1],
                "text": lint.get_str(tiptap_doc.get_source()),
                "segmentPath": seg.map(|s| s.node_path.clone()),
                "segmentLocalUtf16": seg.map(|s| [u0 - s.plain_utf16_start, u1 - s.plain_utf16_start]),
            }));
        }
    }

    // 7. Background worker cancellation & stale-result discard simulation
    let latest_rev = Arc::new(AtomicU64::new(0));
    let cancelled_flag = Arc::new(AtomicBool::new(false));
    let (tx, rx) = mpsc::channel::<(u64, String)>();
    let (done_tx, done_rx) = mpsc::channel::<(u64, usize)>();
    let worker_rev = latest_rev.clone();
    let worker_cancel = cancelled_flag.clone();
    let worker_dict = merged.clone();
    let worker_handle = thread::spawn(move || {
        let mut worker_linter = LintGroup::new_curated(worker_dict.clone(), Dialect::American);
        let parser = Markdown::new(MarkdownOptions::default());
        let mut skipped_before = 0usize;
        let mut discarded_after = 0usize;
        let mut accepted = Vec::new();
        while let Ok((rev, text)) = rx.recv() {
            if rev < worker_rev.load(Ordering::SeqCst) || worker_cancel.load(Ordering::SeqCst) {
                skipped_before += 1;
                continue;
            }
            let doc = Document::new(&text, &parser, worker_dict.as_ref());
            let lints = worker_linter.organized_lints(&doc);
            let count: usize = lints.values().map(Vec::len).sum();
            if rev != worker_rev.load(Ordering::SeqCst) {
                discarded_after += 1;
                continue;
            }
            accepted.push(rev);
            let _ = done_tx.send((rev, count));
        }
        (skipped_before, discarded_after, accepted)
    });

    for rev in 1..=20u64 {
        latest_rev.store(rev, Ordering::SeqCst);
        let payload = format!("{medium}\nEdit burst revision {rev} with teh typo.\n");
        let _ = tx.send((rev, payload));
        thread::sleep(Duration::from_millis(2));
    }
    drop(tx);
    let (skipped_before, discarded_after, accepted_revs) = worker_handle.join().unwrap();
    let received_results: Vec<(u64, usize)> = done_rx.try_iter().collect();

    let (ws_final, peak_final, priv_final, u3, k3) = process_metrics();

    let report = serde_json::json!({
        "harperCoreVersion": harper_core::core_version(),
        "coldInitMs": {
            "dictionary": t_dict,
            "lintGroup": t_linter,
            "firstShortCheck": t_first_doc,
            "total": total_cold_ms,
            "firstShortLintCount": first_lints.values().map(Vec::len).sum::<usize>(),
        },
        "fixtures": {
            "shortBytes": short.len(),
            "mediumBytes": medium.len(),
            "largeBytes": large.len(),
            "unicodeBytes": unicode_text.len(),
        },
        "warmBenchmarksMs": {
            "short": { "parse": short_parse, "lint": short_lint, "total": short_total, "lintCount": short_count },
            "medium": { "parse": med_parse, "lint": med_lint, "total": med_total, "lintCount": med_count },
            "large": { "parse": large_parse, "lint": large_lint, "total": large_total, "lintCount": large_count },
        },
        "typingSimulationMs": {
            "medium24KB_30edits": med_typing,
            "large256KB_15edits": large_typing,
        },
        "memoryBytes": {
            "afterInit": { "workingSet": ws_after_init, "peakWorkingSet": peak_after_init, "privateBytes": priv_after_init, "deltaPrivateFromStart": priv_after_init.saturating_sub(priv0) },
            "afterBench": { "workingSet": ws_after_bench, "peakWorkingSet": peak_after_bench, "privateBytes": priv_after_bench },
            "final": { "workingSet": ws_final, "peakWorkingSet": peak_final, "privateBytes": priv_final },
        },
        "cpuMs": {
            "init": { "user": u1 - u0, "kernel": k1 - k0 },
            "bench": { "user": u2 - u1, "kernel": k2 - k1 },
            "total": { "user": u3 - u0, "kernel": k3 - k0 },
        },
        "unicodeVerification": {
            "roundtripOk": unicode_roundtrip_ok,
            "checks": unicode_checks,
        },
        "qualityMediumTech": {
            "totalLintsCurated": med_grouped.values().map(Vec::len).sum::<usize>(),
            "byKindCurated": by_kind,
            "byRuleCurated": by_rule,
            "spellingFlaggedCurated": sample_spelling_words,
            "spellingFlaggedWithCustomDict": custom_spelling_words,
        },
        "tiptapMaskingVerification": {
            "extractedPlain": tiptap_plain,
            "segments": tiptap_segments,
            "mappedLints": tiptap_mapped,
        },
        "cancellationAndStaleDiscard": {
            "sentRevisions": 20,
            "skippedBeforeLint": skipped_before,
            "discardedAfterLint": discarded_after,
            "acceptedRevisions": accepted_revs,
            "receivedResults": received_results,
        }
    });

    println!("{}", serde_json::to_string_pretty(&report).unwrap());
}
