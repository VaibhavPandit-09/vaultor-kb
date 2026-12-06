import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {constants, copyFile, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {qualificationChecks} from './windows-candidate-evidence.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hashPattern = /^[a-f0-9]{64}$/;
const receiptName = 'candidate-evidence.json';
export const ciphertextDestination = 'VaibhavPandit-09/vaultor-kb:actions-ciphertext-only';

// The trusted protected workflow must supply the independent approval record
// and a successful receipt from the same run. This utility has no transfer step.
export async function retainWindowsCandidate(staged, approval, output) {
  const {destination, recipient, sourceCommit, version, installerSHA256, signerSHA256, signatureSHA256} = approval;
  assert(destination === ciphertextDestination, 'Explicit ciphertext destination approval is required');
  assert(typeof recipient === 'string' && /^age1[0-9a-z]{58}$/.test(recipient),
    'An approved age public recipient is required');
  assert(/^[a-f0-9]{40}$/.test(sourceCommit) && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version),
    'An approved source and version are required');
  assert([installerSHA256, signerSHA256, signatureSHA256].every(value => hashPattern.test(value)),
    'Independent installer, signer and signature digests are required');
  assert(typeof output === 'string' && output.endsWith('.tar.age'), 'An encrypted .tar.age output is required');

  const installer = 'Vaultor-Next-' + version + '-windows-x64-setup.exe';
  const signature = installer + '.sig';
  const [bytes, detached, receiptText] = await Promise.all([
    readFile(join(staged, installer)), readFile(join(staged, signature)), readFile(join(staged, receiptName), 'utf8'),
  ]);
  assert(bytes.length && sha(bytes) === installerSHA256, 'Qualified installer bytes changed');
  assert(detached.length && sha(detached) === signatureSHA256, 'Qualified detached signature changed');
  const expectedReceipt = {sourceCommit, version, installerSHA256, signerSHA256, installerBytes:bytes.length,
    signatureSHA256, checks:qualificationChecks};
  assert.deepEqual(JSON.parse(receiptText), expectedReceipt, 'Successful qualification receipt does not match approval');

  const scratch = await mkdtemp(join(tmpdir(), 'vaultor-retention-'));
  try {
    await Promise.all([
      writeFile(join(scratch, installer), bytes),
      writeFile(join(scratch, signature), detached),
      writeFile(join(scratch, receiptName), JSON.stringify(expectedReceipt) + '\n'),
    ]);
    const archive = join(scratch, 'bundle.tar');
    const encrypted = archive + '.age';
    const options = {cwd:scratch, stdio:'ignore', timeout:120_000, windowsHide:true};
    execFileSync('tar', ['-cf', archive, installer, signature, receiptName], options);
    execFileSync('age', ['-r', recipient, '-o', encrypted, archive], options);
    await copyFile(encrypted, resolve(output), constants.COPYFILE_EXCL);
  } finally {
    await rm(scratch, {recursive:true, force:true});
  }
}

if (import.meta.main) {
  try {
    assert(process.argv.length === 5, 'Expected staging directory, approval record and encrypted output');
    const [staged, policy, output] = process.argv.slice(2);
    await retainWindowsCandidate(staged, JSON.parse(await readFile(policy, 'utf8')), output);
    console.log('Encrypted qualified Windows candidate retained locally.');
  } catch {
    console.error('Candidate retention refused. Verify approval, qualification and encryption inputs.');
    process.exitCode = 1;
  }
}
