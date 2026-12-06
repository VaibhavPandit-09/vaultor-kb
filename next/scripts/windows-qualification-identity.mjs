import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';

export async function qualificationIdentity(args) {
  assert(args.length === 2 || args.length === 5,
    'Supply predecessor and directory, or also supply expected installer SHA-256, version and source commit');
  const [predecessor, input, installerHash, version, sourceCommit] = args;
  assert(input?.trim(), 'Qualification directory is required');
  const dir = resolve(input);
  if (args.length === 2) return {predecessor, dir, version: '0.28.0'};

  await verifyWindowsArtifact(dir, installerHash, version, sourceCommit);
  return {predecessor, dir, installerHash, version, sourceCommit};
}

export async function verifyWindowsArtifact(dir, installerHash, version, sourceCommit, {staged = false} = {}) {
  assert.match(installerHash, /^[a-f0-9]{64}$/, 'Expected installer SHA-256 must be explicit');
  assert.match(version, /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/, 'Expected release version must be explicit');
  assert.match(sourceCommit, /^[a-f0-9]{40}$/, 'Expected source commit must be explicit');
  const record = JSON.parse(await readFile(join(dir, 'windows-release-source.json'), 'utf8'));
  assert.equal(record.version, version, 'Candidate provenance version mismatch');
  assert.equal(record.tag, 'v'+version, 'Candidate provenance tag mismatch');
  assert.equal(record.sourceCommit, sourceCommit, 'Candidate provenance source mismatch');
  const installer = 'Vaultor-Next-'+version+'-windows-x64-setup.exe';
  assert.equal(record.installer, installer, 'Candidate provenance installer name mismatch');
  assert.equal(record.sha256, installerHash, 'Candidate provenance digest mismatch');
  const actual = createHash('sha256').update(await readFile(join(dir, staged ? installer : 'first.exe'))).digest('hex');
  assert.equal(actual, installerHash, 'Candidate installer bytes do not match the approved SHA-256');
  return installer;
}
