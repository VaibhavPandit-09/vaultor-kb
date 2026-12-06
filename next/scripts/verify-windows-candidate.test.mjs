import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {verifyWindowsCandidate} from './verify-windows-candidate.mjs';

test('verifies a private candidate and rejects the wrong signer, altered bytes and feed drift',async t=>{
  const fixture = await mkdtemp(join(tmpdir(),'vaultor-candidate-test-'));
  t.after(()=>rm(fixture,{recursive:true,force:true}));
  const root = join(fixture,'source'), dir = join(fixture,'candidate');
  await mkdir(join(root,'next','src-tauri'),{recursive:true});
  await mkdir(dir);
  const run = (program,...args)=>execFileSync(program,args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  const json = (path,value)=>writeFile(path,JSON.stringify(value));
  const hash = bytes=>createHash('sha256').update(bytes).digest('hex');
  const version = '0.42.0';
  for (const name of ['approved','unrelated']) {
    run('minisign','-G','-W','-p',join(fixture,name+'.pub'),'-s',join(fixture,name+'.key'));
  }
  const publicKey = await readFile(join(fixture,'approved.pub'));
  const fingerprint = hash(Buffer.from(publicKey.toString('utf8').trimEnd().split(/\r?\n/)[1],'base64'));
  await json(join(root,'next','package.json'),{version});
  await json(join(root,'next','package-lock.json'),{version,packages:{'':{version}}});
  await json(join(root,'next','src-tauri','tauri.conf.json'),{version});
  await json(join(root,'next','src-tauri','tauri.windows-release.conf.json'),
    {plugins:{updater:{pubkey:publicKey.toString('base64')}}});
  run('git','init','--quiet');
  run('git','add','next');
  run('git','-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--quiet','-m','Fixture');
  const sourceCommit = run('git','rev-parse','HEAD');
  const installer = 'Vaultor-Next-'+version+'-windows-x64-setup.exe';
  const file = join(dir,installer);
  const original = Buffer.from('Fabricated installer payload');
  const installerSHA256 = hash(original);
  const record = {sourceCommit,version,tag:'v'+version,installer,sha256:installerSHA256};
  const setRecord = value=>json(join(dir,'windows-release-source.json'),value);
  const setFeed = signature=>json(join(dir,'vaultor-next-windows-update.json'),{
    version,platforms:{'windows-x86_64':{signature,url:'https://github.com/VaibhavPandit-09/vaultor-kb/releases/download/v'+version+'/'+installer}},
  });
  const setSignature = async name=>{
    const raw = join(fixture,name+'.minisig');
    run('minisign','-S','-s',join(fixture,name+'.key'),'-x',raw,'-m',file);
    const signature = (await readFile(raw)).toString('base64');
    await writeFile(file+'.sig',signature+'\n');
    await setFeed(signature);
    return signature;
  };
  const args = [dir,sourceCommit,version,installerSHA256,fingerprint];
  await writeFile(file,original);
  await setRecord(record);
  const approvedSignature = await setSignature('approved');
  assert.deepEqual(await verifyWindowsCandidate(root,args),
    {sourceCommit,version,installer,installerSHA256,signerSHA256:fingerprint});
  await assert.rejects(verifyWindowsCandidate(root,[...args.slice(0,4),'0'.repeat(64)]), /approved fingerprint/);
  await setFeed('other');
  await assert.rejects(verifyWindowsCandidate(root,args), /differs from the detached signature/);

  await setSignature('unrelated');
  await assert.rejects(verifyWindowsCandidate(root,args), /Minisign refused/);
  await writeFile(file+'.sig',approvedSignature);
  await setFeed(approvedSignature);
  const changed = Buffer.from('Altered installer payload');
  await writeFile(file,changed);
  await assert.rejects(verifyWindowsCandidate(root,args), /approved SHA-256/);
  const changedHash = hash(changed);
  await setRecord({...record,sha256:changedHash});
  await assert.rejects(verifyWindowsCandidate(root,[dir,sourceCommit,version,changedHash,fingerprint]), /Minisign refused/);
});
