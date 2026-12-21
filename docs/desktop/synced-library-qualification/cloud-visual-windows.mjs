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
const opener = '[...document.querySelectorAll(".next-sidebar button")].find(el=>el.textContent.trim()==="Set up synced storage")';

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
const sidebarButton = text => `[...document.querySelectorAll('.next-synced-sidebar button')].find(el=>el.textContent.trim()===${JSON.stringify(text)})`;
const editorButton = text => `[...document.querySelectorAll('.next-synced-workspace button')].find(el=>el.textContent.trim()===${JSON.stringify(text)})`;
const editor = 'document.querySelector(".next-synced-workspace .ProseMirror[contenteditable=true]")';
async function enter(provider, prefix, offline = false) {
  await tap(opener,'Real Library sidebar setup entry');
  await tap(`[...document.querySelectorAll('[role="dialog"] label')].find(el=>el.textContent.trim()===${JSON.stringify(provider)})`,provider + ' choice');
  await tap(button('Continue'),'Continue');
  if (offline) {
    await tap(button('Open saved library'),'Open saved library without account return');
    await eventually(() => evaluate('document.querySelector(".next-synced-sidebar")?.textContent.includes("Offline. Saved files are available.")'),'Offline sidebar');
    return;
  }
  await tap(button('Connect test account'),'Start test account approval');
  await tap(button('Cancel test sign-in'),'Cancel test account approval');
  await visibleText('Sign-in cancelled.');
  await tap(button('Connect test account'),'Restart test account approval');
  await tap(button('Approve test account'),'Approved test account returned');
  await visibleText('Library destination');
  await capture(prefix+'-destination');
  await tap(button('Open library'),'Open library in the real sidebar');
  await eventually(() => evaluate('!!document.querySelector(".next-synced-sidebar details") && !document.querySelector("[role=dialog]")'),'Library mounted outside setup');
}
async function reconnectInJournal(prefix) {
  const journal = () => eventually(() => evaluate(`!!(${sidebarButton('From another tool.md')})`),'Original nested location retained');
  const status = text => eventually(() => evaluate(`document.querySelector(".next-synced-sidebar")?.textContent.includes(${JSON.stringify(text)})`),text);
  await tap(label('Open folder Journal'),'Browse cached Journal before reconnect');
  await tap(sidebarButton('Simulate session expiry'),'Expire the controlled session');
  await status('Session expired. Saved files and local edits are still available.');
  assert.equal(await evaluate("[...document.querySelectorAll('.next-synced-sidebar button')].filter(el=>el.textContent.trim()==='Reconnect account').length"),1);
  await capture(prefix+'-expired');
  await tap(sidebarButton('Reconnect account'),'Reconnect from inside the Library');
  await tap(sidebarButton('Cancel test sign-in'),'Cancel without leaving Journal');
  await status('Sign-in cancelled.');
  await journal();
  await capture(prefix+'-cancelled');
  await tap(sidebarButton('Reconnect account'),'Restart account approval');
  await tap(sidebarButton('Return with a different account'),'Reject a different account');
  await status('This is a different account.');
  await journal();
  await tap(sidebarButton('Reconnect account'),'Reconnect the original account');
  await status('Test account approval');
  await capture(prefix+'-resume');
  await tap(sidebarButton('Approve test account'),'Approve original account');
  await status('Test account connected');
  await journal();
  assert.equal(await evaluate("document.querySelector('.next-synced-sidebar').textContent.includes('Files refreshed.')"),false);
  await capture(prefix+'-reconnected');
  await evaluate(`(${sidebarButton('From another tool.md')})?.scrollIntoView({block:'nearest',behavior:'instant'})`);
  await capture(prefix+'-folder');
}
async function openNote() {
  await tap(label('Open folder Journal'),'Expand Journal in the Library sidebar');
  await tap(sidebarButton('From another tool.md'),'Open the nested file from the sidebar');
}
try {
  for (const [provider,prefix] of [['OneDrive','windows-onedrive'],['Google Drive','windows-drive']]) {
    const initial = await launch();
    assert(initial.path);
    await enter(provider,prefix);
    await openNote();
    await eventually(() => evaluate(`${editor}?.textContent.includes('An external tool wrote this Markdown file.')`),'Regular note editor loaded the external Markdown');
    await capture(prefix+'-editor');
    await tap(editor,'Focus regular note editor');
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'End',code:'End',windowsVirtualKeyCode:35,modifiers:2});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:'End',code:'End',windowsVirtualKeyCode:35,modifiers:2});
    await send('Input.insertText',{text:' Local hosted edit '+prefix});
    await tap(editorButton('Save locally'),'Save through regular note editor');
    await eventually(() => evaluate('document.querySelector(".next-synced-workspace")?.textContent.includes("Saved locally · Sync unavailable")'),'Saved offline status');
    assert.equal(await evaluate(`!!(${editorButton('Sync now')})`),false);
    await quit(false);
    await launch();
    await tap('document.querySelector(".next-sidebar button[title=Settings]")','Open Settings to select the visual review theme');
    const theme = provider === 'OneDrive' ? 'Light' : 'OLED';
    const themeOption = `[...document.querySelectorAll('.next-settings [role="radio"]')].find(el=>el.textContent.trim()===${JSON.stringify(theme)})`;
    await tap(themeOption,'Apply '+theme);
    await eventually(() => evaluate(`(${themeOption})?.getAttribute("aria-checked")==="true" && document.querySelector(".settings-save-status")?.textContent==="Saved"`), 'Theme applied and saved');
    await tap(label('Close settings'),'Return to the Library');
    await enter(provider,prefix,true);
    await reconnectInJournal(prefix);
    await tap(sidebarButton('From another tool.md'),'Reopen the local draft from the same folder');
    await eventually(() => evaluate(`${editor}?.textContent.includes(${JSON.stringify('Local hosted edit '+prefix)})`),'Exact workspace edit after full process restart');
    await eventually(() => evaluate('document.querySelector(".next-synced-workspace")?.textContent.includes("Saved locally · Sync unavailable")'),'Pending edit did not claim upload');
    await capture(prefix+'-offline');
    await quit(false);
    console.log(JSON.stringify({sourceCommit,provider,normalSidebar:true,regularEditor:true,reconnectCancelAndWrongAccount:true,originalFolderReconnected:true,offlineSaveRestored:true,providerUpload:false}));
  }
  assert(!credentialInLogs);
} finally {
  app?.socket?.close();
  if (app?.child.exitCode === null) app.child.kill();
}
