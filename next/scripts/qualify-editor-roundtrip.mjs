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
const quoteButton="document.querySelector('.next-editor-tools[data-selection=true] button[aria-label=\"Convert to\"]')";
const paragraphs="[...document.querySelectorAll('[role=menuitem]')].find(el=>el.textContent.trim()==='Paragraphs (whole blocks or items)')";
async function key(key,code,windowsVirtualKeyCode,modifiers=0) {
  for(const type of ['rawKeyDown','keyUp'])await send('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode,modifiers});
}
async function open(id){
  await tap('document.querySelector('+JSON.stringify('button[data-row-open="'+id+'"]')+')','Open fixture from Library');
  await eventually(()=>evaluate(`Boolean(document.querySelector(${JSON.stringify(editor)}))`),'Managed editor ready');
}
const node=(type,text,marks)=>({type,content:[{type:'text',text,...(marks?{marks}:{})}]});
const capture=async name=>{
  const {data}=await send('Page.captureScreenshot',{format:'png'});
  await writeFile(join(fixture,name+'.png'),Buffer.from(data,'base64'));
};
try {
  await launch();
  const title='Disposable quote conversion';
  const content={type:'doc',content:[{type:'blockquote',content:[
    node('paragraph','Outside above'),
    {type:'heading',attrs:{level:2},content:[
      {type:'text',text:'First line',marks:[{type:'bold'}]},{type:'hardBreak'},
      {type:'text',text:'Second line',marks:[{type:'italic'}]},
    ]},
    node('paragraph','Outside below'),
  ]}]};
  const conversion=await request({kind:'createNote',title,collection:null});
  await request({kind:'save',id:conversion.id,title,revision:conversion.revision,content});
  const blank=await request({kind:'createNote',title:'Untitled note',collection:null});
  await quit(false);
  await launch();
  await open(conversion.id);
  assert(await evaluate(`(()=>{
    const ed=document.querySelector(${JSON.stringify(editor)});
    const heading=ed.querySelector('blockquote h2');
    ed.focus();
    getSelection().setBaseAndExtent(heading.querySelector('em').firstChild,11,heading.querySelector('strong').firstChild,0);
    document.dispatchEvent(new Event('selectionchange'));
    return true;
  })()`));
  await tap(quoteButton,'Open Convert to for the backward multiline selection');
  await tap(paragraphs,'Choose Paragraphs');
  await eventually(()=>evaluate(`(()=>{
    const ed=document.querySelector(${JSON.stringify(editor)}), p=ed.children[1], sel=ed.editor.state.selection;
    return ed.children[0].matches('blockquote') && ed.children[0].textContent==='Outside above' &&
      p.matches('p') && p.querySelector('strong').textContent==='First line' && p.querySelector('br') &&
      p.querySelector('em').textContent==='Second line' && ed.children[2].matches('blockquote') &&
      ed.children[2].textContent==='Outside below' && sel.anchor>sel.head && document.activeElement===ed;
  })()`),'Quote fragments, soft break, marks, and backward selection preserved');
  await capture('paragraph-quote-roundtrip');
  await key('z','KeyZ',90,2);
  await eventually(()=>evaluate(`(()=>{
    const ed=document.querySelector(${JSON.stringify(editor)});
    return ed.querySelectorAll(':scope > blockquote').length===1 && ed.querySelector('blockquote h2 br') &&
      ed.querySelector('blockquote').children.length===3;
  })()`),'One Undo restores the full quote and heading');
  await tap("[...document.querySelectorAll('.sidebar-nav')].find(el=>el.textContent.trim()==='Library')",'Return to Library after Undo');
  await open(blank.id);
  const titleButton='document.querySelector("button[data-note-title]")';
  const titleInput='document.querySelector("input[data-note-title]")';
  const readTitle=()=>request({kind:'read',id:blank.id});
  await tap(titleButton,'Open existing Untitled note title for editing');
  await key('a','KeyA',65,2);
  await key('Backspace','Backspace',8);
  assert(await evaluate(`${titleInput}?.value===''&&document.activeElement===${titleInput}`));
  await eventually(async()=>{
    const saved=await readTitle();
    return saved.revision>blank.revision&&saved.title==='Untitled note';
  },'Actual native autosave publishes while the empty input remains focused');
  assert(await evaluate(`${titleInput}?.value===''&&document.activeElement===${titleInput}`));
  await capture('focused-blank-title-after-native-save');
  await tap('document.querySelector('+JSON.stringify(editor)+')','Blur to the note body');
  assert(await evaluate(`!${titleInput}&&${titleButton}?.textContent==='Untitled note'`));
  await send('Input.insertText',{text:'Saved while the title is blank'});
  await eventually(async()=>JSON.stringify((await readTitle()).content).includes('Saved while the title is blank'),'Body saves with the fallback label');
  await tap(titleButton,'Reopen the blank title in the same session');
  assert(await evaluate(`${titleInput}?.value===''&&document.activeElement===${titleInput}`));
  await send('Input.insertText',{text:'Explicitly typed title'});
  await eventually(async()=>(await readTitle()).title==='Explicitly typed title','A typed title saves without losing focus');
  await key('Enter','Enter',13);
  await eventually(()=>evaluate(`${titleButton}?.textContent==='Explicitly typed title'`),'Confirm displays the saved title');
  await quit(false);
  assert(!credentialInLogs);
  console.log(JSON.stringify({sourceCommit,conversion:'native pointer menu and one Ctrl+Z',title:'native save with blank focus, blur, body save and typed title'}));
} finally {
  app?.socket?.close();
  if (app?.child.exitCode === null) app.child.kill();
}
