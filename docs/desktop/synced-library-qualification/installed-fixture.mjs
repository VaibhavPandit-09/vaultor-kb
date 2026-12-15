import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { Script } from 'node:vm';

const [install, fixture, sourceCommit, installerSha256] = process.argv.slice(2);
assert.equal(process.platform, 'win32');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert(!process.env.VAULTOR_QUALIFICATION_UPDATE_PORT);
const workspace = join(fixture, 'workspace-a');
const firstEdit = '# Offline fixture edit\n\n![[literal]]\n';
const competingDraft = '# A second local draft\n\n- [ ] Pending review\n';
const credentialPattern = /ghu_disposable|ghr_disposable|synthetic_device|access_token|refresh_token|device_code/i;
let credentialInLogs = false;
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
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, VAULTOR_NEXT_WORKSPACE: root, VAULTOR_NEXT_SYNC_FIXTURE: enabled ? '1' : '0',
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1',
    },
  });
  app = {child};
  for (const stream of [child.stdout, child.stderr]) {
    let tail = '';
    stream.setEncoding('utf8');
    stream.on('data', chunk => {
      credentialInLogs ||= credentialPattern.test(tail + chunk);
      tail = (tail + chunk).slice(-64);
    });
  }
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
  socket.addEventListener('message', event => {
    const packet = JSON.parse(event.data);
    if (packet.method === 'Runtime.consoleAPICalled' || packet.method === 'Runtime.exceptionThrown') {
      credentialInLogs ||= credentialPattern.test(event.data);
    }
  });
  await send('Runtime.enable');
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
  await eventually(() => evaluate(`document.querySelector('#next-sync-sample:enabled')?.value===${JSON.stringify(sample)}
    && !!document.querySelector('#next-sync-markdown:enabled')`), 'Fixture note ready');
}

async function simulation() {
  const summary = '[...document.querySelectorAll(".next-sync-fixture summary")].find(b=>b.textContent.trim()==="Simulation controls")';
  if (!await evaluate('(' + summary + ')?.parentElement.open')) {
    await tap(summary, 'Open simulation controls');
  }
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

function remoteBranch(branch) {
  const db = new DatabaseSync(join(fixture, 'synced-library-github-fixture.sqlite'), {readOnly: true});
  try {
    const rows = db.prepare('SELECT payload FROM github_mock_branches WHERE branch = ?').all(branch);
    assert.equal(rows.length, 1, 'one disposable branch record');
    const {revision, notes} = JSON.parse(rows[0].payload);
    return {revision, notes};
  } finally {
    db.close();
  }
}

async function approve() {
  await eventually(() => evaluate(`document.querySelector('[aria-label="Simulated GitHub device approval"]')?.textContent.includes("DEMO-CODE")`), 'Approval code');
  await checkPublicView();
  await tap(button('Approve simulated device'), 'Approve the fixture device');
  await status('Mock repository connected.');
}

let snapshot;
async function checkPublicView() {
  const view = await invoke('synced_library_fixture', {workspace:snapshot.path, request:{op:'status'}, connectionHandle:null});
  assert(!credentialPattern.test(JSON.stringify(view)), 'credential material appeared in renderer reply');
  const renderedState = await evaluate(`JSON.stringify({
    fixture:document.querySelector('.next-sync-fixture')?.textContent,
    local:Object.entries(localStorage), session:Object.entries(sessionStorage)
  })`);
  assert(!credentialPattern.test(renderedState), 'credential material appeared in DOM or renderer storage');
  return view;
}

const editor = () => evaluate("document.querySelector('#next-sync-markdown').value");

try {
  snapshot = await launch(workspace, true);
  await tap(opener, 'Visible Library opt-in fixture');
  await status('Mock repository disconnected.');
  await choose('next-sync-repo', 'notesSandbox');
  await tap(button('Connect mock repository'), 'Start scoped simulated authorization');
  await approve();

  await choose('next-sync-branch', 'main');
  await select('plan');
  await status('Showing the cached snapshot.');
  const untouched = remoteBranch('main');
  assert.match(await editor(), /^# Project plan/);
  await choose('next-sync-branch', 'review');
  await select('plan');
  await status('Showing the cached snapshot.');
  const original = remoteBranch('review');
  assert.match(await editor(), /^# Review plan/);

  await simulation();
  await tap(button('Simulate offline'), 'Simulate offline');
  await status('Offline simulation');
  await edit(firstEdit);
  await tap(button('Save locally'), 'Save an offline edit');
  await status('Saved locally. Waiting to sync.');
  assert.deepEqual(remoteBranch('review'), original);
  await quit(true);

  snapshot = await launch(workspace, true);
  await tap(opener, 'Reopen Library from normal Quit');
  await status('Offline simulation');
  await select('plan');
  await status('Saved locally. Waiting to sync.');
  assert.equal(await editor(), firstEdit);
  await simulation();
  await tap(button('Go online'), 'Restore transport');
  await status('Mock repository connected.');
  await tap(button('Lose next refresh reply'), 'Interrupt the next native refresh response');
  await tap(button('Sync fixture'), 'Try to sync with the expired token');
  await status('Reconnect to sync.');
  assert.equal((await checkPublicView()).authorization.connectionHandle, null);
  assert.equal((await files()).length, 0);
  assert.deepEqual(remoteBranch('review'), original, 'failed refresh did not write');
  assert.equal(await editor(), firstEdit);
  assert.equal(await evaluate('(' + button('Sync fixture') + ').disabled'), true);
  await select('checklist');
  await status('Showing the cached snapshot.');
  assert.equal(await editor(), original.notes['checklist.md']);
  await quit(true);
  console.log('After a lost refresh reply, the draft remained queued, another cached note opened and no remote bytes changed.');

  snapshot = await launch(workspace, true);
  await tap(opener, 'Reopen Library without a grant');
  await status('Reconnect to sync.');
  await select('plan');
  await status('Saved locally. Waiting to sync.');
  assert.equal(await editor(), firstEdit);
  await tap(button('Reconnect mock repository'), 'Authorize the same scoped repository again');
  await approve();
  await status('Saved locally. Waiting to sync.');
  const reconnected = await checkPublicView();
  assert.equal(reconnected.branch, 'review');
  assert.equal(reconnected.note.markdown, firstEdit);
  assert.deepEqual(remoteBranch('review'), original, 'reauthorization did not write');
  await tap(button('Pull fixture'), 'Pull without publishing the queued edit');
  await eventually(() => evaluate('!(' + button('Sync fixture') + ').disabled'), 'Pull complete');
  assert.deepEqual(remoteBranch('review'), original, 'Pull did not write');

  await tap(button('Sync fixture'), 'Explicitly publish the queued edit');
  await status('One fixture write confirmed.');
  const published = remoteBranch('review');
  assert.deepEqual(published, {revision:original.revision + 1, notes:{...original.notes, 'plan.md':firstEdit}});
  assert.deepEqual(remoteBranch('main'), untouched);
  await tap(button('Sync fixture'), 'Retry after the confirmed write');
  await eventually(async () => (await checkPublicView()).note.attempt === 'none', 'Explicit retry complete');
  assert.deepEqual(remoteBranch('review'), published, 'retry did not duplicate the write');
  console.log('Reconnect and Pull did not publish. Explicit Sync changed only the selected branch, exactly once.');

  await edit(competingDraft);
  await tap(button('Save locally'), 'Preserve the newer local edit');
  await status('Saved locally. Waiting to sync.');
  await simulation();
  await tap(button('Add competing edit'), 'Commit a competing copy in the mock repository');
  const competing = remoteBranch('review');
  assert.equal(competing.revision, published.revision + 1);
  await tap(button('Sync fixture'), 'Attempt explicit sync of the competing edit');
  await status('The repository copy changed.');
  await tap('[...document.querySelectorAll(".next-sync-fixture summary")].find(b=>b.textContent.trim()==="Review cached repository copy")', 'Open conflict review');
  assert.equal(await evaluate("document.querySelector('.next-sync-fixture details[open] pre')?.textContent"), competing.notes['plan.md']);
  assert.equal(await editor(), competingDraft);
  assert.deepEqual(remoteBranch('review'), competing, 'conflict kept the competing remote version');
  assert.deepEqual(remoteBranch('main'), untouched);
  await checkPublicView();
  await quit(true);
  assert(!credentialInLogs, 'credential material appeared in native or WebView2 logs');
  console.log(JSON.stringify({sourceCommit,installerSha256,lostRefresh:true,cacheAndQueueAfterRestart:true,
    reconnectAndPullNoWrite:true,explicitWriteOnce:true,branchIsolation:true,explicitConflictReview:true,credentialsAbsent:true}));
} finally {
  app?.socket?.close();
  if (app?.child.exitCode === null) app.child.kill();
}
