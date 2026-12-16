import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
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

async function tap(expression, stage, button='left') {
  const point = await eventually(() => evaluate(`(()=>{const el=${expression};
    if(!el?.getClientRects().length||el.disabled)return false;
    el.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
    const r=el.getBoundingClientRect(),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
    return el.contains(document.elementFromPoint(x,y))&&{x,y};})()`), stage);
  if(button==='right'){
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point,button:'none',buttons:0});
    assert(await evaluate(`new Promise(resolve=>requestAnimationFrame(()=>resolve(
      Boolean((${expression})?.contains(document.elementFromPoint(${point.x},${point.y}))))))`),'Right-click target stable after pointer move');
    console.log('Right-click hit verified '+JSON.stringify(point));
  }
  await send('Input.dispatchMouseEvent', {type:'mousePressed', ...point, button, buttons:button==='right'?2:1, clickCount:1});
  await send('Input.dispatchMouseEvent', {type:'mouseReleased', ...point, button, buttons:0, clickCount:1});
}

async function key(key, windowsVirtualKeyCode, modifiers=0) {
  const input = {key, code:key, windowsVirtualKeyCode, modifiers};
  await send('Input.dispatchKeyEvent', key==='Enter'
    ? {...input,type:'keyDown',text:'\r',unmodifiedText:'\r'} : {...input,type:'rawKeyDown'});
  await send('Input.dispatchKeyEvent',{...input,type:'keyUp'});
}


const trigger = control('Filter resource type');
const active = expression => 'document.activeElement===(' + expression + ')';
const menu = 'document.querySelector(".next-context-menu[role=menu]")';
const title = 'vaultor-menu-fixture.png';
const row = label(title);
const more = label('Actions for '+title);
const closePreview = label('Close file preview');

try {
  await launch(workspace);
  const file=join(fixture,title);
  await writeFile(file,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQzDwCAAH9AU8Gr1pgAAAAAElFTkSuQmCC','base64'));
  const transfer=request=>invoke('transfer',{request});
  const preview=await transfer({op:'preview',paths:[file],folder:false,collection:null});
  assert(preview.token);
  const job=await transfer({op:'import',token:preview.token,separate:false});
  const imported=await eventually(async()=>(await transfer({op:'tasks'})).find(task=>task.id===job.id&&task.finished),'Import synthetic managed file');
  assert.equal(imported.state,'completed',imported.error);
  console.log('PASS synthetic image import completed');
  const library = `[...document.querySelectorAll('.sidebar-primary button.sidebar-nav')].find(button=>button.textContent.trim()==='Library')`;
  await tap(library,'Refresh the Library through its navigation button');
  await eventually(()=>evaluate(`Boolean((${row})?.getClientRects().length && document.querySelector('.next-library[aria-busy=false]'))`),'Imported file visible in settled Library');
  console.log('PASS imported file visible in Library without restart');
  await send('Emulation.setDeviceMetricsOverride',{width:900,height:900,deviceScaleFactor:1,mobile:false});
  await eventually(()=>evaluate(`(()=>{const t=${trigger},c=t?.querySelector('.lucide-chevron-down');
    if(innerWidth!==900||!c)return false;
    const b=c.getBoundingClientRect();
    return b.width>=8&&t.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));})()`),'Compact type dropdown cue');
  console.log('PASS 900px Library type dropdown cue visible and hit-tested');
  const failures=[];
  await evaluate(`window.menuTrace=[];
    for(const type of ['pointerdown','contextmenu','pointerup'])document.addEventListener(type,event=>{
      if(event.button!==2)return;
      const target=event.target;
      window.menuTrace.push({type,trusted:event.isTrusted,row:target.closest('[data-resource-id]')?.dataset.resourceId,
        label:target.closest('button')?.getAttribute('aria-label'),tag:target.tagName});
    },true)`);
  const expectedRow=await evaluate(`(${row}).dataset.rowOpen`);
  const right=()=>tap(row,'Right-click file row','right');
  const entries=[
    {name:'right-click baseline',source:row,open:right,context:true},
    {name:'three-dot',source:more,open:()=>tap(more,'Open file row Actions'),preview:true},
    {name:'right-click after preview',source:row,open:right,context:true,preview:true},
  ];
  let expected;
  for(const entry of entries){
   try {
    await evaluate('window.menuTrace.length=0');
    await entry.open();
    if(entry.context){
      const events=await evaluate(`new Promise(resolve=>requestAnimationFrame(()=>resolve(window.menuTrace)))`);
      console.log(entry.name+' events '+JSON.stringify(events));
      assert(events.some(event=>event.type==='contextmenu'&&event.trusted&&event.row===expectedRow),
        entry.name+' must deliver a trusted contextmenu event to the intended row');
    }
    await eventually(()=>evaluate(`Boolean((${menu})?.getClientRects().length)`),entry.name+' visible menu');
    console.log('PASS '+entry.name+' menu visible');
    const actions=await evaluate(`[...(${menu}).querySelectorAll('[role=menuitem]')].map(a=>a.textContent.trim())`);
    console.log(entry.name+' labels '+JSON.stringify(actions));
    assert(actions.includes('Open file')&&actions.includes('Open external copy')&&!actions.includes('Open note'));
    if(expected)assert.deepEqual(actions,expected);
    expected=actions;
    try {
      await eventually(()=>evaluate(`(${menu})?.contains(document.activeElement)`),entry.name+' focus inside menu');
      console.log('PASS '+entry.name+' initial focus');
    } finally {
      console.log(entry.name+' active '+JSON.stringify(await evaluate("document.activeElement?.outerHTML.slice(0,220)")));
    }
    await key('Escape',27);
    await eventually(()=>evaluate(`!(${menu})&&${active(entry.source)}`),entry.name+' Escape restores trigger');
    console.log('PASS '+entry.name+' Escape focus return');
    if(!entry.preview)continue;
    await entry.open();
    await tap(control('Open file'),'Choose Open file through '+entry.name);
    await eventually(()=>evaluate(`(()=>{const close=${closePreview};return Boolean(close?.getClientRects().length&&
      [...document.querySelectorAll('.preview-identity h3')].some(h=>h.textContent===${JSON.stringify(title)}));})()`),
      'Vaultor shows the imported file preview via '+entry.name);
    console.log('PASS '+entry.name+' action opened the imported file inside Vaultor');
    await tap(closePreview,'Close Vaultor file preview');
    await eventually(()=>evaluate(`new Promise(resolve=>requestAnimationFrame(()=>resolve(
      !(${closePreview})&&${active(entry.source)}&&Boolean((${row})?.getClientRects().length))))`),
      entry.name+' preview closed and Library trigger focused after render');
    console.log('PASS '+entry.name+' preview returned focus');
   } catch(error){
    failures.push({stage:entry.name,error:String(error)});
    console.error(JSON.stringify(failures.at(-1)));
    if(await evaluate(`Boolean(${menu})`))await key('Escape',27);
   }
  }
  assert.deepEqual(failures,[]);
  console.log(JSON.stringify({sourceCommit,installerSha256,matchingActions:expected,threeDot:true,rightClick:true,
    inAppPreviewBoth:true,escapeRestoredBoth:true,compactDropdownVisible:true}));
} finally {
  app?.socket?.close();
  const child=app?.child;
  if(child?.exitCode===null&&child.signalCode===null){
    console.log('Runner teardown: stopping only the owned fixture process; app Quit is outside this check');
    const exited=once(child,'exit',{signal:AbortSignal.timeout(10000)});
    child.kill();
    await exited;
  }
}
