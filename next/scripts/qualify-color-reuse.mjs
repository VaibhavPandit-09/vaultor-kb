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
const request=request=>invoke('workspace',{request});
const editor='.next-pane .tiptap[contenteditable=true]';
const tools='.next-editor-tools[data-selection=true]';
const choose=kind=>'document.querySelector('+JSON.stringify(`${tools} button[aria-label="Choose ${kind} color"]`)+')';
const reuse=kind=>'document.querySelector('+JSON.stringify(`${tools} button[aria-label="Apply last ${kind} color"]`)+')';
const menuItem=color=>`[...document.querySelectorAll('[role=menuitemradio]')].find(el=>el.textContent.trim()===${JSON.stringify(color)})`;
async function key(key,code,windowsVirtualKeyCode,modifiers=0) {
  const printable=key==='Enter'?{text:'\r',unmodifiedText:'\r'}:{};
  for(const type of [key==='Enter'?'keyDown':'rawKeyDown','keyUp'])await send('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode,modifiers,...(type==='keyDown'?printable:{})});
}
const capture=async name=>{
  const {data}=await send('Page.captureScreenshot',{format:'png'});
  await writeFile(join(fixture,name+'.png'),Buffer.from(data,'base64'));
};
async function resize(width,height){
  await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  await eventually(()=>evaluate(`innerWidth===${width}&&innerHeight===${height}`),'Viewport settled');
}
async function select(target){
  assert(await evaluate(`(()=>{
    const ed=document.querySelector(${JSON.stringify(editor)});
    const walker=document.createTreeWalker(ed,NodeFilter.SHOW_TEXT);
    const nodes=[];while(walker.nextNode())nodes.push(walker.currentNode);
    const node=nodes.find(n=>n.textContent.includes(${JSON.stringify(target)})); if(!node)return false;
    const at=node.textContent.indexOf(${JSON.stringify(target)});
    ed.focus();getSelection().setBaseAndExtent(node,at,node,at+${target.length});
    document.dispatchEvent(new Event('selectionchange'));return true;
  })()`));
}
async function openPalette(kind){
  await eventually(()=>evaluate(`!!${choose(kind)} && !${choose(kind)}.disabled`),'Eligible palette trigger');
  assert(await evaluate(`${choose(kind)}.focus();document.activeElement===${choose(kind)}`));
  await key('Enter','Enter',13);
  await eventually(()=>evaluate(`Boolean(document.querySelector('[role="menu"][aria-label="Choose ${kind} color"]'))`),'Palette opens by keyboard');
}
try {
  await launch();
  const title='Disposable quick color reuse';
  const note=await request({kind:'createNote',title,collection:null});
  const content={type:'doc',content:[{type:'paragraph',content:[
    {type:'text',text:'Marked words',marks:[{type:'bold'},{type:'highlight',attrs:{id:'test-highlight',color:'green'}},{type:'textStyle',attrs:{color:'red'}}]},
    {type:'text',text:' Plain words for reuse.'},
  ]}]};
  await request({kind:'save',id:note.id,title,revision:note.revision,content});
  const original=await request({kind:'read',id:note.id});
  await quit(false);
  await launch();
  await resize(1028,780);
  await tap('document.querySelector('+JSON.stringify('button[data-row-open="'+note.id+'"]')+')','Open the saved color fixture');
  await eventually(()=>evaluate(`!!document.querySelector(${JSON.stringify(editor)})`),'Editor ready');
  await select('Marked words');
  for(const [kind,color,initial] of [['highlight','green','yellow'],['font','red','blue']]){
    await openPalette(kind);
    await eventually(()=>evaluate(`${menuItem(color)}?.getAttribute('aria-checked')==='true'`),'Palette reports the color already on the selection');
    await eventually(()=>evaluate(`document.querySelector('.next-color-quick-choice')?.textContent.includes(${JSON.stringify(initial)})`),'Original quick action label');
    if(kind==='highlight')await capture('before-matching-choice');
    await tap(menuItem(color),'Choose the already applied '+kind+' color');
    await eventually(()=>evaluate(`${reuse(kind)}?.getAttribute('aria-description')?.includes(${JSON.stringify(color)})`),'Quick action follows explicit choice');
    assert.equal((await request({kind:'read',id:note.id})).revision,original.revision);
  }
  await resize(760,680);
  await openPalette('highlight');
  await eventually(()=>evaluate("document.querySelector('.next-color-quick-choice')?.textContent.includes('green')"),'Matching color is visibly named at compact width');
  await capture('after-matching-choice-compact');
  await key('Escape','Escape',27);
  await eventually(()=>evaluate(`!document.querySelector('[role="menu"][aria-label="Choose highlight color"]')&&document.activeElement===${choose('highlight')}`),'Escape closes palette and restores its trigger');
  await select('Plain words');
  await tap(reuse('highlight'),'Apply the remembered green highlight at compact width');
  assert(await evaluate(`${reuse('font')}.focus();document.activeElement===${reuse('font')}`));
  await key('Enter','Enter',13);
  await eventually(()=>evaluate(`[...document.querySelectorAll(${JSON.stringify(editor+' mark[data-color=green]')})].some(el=>el.textContent==='Plain words'&&(!!el.querySelector('[data-color=red]')||!!el.closest('[data-color=red]')))`),'Independent colors apply to the new selection');
  await capture('reused-both-colors');
  await key('z','KeyZ',90,2);
  await eventually(()=>evaluate(`[...document.querySelectorAll(${JSON.stringify(editor+' mark[data-color=green]')})].some(el=>el.textContent==='Plain words'&&!el.querySelector('[data-color=red]')&&!el.closest('[data-color=red]'))`),'One Undo removes the font action but keeps the highlight');
  await quit(false);
  assert(!credentialInLogs);
  console.log(JSON.stringify({sourceCommit,widths:[1028,760],matchingChoiceNoDocumentChange:true,keyboardPaletteAndReuse:true,undo:true}));
} finally {
  app?.socket?.close();
  if (app?.child.exitCode === null) app.child.kill();
}
