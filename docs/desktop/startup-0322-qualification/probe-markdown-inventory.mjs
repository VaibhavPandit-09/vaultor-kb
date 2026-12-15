import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,readdir,mkdir,realpath} from 'node:fs/promises';
import {join,dirname,resolve,relative,isAbsolute} from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {Script} from 'node:vm';

export async function measureStartup({dir,transfer,request,evaluate:inPage,send,eventually}) {
  const evaluate=source=>{new Script(source); return inPage(source);};
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQzDwCAAH9AU8Gr1pgAAAAAElFTkSuQmCC','base64');
  const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
  const body='Vaultor portable note: café and 東京.';
  const pane='document.querySelector(".next-pane[data-note-id]")';
  const editor=pane+'?.querySelector(".tiptap")';
  const button=(label,scope='document')=>`[...((${scope})?.querySelectorAll('button,[role=menuitem]')??[])].find(b=>b.getClientRects().length&&
    (b.getAttribute('aria-label')===${JSON.stringify(label)}||b.textContent.trim()===${JSON.stringify(label)}))`;
  const dialog='document.querySelector("[role=dialog]")';
  const click=async(expr,label)=>{
    console.log(JSON.stringify({step:label}));
    const pt=await eventually(()=>evaluate(`(()=>{const b=${expr};if(!b||b.disabled)return false;
      b.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});const r=b.getBoundingClientRect(),x=Math.round(r.left+r.width/2),y=Math.round(r.top+r.height/2);
      return b.contains(document.elementFromPoint(x,y))&&{x,y}})()`),label);
    await send('Input.dispatchMouseEvent',{type:'mousePressed',...pt,button:'left',buttons:1,clickCount:1});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',...pt,button:'left',buttons:0,clickCount:1});
  };
  const parents=[join(dir,'plain-export'),join(dir,'zip-export')];
  for(const parent of parents)await mkdir(parent);
  async function inventory(root,sub=''){
    const out=[];
    for(const entry of await readdir(join(root,sub),{withFileTypes:true})){
      const path=join(sub,entry.name);
      assert(!entry.isSymbolicLink(),'Unexpected symbolic link in disposable export');
      if(entry.isDirectory())out.push(...await inventory(root,path));
      else if(entry.isFile())out.push(path);
    }
    return out.sort();
  }
  const samePath=(a,b)=>a.replace(/^\\\\\?\\/,'').toLowerCase()===b.replace(/^\\\\\?\\/,'').toLowerCase();
  // Only the native file-dialog return values are automated. Other IPC goes to the installed backend.
  console.log(JSON.stringify({step:'install dialog transport adapter'}));
  await evaluate(`(()=>{
    const nativeFetch=window.fetch;
    const choices=${JSON.stringify(parents)}.map(parent=>['plugin:dialog|open','Choose parent folder; output uses a new folder',parent]);
    window.__backupDialogs=[];
    window.__exportRequests=[];
    window.fetch=async function(resource,options){
      const url=new URL(typeof resource==='string'?resource:resource.url,location.href);
      if(!((url.hostname==='ipc.localhost' && url.protocol==='http:') || url.protocol==='ipc:'))
        return nativeFetch.apply(this,arguments);
      const command=decodeURIComponent(url.protocol==='ipc:'?url.hostname:url.pathname.slice(1));
      if(command==='transfer'){
        const request=JSON.parse(options.body)?.request;
        if(request?.op==='export')window.__exportRequests.push(request);
      }
      if(!command.startsWith('plugin:dialog|'))return nativeFetch.apply(this,arguments);
      const title=JSON.parse(options.body)?.options?.title;
      const next=choices.shift();
      window.__backupDialogs.push([command,title,next?.[2]]);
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
  const {marked}=await import(pathToFileURL(resolve('frontend/node_modules/marked/lib/marked.esm.js')).href);
  const nav=`[...document.querySelectorAll('.sidebar-primary button.sidebar-nav')].find(b=>b.textContent.trim()==='Library')`;
  await click(nav,'Return to Library');
  const action=`document.querySelector(${JSON.stringify('[data-resource-id="'+id+'"] button[aria-haspopup="menu"]')})`;
  const outputs=[];
  const failures=[];
  for(const [index,format] of ['markdown','markdownZip'].entries()){
    try {
    await click(action,'Open actions for the saved managed note');
    console.log(JSON.stringify({menuItems:await evaluate("[...document.querySelectorAll('[role=menuitem]')].filter(e=>e.getClientRects().length).map(e=>e.textContent.trim())")}));
    await click(button('Export selected resources…'),'Export selected resources');
    assert.equal(await evaluate(`(()=>{
      const input=document.querySelector('input[aria-label="New output folder name"]');
      const select=document.querySelector('select[aria-label="Resource export format"]');
      if(!input||!select)return false;
      select.value=${JSON.stringify(format)};
      select.dispatchEvent(new Event('change',{bubbles:true}));
      return true;
    })()`),true);
    await click(button('Continue',dialog),'Confirm '+format);
    const existing=new Set(outputs);
    const task=await eventually(async()=>(await transfer({op:'tasks'})).find(t=>t.kind==='resource-export'&&t.finished&&!existing.has(t.id)),format+' export finished');
    outputs.push(task.id);
    const parent=await realpath(parents[index]);
    const dialogs=await evaluate('window.__backupDialogs');
    const requests=await evaluate('window.__exportRequests');
    console.log(JSON.stringify({format,taskState:task.state,error:task.error??null,result:task.result,dialogs,requests,exportInventory:await inventory(parent)}));
    assert.equal(task.state,'completed',task.error);
    assert.equal(task.result?.format,format);
    assert(task.result?.resources>=1,'Export receipt contains no resources');
    assert.equal(requests[index]?.ids?.[0],id);
    assert.equal(requests[index]?.ids?.length,1);
    assert(samePath(task.result.path,requests[index].destination),'Receipt destination differs from export request');
    const destination=await realpath(task.result.path);
    const within=relative(parent,destination);
    assert(within&&!within.startsWith('..')&&!isAbsolute(within),'Task output must stay in its disposable picker folder');
    let folder=destination;
    if(format==='markdownZip'){
      folder=join(dir,'Independent extraction');
      const archives=(await inventory(destination)).filter(file=>file.toLowerCase().endsWith('.zip'));
      assert.equal(archives.length,1);
      execFileSync('python',['-m','zipfile','-e',join(destination,archives[0]),folder]);
    }
    const files=await inventory(folder);
    console.log(JSON.stringify({format,parserInventory:files}));
    const notes=files.filter(file=>file.toLowerCase().endsWith('.md'));
    assert.equal(notes.length,1);
    const path=join(folder,notes[0]);
    const markdown=await readFile(path,'utf8');
    const tokens=marked.lexer(markdown);
    assert(tokens.some(token=>token.type==='paragraph'&&token.text===body),'Independent parser read the exact saved body');
    const images=[];
    marked.walkTokens(tokens,token=>{if(token.type==='image')images.push(token);});
    if(format==='markdown'){
      assert.equal(images.length,0);
      assert(markdown.includes('resource unavailable'),'Plain export retains a readable missing-resource label');
      assert(!files.some(file=>file.toLowerCase().endsWith('.png')));
      console.log(JSON.stringify({format,exactBodyMatched:true,imagePlaceholder:true,attachmentBundled:false}));
    }else{
      assert.equal(images.length,1);
      const href=decodeURIComponent(images[0].href);
      assert(/^assets\/[^/\\]+\.png$/.test(href),'Independent parser must produce a relative bundled image URL');
      const asset=resolve(dirname(path),href);
      const rel=relative(folder,asset);
      assert(rel&&!rel.startsWith('..')&&!isAbsolute(rel));
      assert.equal(hash(await readFile(asset)),hash(png));
      console.log(JSON.stringify({format,exactBodyMatched:true,relativeImage:href,attachmentSHA256:hash(png)}));
    }
    } catch(error){
      failures.push({format,error:String(error)});
      console.error(JSON.stringify(failures.at(-1)));
      if(await evaluate(`Boolean(${button('Cancel',dialog)}?.getClientRects().length)`))await click(button('Cancel',dialog),'Dismiss failed export dialog');
    }
  }
  assert.deepEqual(failures,[]);
  const reopened = 'document.querySelector('+JSON.stringify('[data-row-open="'+id+'"]')+')';
  await click(reopened,'Reopen original managed note after both exports');
  assert.equal(await inspect('original after both exports'),id);
  assert.deepEqual((await request({kind:'read',id})).content,saved.content);
  console.log(JSON.stringify({originalBodyAndImageUnchanged:true}));
}
