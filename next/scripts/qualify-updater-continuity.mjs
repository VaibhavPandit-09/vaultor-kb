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
const credentialPattern = /access_token|refresh_token|device_code/i;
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
function installUpdateFixture() {
  const tauri=window.__TAURI_INTERNALS__;
  const commands=['next_update_info','check_next_update','download_next_update','install_next_update'];
  const urls=new Map(commands.map(command=>[tauri.convertFileSrc(command,'ipc'),command]));
  const realFetch=window.fetch.bind(window);
  const reply=(value,ok=true)=>new Response(JSON.stringify(value),{
    headers:{'Content-Type':'application/json','Tauri-Response':ok?'ok':'error'},
  });
  const fixture=window.__updateContinuity={downloadCount:0,installCount:0,started:false};
  window.fetch=async(url,options)=>{
    const command=urls.get(url);
    if (!command||options?.method!=='POST') return realFetch(url,options);
    if (command==='next_update_info') return reply(['0.33.5',true]);
    if (command==='check_next_update') return reply({id:42,version:'0.33.6',notes:'Disposable updater interaction fixture.'});
    if (command==='install_next_update') {
      fixture.installCount++;
      return reply('This fixture does not install software.',false);
    }
    fixture.downloadCount++;
    const {progress}=JSON.parse(options.body);
    const match=/^__CHANNEL__:(\d+)$/.exec(progress);
    if(!match)return reply('Fixture channel not available.',false);
    let index=0;
    fixture.started=true;
    fixture.progress=(received)=>{tauri.runCallback(Number(match[1]),{
      index:index++,message:{phase:'downloading',received,total:4096,elapsed_ms:received},
    });return true;};
    return new Promise(resolve=>{fixture.finish=()=>{
      tauri.runCallback(Number(match[1]),{index:index++,message:{phase:'verifying'}});
      tauri.runCallback(Number(match[1]),{index,end:true});
      resolve(reply(null));
      return true;
    };});
  };
  return true;
}

const settings='document.querySelector("button[title=Settings]")';
const dialog='document.querySelector(".settings-window")';
const pane='document.querySelector(".settings-content")';
const update='document.querySelector(".next-installation-controls")';
async function press(key,code) {
  const enter=key==='Enter';
  const event={key,code:key,windowsVirtualKeyCode:code};
  await send('Input.dispatchKeyEvent',enter?{...event,type:'keyDown',text:'\r',unmodifiedText:'\r'}:{...event,type:'rawKeyDown'});
  await send('Input.dispatchKeyEvent',{...event,type:'keyUp'});
}
async function size(width,height) {
  await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  await eventually(()=>evaluate(`innerWidth===${width}&&innerHeight===${height}`),'Settle viewport');
}
async function expectVisible(control) {
  await eventually(()=>evaluate(`(()=>{const el=${control}; if(!el)return false; const r=el.getBoundingClientRect();
    return ${pane}.scrollWidth<=${pane}.clientWidth+1&&el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  })()`),'Visible action without horizontal overflow');
}
async function capture(name) {
  const {data}=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
  await writeFile(join(fixture,name+'.png'),Buffer.from(data,'base64'));
}
async function open() {
  await evaluate(`${settings}.focus(); true`);
  await press('Enter',13);
  await eventually(()=>evaluate(`Boolean(${dialog})`),'Settings opens by keyboard');
}
async function close() {
  await press('Escape',27);
  await eventually(()=>evaluate(`!${dialog} && document.activeElement===${settings}`),'Escape closes Settings and restores opener focus');
}

try {
  const initial=await launch();
  assert(initial.path);
  assert(await evaluate(`(${installUpdateFixture.toString()})()`));
  await size(1050,780);
  await open();
  await tap(button('Application and Storage'),'Open application settings');
  await tap(button('Check for updates'),'Check for controlled update');
  await tap(button('Download update'),'Start controlled download');
  await eventually(()=>evaluate('window.__updateContinuity.started'),'Download IPC started');
  assert(await evaluate('window.__updateContinuity.progress(1024)'));
  await eventually(()=>evaluate(`${update}.querySelector('progress')?.value===1024`),'Initial download progress');
  await capture('progress-before-close');
  await close();
  assert(await evaluate('window.__updateContinuity.progress(2048)'));
  await open();
  await eventually(()=>evaluate(`${update}?.querySelector('progress')?.value===2048`),'Current download state on reopen');
  assert(!await evaluate(`Boolean(${button('Update and restart')})`));
  await expectVisible(button('Download update'));
  await capture('progress-after-reopen');
  await close();
  assert(await evaluate('window.__updateContinuity.finish()'));
  await size(1440,900);
  await open();
  await expectVisible(button('Update and restart'));
  await capture('ready-after-reopen');
  assert.equal(await evaluate('window.__updateContinuity.downloadCount'),1);
  assert.equal(await evaluate('window.__updateContinuity.installCount'),0);
  await close();
  await quit(false);
  assert(!credentialInLogs);
  console.log(JSON.stringify({sourceCommit,sizes:['1050x780','1440x900'],keyboard:true,downloads:1,installs:0}));
} finally {
  app?.socket?.close();
  if (app?.child.exitCode === null) app.child.kill();
}
