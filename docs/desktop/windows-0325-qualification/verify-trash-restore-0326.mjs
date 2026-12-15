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

async function launch() {
  const profile = join(fixture, 'webview-' + crypto.randomUUID());
  await mkdir(profile);
  const child = spawn(join(install, 'vaultor-next.exe'), [], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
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
const control = name => `[...document.querySelectorAll('button,[role=menuitem]')].find(el =>
  el.getClientRects().length && (el.getAttribute('aria-label') || el.textContent.trim()) === ${JSON.stringify(name)})`;

async function tap(expression, stage) {
  const point = await eventually(() => evaluate(`(()=>{const el=${expression};
    if(!el?.getClientRects().length||el.disabled)return false;
    el.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
    const r=el.getBoundingClientRect(),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
    return el.contains(document.elementFromPoint(x,y))&&{x,y};})()`), stage);
  await send('Input.dispatchMouseEvent', {type:'mousePressed', ...point, button:'left', buttons:1, clickCount:1});
  await send('Input.dispatchMouseEvent', {type:'mouseReleased', ...point, button:'left', buttons:0, clickCount:1});
}

async function quit() {
  await tap(label('Application menu'), 'Open Application menu');
  const exited = once(app.child, 'exit', {signal: AbortSignal.timeout(20_000)});
  await tap('[...document.querySelectorAll("[role=menuitem]")].find(b=>b.textContent.trim()==="Quit Vaultor Next")', 'Normal visible Quit');
  const [code] = await exited;
  assert.equal(code, 0, 'Normal Quit exit code');
  app.socket.close();
  app = undefined;
}


async function key(key, windowsVirtualKeyCode, modifiers=0) {
  const input = {key, code:key, windowsVirtualKeyCode, modifiers};
  await send('Input.dispatchKeyEvent', key==='Enter'
    ? {...input,type:'keyDown',text:'\r',unmodifiedText:'\r'} : {...input,type:'rawKeyDown'});
  await send('Input.dispatchKeyEvent',{...input,type:'keyUp'});
}

const request = payload => invoke('workspace', {request:payload});
const dialog = 'document.querySelector("[role=dialog]")';
const row = id => 'document.querySelector(' + JSON.stringify('[data-row-open="' + id + '"]') + ')';
const active = expression => 'document.activeElement===(' + expression + ')';

async function review(id) {
  await eventually(() => evaluate('(' + row(id) + ')?.focus();' + active(row(id))), 'Target the disposable Trash row');
  await key('F10',121,8);
  await eventually(() => evaluate('Boolean(' + control('Restore resources') + ')'), 'Keyboard context menu Restore');
  await tap(control('Restore resources'), 'Activate Restore');
  await eventually(() => evaluate(`Boolean(${dialog}?.textContent.includes('Restore resources')
    && ${dialog}.contains(document.activeElement))`), 'Restore review contains keyboard focus');
}

try {
  const workspace = await launch();
  assert(workspace.path, 'Expected a production workspace snapshot');
  // The production installer resumes the earlier suite’s disposable workspace.
  const listIds = async () => (await request({kind:'list',collection:null})).items.map(item => item.id);
  const readTrash = () => request({kind:'search',options:{query:'',content:false,collection:null,order:'created',view:'trash'}});
  const baseline = await listIds();
  assert.deepEqual((await readTrash()).items, [], 'Trash must be empty before seeding the two notes');
  const first = await request({kind:'createNote',title:'Restore focus first',collection:null});
  const second = await request({kind:'createNote',title:'Restore focus next',collection:null});
  await request({kind:'organization',request:{op:'trash',ids:[first.id,second.id],restore:false}});
  await tap(control('Trash'), 'Open Trash from Library navigation');
  await review(first.id);
  await key('Escape',27);
  await eventually(() => evaluate('!'+dialog+' && '+active(row(first.id))), 'Escape restores original row focus');

  assert.deepEqual((await readTrash()).items.map(item=>item.id).sort(), [first.id,second.id].sort());
  await review(first.id);
  await tap(control('Confirm'), 'Confirm first restore');
  await eventually(() => evaluate('!'+dialog+' && !('+row(first.id)+') && '+active(row(second.id))),
    'Focus the remaining row after Restore');
  assert.deepEqual((await readTrash()).items.map(item=>item.id), [second.id]);

  await review(second.id);
  await tap(control('Confirm'), 'Confirm final restore');
  await eventually(() => evaluate('!'+dialog+' && !('+row(second.id)+') && '+active('document.querySelector("[data-list-focus]")')),
    'Focus the empty Trash list after Restore');
  assert.equal((await readTrash()).items.length, 0);
  assert.equal((await request({kind:'snapshot'})).path, workspace.path, 'Restore must stay in the same workspace');
  assert.deepEqual((await listIds()).sort(), [...baseline,first.id,second.id].sort(),
    'Both restored notes and all baseline notes must be present');
  await quit();
  console.log(JSON.stringify({sourceCommit,installerSha256,keyboardContext:true,escapeUnchanged:true,remainingRowFocused:true,emptyListFocused:true,restoredIdsVerified:true}));
} finally {
  app?.socket?.close();
  if (app?.child.exitCode === null) app.child.kill();
}
