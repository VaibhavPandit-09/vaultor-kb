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
const otherWorkspace = join(fixture, 'workspace-b');
const firstEdit = '# Offline fixture edit\n\n![[literal]]\n';
const newer = '# Protected after lost confirmation\n';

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
    const r=el.getBoundingClientRect(),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
    return el.contains(document.elementFromPoint(x,y))&&{x,y};})()`), stage);
  await send('Input.dispatchMouseEvent', {type:'mousePressed', ...point, button:'left', buttons:1, clickCount:1});
  await send('Input.dispatchMouseEvent', {type:'mouseReleased', ...point, button:'left', buttons:0, clickCount:1});
}

function status(text) {
  return eventually(() => evaluate('document.querySelector(".next-sync-fixture-status")?.textContent.includes(' + JSON.stringify(text) + ')'), text);
}

async function select(sample) {
  // A native select is changed with its standard DOM change event. Other controls use hit testing.
  await eventually(() => evaluate(`(()=>{const e=document.querySelector('#next-sync-sample');
    if(!e||e.disabled)return false;e.value=${JSON.stringify(sample)};
    e.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`), 'Choose fixture note');
  await eventually(() => evaluate("!document.querySelector('#next-sync-sample')?.disabled && !!document.querySelector('#next-sync-markdown')"), 'Fixture note ready');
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

  let snapshot = await launch(workspace, true);
  await tap(opener, 'Visible Library opt-in fixture');
  await select('plan');
  await status('Showing the cached snapshot.');
  console.log('Installed Library fixture hidden by default and available with explicit opt-in.');
  await tap('document.querySelector(".next-sync-fixture details summary")', 'Open Simulation controls');
  await tap(button('Simulate offline'), 'Simulate offline');
  await status('Offline simulation');
  await edit(firstEdit);
  await tap(button('Save locally'), 'Save offline');
  await status('Saved locally. Waiting to sync.');
  await quit(true);

  snapshot = await launch(workspace, true);
  await tap(opener, 'Reopen fixture from Library');
  await select('plan');
  await status('Offline simulation');
  await status('Saved locally. Waiting to sync.');
  assert.equal(await evaluate("document.querySelector('#next-sync-markdown').value"), firstEdit);
  console.log('Offline Save reopened with exact bytes after normal Quit.');
  await tap('document.querySelector(".next-sync-fixture details summary")', 'Open Simulation controls');
  await tap(button('Go online'), 'End offline simulation');
  await status('Local fixture available.');
  await tap(button('Lose next confirmation'), 'Arm lost confirmation');
  await tap(button('Sync fixture'), 'Attempt one fixture write');
  await status('Write unconfirmed');
  await edit(newer);
  await tap(button('Save locally'), 'Save newer protected draft');
  await status('Newer draft protected');
  await quit(true);

  snapshot = await launch(workspace, true);
  await tap(opener, 'Reopen after normal Quit');
  await select('plan');
  await status('Newer draft protected');
  assert.equal(await evaluate("document.querySelector('#next-sync-markdown').value"), newer);
  await tap(button('Sync fixture'), 'Replay expected remote bytes');
  await status('One fixture write confirmed');
  await status('Saved locally. Waiting to sync.');
  console.log('The newer protected draft survived restart and was queued after replay.');
  await tap('document.querySelector(".next-sync-fixture details summary")', 'Open Simulation controls');
  await tap(button('Add competing edit'), 'Make separate provider edit');
  await tap(button('Pull fixture'), 'Observe conflict through Pull');
  await status('The fixture copy changed');
  assert.equal(await evaluate("document.querySelector('#next-sync-markdown').value"), newer);
  await tap(button('Sync fixture'), 'Attempt to sync conflicting edit');
  await status('The fixture copy changed');

  const raw = request => invoke('synced_library_fixture', {workspace:snapshot.path, request});
  const stale = await raw({op:'open',sample:'plan'});
  await select('checklist');
  await status('Showing the cached snapshot.');
  await assert.rejects(() => raw({op:'save',session:stale.session,markdown:'# wrong note\n'}), /different editor or workspace/);
  console.log('Competing fixture edit preserved local text and a stale note session was refused.');
  const old = await raw({op:'open',sample:'checklist'});
  await quit(true);

  const second = await launch(otherWorkspace, true);
  await assert.rejects(() => raw({op:'save',session:old.session,markdown:'# wrong workspace\n'}), /active workspace changed/i);
  await tap(opener, 'Library in newly created workspace');
  await select('plan');
  await status('Showing the cached snapshot.');
  assert.match(await evaluate("document.querySelector('#next-sync-markdown').value"), /^# Project plan/);
  await assert.rejects(() => invoke('synced_library_fixture', {
    workspace:second.path, request:{op:'save',session:old.session,markdown:'# wrong session\n'},
  }), /different editor or workspace/);
  assert.match(await evaluate("document.querySelector('#next-sync-markdown').value"), /^# Project plan/);
  console.log('The new workspace opened its own sample and refused both stale requests.');
  await quit(true);

  console.log(JSON.stringify({sourceCommit,installerSha256,optIn:true,offlineReopen:true,protectedRestart:true,conflict:true,staleNote:true,staleWorkspace:true}));
} finally {
  app?.socket?.close();
  if (app?.child.exitCode === null) app.child.kill();
}
