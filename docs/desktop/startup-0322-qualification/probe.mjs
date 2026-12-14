import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {buildArchive,noteText} from './fixture.mjs';

export async function measureStartup({dir,transfer,evaluate,send,eventually}) {
  const pinned = JSON.parse(await readFile(new URL('./startup-manifest.json',import.meta.url),'utf8'));
  for (const count of [70]) {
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
      const api=window.__TAURI_INTERNALS__;
      const invoke=api.invoke;
      api.invoke=function(command,args,...rest){
        if (command!=='workspace' || args?.request?.kind!=='open') return invoke.call(this,command,args,...rest);
        trace.push({event:'invoke',at:performance.now()});
        return invoke.call(this,command,args,...rest).then(result=>{
          trace.push({event:'resolved',at:performance.now(),collections:result?.collections?.length});
          return result;
        },error=>{
          trace.push({event:'rejected',at:performance.now()});
          throw error;
        });
      };
      return api.invoke!==invoke;
    })()`).then(available=>console.log(JSON.stringify({observerAvailable:available}))).catch(error=>console.log(JSON.stringify({observerError:String(error)})));
    try {
      await tap('[...document.querySelectorAll("button")].find(b=>b.getAttribute("aria-label")==="Activity" || b.textContent.trim()==="Activity")','open Activity');
      const section = `document.querySelector(${JSON.stringify('[data-task-id="'+id+'"]')})`;
      await tap(`[...(${section}?.querySelectorAll("button")??[])].find(b=>b.textContent.trim()==="Open restored workspace")`,'open restored workspace from completed Activity');
      const row = await eventually(()=>evaluate(`(()=>{
        const current=document.querySelector('button[aria-label="Open workspace"]');
        if(!current?.title.replaceAll('\\\\','/').endsWith('/startup-workspace-70'))return false;
        const row=[...document.querySelectorAll('[data-row-open]')].find(b=>b.getClientRects().length&&b.getAttribute('aria-label')?.startsWith('Startup fixture note '));
        return row && {id:row.dataset.rowOpen,title:row.getAttribute('aria-label')};
      })()`),'switched workspace path and rendered restored Library row');
      await tap(`document.querySelector(${JSON.stringify('[data-row-open="'+row.id+'"]')})`,'open known restored note');
      const body = await eventually(()=>evaluate(`document.querySelector(${JSON.stringify('.next-pane[data-note-id="'+row.id+'"] .tiptap')})?.textContent`),'read known restored note');
      assert.equal(body,noteText(row.title));
      console.log(JSON.stringify({restoreMs,uiSwitched:true,knownNoteBodyMatched:true}));
    } finally {
      const state = await evaluate(`({
        trace:window.__startupSwitchTrace,
        restorePathVisible:document.querySelector('button[aria-label="Open workspace"]')?.title.replaceAll('\\\\','/').endsWith('/startup-workspace-70'),
        fixtureRows:document.querySelectorAll('[data-row-open][aria-label^="Startup fixture note "]').length,
        visibleDialogs:[...document.querySelectorAll('[role=dialog]')].map(node=>node.getAttribute('aria-label'))
      })`).catch(error=>({observerError:String(error)}));
      console.log(JSON.stringify({switchEvidence:state}));
    }
  }
}
