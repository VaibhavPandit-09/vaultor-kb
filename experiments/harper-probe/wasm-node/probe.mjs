import { LocalLinter, Dialect } from 'harper.js';
import { binaryInlined } from 'harper.js/binaryInlined';

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const pct = (p) => {
    if (n === 0) return 0;
    const idx = Math.min(n - 1, Math.round((n - 1) * p));
    return sorted[idx];
  };
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    samples: n,
    min_ms: sorted[0] ?? 0,
    p50_ms: pct(0.5),
    p95_ms: pct(0.95),
    max_ms: sorted[n - 1] ?? 0,
    mean_ms: n > 0 ? sum / n : 0,
  };
}

function shortProseFixture() {
  return (
    'Vaultor Next stores structured notes locally in SQLite so your knowledge base stays private and fast.\n\n' +
    'However, writing long technical drafts often introduces small errors. For example, this sentence has an test ' +
    'and a seperate typo that should be caught quickly. Sometimes people write alot of words when they could of ' +
    'written something clearer. Teh editor should surface suggestions without slowing down typing or modifying text silently.\n\n' +
    'When everything works smoothly, authors can accept or ignore suggestions one by one with full undo support.\n'
  );
}

function mediumTechFixture() {
  const base =
    '# Vaultor Next Architecture & Writing Assistant Notes\n\n' +
    'Vaultor Next runs a local Rust SQLite owner inside Tauri on Windows 11 with WebView2 and React 19 + Tiptap 3. ' +
    'Workspace state lives in `workspace.sqlite3` with WAL mode enabled and `synchronous=FULL`.\n\n' +
    '## Data Flow and Revision Fencing\n\n' +
    'When an author edits a managed note, `EditingSession` debounces draft protection and sends `Request::Draft` ' +
    'followed by `Request::CommitDraft` over Tauri IPC. If a stale revision arrives, SQLite returns an error and retains ' +
    'the protected draft. You can inspect the repository at https://github.com/VaibhavPandit-09/vaultor-kb or test ' +
    'local pairing over https://127.0.0.1:8443/api/next/browser/v1?cursor=abc_123.\n\n' +
    '```rust\n' +
    'pub fn check_revision(expected_rev: i64, actual_rev: i64) -> Result<(), &\'static str> {\n' +
    '    if expected_rev != actual_rev {\n' +
    '        return Err("NOTE_REVISION_CONFLICT");\n' +
    '    }\n' +
    '    Ok(())\n' +
    '}\n' +
    '```\n\n' +
    '## Known Engineering Issues\n\n' +
    'During reviews, we occasionally recieve bug reports about an unique edge case in FTS5 indexing or camelCase ' +
    'serialization. Make sure the `camelCase` and `snake_case` field names match across `domain.rs` and `client.ts`. ' +
    'There are alot of subtle details around UTF-16 offsets, because ProseMirror positions count UTF-16 code units while ' +
    'Rust `harper-core` uses `Span<char>` Unicode scalar indices. A seperate issue happens when we dont cancel ' +
    'superseded lint runs, which can cause stale highlights to flash after a fast edit.\n\n' +
    '### Checklist for Native vs WASM Evaluation\n\n' +
    '- Measure cold dictionary load and warm `LintGroup` cache latency on 24 KB and 256 KB notes.\n' +
    '- Verify that fenced code blocks, inline `code` marks, UUIDs like `550e8400-e29b-41d4-a716-446655440000`, ' +
    'and URLs are not mangled by spellcheck.\n' +
    '- Confirm that teh first occurence of a custom project term can be added to `MutableDictionary`.\n\n';
  let out = '';
  for (let idx = 1; idx <= 14; idx++) {
    out += `## Section ${idx}\n\n${base}`;
  }
  return out;
}

function largeTechFixture(medium) {
  let out = '';
  let idx = 1;
  while (Buffer.byteLength(out, 'utf8') < 256 * 1024) {
    out += `# Chapter ${idx}\n\n${medium}`;
    idx++;
  }
  return out;
}

function unicodeEdgeFixture() {
  return 'Prefix café naïve 日本語 😀 🚀 👩‍💻 🇺🇸 end. This has an test after emoji 😀 and teh typo after 👩‍💻 flag 🇺🇸.\n';
}

const memStart = process.memoryUsage();
const cpuStart = process.cpuUsage();

const tCold0 = performance.now();
const linter = new LocalLinter({ binary: binaryInlined, dialect: Dialect.American });
await linter.setup();
const tSetup = performance.now() - tCold0;

const short = shortProseFixture();
const medium = mediumTechFixture();
const large = largeTechFixture(medium);
const unicodeText = unicodeEdgeFixture();

const tFirst0 = performance.now();
const firstLints = await linter.organizedLints(short, { language: 'markdown' });
const tFirstCheck = performance.now() - tFirst0;
const tColdTotal = performance.now() - tCold0;

const memAfterInit = process.memoryUsage();

async function benchWarm(text, runs) {
  const samples = [];
  let lintCount = 0;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const res = await linter.organizedLints(text, { language: 'markdown' });
    samples.push(performance.now() - t0);
    lintCount = Object.values(res).reduce((acc, arr) => acc + arr.length, 0);
    for (const arr of Object.values(res)) {
      for (const lint of arr) lint.free();
    }
  }
  return { stats: summarize(samples), lintCount };
}

async function benchTyping(base, edits) {
  const mid = Math.floor(base.length / 2);
  const prefix = base.slice(0, mid);
  const suffix = base.slice(mid);
  const words = ['typing', 'typign', 'quickly', 'qucikly', 'accurately'];
  const initRes = await linter.organizedLints(`${prefix} initial ${suffix}`, { language: 'markdown' });
  for (const arr of Object.values(initRes)) for (const l of arr) l.free();

  const samples = [];
  for (let i = 0; i < edits; i++) {
    const word = words[i % words.length];
    const edited = `${prefix} ${word} #${i} ${suffix}`;
    const t0 = performance.now();
    const res = await linter.organizedLints(edited, { language: 'markdown' });
    samples.push(performance.now() - t0);
    for (const arr of Object.values(res)) for (const l of arr) l.free();
  }
  return summarize(samples);
}

const shortWarm = await benchWarm(short, 15);
const mediumWarm = await benchWarm(medium, 10);
const largeWarm = await benchWarm(large, 5);
const medTyping = await benchTyping(medium, 30);
const largeTyping = await benchTyping(large, 15);

// Unicode span inspection in harper.js
const unicodeRes = await linter.organizedLints(unicodeText, { language: 'plaintext' });
const unicodeChecks = [];
for (const [rule, lints] of Object.entries(unicodeRes)) {
  for (const lint of lints) {
    const sp = lint.span();
    unicodeChecks.push({
      rule,
      span: { start: sp.start, end: sp.end },
      sliceUtf16: unicodeText.slice(sp.start, sp.end),
      problemText: lint.get_problem_text(),
    });
    sp.free();
    lint.free();
  }
}

for (const arr of Object.values(firstLints)) for (const l of arr) l.free();

const memFinal = process.memoryUsage();
const cpuTotal = process.cpuUsage(cpuStart);

const report = {
  harperJsVersion: '3.2.0',
  runtime: `Node ${process.version} (LocalLinter / WASM, single-thread V8; NOT WebView2 WorkerLinter)`,
  coldInitMs: {
    setup: tSetup,
    firstShortCheck: tFirstCheck,
    total: tColdTotal,
  },
  warmBenchmarksMs: {
    short: shortWarm,
    medium: mediumWarm,
    large: largeWarm,
  },
  typingSimulationMs: {
    medium24KB_30edits: medTyping,
    large256KB_15edits: largeTyping,
  },
  memoryBytes: {
    startRss: memStart.rss,
    afterInitRss: memAfterInit.rss,
    finalRss: memFinal.rss,
    deltaRssFromStart: memFinal.rss - memStart.rss,
    heapUsedFinal: memFinal.heapUsed,
  },
  cpuMs: {
    user: cpuTotal.user / 1000,
    system: cpuTotal.system / 1000,
  },
  unicodeSpanCheck: unicodeChecks,
};

console.log(JSON.stringify(report, null, 2));
await linter.dispose();
