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
      VAULTOR_NEXT_SYNC_EDITOR_TEST: 'discovery',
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
const opener = label('Set up Synced Library');

async function tap(expression, stage) {
  const point = await eventually(() => evaluate(`(()=>{const el=${expression};
    if(!el?.getClientRects().length||el.disabled)return false;
    el.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
    const r=el.getBoundingClientRect(),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
    return el.contains(document.elementFromPoint(x,y))&&{x,y};})()`), stage);
  await send('Input.dispatchMouseEvent', {type:'mousePressed', ...point, button:'left', buttons:1, clickCount:1});
  await send('Input.dispatchMouseEvent', {type:'mouseReleased', ...point, button:'left', buttons:0, clickCount:1});
  console.log('Reached: ' + stage);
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
const sidebarButton = text => `[...document.querySelectorAll('.next-synced-sidebar button')].find(el=>el.textContent.trim()===${JSON.stringify(text)})`;
const note = 'document.querySelector(".next-synced-note .tiptap")';
const capture = async name => {
  const result = await send('Page.captureScreenshot',{format:'png'});
  await writeFile(join(fixture, name+'.png'),Buffer.from(result.data,'base64'));
};
async function openNested() {
  const sidebarToggle = label('Toggle sidebar');
  if (await evaluate(`${sidebarToggle}?.getAttribute("aria-expanded")==="false"`)) {
    await tap(sidebarToggle, 'Open the Library sidebar using its visible toggle');
  }
  await eventually(()=>evaluate("document.querySelector('#workspace-sidebar')?.getAttribute('aria-hidden')==='false'"), 'Visible workspace navigation');
  if (!await evaluate("document.querySelector('.next-synced-location')?.open===true")) {
    await tap('document.querySelector(".next-synced-location>summary")','Expand connected library in sidebar');
  }
  await tap(label('Open folder Journal'),'Open Journal');
  await tap(label('Open folder Nested'),'Open Nested');
  await tap(sidebarButton('field-notes.md'),'Open nested Markdown in workspace');
  await eventually(()=>evaluate(`${note}?.textContent.includes("External")`),'Normal editor rendered formatted Markdown');
  assert(await evaluate("!document.querySelector('.next-sync-fixture') && !!document.querySelector('.next-synced-note strong')"));
}
try {
  const initial = await launch();
  assert(initial.path);
  await tap(opener,'Open Synced Library setup');
  await tap(button('Connect GitHub'),'Start simulated GitHub sign-in');
  await tap(button('Approve simulated device'),'Approve fixture device');
  await tap('[...document.querySelectorAll(".next-sync-repo-option")].find(node=>node.textContent.includes("disposable-user/notes-sandbox"))','Choose a granted disposable repository');
  await tap(button('Use repository'),'Confirm repository');

  await tap(button('Open library'),'Select normal library destination');
  // Selecting the destination also awaits its first cache refresh. The modal's
  // close control is still present, but the app intentionally defers dismissal
  // while that operation owns the connection.
  await eventually(()=>evaluate(`(() => {
    const dialog=document.querySelector('.next-sync-fixture');
    const settings=[...dialog?.querySelectorAll('button')??[]].find(el=>el.textContent.trim()==='Connection settings');
    return Boolean(settings && !settings.disabled && document.querySelector('.next-synced-location>summary'));
  })()`),'Initial destination and cache refresh settled');
  await tap(label('Close modal'),'Finish setup');
  await eventually(()=>evaluate("!document.querySelector('.next-sync-fixture')"),'Setup dialog actually closed');
  await openNested();
  for (const theme of ['light','dark']) {
    await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
    await eventually(()=>evaluate(`document.documentElement.dataset.theme===${JSON.stringify(theme)}`),`Apply ${theme} appearance`);
    await capture('windows-synced-note-'+theme);
  }
  await tap(note,'Focus normal editor');
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'End',code:'End',windowsVirtualKeyCode:35});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'End',code:'End',windowsVirtualKeyCode:35});
  await send('Input.insertText',{text:' locally edited'});
  await tap('[...document.querySelectorAll(".next-synced-note button")].find(el=>el.textContent.trim()==="Save locally")','Save in the outbox');
  await eventually(()=>evaluate('document.querySelector(".next-synced-note")?.textContent.includes("Changes waiting to sync")'),'Saved without publishing');
  await tap(label('Close synced note'),'Close the saved note');
  await eventually(()=>evaluate(`document.activeElement === ${sidebarButton('field-notes.md')}`),'Focus returned to the exact file row');
  await tap(sidebarButton('Connection settings'),'Open connection settings from the folder');
  await tap(button('Connection settings'),'Expand connection settings');
  await tap(button('Disconnect'),'Disconnect without clearing the outbox');
  await eventually(()=>evaluate(`!${button('Disconnect')}`),'Disconnect finished');
  await tap(label('Close modal'),'Return to the same folder');
  await tap(sidebarButton('Reconnect account'),'Reconnect from cached files');
  await tap(button('Approve simulated device'),'Approve the replacement grant');
  await eventually(()=>evaluate("!document.querySelector('.next-sync-fixture')"),'Grant validated and setup dismissed');
  await tap(sidebarButton('field-notes.md'),'Reopen the same cached file');
  await eventually(()=>evaluate(`${note}?.textContent.includes("locally edited") && document.querySelector(".next-synced-note")?.textContent.includes("Changes waiting to sync")`),'Reconnect preserved the exact queued edit');
  await tap(label('Close synced note'),'Close before restart');
  await quit(false);
  await launch();
  await openNested();
  await eventually(()=>evaluate(`${note}?.textContent.includes("locally edited")`),'Exact local edit after full restart');
  await tap('[...document.querySelectorAll(".next-synced-note button")].find(el=>el.textContent.trim()==="Sync now")','Publish by explicit action');
  await eventually(()=>evaluate('document.querySelector(".next-synced-note [role=status]")?.textContent.includes("Available offline")'),'Explicit sync acknowledged');
  await tap(label('Close synced note'),'Close the synchronized note');
  await quit(false);
  assert(!credentialInLogs);
  console.log(JSON.stringify({sourceCommit, nestedFile:true, nativeWorkspaceEditor:true, savedAfterRestart:true, explicitSync:true}));
} catch (failure) {
  if (app?.socket?.readyState === WebSocket.OPEN) {
    const state = await evaluate(`(() => {
      const summary=document.querySelector('.next-synced-location>summary');
      const sidebar=document.querySelector('#workspace-sidebar');
      const bounds=summary?.getBoundingClientRect();
      const top=bounds && document.elementFromPoint(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
      return {
        modal:Boolean(document.querySelector('[role=dialog]')),
        setup:Boolean(document.querySelector('.next-sync-fixture')),
        sidebarVisible:sidebar?.getAttribute('aria-hidden')==='false',
        location:Boolean(summary),
        summaryHit:Boolean(top && summary?.contains(top)),
        hitTag:top?.tagName,
        hitRole:top?.getAttribute('role'),
        viewport:[innerWidth,innerHeight],
      };
    })()`).catch(()=>null);
    console.log('Windows workflow state: '+JSON.stringify(state));
  }
  throw failure;
} finally {
  app?.socket?.close();
  if (app?.child.exitCode === null) app.child.kill();
}
