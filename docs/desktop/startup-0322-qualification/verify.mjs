import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {buildArchive,noteText} from './fixture.mjs';

const pins = JSON.parse(await readFile(new URL('./startup-manifest.json',import.meta.url),'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
for (const pin of pins) {
  const {archive,receipt} = buildArchive(pin.notes);
  assert.deepEqual(receipt,pin);
  assert.equal(archive.toString('ascii',0,8),'VAULTOR1');
  assert.equal(Number(archive.readBigUInt64LE(8)),archive.length-48);
  assert.equal(hash(archive.subarray(48)),archive.subarray(16,48).toString('hex'));
  assert.equal(hash(archive),pin.archiveSHA256);
  const manifest = JSON.parse(archive.subarray(48));
  const resources = new Set(manifest.resources.map(note=>note.id));
  const collections = new Set(manifest.collections.map(collection=>collection.id));
  assert.equal(resources.size,pin.notes);
  assert.equal(collections.size,pin.collections);
  assert.equal(manifest.memberships.length,pin.notes);
  assert.equal(new Set(manifest.memberships.map(([note])=>note)).size,pin.notes);
  for (const [note,collection] of manifest.memberships) assert(resources.has(note) && collections.has(collection));
  assert(manifest.resources.every(note=>note.content.content[0].content[0].text===noteText(note.title)));
  assert.deepEqual(manifest.originals,[]);
  console.log('Verified archive framing, checksum, identity and membership: '+pin.notes);
}
