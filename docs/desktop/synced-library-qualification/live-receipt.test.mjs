import assert from 'node:assert/strict';
import test from 'node:test';
import { compare } from './live-receipt.mjs';

const path = 'notes/nested/shared.md';
const blob = 'b'.repeat(40);
const file = oid => ({ oid, type: 'blob', mode: '100644' });
const before = {
  repository: 'operator/fixture', id: '123', testHead: 'a'.repeat(40), controlHead: 'c'.repeat(40),
  parents: [], files: { [path]: file('d'.repeat(40)), 'notes/sibling.md': file('e'.repeat(40)) },
};
const after = {
  ...before, testHead: 'f'.repeat(40), parents: [before.testHead], files: { ...before.files, [path]: file(blob) },
};

test('non-writing steps must keep the exact two branch heads', () => {
  compare(before, before, null);
  assert.throws(() => compare(before, after, null), /unexpectedly changed/);
  assert.throws(() => compare(before, { ...before, controlHead: after.testHead }, null), /control branch moved/);
});

test('explicit Sync must add one commit with the expected bytes and no sibling change', () => {
  compare(before, after, { path, blob });
  assert.throws(() => compare(before, after, { path, blob: before.testHead }), /expected bytes/);
  assert.throws(() => compare(before, { ...after, parents: [] }, { path, blob }), /Expected one new commit/);
  assert.throws(() => compare(before, { ...after, files: { ...after.files, 'notes/sibling.md': file(blob) } }, { path, blob }),
    /only the expected note/);
});
