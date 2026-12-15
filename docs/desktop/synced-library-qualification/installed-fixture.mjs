import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Script } from 'node:vm';

const [install, fixture, sourceCommit, installerSha256] = process.argv.slice(2);
assert.equal(process.platform, 'win32');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert(!process.env.VAULTOR_QUALIFICATION_UPDATE_PORT);
const workspace = join(fixture, 'workspace-a');
const firstEdit = '# Offline fixture edit\n\n![[literal]]\n';
const branchEdit = '# Review branch edit\n';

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

try {
  await launch(workspace, false);
  assert.equal(await invoke('synced_library_fixture_available'), false);
  assert.equal(await evaluate('Boolean(' + opener + ')'), false);
  await quit(false);

  await launch(workspace, true);
  await tap(opener, 'Visible Library opt-in fixture');
  await status('Mock repository disconnected.');
  await choose('next-sync-repo', 'notesSandbox');
  await tap(button('Connect mock repository'), 'Connect selected sample repository');
  await status('Mock repository connected.');
  await choose('next-sync-branch', 'main');
  await select('plan');
  await status('Showing the cached snapshot.');
  assert.match(await evaluate("document.querySelector('#next-sync-markdown').value"), /^# Project plan/);
  console.log('Opened the sample repository and selected main through Library.');

  await simulation();
  await tap(button('Simulate offline'), 'Simulate offline');
  await status('Offline simulation');
  await edit(firstEdit);
  await tap(button('Save locally'), 'Save offline');
  await status('Saved locally. Waiting to sync.');
  await quit(true);

  await launch(workspace, true);
  await tap(opener, 'Reopen fixture from Library');
  await status('Offline simulation');
  assert.equal(await evaluate("document.querySelector('#next-sync-branch').value"), 'main');
  await select('plan');
  await status('Saved locally. Waiting to sync.');
  assert.equal(await evaluate("document.querySelector('#next-sync-markdown').value"), firstEdit);
  await tap(button('Disconnect'), 'Disconnect mock repository');
  await status('Mock repository disconnected.');
  assert.equal(await evaluate("document.querySelector('#next-sync-markdown').value"), firstEdit);
  await tap(button('Reconnect mock repository'), 'Reconnect mock repository');
  await status('Mock repository connected.');
  await simulation();
  await tap(button('Add competing edit'), 'Make separate mock GitHub edit');
  await tap(button('Sync fixture'), 'Sync local edit against competing repo edit');
  await status('The repository copy changed.');
  await tap('[...document.querySelectorAll(".next-sync-fixture summary")].find(b=>b.textContent.trim()==="Review cached repository copy")', 'Review the cached repo copy');
  const remote = await evaluate("document.querySelector('.next-sync-fixture details[open] pre')?.textContent");
  assert.match(remote, /^# Competing fixture edit/);
  assert.equal(await evaluate("document.querySelector('#next-sync-markdown').value"), firstEdit);
  console.log('Offline pending edit reopened, survived disconnect, and remained separate from the competing repository copy after reconnect.');

  await tap(button('Simulate revoked access'), 'Revoke mock GitHub access');
  await status('Mock access revoked.');
  assert.equal(await evaluate("document.querySelector('.next-sync-fixture details[open] pre')?.textContent"), remote);
  assert.equal(await evaluate("document.querySelector('#next-sync-markdown').value"), firstEdit);
  assert.equal(await evaluate(button('Sync fixture') + '.disabled'), true);
  await tap(button('Reconnect mock repository'), 'Restore mock access');
  await status('Mock repository connected.');
  await choose('next-sync-branch', 'review');
  await select('plan');
  await status('Showing the cached snapshot.');
  assert.match(await evaluate("document.querySelector('#next-sync-markdown').value"), /^# Review plan/);
  await edit(branchEdit);
  await tap(button('Save locally'), 'Save on review branch');
  await status('Saved locally. Waiting to sync.');
  await tap(button('Sync fixture'), 'Commit through mock GitHub on review branch');
  await status('One fixture write confirmed.');
  await status('Showing the cached snapshot.');
  await choose('next-sync-branch', 'main');
  await select('plan');
  await status('The repository copy changed.');
  assert.equal(await evaluate("document.querySelector('#next-sync-markdown').value"), firstEdit);
  console.log('Revoked access preserved both copies and a successful review-branch write left the main-branch draft unchanged.');
  await quit(true);
  console.log(JSON.stringify({sourceCommit,installerSha256,optIn:true,mockConnect:true,branchIsolation:true,
    offlinePendingReopen:true,reconnect:true,conflictReview:true,disconnectPreserved:true,
    revocationPreserved:true,conditionalMockWrite:true}));
} finally {
  app?.socket?.close();
  if (app?.child.exitCode === null) app.child.kill();
}
