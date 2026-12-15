import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Script } from 'node:vm';

const [install, fixture, sourceCommit, installerSha256] = process.argv.slice(2);
assert.equal(process.platform, 'win32');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert(!process.env.VAULTOR_QUALIFICATION_UPDATE_PORT);
const workspace = join(fixture, 'workspace-a');
const firstEdit = '# Offline fixture edit\n\n![[literal]]\n';
const vaultDirectory = join(fixture, 'synced-library-qualification-credentials');

async function eventually(probe, stage, timeout = 25_000) {
  const deadline = Date.now() + timeout;
  let error;
  do {
    try {
      const result = await probe();
      if (result) return result;
    } catch (failure) {
      error = failure;
    }
    await delay(150);
  } while (Date.now() < deadline);
  throw new Error(stage + (error ? ': ' + error.message : ' timed out'));
}

let app;

async function launch(root, enabled) {
  const profile = join(fixture, 'webview-' + crypto.randomUUID());
  await mkdir(profile);
  const child = spawn(join(install, 'vaultor-next.exe'), [], {
    windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      ...process.env, VAULTOR_NEXT_WORKSPACE: root, VAULTOR_NEXT_SYNC_FIXTURE: enabled ? '1' : '0',
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1',
    },
  });
  app = {child};
  child.on('error', error => { app.startError = error; });
  let port;
  try {
    port = await eventually(async () => {
      if (app.startError) throw app.startError;
      const file = await readFile(join(profile, 'EBWebView', 'DevToolsActivePort'), 'utf8');
      return Number(file.split(/\r?\n/)[0]);
    }, 'WebView2 debug port', 60_000);
  } catch (failure) {
    let processStatus = null;
    if (child.pid) {
      try {
        const json = execFileSync('pwsh', ['-NoProfile','-Command',
          `Get-Process -Id ${child.pid} -ErrorAction SilentlyContinue | Select-Object Id,Responding,MainWindowTitle | ConvertTo-Json -Compress`
        ], {encoding:'utf8', timeout:7000, windowsHide:true}).trim();
        processStatus = json ? JSON.parse(json) : null;
      } catch {
        processStatus = 'unavailable';
      }
    }
    console.error(JSON.stringify({phase:'webview-startup', exitCode:child.exitCode, processStatus}));
    throw failure;
  }
  const target = await eventually(async () => {
    const response = await fetch('http://127.0.0.1:' + port + '/json/list', {signal: AbortSignal.timeout(2000)});
    if (!response.ok) return false;
    return (await response.json()).find(item => item.type === 'page' && /^https?:\/\/tauri\.localhost\/next\.html(?:[?#]|$)/.test(item.url));
  }, 'installed Vaultor renderer');
  const endpoint = new URL(target.webSocketDebuggerUrl);
  assert.equal(endpoint.origin, 'ws://127.0.0.1:' + port);
  const socket = new WebSocket(endpoint.href);
  app.socket = socket;
  const signal = AbortSignal.timeout(5000);
  await new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), {once: true});
    socket.addEventListener('open', resolve, {once: true, signal});
    socket.addEventListener('error', () => reject(new Error('WebView2 debugger connection failed')), {once: true, signal});
  });
  await eventually(() => evaluate("typeof window.__TAURI_INTERNALS__?.invoke === 'function' && document.querySelector('.next-shell')?.dataset.sessionReady==='true' && !!document.querySelector('.next-library[aria-busy=false]')"), 'Library ready');
  return invoke('workspace', {request: {kind: 'snapshot'}});
}

let sequence = 0;
function send(method, params = {}) {
  const id = ++sequence;
  const socket = app.socket;
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(6000);
    signal.addEventListener('abort', () => reject(new Error(method + ' timed out')), {once: true});
    socket.addEventListener('message', function response(event) {
      const packet = JSON.parse(event.data);
      if (packet.id !== id) return;
      socket.removeEventListener('message', response);
      if (packet.error || packet.result.exceptionDetails) {
        reject(new Error(packet.result?.exceptionDetails?.exception?.description ?? JSON.stringify(packet.error ?? packet.result.exceptionDetails)));
      } else {
        resolve(packet.result);
      }
    }, {signal});
    socket.send(JSON.stringify({id, method, params}));
  });
}

async function evaluate(expression) {
  new Script(expression);
  const response = await send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
  return response.result.value;
}

const invoke = (command, args = {}) => evaluate(
  'window.__TAURI_INTERNALS__.invoke(' + JSON.stringify(command) + ',' + JSON.stringify(args) + ')'
);
const label = text => 'document.querySelector(' + JSON.stringify('button[aria-label="' + text + '"]') + ')';
const button = text => '[...document.querySelectorAll(".next-sync-fixture button")].find(e=>e.textContent.trim()===' + JSON.stringify(text) + ')';
const opener = label('Open Synced Library fixture');

async function tap(expression, stage) {
  const point = await eventually(() => evaluate(`(()=>{const el=${expression};
    if(!el?.getClientRects().length||el.disabled)return false;
    el.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
    const r=el.getBoundingClientRect(),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
    return el.contains(document.elementFromPoint(x,y))&&{x,y};})()`), stage);
  await send('Input.dispatchMouseEvent', {type:'mousePressed', ...point, button:'left', buttons:1, clickCount:1});
  await send('Input.dispatchMouseEvent', {type:'mouseReleased', ...point, button:'left', buttons:0, clickCount:1});
}

function status(text) {
  return eventually(() => evaluate('document.querySelector(".next-sync-fixture-status")?.textContent.includes(' + JSON.stringify(text) + ')'), text);
}

async function choose(id, value) {
  // Native selects are changed with their standard DOM event. Other controls use hit testing.
  await eventually(() => evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(id)});
    if(!e||e.disabled||![...e.options].some(o=>o.value===${JSON.stringify(value)}))return false;
    e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`), 'Choose ' + value);
}

async function select(sample) {
  await choose('next-sync-sample', sample);
  await eventually(() => evaluate("!document.querySelector('#next-sync-sample')?.disabled && !!document.querySelector('#next-sync-markdown')"), 'Fixture note ready');
}

async function simulation() {
  await tap('[...document.querySelectorAll(".next-sync-fixture summary")].find(b=>b.textContent.trim()==="Simulation controls")', 'Open simulation controls');
}

async function edit(text) {
  await tap("document.querySelector('#next-sync-markdown')", 'Focus Markdown');
  await send('Input.dispatchKeyEvent', {type:'keyDown', key:'a', code:'KeyA', modifiers:2, windowsVirtualKeyCode:65});
  await send('Input.dispatchKeyEvent', {type:'keyUp', key:'a', code:'KeyA', modifiers:2, windowsVirtualKeyCode:65});
  await send('Input.insertText', {text});
  assert.equal(await evaluate("document.querySelector('#next-sync-markdown').value"), text);
}

async function quit(dialog) {
  if (dialog) {
    await tap(label('Close modal'), 'Close clean fixture');
    await eventually(() => evaluate("!document.querySelector('.next-sync-fixture')"), 'Fixture closed');
  }
  await tap(label('Application menu'), 'Open Application menu');
  const exited = once(app.child, 'exit', {signal: AbortSignal.timeout(20_000)});
  await tap('[...document.querySelectorAll("[role=menuitem]")].find(b=>b.textContent.trim()==="Quit Vaultor Next")', 'Normal visible Quit');
  const [code] = await exited;
  assert.equal(code, 0, 'Normal Quit exit code');
  app.socket.close();
  app = undefined;
}

async function files() {
  const entries = await readdir(vaultDirectory).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return entries.filter(file => /^[0-9a-f]{64}\.dpapi$/.test(file));
}

async function currentSeal() {
  const entries = await files();
  assert.equal(entries.length, 1, 'one disposable credential file');
  const bytes = await readFile(join(vaultDirectory, entries[0]));
  assert(bytes.length > 0);
  for (const marker of ['ghu_disposable','ghr_disposable','access_token','refresh_token']) {
    assert(!bytes.includes(Buffer.from(marker)), 'credential file contains readable token data');
  }
  return createHash('sha256').update(bytes).digest('hex');
}

const deviceCode = () => statusCode('DEMO-CODE');
function statusCode(text) {
  const selector = JSON.stringify('[aria-label="Simulated GitHub device approval"]');
  return eventually(() => evaluate('document.querySelector(' + selector + ')?.textContent.includes('
    + JSON.stringify(text) + ')'), text);
}

async function approve() {
  await deviceCode();
  await tap(button('Approve simulated device'), 'Approve the fixture device');
  await status('Mock repository connected.');
}

let snapshot;
const fixtureRequest = (request, connectionHandle = null) => invoke(
  'synced_library_fixture', {workspace:snapshot.path, request, connectionHandle}
);
async function checkPublicView() {
  const view = await fixtureRequest({op:'status'});
  const renderedReply = JSON.stringify(view);
  for (const field of ['access_token','refresh_token','device_code','synthetic_device','ghu_','ghr_']) {
    assert(!renderedReply.includes(field), 'credential material appeared in renderer reply');
  }
  return view;
}

try {
  await launch(workspace, false);
  assert.equal(await invoke('synced_library_fixture_available'), false);
  assert.equal(await evaluate('Boolean(' + opener + ')'), false);
  await quit(false);

  snapshot = await launch(workspace, true);
  await tap(opener, 'Visible Library opt-in fixture');
  await status('Mock repository disconnected.');
  await choose('next-sync-repo', 'notesSandbox');
  await tap(button('Connect mock repository'), 'Start simulated authorization');
  await deviceCode();
  await checkPublicView();
  await tap(button('Expire test code'), 'Expire the pending device code');
  await eventually(() => evaluate("document.body.textContent.includes('The approval code expired.')"), 'Expired status');
  assert.equal((await files()).length, 0);
  await tap(button('Reconnect mock repository'), 'Start a fresh code');
  await deviceCode();
  await tap(button('Cancel authorization'), 'Cancel the pending device code');
  await eventually(() => evaluate("document.body.textContent.includes('Authorization cancelled.')"), 'Cancelled status');
  assert.equal((await files()).length, 0);
  console.log('Expired and cancelled simulated codes produced no credential file.');

  await tap(button('Reconnect mock repository'), 'Start the approved attempt');
  await approve();
  const first = await checkPublicView();
  assert.match(first.authorization.connectionHandle, /^[0-9a-f-]{36}$/);
  const firstSeal = await currentSeal();
  await choose('next-sync-branch','main');
  await select('plan');
  await status('Showing the cached snapshot.');
  await simulation();
  await tap(button('Simulate offline'), 'Simulate offline');
  await status('Offline simulation');
  await edit(firstEdit);
  await tap(button('Save locally'), 'Save an offline edit');
  await status('Saved locally. Waiting to sync.');
  await quit(true);

  snapshot = await launch(workspace, true);
  await tap(opener, 'Reopen Library after normal Quit');
  await status('Offline simulation');
  await select('plan');
  await status('Saved locally. Waiting to sync.');
  assert.equal(await evaluate("document.querySelector('#next-sync-markdown').value"), firstEdit);
  const restored = await checkPublicView();
  assert.match(restored.authorization.connectionHandle, /^[0-9a-f-]{36}$/);
  assert.notEqual(restored.authorization.connectionHandle, first.authorization.connectionHandle);
  assert.equal(await currentSeal(), firstSeal, 'credential read did not rewrite stored bytes');
  await simulation();
  await tap(button('Go online'), 'Reconnect the simulated network');
  await status('Mock repository connected.');
  await assert.rejects(() => fixtureRequest({op:'pull',session:restored.note.session}, first.authorization.connectionHandle),
    /connection changed/i);
  await tap(button('Add competing edit'), 'Introduce a repository-side competing edit');
  await tap(button('Expire test access token'), 'Expire access while retaining its refresh grant');
  await tap(button('Sync fixture'), 'Refresh then observe competing edit');
  await status('The repository copy changed.');
  assert.notEqual(await currentSeal(), firstSeal, 'refresh must replace the DPAPI credential');
  await tap('[...document.querySelectorAll(".next-sync-fixture summary")].find(b=>b.textContent.trim()==="Review cached repository copy")', 'Review the competing copy');
  const remote = await evaluate("document.querySelector('.next-sync-fixture details[open] pre')?.textContent");
  assert.match(remote, /^# Competing fixture edit/);
  assert.equal(await evaluate("document.querySelector('#next-sync-markdown').value"), firstEdit);
  console.log('Current-user DPAPI restored the disposable grant on restart, stale handle was refused, and refresh replaced the ciphertext.');

  await tap(button('Simulate revoked access'), 'Simulate GitHub revoking the grant');
  await status('Mock access revoked.');
  assert.equal((await files()).length, 0);
  assert.equal((await checkPublicView()).authorization.connectionHandle, null);
  assert.equal(await evaluate("document.querySelector('#next-sync-markdown').value"), firstEdit);
  assert.equal(await evaluate("document.querySelector('.next-sync-fixture details[open] pre')?.textContent"), remote);
  await tap(button('Reconnect mock repository'), 'Start authorization again');
  await approve();
  await currentSeal();
  await tap(button('Disconnect'), 'Disconnect the mock repository');
  await status('Mock repository disconnected.');
  assert.equal((await files()).length, 0);
  assert.equal((await checkPublicView()).authorization.connectionHandle, null);
  assert.equal(await evaluate("document.querySelector('#next-sync-markdown').value"), firstEdit);
  assert.equal(await evaluate("document.querySelector('.next-sync-fixture details[open] pre')?.textContent"), remote);
  console.log('Revocation and explicit disconnect cleared the disposable credential and preserved both note versions.');
  await quit(true);
  console.log(JSON.stringify({sourceCommit,installerSha256,deviceApproval:true,expired:true,cancelled:true,
    dpapiRestart:true,refreshRotation:true,staleHandle:true,revoked:true,disconnectPreserved:true}));
} finally {
  app?.socket?.close();
  if (app?.child.exitCode === null) app.child.kill();
}
