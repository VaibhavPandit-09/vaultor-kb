import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Script } from 'node:vm';

const [install, fixture, sourceCommit] = process.argv.slice(2);
assert.equal(process.platform, 'win32');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert(!process.env.VAULTOR_QUALIFICATION_UPDATE_PORT);
const credentialPattern = /ghu_disposable|ghr_disposable|synthetic_device|access_token|refresh_token|device_code/i;
let credentialInLogs = false;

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
      ...process.env, VAULTOR_NEXT_WORKSPACE: join(fixture, 'workspace'),
      VAULTOR_NEXT_CLOUD_PROVIDER_TEST: '1',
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


const button = text => `[...document.querySelectorAll('[role="dialog"] button')].find(el=>el.textContent.trim()===${JSON.stringify(text)})`;
const visibleText = text => eventually(() => evaluate(`document.querySelector('[role="dialog"]')?.textContent.includes(${JSON.stringify(text)})`),text);
const capture = async name => {
  const result = await send('Page.captureScreenshot',{format:'png'});
  await writeFile(join(fixture, name+'.png'),Buffer.from(result.data,'base64'));
};
async function enter(offline = false) {
  await tap(opener,'Synced Library entry point');
  await tap(`[...document.querySelectorAll('[role="dialog"] label')].find(el=>el.textContent.trim()==='OneDrive')`,'OneDrive choice');
  await tap(button('Continue'),'Continue');
  if (offline) {
    await tap(button('Open saved library'),'Open saved library without account return');
    await visibleText('Offline. Saved files are available.');
    return;
  }
  await tap(button('Connect test account'),'Start test account approval');
  await tap(button('Cancel test sign-in'),'Cancel test account approval');
  await visibleText('Sign-in cancelled.');
  await tap(button('Connect test account'),'Restart test account approval');
  await tap(button('Approve test account'),'Approved test account returned');
  await visibleText('Apps/Vaultor');
  await capture('windows-destination');
  await tap(button('Open library'),'Open library');
}
try {
  const initial = await launch();
  assert(initial.path);
  await enter();
  await tap(label('Open folder Journal'),'Journal folder');
  await tap(button('From another tool.md'),'External file');
  const editor = 'document.querySelector("[role=dialog] textarea")';
  await eventually(() => evaluate(`${editor}?.value.includes('An external tool wrote this Markdown file.')`),'Externally added Markdown loaded');
  await capture('windows-external-file');
  await tap(editor,'Focus Markdown editor');
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:2});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:2});
  await send('Input.insertText',{text:'# Saved in the Windows fixture'});
  await tap(button('Save locally'),'Save offline');
  await visibleText('Saved locally. Changes waiting to sync.');
  await quit(true);
  await launch();
  await enter(true);
  await tap(button('Reconnect test account'),'Reconnect after restart');
  await tap(button('Return with a different account'),'Wrong account returned');
  await visibleText('This is a different account.');
  await tap(label('Open folder Journal'),'Journal reopened');
  await tap(button('From another tool.md'),'External file reopened');
  await eventually(() => evaluate(`${editor}?.value === '# Saved in the Windows fixture'`),'Exact offline edit after restart');
  await visibleText('Saved locally. Changes waiting to sync.');
  await capture('windows-offline-restored');
  await tap(button('Back to files'),'Return to offline library');
  await tap(button('Reconnect test account'),'Retry account connection');
  await tap(button('Approve test account'),'Original account returned');
  await visibleText('Test account connected');
  await tap(button('Refresh files'),'Refresh only after explicit action');
  await visibleText('Files refreshed.');
  await quit(true);
  assert(!credentialInLogs);
  console.log(JSON.stringify({sourceCommit,foregroundView:'Synced Library',offlineSaveRestored:true,protocol:'controlled Graph responses'}));
} finally {
  app?.socket?.close();
  if (app?.child.exitCode === null) app.child.kill();
}
