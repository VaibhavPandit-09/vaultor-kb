import assert from 'node:assert/strict';
import {createHash, randomBytes, X509Certificate} from 'node:crypto';
import {spawn, execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {createServer as createHttpServer} from 'node:http';
import {request as requestHttps} from 'node:https';
import {mkdir, writeFile, readFile, access, readdir, symlink, unlink} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {captureInstalledConsistency} from './capture-installed-consistency.mjs';
import {verifyInstalledFormatting} from './qualify-installed-formatting.mjs';
import {verifyInstalledHighlights,verifyWorkspaceHighlights} from './qualify-installed-highlights.mjs';
import {verifyInstalledSettings} from './qualify-installed-settings.mjs';
import {verifyInstalledWriting} from './qualify-installed-writing.mjs';
import {qualifyInstalledHighlightsTrash} from './qualify-installed-highlights-trash.mjs';
import {qualifyInstalledConversion} from './qualify-installed-conversion.mjs';
import {qualificationIdentity} from './windows-qualification-identity.mjs';
import {setTimeout as delay} from 'node:timers/promises';

assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Use a disposable hosted runner only');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert.equal(process.platform, 'win32');
const {predecessor, dir, installerHash:expectedInstallerHash, version:expectedVersion, sourceCommit}
  = await qualificationIdentity(process.argv.slice(2));
const verifyOfflineNotes = process.env.VAULTOR_VERIFY_INSTALLED_NOTES === 'true';
if (verifyOfflineNotes) {
  assert(expectedInstallerHash && predecessor === 'fresh' && process.env.VAULTOR_VERIFY_PUBLIC_FEED !== 'true',
    'Offline notes require a fresh exact installer with no public feed check');
}
let expectedHelpVersion;
if (expectedInstallerHash) {
  assert(!process.env.VAULTOR_QUALIFICATION_UPDATE_PORT, 'Exact installer checks must not use the disposable update feed');
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const catalogue = execFileSync('git', ['show', sourceCommit+':docs/help/catalogue.json'], {cwd:repo, encoding:'utf8'});
  expectedHelpVersion = JSON.parse(catalogue).contentVersion;
  assert.equal(typeof expectedHelpVersion, 'string');
  assert(expectedHelpVersion.trim(), 'Expected source has no Help content version');
}
const verifyRefusals = process.env.VAULTOR_QUALIFY_LEGACY_FAILURES === 'true';
assert(!verifyRefusals || (predecessor === '0.27.0' && expectedInstallerHash));
const predecessors = {
  '0.25.2': 'ff2036ef27d4160d626ee43e44f1a7bc387841b4c6dacd707128feb3b9864f4e',
  '0.26.0': '3a7b1d741d6d8d3d187b86b37d3f7536e40cf82c4a52810800a382679ebe3003',
  '0.27.0': '72500247d0ac5e0d0b78f81069f17d432a3da2fe72c333bad9e2e6a4dcfc7d55',
};
assert(predecessor === 'fresh' || Object.hasOwn(predecessors, predecessor));
const legacy = join(process.env.LOCALAPPDATA, 'Programs', 'Vaultor');
const install = join(process.env.LOCALAPPDATA, 'Vaultor Next');
const legacyProfile = join(process.env.APPDATA, 'Vaultor');
const profile = join(process.env.APPDATA, 'com.vaultor.next');
const workspacePath = join(profile, 'Workspace');
const exists = path => access(path).then(() => true, () => false);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function registrationAndShortcuts() {
  const raw = execFileSync('pwsh', ['-NoProfile', '-Command', `
    $roots = [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('DesktopDirectory')
    $shell = New-Object -ComObject WScript.Shell
    $links = @(Get-ChildItem -LiteralPath $roots -Filter 'Vaultor*.lnk' -Recurse -ErrorAction Stop |
      ForEach-Object { @{name=$_.BaseName; target=$shell.CreateShortcut($_.FullName).TargetPath} })
    $registration = Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Vaultor Next' -ErrorAction SilentlyContinue
    @{links=$links; version=$registration.DisplayVersion; uninstall=$registration.UninstallString} | ConvertTo-Json -Compress
  `], {encoding:'utf8',windowsHide:true});
  return JSON.parse(raw);
}
for (const path of [legacy, install, legacyProfile, profile]) assert(!await exists(path), 'Runner profile is already populated');
const oldRegistry = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\f6d10ccf-3944-54a9-b8ec-1f95df56a56c';
const registryExists = () => {
  try {execFileSync('reg.exe', ['query', oldRegistry], {stdio:'ignore'}); return true}
  catch(error) {if(error.status !== 1) throw error; return false}
};
assert(!registryExists(), 'Unexpected old installation registration on runner');

async function run(executable, args, expectedCode = 0) {
  const child = spawn(executable, args, {windowsHide:true, stdio:'ignore'});
  const timer = setTimeout(() => child.kill(), 180_000);
  try {
    const code = await new Promise((done, fail) => {
      child.once('error', fail);
      child.once('exit', done);
    });
    assert.equal(code, expectedCode, 'Unexpected installer exit: ' + executable);
  } finally {clearTimeout(timer)}
}

async function eventually(check, label) {
  for (let attempt = 0; attempt < 240; attempt++) {
    try {const value = await check(); if(value) return value} catch {}
    await delay(250);
  }
  throw Error('Timed out: ' + label);
}

async function port() {
  const server = createServer();
  await new Promise((done, fail) => {server.once('error', fail); server.listen(0, '127.0.0.1', done)});
  const number = server.address().port;
  await new Promise(done => server.close(done));
  return number;
}

function isNextPage(url) {
  return (url.origin === 'http://tauri.localhost' || url.origin === 'https://tauri.localhost') &&
    url.pathname === '/next.html';
}

async function connect(number, electron) {
  const deadline = performance.now() + 60_000;
  let seen = [];
  let lastError;
  while (performance.now() < deadline) {
    const timeout = () => Math.max(1, Math.min(1000, Math.ceil(deadline - performance.now())));
    try {
      const response = await fetch('http://127.0.0.1:'+number+'/json/list', {signal:AbortSignal.timeout(timeout())});
      if (!response.ok) throw Error('CDP target discovery returned HTTP '+response.status);
      const entries = await response.json();
      seen = entries.map(({id,type,url})=>({id,type,url}));
      for (const target of entries) {
        if (performance.now() >= deadline) break;
        if (target.type !== 'page' || !target.webSocketDebuggerUrl) continue;
        const url = new URL(target.url);
        if (!(electron ? url.href.startsWith('vaultor://app/') : isNextPage(url))) continue;
        const endpoint = new URL(target.webSocketDebuggerUrl);
        if (endpoint.origin !== 'ws://127.0.0.1:'+number) throw Error('CDP target is outside the fixture debugger');
        const socket = new WebSocket(endpoint);
        let ready = false;
        try {
          await new Promise((done, fail) => {
            const signal = AbortSignal.timeout(timeout());
            signal.addEventListener('abort', () => fail(Error('CDP socket open timed out')), {once:true});
            socket.addEventListener('open', done, {once:true,signal});
            socket.addEventListener('error', () => fail(Error('CDP socket open failed')), {once:true,signal});
          });
          const app = debuggerClient(number, socket);
          if (!electron) {
            // Discovery can expose a page while its main document or Tauri initialization is still changing.
            const state = await app.evaluate(`({
              url: location.href,
              document: document.readyState,
              bridge: typeof window.__TAURI_INTERNALS__?.invoke
            })`, timeout());
            if (!isNextPage(new URL(state.url)) || state.bridge !== 'function') {
              throw Error('Target '+target.id+' is not ready: '+JSON.stringify(state));
            }
          }
          ready = true;
          return app;
        } catch (error) {
          lastError = error.message;
        } finally {
          if (!ready) socket.close();
        }
      }
    } catch (error) {
      lastError = error.message;
    }
    await delay(250);
  }
  const label = electron ? 'installed Electron renderer' : 'installed Next WebView and Tauri bridge';
  throw Error('Timed out waiting for '+label+' on port '+number+
    '; reported targets '+JSON.stringify(seen)+'; last probe: '+(lastError ?? 'no matching page'));
}

function debuggerClient(number, socket) {
  let sequence = 0;
  const send = (method, params, timeoutMs = 30_000) => new Promise((done, fail) => {
    const id = ++sequence;
    const timeout = setTimeout(() => {
      socket.removeEventListener('message', response);
      fail(Error('CDP request timed out'));
    }, timeoutMs);
    function response(event) {
      const payload = JSON.parse(event.data);
      if (payload.id !== id) return;
      socket.removeEventListener('message', response);
      clearTimeout(timeout);
      if (payload.error || payload.result.exceptionDetails) {
        const exception=payload.result?.exceptionDetails?.exception;
        fail(Error(exception?.description ?? exception?.value ?? JSON.stringify(payload.error)));
      }
      else done(payload.result);
    }
    socket.addEventListener('message', response);
    socket.send(JSON.stringify({id, method, params}));
  });
  const evaluate = async (expression, timeoutMs) => {
    const {result} = await send('Runtime.evaluate', {expression, returnByValue:true, awaitPromise:true}, timeoutMs);
    return result.value;
  };
  return {number, socket, send, evaluate, invoke:(command,args={}) => evaluate('window.__TAURI_INTERNALS__.invoke('+JSON.stringify(command)+','+JSON.stringify(args)+')')};
}

async function attach(executable, electron = false, webviewProfile) {
  const requestedPort = electron ? await port() : 0;
  const flags = '--remote-debugging-port=' + requestedPort + ' --remote-debugging-address=127.0.0.1';
  const debugDirectory = electron ? null : webviewProfile??join(dir,'webview-debug-'+crypto.randomUUID());
  const portFile = debugDirectory && join(debugDirectory,'EBWebView','DevToolsActivePort');
  if (debugDirectory) await mkdir(debugDirectory,{recursive:Boolean(webviewProfile)});
  if (webviewProfile) {
    await unlink(portFile).catch(error=>{if(error.code!=='ENOENT')throw error;});
  }
  const child = spawn(executable, electron ? flags.split(' ') : [], {
    windowsHide:true, stdio:['ignore','ignore','pipe'], env:{...process.env, ...(electron ? {} : {
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:flags,
      WEBVIEW2_USER_DATA_FOLDER:debugDirectory,
    })},
  });
  child.on('error', e => console.error(e.message));
  let stderr='';
  child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-2000)});
  try {
    const number = electron ? requestedPort : await eventually(async () => {
      const marker = await readFile(portFile,'utf8');
      return Number(marker.split(/\r?\n/)[0]);
    }, 'WebView2 debugger port file');
    return {...await connect(number, electron), child};
  }
  catch(error) {
    if (!electron && child.pid) {
      const diagnostic = execFileSync('pwsh', ['-NoProfile', '-Command', `
        $app = Get-Process -Id ${child.pid} -ErrorAction SilentlyContinue
        $app | Select-Object Id,SessionId,Responding,MainWindowTitle | Format-List
        Get-CimInstance Win32_Process -Filter 'ParentProcessId=${child.pid}' |
          Select-Object Name,ProcessId,SessionId,@{Name='DebugFlag';Expression={ [regex]::Match($_.CommandLine,'--remote-debugging-port=\\d+').Value }} | Format-Table
        whoami /groups /fo csv | Select-String 'S-1-16-'
        Get-ChildItem 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients' -ErrorAction SilentlyContinue |
          Get-ItemProperty | Where-Object name -Match 'WebView2' | Select-Object name,pv | Format-List
      `], {encoding:'utf8',windowsHide:true});
      console.error(diagnostic, 'Workspace initialized:', await exists(join(workspacePath,'vaultor-next.json')));
    }
    throw Error(error.message+'; exit='+child.exitCode+'; stderr='+stderr);
  }
}

const doc = text => ({type:'doc',content:[{type:'paragraph',content:[{type:'text',text}]}]});
const external = join(dir, 'external');
await mkdir(external);
const linked = join(external, 'Original.md');
const backup = join(external, 'Independent-backup.zip');
const unexpected = join(legacyProfile, 'User-owned sentinel.txt');
const lockedPath = join(legacyProfile, 'Cache', 'locked-evidence.bin');
const externalBytes = '# Keep this linked original\r\n';
let independentBytes = Buffer.from('Independent disposable backup sentinel');
await writeFile(linked, externalBytes);
await writeFile(backup, independentBytes);
let old;
let locker;
if (predecessor !== 'fresh') {
  const url = 'https://github.com/VaibhavPandit-09/vaultor-kb/releases/download/v'+predecessor+'/Vaultor-'+predecessor+'-windows-x64.exe';
  const asset = await fetch(url, {signal:AbortSignal.timeout(120_000)});
  assert(asset.ok);
  const bytes = Buffer.from(await asset.arrayBuffer());
  assert.equal(sha(bytes), predecessors[predecessor]);
  const file = join(dir, 'old.exe');
  await writeFile(file, bytes);
  await run(file, ['/S','/currentuser']);
  assert(registryExists());
  old = await attach(join(legacy, 'Vaultor.exe'), true);
  await eventually(() => old.evaluate("Boolean(document.querySelector('.library-view')) && !document.body.innerText.includes('Loading resources')"), 'original Electron Library');
  await eventually(() => old.evaluate("window.vaultorDesktop.bootstrap().then(result=>Boolean(result.value?.token))"), 'original workspace connection');
  await old.evaluate(`window.fixtureWire=async(path,method,body)=>{
    const state=(await window.vaultorDesktop.bootstrap()).value;
    const result=await window.vaultorDesktop.request({id:crypto.randomUUID(),token:state.token,path,method,timeout:30000,headers:{'X-Vaultor-Protocol':'3','Content-Type':'application/json'},...(body?{body}:{})});
    if(!result.ok)throw Error(method+' '+path+' refused: '+(result.error?.detail??'bridge error'));
    if(result.value.status>=400)throw Error(method+' '+path+' HTTP '+result.value.status);
    return new Uint8Array(result.value.data);
  };window.fixtureCall=async(path,method,body)=>JSON.parse(new TextDecoder().decode(await fixtureWire(path,method,body&&{kind:'text',value:JSON.stringify(body)})))`);
  const collection = await old.evaluate("fixtureCall('/collections/creations/'+crypto.randomUUID(),'PUT',{name:'Legacy fixture collection',resourceIds:[]})");
  const created = await old.evaluate("fixtureCall('/resources','POST',"+JSON.stringify({title:'Legacy fixture note',content:doc('Disposable Electron data'),collectionId:collection.id})+")");
  assert(created.id);
  const attachment = await old.evaluate(`fixtureWire('/resources/imports/'+crypto.randomUUID(),'PUT',{kind:'multipart',parts:[
    {name:'title',value:'legacy-original.bin'},
    {name:'file',filename:'legacy-original.bin',type:'application/octet-stream',value:new Uint8Array([3,7,11,255])}
  ]}).then(bytes=>JSON.parse(new TextDecoder().decode(bytes)))`);
  assert(attachment.id);
  const archived = await old.evaluate("fixtureCall('/exports','POST',{scope:'workspace',format:'zip'})");
  await eventually(async () => (await old.evaluate("fixtureCall('/operations/"+archived.id+"','GET')")).status === 'SUCCEEDED', 'original workspace ZIP');
  independentBytes = Buffer.from(await old.evaluate("fixtureWire('/exports/"+archived.id+"/download','GET').then(bytes=>Array.from(bytes))"));
  assert.equal(independentBytes.subarray(0,2).toString(),'PK');
  await writeFile(backup,independentBytes);
  if (predecessor === '0.26.0') {
    const cache = join(legacyProfile,'Cache');
    await mkdir(cache,{recursive:true});
    await symlink(external,join(cache,'External junction'),'junction');
    await writeFile(unexpected, 'This file has no application ownership');
    if (expectedInstallerHash) {
      await writeFile(lockedPath,'Lock probe');
      locker = spawn('pwsh',['-NoProfile','-Command',`
        $handle = [IO.File]::Open($env:VAULTOR_QUALIFICATION_LOCK, 'Open', 'Read', 'Read')
        try { [Console]::WriteLine('locked'); $null = [Console]::ReadLine() } finally { $handle.Dispose() }
      `],{windowsHide:true,stdio:['pipe','pipe','inherit'],env:{...process.env,VAULTOR_QUALIFICATION_LOCK:lockedPath}});
      let lockOutput = '';
      locker.stdout.on('data',chunk=>{lockOutput+=chunk});
      await eventually(()=>lockOutput.includes('locked'),'legacy test file opened without delete sharing');
    }
  }
  // Electron writes this test-only debugger marker. The production installer
  // need not know about files created by the qualification harness.
  const marker = join(legacyProfile, 'DevToolsActivePort');
  if (await exists(marker)) await unlink(marker);
  assert(await exists(join(legacyProfile,'local-workspace','app.db')));
  console.log('Seeded the original installed '+predecessor+' workspace and exported its independent ZIP.');
  if (expectedInstallerHash) {
    // Exercise cold readback of committed fixture data before the transition.
    old.socket.close();
    await run('taskkill.exe',['/pid',String(old.child.pid),'/t','/f']);
    await eventually(() => old.child.exitCode !== null, 'original Electron stopped for cold restart');
    old = await attach(join(legacy,'Vaultor.exe'), true);
    await eventually(() => old.evaluate("document.body.innerText.includes('Legacy fixture note')"), 'original saved note after cold restart');
    if (await exists(marker)) await unlink(marker);
    console.log('The original installed '+predecessor+' reopened its committed fixture note.');
  }
  // Leave the real older application running to exercise verified shutdown.
}

if (verifyRefusals) {
  const cancel = spawn(join(dir,'first.exe'),[],{windowsHide:false,stdio:'ignore'});
  const cancelled = new Promise((done,fail)=>{cancel.once('exit',done);cancel.once('error',fail)});
  execFileSync('powershell.exe', ['-NoProfile','-File',resolve('next/scripts/cancel-windows-installer.ps1'),String(cancel.pid)], {windowsHide:true,timeout:30_000,stdio:'inherit'});
  const cancelCode = await Promise.race([cancelled,delay(15_000).then(()=>{throw Error('Installer cancellation did not finish')})]);
  assert.equal(cancelCode,1,'Cancelling setup should return the cancellation code');
  assert(await exists(join(legacyProfile,'local-workspace','app.db')));
  assert(registryExists());
  await run(join(dir,'first.exe'),['/S','/D='+join(process.env.LOCALAPPDATA,'VaultorNextUnsupportedProbe')],2);
  assert(await exists(join(legacy,'Vaultor.exe')));
  assert(await exists(join(legacyProfile,'local-workspace','app.db')));
  assert.equal(old.child.exitCode,null);
  assert(registryExists());
  assert(!await exists(join(profile,'electron-replacement.txt')));
  console.log('Cancellation and the rejected target path retained the running Electron installation and its data.');
  execFileSync('reg.exe', ['delete', oldRegistry, '/f'], {windowsHide:true,stdio:'ignore'});
  assert(!registryExists());
}

try {await run(join(dir,'first.exe'), ['/S'])}
finally {
  if (locker) {
    const released = new Promise(done=>locker.once('exit',done));
    locker.stdin.end('\n');
    await released;
  }
}
old?.socket.close();
if (old) {
  await eventually(() => old.child.exitCode !== null, 'original Electron shut down');
  assert(!await exists(join(legacy,'Vaultor.exe')));
  assert(!await exists(join(legacyProfile,'local-workspace')));
  assert(!registryExists(), 'Old registration remains');
}
const receipt = await readFile(join(profile,'electron-replacement.txt'),'utf8');
if (predecessor === '0.26.0') {
  assert.match(receipt,/Reparse object retained:/);
  assert(await exists(join(legacyProfile,'Cache','External junction')));
  assert(receipt.includes(unexpected));
  assert.equal(await readFile(unexpected,'utf8'),'This file has no application ownership');
  if (locker) {
    assert(receipt.includes(lockedPath));
    assert.equal(await readFile(lockedPath,'utf8'),'Lock probe');
  }
} else assert.match(receipt,/Complete/);
const exe = join(install,'vaultor-next.exe');
assert(await exists(exe));
assert.equal(await readFile(linked,'utf8'),externalBytes);
assert.equal(sha(await readFile(backup)),sha(independentBytes));
const initialShell = registrationAndShortcuts();
assert.equal(initialShell.version, expectedVersion);
assert.equal(initialShell.uninstall, '"'+join(install,'uninstall.exe')+'"');
assert(initialShell.links.some(link => link.name === 'Vaultor Next' && link.target.toLowerCase() === exe.toLowerCase()));
assert(!initialShell.links.some(link => link.target.toLowerCase() === join(legacy,'Vaultor.exe').toLowerCase()));
console.log('Verified replacement registration, Start Menu shortcut and external file bytes.');
process.env.VAULTOR_QUALIFICATION_IMAGE=exe;
function installedPids() {
  const values=execFileSync('pwsh',['-NoProfile','-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='vaultor-next.exe'\" | Where-Object ExecutablePath -EQ $env:VAULTOR_QUALIFICATION_IMAGE | Select-Object -ExpandProperty ProcessId",
  ],{encoding:'utf8',windowsHide:true}).trim();
  return values ? values.split(/\s+/).map(Number) : [];
}
let payloadCase = 'tampered';
let feedNotes;
if (!expectedInstallerHash) {
  const nextPayload = await readFile(join(dir,'second.exe'));
  const nextSig = (await readFile(join(dir,'second.exe.sig'),'utf8')).trim();
  const untrustedSig = (await readFile(join(dir,'untrusted.sig'),'utf8')).trim();
  assert.notEqual(untrustedSig,nextSig);
  delete process.env.VAULTOR_QUALIFICATION_UPDATE_PORT;
  const withoutFeed = await attach(exe);
  await assert.rejects(()=>withoutFeed.invoke('stage_next_update'), /requires a loopback feed port/);
  console.log('The installed disposable updater refused a missing loopback feed port.');
  await withoutFeed.evaluate("setTimeout(()=>window.__TAURI_INTERNALS__.invoke('close_next',{quit:true}),10);true");
  await eventually(()=>installedPids().length===0, 'closed fixture without loopback configuration');
  withoutFeed.socket.close();
  const feed = createHttpServer((req,res)=>{
    if(req.url === '/vaultor-next-windows-update.json') {
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({
        version:'0.28.1',
        notes:feedNotes,
        platforms:{'windows-x86_64':{signature:payloadCase==='untrusted'?untrustedSig:nextSig,url:'http://127.0.0.1:'+feed.address().port+'/second.exe'}},
      }));
    } else if(req.url === '/second.exe') {
      const bytes = Buffer.from(nextPayload);
      if(payloadCase==='tampered') bytes[bytes.length - 1] ^= 1;
      res.end(bytes);
    } else {res.writeHead(404).end()}
  });
  await new Promise(done=>feed.listen(0,'127.0.0.1',done));
  feed.unref();
  process.env.VAULTOR_QUALIFICATION_UPDATE_PORT = String(feed.address().port);
}
const verifyDisposable32 = process.env.VAULTOR_VERIFY_DISPOSABLE_0320 === 'true';
const verifyHostGrants = verifyDisposable32 || process.env.VAULTOR_VERIFY_INSTALLED_HOST_GRANTS === 'true';
let disposableOffer='0.32.0';
let changedDownloads=0;
if (verifyDisposable32) {
  assert(expectedInstallerHash && expectedVersion==='0.32.0' && predecessor==='fresh');
  const bytes=await readFile(join(dir,'first.exe'));
  assert.equal(sha(bytes),expectedInstallerHash);
  const signature=(await readFile(join(dir,'exact-disposable.sig'),'ascii')).trim();
  const loopback=createHttpServer((req,res)=>{
    if(req.url==='/vaultor-next-windows-update.json') {
      res.setHeader('content-type','application/json');
      return res.end(JSON.stringify({version:disposableOffer,platforms:{'windows-x86_64':{
        url:'http://127.0.0.1:'+loopback.address().port+'/second.exe',signature
      }}}));
    }
    if(req.url==='/second.exe' && disposableOffer==='0.32.1') {
      const changed=Buffer.from(bytes);
      changed[changed.length-1]^=1;
      changedDownloads++;
      return res.end(changed);
    }
    res.writeHead(404).end();
  });
  await new Promise(done=>loopback.listen(0,'127.0.0.1',done));
  loopback.unref();
  process.env.VAULTOR_QUALIFICATION_UPDATE_PORT=String(loopback.address().port);
}
let app = await attach(exe);
const request = payload => app.invoke('workspace', {request:payload});
const transfer = payload => app.invoke('transfer',{request:payload});
const snapshot = await eventually(() => request({kind:'snapshot'}), 'fresh Rust workspace');
const normalize = path => path.replace(/^\\\\\?\\/,'').toLowerCase();
assert.equal(normalize(snapshot.path), normalize(workspacePath));
assert.equal((await request({kind:'list',collection:null})).items.length,0);
assert.deepEqual(await app.invoke('next_update_info'),[expectedVersion,true]);
console.log('Started the installed Next fixture with a fresh production-layout workspace.');
if (verifyDisposable32) {
  assert.equal(await app.invoke('stage_next_update'),null,'Equal version must not offer a reinstall');
  disposableOffer='0.31.0';
  assert.equal(await app.invoke('stage_next_update'),null,'Older manifest must not offer a downgrade');
  assert.equal(changedDownloads,0);
  disposableOffer='0.32.1';
  await assert.rejects(()=>app.invoke('stage_next_update'),/signature|verification/i);
  assert.equal(changedDownloads,1,'Changed payload must be downloaded and rejected at signature verification');
  await assert.rejects(()=>app.invoke('install_next_update',{version:'0.32.1'}),/verify the installer/i);
  assert.deepEqual(await app.invoke('next_update_info'),['0.32.0',true]);
  console.log('Installed disposable updater refused an equal version, a downgrade and changed bytes on loopback; no unverified installer was launched.');
}


const collection = await request({kind:'createCollection',name:'Retain this collection',parentId:null});
const note = await request({kind:'createNote',title:'Retain this note',collection:collection.id});
await request({kind:'save',id:note.id,title:note.title,revision:note.revision,content:doc('Saved in Next before updating')});
const saved = await request({kind:'read',id:note.id});
if (!expectedInstallerHash && predecessor === 'fresh') await verifyLinkedSaveRestart();
await request({kind:'draft',id:note.id,baseRevision:saved.revision,token:'qualification-2026',sequence:1,title:note.title,content:doc('Protected before updating')});
await request({kind:'setting',key:'theme',value:'dark'});
const sample = join(dir,'known-bytes.bin');
const payload = Buffer.from([7,15,127,255,0,2]);
await writeFile(sample,payload);
const preview = await transfer({op:'preview',paths:[sample],folder:false,collection:null});
const {id:taskId} = await transfer({op:'import',token:preview.token,separate:false});
const imported = await eventually(async () => (await transfer({op:'tasks'})).find(task=>task.id===taskId&&task.finished), 'managed file commitment');
  assert.equal(imported.state,'completed',JSON.stringify(imported));
const beforeBytes = (await request({kind:'list',collection:null})).items.find(item=>item.title==='known-bytes.bin');
assert(beforeBytes);
async function verifyManagedExport() {
  const exportFolder = join(external,'managed-original');
  const {id:exportId} = await transfer({op:'export',ids:[beforeBytes.id],destination:exportFolder,format:'original'});
  const exported = await eventually(async ()=>(await transfer({op:'tasks'})).find(task=>task.id===exportId&&task.finished),'exact managed export');
  assert.equal(exported.state,'completed');
  assert.equal(sha(await readFile(join(exportFolder,(await readdir(exportFolder))[0]))),sha(payload));
}
async function quitNext() {
  await app.evaluate("setTimeout(()=>window.__TAURI_INTERNALS__.invoke('close_next',{quit:true}),10);true");
  await eventually(()=>installedPids().length===0, 'Vaultor Next quit');
  app.socket.close();
}
async function verifyLinkedSaveRestart() {
  const sourcePath = join(external, 'linked-save-restart');
  await mkdir(sourcePath);
  const path = 'Draft.md';
  const file = join(sourcePath,path);
  const original = Buffer.from('Before saving\r\n');
  const firstBytes = Buffer.from('First protected edit\r\n');
  const secondBytes = Buffer.from('Second protected edit\r\n');
  const first = doc('First protected edit');
  const second = doc('Second protected edit');
  await writeFile(file,original);
  const source = data => request({kind:'linked',request:data});
  const registered = await source({op:'register',path:sourcePath});
  assert(registered.id,'Fixture linked root must be registered');
  const opened = await source({op:'open',source:registered.id,path});
  assert.equal(opened.editable,true,opened.reason);
  const id = opened.documentId;
  assert(id,'Fixture linked document must have a durable identity');
  const token = crypto.randomUUID();
  const protect = (base,sequence,content) => source({
    op:'protect',id,token,sequence,revision:base.revision,base:base.base,content,
  });
  const save = sequence => source({op:'save',id,token,sequence});

  const acknowledged = await protect(opened,1,first);
  assert.equal(acknowledged.sequence,1);
  assert.deepEqual(await readFile(file),original,'Protect must leave the source unchanged');
  await assert.rejects(()=>save(2), /Draft changed; protect the newest edits before Save/);
  assert.deepEqual(await readFile(file),original,'An unacknowledged sequence must leave the source unchanged');
  const published = await save(acknowledged.sequence);
  assert.notEqual(published.revision,opened.revision);
  assert.deepEqual(await readFile(file),firstBytes,'First Save must publish only the acknowledged bytes');

  // Capture the backup before the newer protected draft exists.
  const archive = join(dir,'linked-restore-fixture.vaultor');
  const awaitTask = async (operation,label) => {
    const {id:taskId}=await transfer(operation);
    return eventually(async()=>(await transfer({op:'tasks'})).find(task=>task.id===taskId&&task.finished),label);
  };
  const exported=await awaitTask({op:'archive',destination:archive},'linked restore fixture archive');
  assert.equal(exported.state,'completed',exported.error);
  const preview=await transfer({op:'inspectArchive',source:archive});
  assert.equal(preview.linkedDescriptors,1);
  assert.match(preview.manifestHash,/^[a-f0-9]{64}$/);

  assert.equal((await protect(published,2,second)).sequence,2);
  assert.deepEqual(await readFile(file),firstBytes,'Protecting the second edit must not publish it');
  await quitNext();
  app = await attach(exe);
  await eventually(() => request({kind:'snapshot'}), 'linked fixture workspace after restart');
  const recovered = await source({op:'recover',id});
  assert.equal(recovered.draft.token,token);
  assert.equal(recovered.draft.sequence,2);
  assert.equal(recovered.revision,published.revision);
  assert.deepEqual(recovered.content,second);
  assert.deepEqual(await readFile(file),firstBytes,'Restart and recovery must not publish the draft');

  const currentPath=(await request({kind:'snapshot'})).path;
  assert.equal(normalize(currentPath),normalize(workspacePath));
  const assertCurrent=async()=>{
    assert.equal(normalize((await request({kind:'snapshot'})).path),normalize(currentPath));
    const draft=await source({op:'recover',id});
    assert.deepEqual(draft.draft,recovered.draft);
    assert.equal(draft.revision,published.revision);
    assert.deepEqual(draft.content,second);
    assert.deepEqual(await readFile(file),firstBytes,'Restore must leave the linked original unchanged');
  };
  const restore = (destination,label) => awaitTask({
    op:'restore',source:archive,destination,manifestHash:preview.manifestHash,
  },label);
  const occupied=join(dir,'occupied-restore-target');
  const sentinel=Buffer.from('Existing folder sentinel\r\n');
  await mkdir(occupied);
  await writeFile(join(occupied,'sentinel.txt'),sentinel);
  const refused=await restore(occupied,'occupied restore refusal');
  assert.equal(refused.state,'failed');
  assert.match(refused.error,/new, nonexistent workspace folder/);
  assert.deepEqual(await readdir(occupied),['sentinel.txt']);
  assert.deepEqual(await readFile(join(occupied,'sentinel.txt')),sentinel);
  await assertCurrent();

  const sibling=join(dir,'restored-linked-fixture');
  const restored=await restore(sibling,'restore into clean sibling');
  assert.equal(restored.state,'completed',restored.error);
  assert.equal(normalize(restored.result.path),normalize(sibling));
  await assertCurrent();
  const openWorkspace=path=>request({kind:'open',path});
  await eventually(async()=>!(await transfer({op:'tasks'})).some(task=>['queued','running'].includes(task.state)),
    'Activity drained before opening restored workspace');
  const restoredWorkspace=await openWorkspace(sibling);
  assert.equal(normalize(restoredWorkspace.path),normalize(sibling));
  assert.deepEqual(await source({op:'sources'}),[],'Restored references must not gain linked-source authority');
  const archived=await source({op:'archived',workspace:restoredWorkspace.path,after:null});
  assert.deepEqual(archived.items.map(({id,label,path})=>({id,label,path})),
    [{id:published.id,label:'Linked Markdown',path}]);
  assert.equal(archived.next,null);
  assert.deepEqual(await readFile(file),firstBytes);
  await openWorkspace(currentPath);
  await assertCurrent();
  console.log('Archive restore: verified occupied target refusal, inactive linked reference, unchanged source bytes and preserved current draft.');

  const secondSave = await save(recovered.draft.sequence);
  assert.notEqual(secondSave.revision,published.revision);
  assert.deepEqual(await readFile(file),secondBytes,'Second explicit Save must publish the recovered bytes');
  assert(!(await source({op:'drafts'})).some(draft=>draft.id===id),'Second Save must clear its recovery entry');
  console.log('Linked Markdown: verified acknowledged bytes, draft recovery across restart, and exact second Save bytes.');
}

async function uninstallNext() {
  await run(join(install,'uninstall.exe'),['/S']);
  await eventually(async ()=>{
    if (await exists(exe)) return false;
    const shell = registrationAndShortcuts();
    return !shell.version && !shell.links.some(link => link.target.toLowerCase() === exe.toLowerCase());
  },'uninstaller removed the application, shortcut and registration');
  assert(await exists(join(workspacePath,'vaultor-next.json')));
}
async function verifyInstalledNotes() {
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const proposedBody = execFileSync('git', ['show', sourceCommit+':docs/desktop/releases/v'+expectedVersion+'.md'], {cwd:repo});
  const bundledBody = execFileSync('git', ['show', sourceCommit+':frontend/src/next/installed-release-notes/'+expectedVersion+'.txt'], {cwd:repo});
  assert.deepEqual(bundledBody, proposedBody, 'Bundled and proposed GitHub release notes must match');

  const network = {latency:0, downloadThroughput:-1, uploadThroughput:-1};
  await app.send('Network.emulateNetworkConditions', {...network, offline:true});
  try {
    await eventually(() => app.evaluate('navigator.onLine === false'), 'installed WebView offline');
    await app.evaluate(`[...document.querySelectorAll('details > summary')]
      .find(summary => summary.textContent.trim() === "What's New").click()`);
    const notes = await app.evaluate(`(() => {
      const panel = document.querySelector('details[open] section[aria-label="Installed release notes"]');
      return {
        heading:panel?.querySelector('h3')?.textContent,
        body:panel?.querySelector('p')?.textContent,
        history:panel?.querySelector('a')?.getAttribute('href')
      };
    })()`);
    assert.equal(notes.heading, 'Vaultor Next '+expectedVersion);
    // The Windows build can bundle CRLF from its checkout, while Git stores LF.
    assert.equal(notes.body?.replaceAll('\r\n', '\n'), proposedBody.toString('utf8').trim());
    assert.equal(notes.history, 'https://github.com/VaibhavPandit-09/vaultor-kb/releases');
  } finally {
    await app.send('Network.emulateNetworkConditions', {...network, offline:false});
  }
  console.log(JSON.stringify({sourceCommit, version:expectedVersion, installerSHA256:expectedInstallerHash,
    notesSHA256:sha(proposedBody), installedNotesOfflineWebView:true, historyLinkPresent:true}));
}
if (expectedInstallerHash) {
  if (predecessor === 'fresh' && process.env.VAULTOR_VERIFY_INSTALLED_HIGHLIGHTS_TRASH === 'true') {
    await qualifyInstalledHighlightsTrash({app:()=>app,request,eventually,doc,external,restart:async()=>{
      const oldPort=app.number;
      await quitNext();
      await eventually(()=>fetch('http://127.0.0.1:'+oldPort+'/json/version',{signal:AbortSignal.timeout(1000)})
        .then(()=>false,()=>true),'previous Highlights and Trash WebView shut down');
      app=await attach(exe);
    }});
  }
  if (expectedVersion === '0.29.4' || process.env.VAULTOR_VERIFY_INSTALLED_WRITING === 'true') {
    assert.equal(predecessor,'fresh');
    assert(verifyOfflineNotes,'Writing qualification requires offline notes');
    const network={latency:0,downloadThroughput:-1,uploadThroughput:-1};
    const goOffline=async()=>{
      await app.send('Network.emulateNetworkConditions',{...network,offline:true});
      await eventually(()=>app.evaluate('navigator.onLine === false'),'writing WebView offline');
    };
    await goOffline();
    try{
      await verifyInstalledWriting({app:()=>app,request,eventually,doc,includeW5:Boolean(process.env.VAULTOR_W5_SCREENSHOTS),restart:async()=>{
        await quitNext();
        app=await attach(exe);
        await eventually(()=>app.evaluate("Boolean(document.querySelector('[data-ready=true][data-session-ready=true]'))"),
          'reopened writing fixture workspace');
        await goOffline();
      }});
    }finally{
      await app.send('Network.emulateNetworkConditions',{...network,offline:false});
    }
  }
  if (predecessor === 'fresh' && process.env.VAULTOR_VERIFY_WORKSPACE_HIGHLIGHTS === 'true') {
    await verifyWorkspaceHighlights({app:()=>app,request,eventually,doc});
    const formattingProfile=join(dir,'w4-webview-'+crypto.randomUUID());
    await verifyInstalledFormatting({app:()=>app,request,eventually,restart:async()=>{
      const oldPort=app.number;
      await quitNext();
      // Closing the app can leave its WebView browser alive briefly. Read the new
      // debugger marker only after the previous loopback endpoint has stopped.
      await eventually(()=>fetch('http://127.0.0.1:'+oldPort+'/json/version',{signal:AbortSignal.timeout(1000)})
        .then(()=>false,()=>true),'previous W4 WebView shut down');
      app=await attach(exe,false,formattingProfile);
      await eventually(()=>app.evaluate("Boolean(document.querySelector('[data-ready=true][data-session-ready=true]'))"),
        'reopened formatting fixture workspace');
    }});
    if(process.env.VAULTOR_W5_SCREENSHOTS)await captureInstalledConsistency({app:()=>app,eventually,
      directory:process.env.VAULTOR_W5_SCREENSHOTS});
  }
  if (predecessor === 'fresh' && process.env.VAULTOR_VERIFY_INSTALLED_CONVERSION === 'true') {
    await qualifyInstalledConversion({app:()=>app,request,eventually,restart:async()=>{
      const oldPort=app.number;
      await quitNext();
      await eventually(()=>fetch('http://127.0.0.1:'+oldPort+'/json/version',{signal:AbortSignal.timeout(1000)})
        .then(()=>false,()=>true),'previous conversion WebView shut down');
      app=await attach(exe);
      await eventually(()=>app.evaluate("Boolean(document.querySelector('[data-ready=true][data-session-ready=true]'))"),
        'reopened conversion workspace');
    }});
  }
  if (expectedVersion === '0.29.2' && predecessor === 'fresh') {
    assert(verifyOfflineNotes, 'The 0.29.2 Highlights fixture also requires offline notes verification');
    await verifyInstalledHighlights({app:()=>app,request,eventually,doc,restart:async()=>{
      await quitNext();
      app = await attach(exe);
      await eventually(() => app.evaluate("Boolean(document.querySelector('[data-ready=true][data-session-ready=true]'))"),
        'reopened Highlights fixture workspace');
    }});
  }
  await eventually(() => app.evaluate("Boolean(document.querySelector('[data-ready=true][data-session-ready=true]'))"), 'installed Library');
  if (predecessor === 'fresh' && process.env.VAULTOR_VERIFY_PUBLIC_FEED === 'true') {
    assert.equal(await app.invoke('stage_next_update'),null);
    console.log('The exact installed app checked the public Next update channel and was current.');
  }
  await app.evaluate("document.querySelector('button[aria-label=Maximize]').click()");
  await eventually(() => app.evaluate("Boolean(document.querySelector('button[aria-label=\"Restore window\"]'))"), 'native maximize');
  await app.evaluate("document.querySelector('button[aria-label=\"Restore window\"]').click()");
  await eventually(() => app.evaluate("Boolean(document.querySelector('button[aria-label=Maximize]'))"), 'native window restore');
  const matches = await request({kind:'search',options:{query:'Saved in Next',content:true,collection:null,order:'title'}});
  assert(matches.items.some(row => row.id === note.id));
  await app.evaluate("document.querySelector('button[title=Settings]').click()");
  await app.evaluate("[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Application and Storage').click()");
  await eventually(() => app.evaluate(`document.body.innerText.split('\\n').some(line=>line.trim()===${JSON.stringify('Vaultor Next '+expectedVersion)}) && [...document.querySelectorAll('button')].some(button=>button.textContent.trim()==='Check for updates')`), 'installed version and update controls');
  if (expectedVersion === '0.29.3' && predecessor === 'fresh') {
    assert(verifyOfflineNotes, 'Settings qualification requires offline notes');
    await verifyInstalledSettings(app,eventually);
  }
  if (verifyOfflineNotes) await verifyInstalledNotes();
  await app.evaluate("document.querySelector('button[aria-label=\"Help with settings\"]').click()");
  await eventually(() => app.evaluate(`document.body.innerText.includes('Settings and keyboard commands') && document.querySelector('.help-platform')?.textContent.trim()===${JSON.stringify('Windows · Help '+expectedHelpVersion)}`), 'installed Help');
  const exportNote = await request({kind:'createNote',title:'Installed rich PDF fixture',collection:collection.id});
  const richContent = {type:'doc',content:[
    {type:'heading',attrs:{level:2},content:[{type:'text',text:'Installed heading'}]},
    {type:'paragraph',content:[{type:'text',text:'Greek Εξαγωγή',marks:[{type:'bold'}]}]},
  ]};
  await request({kind:'save',id:exportNote.id,title:exportNote.title,revision:exportNote.revision,content:richContent});
  const pdfFolder = join(external, 'installed-pdf');
  const {id:pdfId} = await transfer({op:'export',ids:[exportNote.id],destination:pdfFolder,format:'pdf'});
  const pdf = await eventually(async () => (await transfer({op:'tasks'})).find(task => task.id === pdfId && task.finished), 'installed PDF export');
  assert.equal(pdf.state,'completed',JSON.stringify(pdf));
  const pdfBytes = await readFile(join(pdfFolder,(await readdir(pdfFolder)).find(name => name.endsWith('.pdf'))));
  assert.equal(pdfBytes.subarray(0,5).toString(),'%PDF-');
  if (predecessor === 'fresh') {
    const hosting = command => app.invoke('hosting',{command});
    assert.equal((await hosting({op:'status'})).running,false);
    const identityDir=join(profile,'host-access');
    assert(!await exists(identityDir),'Fresh profile must leave host identity provisioning to the first Start');
    let approved;
    let approvedWorkspace;
    let originalIdentity;
    const openHost=async()=>{
      const host=await hosting({op:'start',address:'127.0.0.1:'+await port()});
      assert(host.running && !host.discoverable);
      const ca=await readFile(join(host.accessPath,'ca.pem'));
      assert.equal(sha(new X509Certificate(ca).raw),host.fingerprint);
      const call=(path,{method='GET',headers={},body}={})=>new Promise((done,fail)=>{
        const payload=body===undefined?undefined:JSON.stringify(body);
        const req=requestHttps('https://'+host.address+path,{ca,method,timeout:5000,headers:{
          ...headers,...(payload===undefined?{}:{'content-type':'application/json','content-length':Buffer.byteLength(payload)})
        }},async response=>{
          try{
            const chunks=[];
            for await (const chunk of response)chunks.push(chunk);
            done({status:response.statusCode,body:Buffer.concat(chunks).toString('utf8')});
          }catch(error){fail(error);}
        });
        req.on('error',fail);
        req.on('timeout',()=>req.destroy(Error('Local pinned HTTPS request timed out')));
        req.end(payload);
      });
      const descriptor=await call('/api/access/host');
      assert.equal(descriptor.status,200);
      assert.equal(JSON.parse(descriptor.body).hostId,host.hostId);
      assert.equal((await call('/api/next/v1/workspaces')).status,401);
      return {host,call};
    };
    const firstHost=await openHost();
    try {
      if (verifyHostGrants) {
        originalIdentity=[firstHost.host.hostId,firstHost.host.fingerprint];
        const {activeHint}=await hosting({op:'catalog'});
        assert.match(activeHint,/^[a-f0-9-]{36}$/i);
        approvedWorkspace=activeHint;
        const enrollment=await firstHost.call('/api/pairings',{method:'POST',body:{
          name:'Disposable Windows grant check',kind:'desktop',nonce:randomBytes(32).toString('hex'),
          fingerprint:firstHost.host.fingerprint
        }});
        assert.equal(enrollment.status,200,'Disposable enrollment');
        const pending=JSON.parse(enrollment.body);
        await hosting({op:'decide',id:pending.id,code:pending.code,approve:true});
        const completion=await firstHost.call('/api/pairings/'+pending.id+'/complete',{
          method:'POST',headers:{'X-Vaultor-Pairing':pending.secret},body:{}
        });
        assert.equal(completion.status,200,'Disposable pairing completion');
        approved=JSON.parse(completion.body);
        const headers={Authorization:'Bearer '+approved.credential};
        const workspacePath='/api/next/mobile/v1/workspace/identity';
        assert.equal((await firstHost.call(workspacePath,{headers})).status,403,'Pairing alone grants no workspace');
        await hosting({op:'grantPermissions',id:approved.deviceId,workspace:approvedWorkspace,
          read:true,write:false,manage:false});
        assert.equal((await firstHost.call(workspacePath,{headers})).status,200,'Explicit read grant is usable');
      }
    } finally {assert.equal((await hosting({op:'stop'})).running,false)}
    console.log('Installed loopback hosting passed pinned TLS and refused unauthenticated workspace access.');
    if (verifyHostGrants) {
      const oldPort=app.number;
      await quitNext();
      await eventually(()=>fetch('http://127.0.0.1:'+oldPort+'/json/version',{signal:AbortSignal.timeout(1000)})
        .then(()=>false,()=>true),'previous host WebView shutdown');
      app=await attach(exe);
      await eventually(()=>request({kind:'snapshot'}),'workspace after host restart');
      const secondHost=await openHost();
      try {
        assert.deepEqual([secondHost.host.hostId,secondHost.host.fingerprint],originalIdentity);
        assert.equal((await hosting({op:'catalog'})).activeHint,approvedWorkspace);
        const headers={Authorization:'Bearer '+approved.credential};
        const workspacePath='/api/next/mobile/v1/workspace/identity';
        const allowed=await secondHost.call(workspacePath,{headers});
        assert.equal(allowed.status,200,'Existing read grant survives app restart');
        assert.equal((await secondHost.call(workspacePath,{headers:{...headers,'X-Vaultor-Workspace':crypto.randomUUID()}})).status,
          403,'Grant does not include an unlisted workspace');
        const newNote=await secondHost.call('/api/next/v2/workspaces/'+approvedWorkspace+'/notes',{
          method:'POST',headers,body:{operationId:crypto.randomUUID(),title:'Disallowed disposable write'}
        });
        assert.equal(newNote.status,403,'Read-only grant remains read-only');
      } finally {assert.equal((await hosting({op:'stop'})).running,false)}
      console.log('Installed Windows host preserved its TLS identity and scoped read-only grant across a full app restart.');
    }
  }
  await quitNext();
  // An ordinary repeat install exercises the one-time receipt using the
  // exact candidate installer a second time.
  await run(join(dir,'first.exe'), ['/S']);
  app = await attach(exe);
  await eventually(() => request({kind:'snapshot'}), 'reinstalled Next workspace');
  assert.deepEqual(await app.invoke('next_update_info'),[expectedVersion,true]);
  assert.equal((await request({kind:'read',id:note.id})).content.content[0].content[0].text,'Saved in Next before updating');
  assert.equal((await request({kind:'readDraft',id:note.id})).content.content[0].content[0].text,'Protected before updating');
  assert.equal((await request({kind:'snapshot'})).settings.theme,'dark');
  await verifyManagedExport();
  assert.equal(await readFile(join(profile,'electron-replacement.txt'),'utf8'),receipt);
if (process.env.VAULTOR_VERIFY_LIST_ENDPOINT === 'true') {
  const title='Disposable list selection endpoint';
  const note=await request({kind:'createNote',title,collection:null});
  const t=(text,marks)=>({type:'text',text,...(marks?{marks}:{})});
  const p=(...content)=>({type:'paragraph',content});
  const li=(...content)=>({type:'listItem',content});
  const original={type:'doc',content:[{type:'orderedList',attrs:{start:7},content:[
    li(p(t('Before selection'))),
    li(p(t('First selected line'),{type:'hardBreak'},t('Marked second line',[
      {type:'link',attrs:{href:'https://example.invalid'}},
      {type:'highlight',attrs:{id:'endpoint-fixture',color:'green'}},
      {type:'textStyle',attrs:{color:'red'}},
    ])),{type:'bulletList',content:[li(p(t('Nested child')))]}),
    li(p(t('Untouched next item'))),
  ]},p()]};
  await request({kind:'save',id:note.id,title,revision:note.revision,content:original});
  const evaluate=s=>app.evaluate(s);
  const ready=()=>eventually(()=>evaluate("Boolean(document.querySelector('[data-ready=true][data-session-ready=true]'))"),'workspace ready');
  const row=`document.querySelector(${JSON.stringify(`[data-row-open="${note.id}"]`)})`;
  const editor=`document.querySelector(${JSON.stringify(`.next-pane[data-note-id="${note.id}"] .tiptap[contenteditable=true]`)})`;
  const menu='document.querySelector(\'[role="menu"][aria-label="Convert to"]\')';
  const bullet=`[...(${menu}?.querySelectorAll('[role=menuitem]')??[])].find(b=>b.textContent.trim()==='Bulleted list' && !b.disabled)`;
  const key=async(key,code,windowsVirtualKeyCode,modifiers=0,text)=>{
    const event={key,code,windowsVirtualKeyCode,modifiers};
    await app.send('Input.dispatchKeyEvent',text?{...event,type:'keyDown',text,unmodifiedText:text}:{...event,type:'rawKeyDown'});
    await app.send('Input.dispatchKeyEvent',{...event,type:'keyUp'});
  };
  const pointer=async(expr,description)=>{
    const pt=await eventually(()=>evaluate(`(()=>{
      const el=${expr};if(!el?.getClientRects().length || el.disabled)return false;
      const r=el.getBoundingClientRect(),x=Math.round(r.left+r.width/2),y=Math.round(r.top+r.height/2);
      return el.contains(document.elementFromPoint(x,y))&&{x,y};
    })()`),description);
    await app.send('Input.dispatchMouseEvent',{type:'mouseMoved',...pt});
    await app.send('Input.dispatchMouseEvent',{type:'mousePressed',...pt,button:'left',buttons:1,clickCount:1});
    await app.send('Input.dispatchMouseEvent',{type:'mouseReleased',...pt,button:'left',buttons:0,clickCount:1});
  };
  async function reopen(){
    await quitNext();
    app=await attach(exe);
    await ready();
    if(!(await evaluate(`Boolean(${editor})`))){
      const returnToLibrary=`document.querySelector('button[aria-label="Return to Library"]')`;
      if(await evaluate(`Boolean(${returnToLibrary}?.getClientRects().length)`)){
        await pointer(returnToLibrary,'return to the Library');
      }
      const library='[...document.querySelectorAll("button.sidebar-nav")].find(e=>e.textContent.trim()==="Library")';
      if(!(await evaluate(`Boolean(${row}?.getClientRects().length)`)) &&
         await evaluate(`Boolean(${library}?.getClientRects().length)`)){
        await pointer(library,'show the Library');
      }
      await pointer(row,'reopen fixture from the Library');
    }
    await eventually(()=>evaluate(`Boolean(${editor}?.editor)`),'installed editor loaded');
  }
  const json=()=>evaluate(`${editor}.editor.getJSON()`);
  const {isDeepStrictEqual}=await import('node:util');
  const saved=expected=>eventually(async()=>isDeepStrictEqual((await request({kind:'read',id:note.id})).content,expected),'exact editor structure saved');
  const select=async()=>{
    const expected=await evaluate(`(()=>{
      const e=${editor},view=e.editor.view;
      const start=e.querySelector(':scope > ol > li:nth-child(2) > p').firstChild;
      const end=e.querySelector(':scope > ol > li:nth-child(3) > p').firstChild;
      const range=document.createRange();range.setStart(start,3);range.setEnd(end,0);
      e.focus();const selected=getSelection();selected.removeAllRanges();selected.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return [view.posAtDOM(start,3),view.posAtDOM(end,0)];
    })()`);
    await eventually(()=>evaluate(`(()=>{
      const {from,to}=${editor}.editor.state.selection;return from===${expected[0]}&&to===${expected[1]};
    })()`),'exact partial selection through the next item boundary');
  };
  {
    await reopen();
    const baseline=await json();
    const [numbered,...remaining]=baseline.content;
    const split=(start,content)=>({...numbered,attrs:{...numbered.attrs,start},content});
    const expected={...baseline,content:[
      split(7,[numbered.content[0]]),
      {type:'bulletList',content:[numbered.content[1]]},
      split(9,[numbered.content[2]]),
      ...remaining,
    ]};
    for(const route of ['keyboard','pointer']){
      await select();
      if(route==='keyboard'){
        await key('F10','F10',121,8);
        await eventually(()=>evaluate(`Boolean(${bullet})`),'keyboard Convert to menu');
        await evaluate(`${bullet}.focus();true`);
        await key('Enter','Enter',13,0,'\r');
      }else{
        await pointer('document.querySelector(\'.next-editor-tools[data-selection=true] button[aria-label="Convert to"]\')','visible selection conversion button');
        await pointer(bullet,'Bulleted list menu item');
      }
      await eventually(async()=>isDeepStrictEqual(await json(),expected),route+' preserves unselected numbering, nested blocks, line break and marks');
      await saved(expected);
      if(route==='keyboard'){
        await key('z','KeyZ',90,2);
        await eventually(async()=>isDeepStrictEqual(await json(),baseline),'one Undo restores exact original');
        await saved(baseline);
      }
      console.log('List boundary route verified: '+route);
    }
    await reopen();
    assert.deepEqual(await json(),expected);
    assert.deepEqual(await evaluate(`[...${editor}.querySelectorAll(':scope > ol')].map(ol=>ol.start)`),[7,9]);
    console.log(JSON.stringify({listEndpoint:true,sourceCommit,installerSHA256:expectedInstallerHash,keyboard:true,pointer:true,
      oneUndo:true,exactNestedAndMarkedContent:true,savedAndReopened:true,numberedStarts:[7,9]}));
  }
}

  await quitNext();
  await uninstallNext();
  assert.equal(await readFile(linked,'utf8'),externalBytes);
  assert.equal(sha(await readFile(backup)),sha(independentBytes));
  console.log(JSON.stringify({predecessor, version:expectedVersion, sourceCommit, installerSHA256:expectedInstallerHash, exactColdReadback:true, repeatedInstallPreservedData:true, ordinaryUninstallPreservedWorkspace:true}));
  process.exit(0);
}
await assert.rejects(()=>app.invoke('stage_next_update'), /signature|verification/i);
payloadCase = 'untrusted';
await assert.rejects(()=>app.invoke('stage_next_update'), /signature|verification/i);
payloadCase = 'valid';
await eventually(() => app.evaluate("Boolean(document.querySelector('[data-ready=true][data-session-ready=true]'))"), 'installed Library before updater review');
const clickButton = name => app.evaluate(`(() => {
  const button = [...document.querySelectorAll('button')].find(button =>
    !button.disabled && button.textContent.trim() === ${JSON.stringify(name)});
  if (!button) return false;
  button.click();
  return true;
})()`);
await app.evaluate("document.querySelector('button[title=Settings]').click()");
await eventually(() => clickButton('Application and Storage'), 'installed Application and Storage section');

const readOffer = () => app.evaluate(`(() => {
  const section = document.querySelector('section[aria-label="Release notes for 0.28.1"]');
  if (!section) return null;
  return {
    paragraphs: [...section.querySelectorAll('p')].map(paragraph => paragraph.textContent),
    containsMarkup: Boolean(section.querySelector('strong, a')),
    canInstall: [...section.querySelectorAll('button')].some(button =>
      !button.disabled && button.textContent.trim() === 'Update and restart'),
  };
})()`);
await eventually(() => clickButton('Check for updates'), 'check from installed Windows Settings');
const missing = await eventually(readOffer, 'pre-install offer with absent notes');
assert(missing.canInstall);
assert(missing.paragraphs.includes('Release notes for this version are unavailable here.'));
const history = 'This screen shows notes for the target version only. For changes after 0.28.0 through 0.28.1, see GitHub Releases at https://github.com/VaibhavPandit-09/vaultor-kb/releases.';
assert(missing.paragraphs.includes(history), 'Unexpected missing-notes history: '+JSON.stringify(missing.paragraphs));

feedNotes = 'You can reopen saved fixture notes.\n<strong>Literal fixture text</strong>';
await eventually(() => clickButton('Check for updates'), 'refresh signed offer with target notes');
const withNotes = await eventually(async () => {
  const offer = await readOffer();
  return offer?.canInstall && offer.paragraphs.includes(feedNotes) && offer;
}, 'literal target-version notes before install');
assert(!withNotes.containsMarkup);
assert(withNotes.paragraphs.includes(history));
assert(!withNotes.paragraphs.includes('Release notes for this version are unavailable here.'));
assert.deepEqual(await app.invoke('next_update_info'), [expectedVersion,true]);
assert(installedPids().includes(app.child.pid));
console.log('Windows Settings showed the synthetic target notes as text and labeled the history fallback for absent notes.');
console.log('The installed updater refused changed bytes and an unrelated disposable signing key, then accepted the trusted fixture.');
const debugPort = app.number;
const previousPid = app.child.pid;
assert(await clickButton('Update and restart'));
await eventually(() => app.child.exitCode !== null, 'updater handed off to installer');
app.socket.close();
const relaunched = await eventually(()=>installedPids().find(pid=>pid!==previousPid),'installed updater relaunched the app');
try {
  const entries=await (await fetch('http://127.0.0.1:'+debugPort+'/json/list',{signal:AbortSignal.timeout(1000)})).json();
  if(!entries.some(target=>target.url.includes('next.html'))) throw Error('No inherited debugger target');
  app=await connect(debugPort,false);
} catch {
  // The installer can restart in the interactive shell environment without
  // inheriting the harness's debug flags. The observed PID proves relaunch.
  assert(installedPids().includes(relaunched));
  process.kill(relaunched);
  await eventually(()=>!installedPids().includes(relaunched),'disposable relaunch closed for readback');
  app=await attach(exe);
}
await eventually(() => request({kind:'snapshot'}), 'updated installed workspace');
assert.deepEqual(await app.invoke('next_update_info'),['0.28.1',true]);
assert.equal((await request({kind:'read',id:note.id})).content.content[0].content[0].text,'Saved in Next before updating');
assert.equal((await request({kind:'readDraft',id:note.id})).content.content[0].content[0].text,'Protected before updating');
assert.equal((await request({kind:'snapshot'})).settings.theme,'dark');
assert((await request({kind:'snapshot'})).collections.some(value=>value.id===collection.id));
await verifyManagedExport();
assert.equal(await readFile(linked,'utf8'),externalBytes);
assert.equal(sha(await readFile(backup)),sha(independentBytes));
assert.equal(await readFile(join(profile,'electron-replacement.txt'),'utf8'),receipt);
await quitNext();
await uninstallNext();
console.log(JSON.stringify({predecessor,originalInstallerSHA256:predecessors[predecessor],replacement:true,signedUpdate:true,tamperedUpdateRefused:true,untrustedSignatureRefused:true,missingFixtureFeedRefused:true,releaseNotesBeforeInstall:true,missingNotesHistory:true,linkedSaveRestart:predecessor==='fresh',archiveRestorePreservedDraft:predecessor==='fresh',protectedDraft:true,exactManagedBytes:true,externalFiles:true,ordinaryUninstallPreservedWorkspace:true}));
