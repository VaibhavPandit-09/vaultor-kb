import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {Script} from 'node:vm';

export async function measureStartup({dir,transfer,request,evaluate:inPage,send,eventually}) {
  const evaluate=source=>{new Script(source); return inPage(source);};
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQzDwCAAH9AU8Gr1pgAAAAAElFTkSuQmCC','base64');
  const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
  const body='Vaultor synthetic backup round trip, saved before export.';
  const source=(await request({kind:'snapshot'})).path;
  const archive=join(dir,'round-trip.vaultor');
  const restored=join(dir,'Restored workspace');
  const pane='document.querySelector(".next-pane[data-note-id]")';
  const editor=pane+'?.querySelector(".tiptap")';
  const button=(label,scope='document')=>`[...${scope}.querySelectorAll('button')].find(b=>b.getClientRects().length&&
    (b.getAttribute('aria-label')===${JSON.stringify(label)}||b.textContent.trim()===${JSON.stringify(label)}))`;
  const dialog='document.querySelector("[role=dialog]")';
  const click=async(expr,label)=>{
    console.log(JSON.stringify({step:label}));
    const pt=await eventually(()=>evaluate(`(()=>{const b=${expr};if(!b||b.disabled)return false;
      const r=b.getBoundingClientRect(),x=Math.round(r.left+r.width/2),y=Math.round(r.top+r.height/2);
      return b.contains(document.elementFromPoint(x,y))&&{x,y}})()`),label);
    await send('Input.dispatchMouseEvent',{type:'mousePressed',...pt,button:'left',buttons:1,clickCount:1});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',...pt,button:'left',buttons:0,clickCount:1});
  };
  const samePath=(a,b)=>a.replace(/^\\\\\?\\/,'').toLowerCase()===b.replace(/^\\\\\?\\/,'').toLowerCase();
  // Only the native file-dialog return values are automated. Other IPC goes to the installed backend.
  console.log(JSON.stringify({step:'install dialog transport adapter'}));
  await evaluate(`(()=>{
    const nativeFetch=window.fetch;
    const choices=[
      ['plugin:dialog|save','Export committed workspace',${JSON.stringify(archive)}],
      ['plugin:dialog|open','Restore workspace as new',${JSON.stringify(archive)}],
      ['plugin:dialog|open','Choose parent folder; output uses a new folder',${JSON.stringify(dir)}],
      ['plugin:dialog|open','Open Vaultor Next workspace',${JSON.stringify(source)}],
    ];
    window.__backupDialogs=[];
    window.fetch=async function(resource,options){
      const url=new URL(typeof resource==='string'?resource:resource.url,location.href);
      if(!((url.hostname==='ipc.localhost' && url.protocol==='http:') || url.protocol==='ipc:'))
        return nativeFetch.apply(this,arguments);
      const command=decodeURIComponent(url.protocol==='ipc:'?url.hostname:url.pathname.slice(1));
      if(!command.startsWith('plugin:dialog|'))return nativeFetch.apply(this,arguments);
      const title=JSON.parse(options.body)?.options?.title;
      const next=title==='Open Vaultor Next workspace' && window.__backupFallback
        ? ['plugin:dialog|open',title,${JSON.stringify(restored)}]
        : choices.shift();
      if(window.__backupFallback && title==='Open Vaultor Next workspace')window.__backupFallback=false;
      window.__backupDialogs.push([command,title]);
      const matches=next&&command===next[0]&&title===next[1];
      return new Response(JSON.stringify(matches?next[2]:'Harness received an unexpected dialog request'),{
        headers:{'Content-Type':'application/json','Tauri-Response':matches?'ok':'error'}
      });
    };
    if(window.fetch===nativeFetch)throw new Error('Harness could not install dialog adapter');
    return true;
  })()`);
  await click(button('New note'),'New note');
  await click(editor,'focus new note');
  await send('Input.insertText',{text:body});
  const pasted=await evaluate(`(()=>{const data=new DataTransfer();
    data.items.add(new File([Uint8Array.from(${JSON.stringify([...png])})],'backup-fixture.png',{type:'image/png'}));
    return !${editor}.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  })()`);
  assert.equal(pasted,true,'Editor handled the pasted image');
  await click(button('Prepare images',dialog),'Add image → Prepare images');
  await click(button('Insert ready images',dialog),'Add image → Insert ready images');

  const inspect=async phase=>{
    const image=await eventually(()=>evaluate(`(()=>{const edit=${editor},img=edit?.querySelector('img');
      return img?.complete&&img.naturalWidth>0&&{width:img.naturalWidth,height:img.naturalHeight,
      text:[...edit.querySelectorAll('p')].map(p=>p.textContent).join(''),src:img.src,id:${pane}.dataset.noteId};})()`),'rendered image and note: '+phase);
    assert.equal(image.text,body);
    assert.deepEqual([image.width,image.height],[1,1]);
    const note=await request({kind:'read',id:image.id});
    const attachment=note.content.content?.find(node=>node.type==='image');
    assert(attachment?.attrs?.resourceId,'Expected saved managed image association');
    const bytes=await evaluate(`window.__TAURI_INTERNALS__.invoke('resource_bytes',
      {id:${JSON.stringify(attachment.attrs.resourceId)}}).then(bytes=>Array.from(new Uint8Array(bytes)))`);
    assert.equal(hash(Buffer.from(bytes)),hash(png));
    console.log(JSON.stringify({phase,id:image.id,width:image.width,height:image.height,sha256:hash(png)}));
    return image.id;
  };
  const id=await evaluate(`${pane}.dataset.noteId`);
  const save={key:'s',code:'KeyS',windowsVirtualKeyCode:83,modifiers:2};
  await send('Input.dispatchKeyEvent',{type:'rawKeyDown',...save});
  await send('Input.dispatchKeyEvent',{type:'keyUp',...save});
  const saved=await eventually(async()=>{
    const note=await request({kind:'read',id});
    return JSON.stringify(note.content).includes(body)&&note.content.content?.some(n=>n.type==='image')&&note;
  },'Ctrl+S committed body and image');
  assert.equal(await inspect('original before export'),id);
  const title=saved.title;
  const showTransfer=async label=>{
    await click(button('Import and transfers'),'Import and transfers');
    await click(button(label),label);
    await click(button('Continue',dialog),label+' → Continue');
  };
  const task=async kind=>{
    const result=await eventually(async()=>(await transfer({op:'tasks'})).find(t=>t.kind===kind&&t.finished),kind+' finished');
    console.log(JSON.stringify({phase:kind,state:result.state,error:result.error??null}));
    assert.equal(result.state,'completed',result.error);
    return result;
  };
  await showTransfer('Export workspace…');
  await task('workspace-export');
  assert((await readFile(archive)).length>png.length);
  await showTransfer('Restore archive as new…');
  const receipt=await task('workspace-import');
  const activity='document.querySelector(".next-activity > button[aria-label=Activity]")';
  const traceActivity=phase=>evaluate(`(()=>{
    const describe=e=>e&&{tag:e.tagName,role:e.getAttribute('role')||(e.tagName==='BUTTON'?'button':null),
      label:e.getAttribute('aria-label'),className:e.getAttribute('class')};
    const trigger=${activity},r=trigger?.getBoundingClientRect();
    const top=r&&document.elementFromPoint(Math.round(r.left+r.width/2),Math.round(r.top+r.height/2));
    return {phase:${JSON.stringify(phase)},viewport:[innerWidth,innerHeight],trigger:describe(trigger),
      bounds:r?.toJSON(),topmost:describe(top),topDialog:describe(top?.closest('[role=dialog],[role=menu]')),
      focus:describe(document.activeElement),overlays:[...document.querySelectorAll('[role=dialog],[role=menu]')].filter(e=>e.getClientRects().length).map(describe),
      hit:Boolean(trigger&&top&&trigger.contains(top))};
  })()`);
  let activityState=await traceActivity('after restore, editor open');
  console.log(JSON.stringify(activityState));
  if(!activityState.hit){
    await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
    await eventually(()=>evaluate('innerWidth===1440'),'wide qualification viewport applied');
    activityState=await traceActivity('after widening WebView');
    console.log(JSON.stringify(activityState));
  }
  if(!activityState.hit){
    try {await click(button('Library'),'return to Library before Activity');}
    catch(error){console.log(JSON.stringify({libraryNavigationError:String(error)}));}
    activityState=await traceActivity('after Library navigation');
    console.log(JSON.stringify(activityState));
  }
  let navigation='Activity';
  try {
    if(!activityState.hit)throw Error('Activity center remains obstructed');
    await click(activity,'Activity');
    await click(button('Open restored workspace',`(document.querySelector(${JSON.stringify('[data-task-id="'+receipt.id+'"]')})??document.createElement('div'))`),'Activity → Open restored workspace');
    await eventually(async()=>samePath((await request({kind:'snapshot'})).path,restored),'Activity opened exact restored workspace');
  } catch(error){
    console.log(JSON.stringify({activityError:String(error),diagnostic:await traceActivity('Activity failure')}));
    if(!samePath((await request({kind:'snapshot'})).path,restored)){
      navigation='Open workspace fallback';
      await evaluate('window.__backupFallback=true');
      const escape={key:'Escape',code:'Escape',windowsVirtualKeyCode:27};
      await send('Input.dispatchKeyEvent',{type:'rawKeyDown',...escape});
      await send('Input.dispatchKeyEvent',{type:'keyUp',...escape});
      await click(button('Open workspace'),'Open workspace → restored folder fallback');
      await eventually(async()=>samePath((await request({kind:'snapshot'})).path,restored),'fallback opened exact restored workspace');
    }else navigation='Activity switch observed after timeout';
  }
  console.log(JSON.stringify({navigation}));
  await click(button('Library'),'Library in restored workspace');

  const openNote=async phase=>{
    const row=`[...document.querySelectorAll('[data-row-open]')].find(b=>b.getAttribute('aria-label')===${JSON.stringify(title)})`;
    await click(row,'open saved note from '+phase);
    return inspect(phase);
  };
  await openNote('restored workspace');
  await click(button('Open workspace'),'Open workspace → original source');
  await eventually(async()=>samePath((await request({kind:'snapshot'})).path,source),'original workspace active');
  await click(button('Library'),'Library in source workspace');
  assert.equal(await openNote('source workspace after round trip'),id);
  assert.deepEqual(await request({kind:'read',id}),saved);
  assert.deepEqual(await evaluate('window.__backupDialogs.map(entry=>entry[1])'),[
    'Export committed workspace','Restore workspace as new','Choose parent folder; output uses a new folder',
    ...(navigation==='Open workspace fallback'?['Open Vaultor Next workspace']:[]),'Open Vaultor Next workspace',
  ]);
  console.log(JSON.stringify({phase:'complete',archiveBytes:(await readFile(archive)).length,sha256:hash(png)}));
}
