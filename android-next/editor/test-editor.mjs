import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '../../mobile/package.json'));
const { JSDOM } = require('jsdom');

// Ensure bundle compiles cleanly first
await import('./build.mjs');

const dom = new JSDOM(await readFile(path.join(here, '../app/src/main/assets/editor.html'), 'utf8'), {
  runScripts: 'outside-only',
  url: 'https://appassets.androidplatform.net/assets/editor.html',
});
const messages = [];
dom.window.requestAnimationFrame = fn => setTimeout(fn, 0);
dom.window.cancelAnimationFrame = id => clearTimeout(id);
dom.window.VaultorEditorHost = {
  postMessage: raw => messages.push(JSON.parse(raw)),
};
const bundle = await readFile(path.join(here, '../app/src/main/assets/editor.js'), 'utf8');
dom.window.eval(bundle);

assert.equal(messages[0]?.type, 'ready');

const editorDom = dom.window.document.querySelector('.ProseMirror');
const placeholder = '.ProseMirror[data-note-loaded][contenteditable="true"] > p.is-editor-empty';
assert.equal(dom.window.document.querySelector(placeholder), null);
const blankDoc = { type: 'doc', content: [{ type: 'paragraph' }] };
dom.window.VaultorEditor.load('empty-fixture', blankDoc, true);
assert.ok(dom.window.document.querySelector(placeholder));
assert.equal(editorDom.getAttribute('aria-placeholder'), 'Start writing…');
assert.deepEqual(JSON.parse(JSON.stringify(dom.window.VaultorEditor.getJSON())), blankDoc);
assert.equal(messages.filter(m => m.type === 'changed').length, 0);
dom.window.VaultorEditor.setEditable(false);
assert.equal(dom.window.document.querySelector(placeholder), null);
dom.window.VaultorEditor.setEditable(true);
assert.ok(dom.window.document.querySelector(placeholder));

const corpus = JSON.parse(
  await readFile(path.join(here, '../../docs/handoffs/vaultor-android-next/fixtures/canonical-note-corpus-v1.json'), 'utf8'),
);

// 1. Canonical rich-text note round-trip
const canonical = corpus.notes[0];
dom.window.VaultorEditor.load(canonical.id, canonical.content, true);
const loadedMsg = messages.filter(m => m.type === 'loaded').at(-1);
assert.equal(loadedMsg.valid, true);
assert.equal(dom.window.document.querySelector(placeholder), null);

const roundTripped = JSON.parse(JSON.stringify(dom.window.VaultorEditor.getJSON()));
assert.equal(roundTripped.type, 'doc');
assert.ok(roundTripped.content.length >= canonical.content.content.length);
assert.deepEqual(
  roundTripped.content.slice(0, canonical.content.content.length).map(n => n.type),
  canonical.content.content.map(n => n.type),
);
const markParagraph = roundTripped.content[2];
const hlNode = markParagraph.content.find(n => n.marks?.some(m => m.type === 'highlight' && m.attrs?.color === 'yellow'));
assert.equal(hlNode.marks[0].attrs.id, '22222222-2222-4222-8222-222222222201');
const dualMarkNode = markParagraph.content.find(n => n.marks?.some(m => m.type === 'textStyle' && m.attrs?.color === 'blue'));
assert.ok(dualMarkNode.marks.some(m => m.type === 'highlight' && m.attrs?.color === '#a7f3d0'));
const tableNode = roundTripped.content.find(n => n.type === 'table');
assert.equal(tableNode.attrs.tableId, '44444444-4444-4444-8444-444444444401');
assert.equal(tableNode.attrs.columnIds.length, 2);
const imgNode = roundTripped.content.find(n => n.type === 'image');
assert.equal(imgNode.attrs.resourceId, '66666666-6666-4666-8666-666666666601');
assert.equal(imgNode.attrs.width, 75);

// 2. Formatting, colors, and Undo/Redo commands
dom.window.VaultorEditor.load('edit-test', {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello world' }] }],
}, true);
// Select "world" (positions 7..12 inside paragraph starting at 1)
dom.window.VaultorEditor.setTextSelection(7, 12);
assert.equal(dom.window.VaultorEditor.command('highlight', 'green'), true);
assert.equal(dom.window.VaultorEditor.command('textColor', 'red'), true);
const edited = dom.window.VaultorEditor.getJSON();
const coloredSpan = edited.content[0].content.find(n => n.text === 'world');
assert.ok(coloredSpan.marks.some(m => m.type === 'highlight' && m.attrs.color === 'green'));
assert.ok(coloredSpan.marks.some(m => m.type === 'textStyle' && m.attrs.color === 'red'));
assert.equal(dom.window.VaultorEditor.command('undo'), true);
const afterUndo = dom.window.VaultorEditor.getJSON();
assert.ok(!afterUndo.content[0].content.some(n => n.marks?.some(m => m.type === 'textStyle')));

// 2b. Verify pooled WebView load() resets History + table + resourceLink + slashReplace
dom.window.VaultorEditor.load('note-b', {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: '/h2' }] }],
}, true);
assert.equal(dom.window.VaultorEditor.command('undo'), false); // Must NOT undo back into 'edit-test'
dom.window.VaultorEditor.setTextSelection(4, 4);
assert.equal(dom.window.VaultorEditor.command('slashReplace', { cmd: 'heading', cmdArg: '2' }), true);
assert.equal(dom.window.VaultorEditor.getJSON().content[0].type, 'heading');
assert.equal(dom.window.VaultorEditor.command('insertTable'), true);
assert.ok(dom.window.VaultorEditor.getJSON().content.some(n => n.type === 'table' && n.attrs.tableId));
assert.equal(dom.window.VaultorEditor.command('insertResourceLink', { resourceId: '11111111-1111-4111-8111-111111111111', title: 'Linked Target', resourceType: 'note' }), true);
assert.ok(JSON.stringify(dom.window.VaultorEditor.getJSON()).includes('"type":"resourceLink"'));
assert.equal(dom.window.VaultorEditor.command('insertImage', { resourceId: '77777777-7777-4777-8777-777777777701', alt: 'Diagram', caption: 'Architecture' }), true);
assert.ok(JSON.stringify(dom.window.VaultorEditor.getJSON()).includes('"77777777-7777-4777-8777-777777777701"'));

// 2c. Apply writing suggestion by UTF-16 block offset
dom.window.VaultorEditor.load('writing-apply', {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'This is an misspeled word.' }] }],
}, true);
assert.equal(
  dom.window.VaultorEditor.command('applyWritingSuggestion', { blockPath: '0', start: 11, end: 20, replacement: 'misspelled' }),
  true,
);
assert.equal(dom.window.VaultorEditor.getJSON().content[0].content[0].text, 'This is an misspelled word.');

// 3. Unknown future node refusal (never strip silently)
const unknownNote = corpus.notes[1];
dom.window.VaultorEditor.load(unknownNote.id, unknownNote.content, true);
const errMsg = messages.at(-1);
assert.equal(errMsg.type, 'contentError');
assert.equal(errMsg.noteId, unknownNote.id);
assert.equal(editorDom.dataset.noteLoaded, undefined);

console.log('PASSED android-next editor bundle: canonical round-trip, color marks, undo, and unknown-node safety');
