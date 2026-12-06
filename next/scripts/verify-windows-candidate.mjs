import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {approvedWindowsSource} from './windows-release-source.mjs';
import {verifyWindowsArtifact} from './windows-qualification-identity.mjs';

function decode(value, label) {
  assert(typeof value === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(value), label+' must be base64');
  const bytes = Buffer.from(value,'base64');
  assert(bytes.toString('base64') === value, label+' must be canonical base64');
  return bytes;
}

export async function verifyWindowsCandidate(root, args) {
  assert.equal(args.length, 5, 'Supply the staged directory, approved commit, version, installer SHA-256 and signer SHA-256');
  const [input, sourceCommit, version, installerHash, signerFingerprint] = args;
  assert(input?.trim(), 'Staged directory is required');
  assert.match(signerFingerprint,/^[a-f0-9]{64}$/,'Expected signer SHA-256 must be explicit');
  await approvedWindowsSource(root,[sourceCommit,version]);
  const config = JSON.parse(await readFile(join(root,'next/src-tauri/tauri.windows-release.conf.json'),'utf8'));
  const pin = decode(config.plugins?.updater?.pubkey,'Tauri updater public pin');
  const lines = pin.toString('utf8').trimEnd().split(/\r?\n/);
  assert(lines.length === 2 && lines[0].startsWith('untrusted comment:'), 'Expected a Minisign public key');
  const packet = decode(lines[1],'Minisign public key packet');
  assert(packet.length === 42 && packet.subarray(0,2).toString() === 'Ed','Invalid Minisign public key packet');
  assert.equal(createHash('sha256').update(packet).digest('hex'),signerFingerprint,'Pinned signer does not match the approved fingerprint');

  const dir = resolve(input);
  const installer = await verifyWindowsArtifact(dir,installerHash,version,sourceCommit,{staged:true});
  const signature = (await readFile(join(dir,installer+'.sig'),'utf8')).trim();
  const manifest = JSON.parse(await readFile(join(dir,'vaultor-next-windows-update.json'),'utf8'));
  const platform = manifest.platforms?.['windows-x86_64'];
  assert.equal(manifest.version,version,'Updater manifest version mismatch');
  assert.equal(platform?.url,
    'https://github.com/VaibhavPandit-09/vaultor-kb/releases/download/v'+version+'/'+installer,
    'Updater manifest installer URL mismatch');
  assert(platform?.signature === signature,'Updater manifest signature differs from the detached signature');

  const scratch = await mkdtemp(join(tmpdir(),'vaultor-minisign-'));
  try {
    const signatureFile = join(scratch,'candidate.minisig');
    await writeFile(signatureFile,decode(signature,'Tauri detached signature'));
    try {
      execFileSync('minisign',['-V','-H','-q','-P',lines[1],'-x',signatureFile,'-m',join(dir,installer)],
        {stdio:'ignore',windowsHide:true,timeout:120_000});
    } catch (error) {
      if (error.code === 'ENOENT') throw Error('Trusted Minisign executable is required on PATH');
      throw Error('Minisign refused or could not verify the candidate installer',{cause:error});
    }
  } finally {
    await rm(scratch,{recursive:true,force:true});
  }
  return {sourceCommit,version,installer,installerSHA256:installerHash,signerSHA256:signerFingerprint};
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname,'../..');
  console.log(JSON.stringify(await verifyWindowsCandidate(root,process.argv.slice(2))));
}
