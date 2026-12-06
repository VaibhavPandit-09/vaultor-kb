import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFile, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {approvedWindowsSource} from './windows-release-source.mjs';
import {qualificationIdentity} from './windows-qualification-identity.mjs';

test('checks independent source and version approvals with a disposable Git checkout', async t => {
  const root = await mkdtemp(join(tmpdir(),'vaultor-windows-source-'));
  t.after(()=>rm(root,{force:true,recursive:true}));
  const git = (...args) => execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  const write = (path,value) => writeFile(join(root,'next',path),JSON.stringify(value));
  await mkdir(join(root,'next','src-tauri'),{recursive:true});
  git('init','--quiet');
  const version = '0.34.1';
  const lock = {version,packages:{'':{version}}};
  await write('package.json',{version});
  await write('package-lock.json',lock);
  await write('src-tauri/tauri.conf.json',{version});
  await write('src-tauri/tauri.windows-release.conf.json',{identifier:'com.vaultor.next'});
  await mkdir(join(root,'next','scripts'));
  for (const file of ['stage-windows-release.mjs','windows-release-source.mjs']) {
    await copyFile(new URL('./'+file,import.meta.url),join(root,'next','scripts',file));
  }
  await writeFile(join(root,'.git','info','exclude'),'/next/src-tauri/target/\n');
  const commit = () => {
    git('add','next');
    git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--quiet','-m','Fixture');
    return git('rev-parse','HEAD');
  };
  const sourceCommit = commit();
  await assert.rejects(approvedWindowsSource(root,[]), /independently approved/);
  await assert.rejects(approvedWindowsSource(root,['0'.repeat(40),version]), /approved source/);
  await assert.rejects(approvedWindowsSource(root,[sourceCommit,'0.34.0']), /Next package/);
  assert.deepEqual(await approvedWindowsSource(root,[sourceCommit,version]),{sourceCommit,version});

  const stage = (...args) => JSON.parse(execFileSync(process.execPath,
    ['next/scripts/stage-windows-release.mjs',...args],{cwd:root,encoding:'utf8'}));
  assert.deepEqual(stage('--check-source',sourceCommit,version),{sourceCommit,version,sourceCheck:'passed'});
  const target = join(root,'next','src-tauri','target','release');
  const bundle = join(target,'bundle','nsis');
  await mkdir(bundle,{recursive:true});
  const installer = join(bundle,'Vaultor Next_'+version+'_x64-setup.exe');
  await writeFile(installer,'Fabricated installer bytes');
  await writeFile(installer+'.sig',Buffer.alloc(96,17).toString('base64'));
  const staged = stage(sourceCommit,version);
  const output = join(target,'windows-assets',version);
  const record = JSON.parse(await readFile(join(output,'windows-release-source.json'),'utf8'));
  assert.deepEqual(record,staged);
  await copyFile(join(output,staged.installer),join(output,'first.exe'));
  assert.deepEqual(await qualificationIdentity(['fresh',output,staged.sha256,version,sourceCommit]),
    {predecessor:'fresh',dir:output,installerHash:staged.sha256,version,sourceCommit});

  await write('package-lock.json',{...lock,packages:{'':{version:'0.34.0'}}});
  await assert.rejects(approvedWindowsSource(root,[sourceCommit,version]), /clean release checkout/);
  await assert.rejects(approvedWindowsSource(root,[commit(),version]), /lockfile root package/);
  await write('package-lock.json',lock);
  await write('src-tauri/tauri.windows-release.conf.json',{version:'0.34.0'});
  await assert.rejects(approvedWindowsSource(root,[commit(),version]), /Windows Tauri configuration/);
});
