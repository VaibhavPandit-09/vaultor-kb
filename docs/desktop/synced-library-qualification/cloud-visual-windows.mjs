import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Script } from 'node:vm';

const [install, fixture, sourceCommit, mode] = process.argv.slice(2);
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
      VAULTOR_NEXT_CLOUD_PROVIDER_TEST: mode === 'publisher-entry' ? '0' : '1',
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
// Intercept only this disposable renderer's OneDrive command responses. Native shell,
// editor, SQLite fixture and input handling remain real. No auth browser is started.
function installNativeReaderFixture(workspace) {
  const tauri = window.__TAURI_INTERNALS__;
  const urls = new Map(['onedrive_native_available','onedrive_native_library','onedrive_native_auth']
    .map(command => [tauri.convertFileSrc(command,'ipc'), command]));
  const realFetch = window.fetch.bind(window);
  const callFixture = request => tauri.invoke('cloud_provider_fixture', {workspace, request, provider:'oneDrive'});
  const state = window.__cloudLayoutFixture = { bound:false, outcome:'approved', requests:[], expire: () => callFixture({op:'fixtureExpireSession'}) };
  window.fetch = async (url, options) => {
    const command = urls.get(url);
    if (!command || options?.method !== 'POST') return realFetch(url, options);
    const reply = (value, ok=true) => new Response(JSON.stringify(value), {
      headers:{'Content-Type':'application/json','Tauri-Response':ok?'ok':'error'},
    });
    try {
      if (command === 'onedrive_native_available') return reply(true);
      const args = JSON.parse(options.body);
      if (args.workspace !== workspace) return reply('Unexpected qualification workspace.',false);
      if (command === 'onedrive_native_auth') {
        if (args.action !== 'connect') return reply('Unexpected qualification auth action.',false);
        const {pendingReturn} = await callFixture({op:'beginFixtureSignIn'});
        const result = await callFixture({op:'fixtureReturn',state:pendingReturn,outcome:state.outcome});
        state.bound ||= result.online;
        return reply({connected:result.online,message:result.connectionNotice ?? 'Personal OneDrive app folder verified.'});
      }
      if (!state.bound) return reply('Connect a disposable account first.',false);
      state.requests.push(args.request.op);
      const {online,pendingReturn,connectionNotice,...view} = await callFixture(args.request);
      return reply(view);
    } catch (error) {
      return reply(typeof error === 'string' ? error : 'The controlled response failed.',false);
    }
  };
  return true;
}

async function publisherEntry() {
  await launch();
  assert.equal(await invoke('cloud_provider_fixture_available'), false);
  assert.equal(await invoke('onedrive_native_available'), true);
  assert.equal(await invoke('google_drive_native_available'), true);
  for (const [provider, prompt] of [['OneDrive', 'Sign in with Microsoft'], ['Google Drive', 'Connect to Google Drive']]) {
    await tap(opener, 'Real Library sidebar setup entry');
    await tap(`[...document.querySelectorAll('[role="dialog"] label')].find(el=>el.textContent.trim()===${JSON.stringify(provider)})`, provider + ' choice');
    await tap(button('Continue'), 'Continue to native setup');
    await visibleText(prompt);
    assert.equal(await evaluate(`document.querySelector('[role="dialog"]')?.textContent.includes("Connect test account")`), false);
    await tap(label('Close modal'), 'Cancel before browser authorization');
    await eventually(() => evaluate(`!document.querySelector('[role="dialog"]')`), 'Setup closed');
  }
  await quit(false);
  console.log(JSON.stringify({sourceCommit, nativeSetup:['OneDrive','Google Drive'], fixture:false, authorizationStarted:false}));
}

async function nativeReaderJourney() {
  const initial = await launch();
  assert(initial.path);
  assert(await evaluate(`(${installNativeReaderFixture.toString()})(${JSON.stringify(initial.path)})`));
  const note = sidebarButton('From another tool.md');
  const status = value => eventually(() => evaluate(`document.querySelector(".next-synced-sidebar")?.textContent.includes(${JSON.stringify(value)})`),value);
  await tap(opener,'Real Library sidebar setup entry');
  await tap(`[...document.querySelectorAll('[role="dialog"] label')].find(el=>el.textContent.trim()==="OneDrive")`,'OneDrive choice');
  await tap(button('Continue'),'Continue to native account setup');
  await tap(button('Sign in with Microsoft'),'Approve controlled native-reader account');
  await tap(button('Open library'),'Open native-reader location');
  await openNote();
  await eventually(() => evaluate(`${editor}?.textContent.includes('An external tool wrote this Markdown file.')`),'Regular editor loaded');
  await tap(editor,'Focus regular note editor');
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'End',code:'End',windowsVirtualKeyCode:35,modifiers:2});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'End',code:'End',windowsVirtualKeyCode:35,modifiers:2});
  await send('Input.insertText',{text:' Windows native-reader local edit'});
  await tap(editorButton('Save locally'),'Save through regular note editor');
  await eventually(() => evaluate('document.querySelector(".next-synced-workspace")?.textContent.includes("Saved locally · Sync unavailable")'),'Saved offline status');
  await tap(label('Close synced note'),'Return to original folder');
  const journalRetained = await eventually(() => evaluate(`(!!(${note}) || !!(${label('Open folder Journal')})) && {preserved:!!(${note})}`),'Library returned after closing the editor');
  if (mode === 'native-after') assert.equal(journalRetained.preserved,true);
  if (!journalRetained.preserved) await tap(label('Open folder Journal'),'Restore Journal manually for baseline reconnect');
  await evaluate('window.__cloudLayoutFixture.expire().then(()=>true)');
  await tap(sidebarButton('Refresh files'),'Request refresh after controlled expiry');
  await status('Reconnect to refresh');
  await capture('windows-native-expired');
  const requestsBefore = await evaluate('window.__cloudLayoutFixture.requests.slice()');
  for (const [outcome,message] of [['cancelled','Sign-in cancelled.'],['differentAccount','This is a different account.'],['approved','Account reconnected.']]) {
    await evaluate(`window.__cloudLayoutFixture.outcome=${JSON.stringify(outcome)}`);
    await tap(sidebarButton('Reconnect account'),'Reconnect '+outcome);
    await status(message);
    if (outcome !== 'approved') {
      assert.equal(await evaluate("[...document.querySelectorAll('.next-synced-sidebar button')].filter(el=>el.textContent.trim()==='Reconnect account').length"),1);
      await capture('windows-native-'+outcome);
    }
  }
  assert.deepEqual(await evaluate('window.__cloudLayoutFixture.requests'),requestsBefore);
  assert(await evaluate(`!!(${note}) && document.querySelector('.next-synced-sidebar').textContent.includes('Journal')`));
  const geometry = await evaluate(`(()=> {
    const el=${note}, region=document.querySelector('.next-synced-sidebar');
    const r=el.getBoundingClientRect(), c=region.getBoundingClientRect();
    const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
    return {viewport:[innerWidth,innerHeight],scrollTop:region.scrollTop,note:[r.top,r.bottom],clip:[c.top,c.bottom],
      visible:r.top>=c.top&&r.bottom<=c.bottom&&el.contains(document.elementFromPoint(x,y)),focused:document.activeElement===el};
  })()`);
  console.log(JSON.stringify({sourceCommit,mode,journalRetained:journalRetained.preserved,geometry}));
  await capture('windows-native-'+mode);
  if (mode === 'native-after') {
    assert(geometry.visible,'The note needs sidebar scrolling after native reconnect');
    assert(geometry.focused,'Focus did not return to the original note');
    await evaluate(`(()=> {
      window.__cloudLayoutFixture.keyTrace=[];
      const target=${note};
      for (const event of ['keydown','keypress','click']) {
        target.addEventListener(event, e=>window.__cloudLayoutFixture.keyTrace.push({type:e.type,trusted:e.isTrusted}),{once:true});
      }
      return true;
    })()`);
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    const keyTrace = await evaluate('window.__cloudLayoutFixture.keyTrace');
    console.log(JSON.stringify({keyTrace}));
    assert(keyTrace.some(event=>event.type==='click'&&event.trusted),'Enter did not dispatch a trusted click on the focused note');
  } else {
    await tap(note,'Open the baseline note after measured reconnect');
  }
  await eventually(() => evaluate(`${editor}?.textContent.includes('Windows native-reader local edit')`),'Exact local edit reopened after reconnect');
  assert.equal(await evaluate(`!!(${editorButton('Sync now')})`),false);
  await capture('windows-native-pending-edit');
  if (mode === 'native-after') {
    await tap(label('Close synced note'),'Return from the pending edit');
    assert(await evaluate(`!!(${note})`));
    await evaluate("document.querySelector('.next-synced-location').style.zoom='125%'");
    await tap(note,'Reach the note at 125% sidebar content zoom');
    await eventually(() => evaluate(`${editor}?.textContent.includes('Windows native-reader local edit')`),'Exact edit at larger text');
    await tap(label('Close synced note'),'Return to the enlarged sidebar');
    const enlargedState = () => evaluate(`(()=> {
      const button=${note}, region=document.querySelector('.next-synced-sidebar');
      return {horizontalOverflow:region.scrollWidth-region.clientWidth,focus:document.activeElement===button,
        editorClosed:!document.querySelector('.next-synced-workspace .next-synced-note'),
        activeTag:document.activeElement?.tagName,
        zoom:getComputedStyle(document.querySelector('.next-synced-location')).zoom};
    })()`);
    try {
      await eventually(async () => {const state=await enlargedState(); return state.editorClosed && state.focus;},
        'Larger text editor closes and restores note focus');
    } finally {
      console.log(JSON.stringify({enlarged:await enlargedState()}));
      await capture('windows-native-large-text');
    }
    const enlarged = await enlargedState();
    assert.equal(enlarged.zoom,'1.25');
    assert(enlarged.horizontalOverflow<=1,'Enlarged sidebar requires horizontal scrolling');
  }
  await quit(false);
}
try {
  if (mode === 'publisher-entry') await publisherEntry();
  else if (mode?.startsWith('native-')) await nativeReaderJourney();
  else for (const [provider,prefix] of [['OneDrive','windows-onedrive'],['Google Drive','windows-drive']]) {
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
