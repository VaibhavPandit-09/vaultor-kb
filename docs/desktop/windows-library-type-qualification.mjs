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

async function launch(root) {
  const profile = join(fixture, 'webview-' + crypto.randomUUID());
  await mkdir(profile);
  const child = spawn(join(install, 'vaultor-next.exe'), [], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, VAULTOR_NEXT_WORKSPACE: root,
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


const trigger = control('Filter resource type');
const search = 'document.querySelector(\'input[aria-label="Search items"]\')';
const popup = 'document.querySelector(\'.library-popover[aria-label="Filter resource type"]\')';
const active = expression => 'document.activeElement===(' + expression + ')';

const input = `document.querySelector('input[aria-label="Find a type"]')`;
const geometry = (width, label) => eventually(() => evaluate(`(()=>{
  const trigger=${trigger};
  const cue=trigger?.querySelector('.lucide-chevron-down[aria-hidden="true"]');
  const icon=trigger?.querySelector('.lucide-list-filter');
  if(innerWidth!==${width}||!cue||!icon||trigger.textContent.trim()!==${JSON.stringify(label)})return false;
  const bounds=trigger.getBoundingClientRect();
  const icons=[icon,cue].map(element=>element.getBoundingClientRect());
  const neighbours=[...trigger.parentElement.children].filter(element=>element!==trigger&&element.getClientRects().length);
  const overlap=neighbours.some(element=>{const r=element.getBoundingClientRect();
    return r.left<bounds.right-.5&&r.right>bounds.left+.5&&r.top<bounds.bottom-.5&&r.bottom>bounds.top+.5;});
  if(overlap||bounds.left<0||bounds.right>innerWidth||icons.some(r=>r.left<bounds.left||r.right>bounds.right||
    !trigger.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))))return false;
  return {width:innerWidth,label:trigger.textContent.trim(),icons:icons.map(r=>r.width),overlap};
})()`), 'Unobstructed type chooser at '+width+' '+label);

try {
  await launch(workspace);
  const checks = [];
  for (const width of [1440,900]) {
    await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
    const empty=await geometry(width,'');
    assert.deepEqual(empty.icons,[15,13]);
    await tap(trigger,'Open chooser by pointer');
    await eventually(()=>evaluate(active(input)),'Pointer opening focuses Find a type');
    await key('Escape',27);
    await eventually(()=>evaluate(`!(${popup}) && ${active(trigger)}`),'Escape closes and restores pointer trigger');
    await tap(search,'Focus the Library search field');
    for(let i=0;i<6&&!await evaluate(active(trigger));i++) await key('Tab',9);
    await eventually(()=>evaluate(active(trigger)),'Reach filter via Tab');
    await key('Enter',13);
    await eventually(()=>evaluate(active(input)),'Keyboard opening focuses Find a type');
    await key('Escape',27);
    await eventually(()=>evaluate(`!(${popup}) && ${active(trigger)}`),'Escape closes and restores keyboard trigger');
    await tap(trigger,'Open chooser to select a labeled type');
    await tap(control('Other files'),'Select Other files');
    const selected=await geometry(width,'Other files');
    assert.deepEqual(selected.icons,empty.icons,'Selected label must not shrink either icon');
    await tap(trigger,'Open chooser to clear the type');
    await tap(control('All types'),'Select All types');
    await geometry(width,'');
    checks.push({empty,selected});
  }
  await quit();
  console.log(JSON.stringify({sourceCommit,installerSha256,checks,pointer:true,keyboard:true,escapeReturned:true}));
} finally {
  app?.socket?.close();
  if (app?.child.exitCode === null) app.child.kill();
}
