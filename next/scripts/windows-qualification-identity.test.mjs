import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {qualificationIdentity} from './windows-qualification-identity.mjs';

const version = '0.34.1';
const sourceCommit = 'b'.repeat(40);
const bytes = Buffer.from('Synthetic identity-test bytes');
const installerHash = createHash('sha256').update(bytes).digest('hex');
const provenance = {
  version, sourceCommit, tag: 'v'+version,
  installer: 'Vaultor-Next-'+version+'-windows-x64-setup.exe',
  sha256: installerHash,
};

test('existing disposable invocation keeps its fixture version without reading candidate files', async () => {
  for (const predecessor of ['fresh', '0.25.2', '0.26.0', '0.27.0']) {
    const dir = join(tmpdir(), 'unused-fixture-path');
    assert.deepEqual(await qualificationIdentity([predecessor, dir]), {predecessor, dir, version:'0.28.0'});
  }
});

test('candidate identity requires explicit, matching approvals and artifact bytes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'vaultor-qualification-identity-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const args = ['fresh', dir, installerHash, version, sourceCommit];
  const writeRecord = record => writeFile(join(dir, 'windows-release-source.json'), JSON.stringify(record));
  await writeFile(join(dir, 'first.exe'), bytes);
  await assert.rejects(qualificationIdentity(args), {code:'ENOENT'});
  await writeRecord(provenance);
  assert.deepEqual(await qualificationIdentity(args), {predecessor:'fresh', dir, version, installerHash, sourceCommit});
  for (const count of [3,4]) {
    await assert.rejects(qualificationIdentity(args.slice(0,count)), /also supply expected/);
  }
  for (const [field, changed, message] of [
    ['version','0.34.0',/provenance version mismatch/],
    ['sourceCommit','c'.repeat(40),/provenance source mismatch/],
    ['tag','v0.34.0',/provenance tag mismatch/],
    ['installer','unrelated.exe',/provenance installer name mismatch/],
    ['sha256','0'.repeat(64),/provenance digest mismatch/],
  ]) {
    await writeRecord({...provenance,[field]:changed});
    await assert.rejects(qualificationIdentity(args), message);
  }
  await writeRecord(provenance);
  await assert.rejects(qualificationIdentity(['fresh',dir,installerHash,'',sourceCommit]), /release version must be explicit/);
  await writeFile(join(dir, 'first.exe'), 'changed bytes');
  await assert.rejects(qualificationIdentity(args), /bytes do not match/);
});
