import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {buildArchive,noteText} from './fixture.mjs';

export async function measureStartup({dir,transfer,request,evaluate,send,eventually,restart}) {
  const pinned = JSON.parse(await readFile(new URL('./startup-manifest.json',import.meta.url),'utf8'));
  for (const count of [5000]) {
    const {archive,receipt} = buildArchive(count);
    assert.deepEqual(receipt,pinned.find(item=>item.notes===count));
    const source = join(dir,'startup-'+count+'.vaultor');
    const destination = join(dir,'startup-workspace-'+count);
    await writeFile(source,archive,{flag:'wx'});
    console.log(JSON.stringify({notes:count,phase:'inspect archive'}));
    const preview = await transfer({op:'inspectArchive',source});
    assert.equal(preview.manifestHash,receipt.manifestSHA256);
    assert.equal(preview.resources,receipt.notes);
    assert.equal(preview.collections,receipt.collections);
    const restoreStart = performance.now();
    console.log(JSON.stringify({notes:count,phase:'enqueue restore'}));
    const {id} = await transfer({op:'restore',source,destination,manifestHash:preview.manifestHash});
    console.log(JSON.stringify({notes:count,phase:'await restore completion'}));
    const task = await eventually(async () =>
      (await transfer({op:'tasks'})).find(item=>item.id===id && item.finished), 'startup fixture restored');
    assert.equal(task.state,'completed',task.error);
    const restoreMs = performance.now()-restoreStart;

    const tap = async (expression,label) => {
      const point = await eventually(()=>evaluate(`(()=>{
        const button=${expression};
        if (!button?.getClientRects().length || button.disabled) return false;
        const r=button.getBoundingClientRect(),x=Math.round(r.left+r.width/2),y=Math.round(r.top+r.height/2);
        return button.contains(document.elementFromPoint(x,y)) && {x,y};
      })()`),label);
      await send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',buttons:1,clickCount:1});
      await send('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',buttons:0,clickCount:1});
      console.log(JSON.stringify({phase:label}));
    };
    await evaluate(`(()=>{
      const trace=[];
      window.__startupSwitchTrace=trace;
      const fetchRequest=window.fetch;
      window.fetch=function(resource,options){
        const url=new URL(typeof resource==='string'?resource:resource.url,location.href);
        if (!((url.protocol==='ipc:' && url.hostname==='workspace') ||
              (url.hostname==='ipc.localhost' && url.pathname==='/workspace'))) return fetchRequest.apply(this,arguments);
        let kind;
        try {kind=JSON.parse(options.body).request.kind;} catch {return fetchRequest.apply(this,arguments);}
        if (!['session','open','snapshot'].includes(kind)) return fetchRequest.apply(this,arguments);
        trace.push({event:'sent',kind,at:performance.now()});
        return fetchRequest.apply(this,arguments).then(reply=>{
          trace.push({event:'response',kind,at:performance.now(),status:reply.status,result:reply.headers.get('Tauri-Response')});
          return reply;
        },error=>{
          trace.push({event:'transport-error',kind,at:performance.now()});
          throw error;
        });
      };
      return window.fetch!==fetchRequest;
    })()`).then(available=>console.log(JSON.stringify({observerAvailable:available})));
    await request({kind:'snapshot'});
    const control = await evaluate('window.__startupSwitchTrace.splice(0)');
    console.log(JSON.stringify({traceControl:control}));
    assert(control.some(entry=>entry.kind==='snapshot' && entry.event==='response'),'Tauri transport observation unavailable');
    const activePointer=join(process.env.APPDATA,'com.vaultor.next','last-workspace.json');
    const pointerMatches=async()=> {
      const path = JSON.parse(await readFile(activePointer,'utf8').catch(error=>{if(error.code==='ENOENT')return 'null';throw error;}));
      return typeof path==='string' && path.toLowerCase().endsWith('startup-workspace-5000');
    };
    assert.equal(await pointerMatches(),false,'Restore must leave the current workspace selected');
    try {
      await tap('[...document.querySelectorAll("button")].find(b=>b.getAttribute("aria-label")==="Activity" || b.textContent.trim()==="Activity")','open Activity');
      const section = `document.querySelector(${JSON.stringify('[data-task-id="'+id+'"]')})`;
      await tap(`[...(${section}?.querySelectorAll("button")??[])].find(b=>b.textContent.trim()==="Open restored workspace")`,'open restored workspace from completed Activity');
      const row = await eventually(()=>evaluate(`(()=>{
        const current=document.querySelector('button[aria-label="Open workspace"]');
        if(!current?.title.replaceAll('\\\\','/').endsWith('/startup-workspace-5000'))return false;
        const row=[...document.querySelectorAll('[data-row-open]')].find(b=>b.getClientRects().length&&b.getAttribute('aria-label')?.startsWith('Startup fixture note '));
        return row && {id:row.dataset.rowOpen,title:row.getAttribute('aria-label')};
      })()`),'switched workspace path and rendered restored Library row');
      const input = `document.querySelector('input[aria-label="Search items"]')`;
      const result = `document.querySelector(${JSON.stringify('[data-row-open="'+row.id+'"]')})`;
      const editor = `document.querySelector(${JSON.stringify('.next-pane[data-note-id="'+row.id+'"] .tiptap')})`;
      const button = text => `[...document.querySelectorAll('button')].find(b=>b.getClientRects().length &&
        (b.getAttribute('aria-label')===${JSON.stringify(text)} || b.textContent.trim().startsWith(${JSON.stringify(text)})))`;
      const key = async (name,code,vk,modifiers=0) => {
        const options={key:name,code,windowsVirtualKeyCode:vk,modifiers};
        await send('Input.dispatchKeyEvent',{type:'rawKeyDown',...options});
        await send('Input.dispatchKeyEvent',{type:'keyUp',...options});
      };
      const findSavedText = async (query,phase) => {
        await tap(button('Search workspace'),'focus visible global Search');
        await tap(button('Search options'),'open Search options');
        assert(await evaluate(`(()=>{
          const select=document.querySelector('select[aria-label="Search text"]');
          if(!select?.getClientRects().length)return false;
          select.value='content'; select.dispatchEvent(new Event('change',{bubbles:true})); return true;
        })()`));
        await key('Escape','Escape',27);
        await tap(input,'focus Search items field');
        await key('a','KeyA',65,2);
        await send('Input.insertText',{text:query});
        const until=performance.now()+8000;
        let state;
        let sawSearching=false;
        do {
          state=await evaluate(`({
            query:${input}?.value,
            content:${input}?.placeholder==='Titles and saved text…',
            pending:document.querySelector('.next-search')?.dataset.pending==='true',
            exactRow:Boolean(${result}?.getClientRects().length),
            alert:document.querySelector('.next-search-feedback[role=alert]')?.textContent??null
          })`);
          sawSearching ||= state.pending;
          if(state.alert || (state.query===query && state.content && !state.pending && state.exactRow &&
            await evaluate(`Boolean(${result}?.closest('.next-resource')?.textContent.toLowerCase().includes(${JSON.stringify(phase==='restored'?'qualification':query)}))`))) break;
          await new Promise(resolve=>setTimeout(resolve,125));
        } while(performance.now()<until);
        const snippet=await evaluate(`${result}?.closest('.next-resource')?.textContent??null`);
        console.log(JSON.stringify({phase,query,id:row.id,state,sawSearching,snippet}));
        assert.equal(state.alert,null);
        assert(state.query===query && state.content && !state.pending && state.exactRow &&
          snippet?.toLowerCase().includes(phase==='restored'?'qualification':query),phase+' did not show the exact saved-content hit');
      };
      const original=noteText(row.title);
      await findSavedText(row.title.split(' ').at(-1)+' qualification','restored');
      await tap(result,'open original body-text hit');
      const observed=await eventually(()=>evaluate(`${editor}?.textContent`),'read exact note selected by original hit');
      assert.equal(observed,original);
      const before=await request({kind:'read',id:row.id});
      const term='quartzsearchreceiptv0324';
      await tap(editor,'focus actual managed note editor');
      await key('End','End',35,2);
      await send('Input.insertText',{text:' '+term});
      const expected=original+' '+term;
      assert.equal(await evaluate(`${editor}?.textContent`),expected);
      await key('s','KeyS',83,2);
      const saved=await eventually(async()=>{
        const note=await request({kind:'read',id:row.id});
        return note.revision!==before.revision && JSON.stringify(note.content).includes(term) && note;
      },'Ctrl+S followed by persisted new revision');
      console.log(JSON.stringify({phase:'saved',id:row.id,before:before.revision,after:saved.revision}));
      await findSavedText(term,'afterSave');
      assert.equal(await pointerMatches(),true);
      await restart();
      await eventually(()=>evaluate("Boolean(document.querySelector('[data-ready=true][data-session-ready=true]'))"),'restart workspace ready');
      assert.equal(await pointerMatches(),true);
      await findSavedText(term,'afterRestart');
      assert.equal(await evaluate(`Boolean(${editor}?.getClientRects().length)`),false,'target is not already visibly open');
      await tap(result,'open post-restart body-text hit');
      assert.equal(await eventually(()=>evaluate(`${editor}?.textContent`),'read exact note from post-restart search hit'),expected);
      console.log(JSON.stringify({phase:'complete',note:row.title,id:row.id,revision:saved.revision,notes:count,collections:receipt.collections,archiveSHA256:receipt.archiveSHA256}));
    } finally {
      console.log(JSON.stringify({backendPointerChanged:await pointerMatches().catch(()=>null)}));
      const state = await evaluate(`({
        trace:window.__startupSwitchTrace,
        restorePathVisible:document.querySelector('button[aria-label="Open workspace"]')?.title.replaceAll('\\\\','/').endsWith('/startup-workspace-5000'),
        fixtureRows:document.querySelectorAll('[data-row-open][aria-label^="Startup fixture note "]').length,
        visibleDialogs:[...document.querySelectorAll('[role=dialog]')].map(node=>node.getAttribute('aria-label'))
      })`).catch(error=>({observerError:String(error)}));
      console.log(JSON.stringify({switchEvidence:state}));
    }
  }
}
