import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { Script } from 'node:vm';

const [install, fixture, sourceCommit, installerSha256] = process.argv.slice(2);
assert.equal(process.platform, 'win32');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert(!process.env.VAULTOR_QUALIFICATION_UPDATE_PORT);
const workspace = join(fixture, 'workspace-a');
const firstEdit = '# My local draft\n\n![[literal]]\n';
const firstRemote = '# First independent remote edit\n';
const unseenRemote = '# Newer independent remote edit\n';
const credentialPattern = /ghu_disposable|ghr_disposable|synthetic_device|access_token|refresh_token|device_code/i;
let credentialInLogs = false;
const nativeRoot = join(fixture, 'synced-library-editor-qualification');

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
      ...process.env, VAULTOR_NEXT_WORKSPACE: root, VAULTOR_NEXT_SYNC_EDITOR_TEST: enabled ? '1' : '0',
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
const opener = label('Open Synced Library');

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

async function openNote(path) {
  await choose('next-sync-path', path);
  await eventually(() => evaluate("document.querySelector('#next-sync-path:enabled')?.value===" + JSON.stringify(path)
      + " && !!document.querySelector('#next-sync-markdown:enabled')"), 'Cached note ready');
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

function remoteBranch(branch) {
  const db = new DatabaseSync(join(nativeRoot, 'synced-library.sqlite3'), {readOnly: true});
  try {
    const rows = db.prepare('SELECT payload FROM github_mock_branches WHERE branch = ?').all(branch);
    assert.equal(rows.length, 1, 'one disposable branch record');
    const {revision, notes} = JSON.parse(rows[0].payload);
    return {revision, notes};
  } finally {
    db.close();
  }
}

// Inject a second writer and a lost reply at the existing synthetic provider boundary.
// This database exists only beneath the unique disposable runner directory.
function changeRemote(branch, change) {
  const db = new DatabaseSync(join(nativeRoot, 'synced-library.sqlite3'));
  try {
    db.exec('BEGIN IMMEDIATE');
    const rows = db.prepare('SELECT workspace, payload FROM github_mock_branches WHERE branch = ?').all(branch);
    assert.equal(rows.length, 1, 'one disposable branch record');
    const [row] = rows;
    const payload = JSON.parse(row.payload);
    change(payload);
    const result = db.prepare('UPDATE github_mock_branches SET payload = ? WHERE workspace = ? AND branch = ?')
      .run(JSON.stringify(payload), row.workspace, branch);
    assert.equal(result.changes, 1);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  return remoteBranch(branch);
}

function compete(body) {
  return changeRemote('review', state => {
    state.notes['plan.md'] = body;
    state.revision++;
  });
}

async function reviewCopies(remote) {
  const summary = '[...document.querySelectorAll(".next-sync-fixture summary")].find(e=>e.textContent.trim()==="Review cached repository copy")';
  if (!await evaluate('(' + summary + ')?.parentElement.open')) {
    await tap(summary, 'Show the repository version next to the local draft');
  }
  await eventually(() => evaluate("document.querySelector('.next-sync-fixture details[open] pre')?.textContent === " + JSON.stringify(remote)),
    'The exact repository copy is visible');
  assert.equal(await editor(), firstEdit);
}

async function keepLocal() {
  await tap(button('Keep my edit…'), 'Choose the saved local draft');
  await tap(button('Confirm keep local'), 'Confirm against the reviewed snapshot');
  await eventually(() => evaluate('!(' + button('Sync this note') + ').disabled'), 'Resolved draft is queued for explicit Sync');
}

async function approve() {
  await eventually(() => evaluate(`document.querySelector('[aria-label="GitHub device approval"]')?.textContent.includes("DEMO-CODE")`), 'Approval code');
  await checkPublicView();
  await tap(button('Approve simulated device'), 'Approve the fixture device');
  await eventually(() => evaluate("document.querySelector('.next-sync-fixture button')?.disabled && !document.querySelector('[aria-label=\"GitHub device approval\"]')"), 'Connected after simulated approval');
}

let snapshot;
async function checkPublicView() {
  const view = await invoke('synced_library_setup', {workspace:snapshot.path, request:{op:'status'}, connectionHandle:null});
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
  snapshot = await launch(workspace, false);
  assert.equal(await invoke('synced_library_setup_available'), false);
  assert.equal(await invoke('synced_library_fixture_available'), false);
  assert.equal(await evaluate('Boolean(' + opener + ')'), false);
  await quit(false);

  snapshot = await launch(workspace, true);
  assert.equal(await invoke('synced_library_fixture_available'), false);
  await tap(opener, 'Open the normal Synced Library from Library');
  await status('GitHub is disconnected.');
  await tap(button('Connect GitHub'), 'Start simulated device authorization');
  await approve();
  await tap(button('Load branches'), 'Load verified branches');
  await choose('next-sync-branch','review');
  await status('Selected branch: review');
  await tap(button('Pull'), 'Fill the review branch cache');
  await status('Cached notes refreshed.');
  await openNote('plan.md');
  assert.match(await editor(), /^# Review plan/);
  const review = remoteBranch('review');

  await edit(firstEdit);
  await tap(button('Save locally'), 'Persist the competing local Markdown edit');
  await status('Saved locally. Waiting to sync.');
  assert.deepEqual(remoteBranch('review'), review, 'local Save must not write remotely');

  const firstHead = compete(firstRemote);
  assert.equal(firstHead.revision, review.revision + 1);
  await tap(button('Sync this note'), 'Discover the first competing repository change');
  await status('The repository copy changed.');
  await reviewCopies(firstRemote);
  assert.deepEqual(remoteBranch('review'), firstHead, 'the first conflict must refuse to write');

  const unseenHead = compete(unseenRemote);
  assert.equal(unseenHead.revision, firstHead.revision + 1);
  await reviewCopies(firstRemote);
  await keepLocal();
  assert.deepEqual(remoteBranch('review'), unseenHead, 'resolving against the reviewed copy must not write');
  await tap(button('Sync this note'), 'Retry after the unseen repository change');
  await status('The repository copy changed.');
  await reviewCopies(unseenRemote);
  assert.deepEqual(remoteBranch('review'), unseenHead, 'explicit Sync must not overwrite an unseen change');
  console.log('Both conflict copies remained visible, and resolving the first did not overwrite the unseen second edit.');

  await keepLocal();
  assert.deepEqual(remoteBranch('review'), unseenHead, 'reviewing the latest conflict still must not write');
  changeRemote('review', state => { state.lose_reply = true; });
  await tap(button('Sync this note'), 'Accept a commit and lose its simulated reply');
  await status('Sync is unconfirmed. Pull or retry when available.');
  const accepted = {
    revision:unseenHead.revision + 1, notes:{...unseenHead.notes, 'plan.md':firstEdit}
  };
  assert.deepEqual(remoteBranch('review'), accepted);
  const previousEditor = (await checkPublicView()).note.session;
  await quit(true);

  snapshot = await launch(workspace, true);
  await tap(opener, 'Reopen the normal Library editor after restart');
  await status('Selected branch: review');
  await openNote('plan.md');
  await status('Saved locally. Waiting to sync.');
  assert.equal(await editor(), firstEdit);
  const recovered = await checkPublicView();
  assert.notEqual(recovered.note.session, previousEditor);
  assert.equal(recovered.note.conflict, null);
  assert.deepEqual(remoteBranch('review'), accepted, 'opening the pending note must not publish');

  await tap(button('Sync this note'), 'Retry the previously accepted write');
  await status('Sync confirmed.');
  await status('Showing the cached snapshot.');
  const confirmed = await checkPublicView();
  assert.equal(confirmed.note.conflict, null);
  assert.equal(confirmed.note.local, 'cached');
  assert.equal(await editor(), firstEdit);
  assert.deepEqual(remoteBranch('review'), accepted, 'the retry must not create another commit');
  assert.equal(remoteBranch('main').revision, 1);
  await quit(true);
  assert(!credentialInLogs, 'credential material appeared in native or WebView2 logs');
  console.log(JSON.stringify({sourceCommit,installerSha256,unconfiguredHidden:true,normalLibraryEditor:true,
    competingCopiesVisible:true,resolveIsLocal:true,unseenChangePreserved:true,lostConfirmationAccepted:true,
    restartRecovered:true,explicitRetryNoDuplicate:true,noFalseConflict:true,credentialsAbsent:true}));
} finally {
  app?.socket?.close();
  if (app?.child.exitCode === null) app.child.kill();
}
