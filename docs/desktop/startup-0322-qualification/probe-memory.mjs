import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {buildArchive,noteText} from './fixture.mjs';

export async function measureStartup({dir,transfer,request,evaluate,send,eventually,restart,startMemory}) {
  const prefs=await request({kind:'preferences'});
  assert.equal(prefs.writingAssistant?.mode??'off','off');
  console.log(JSON.stringify({version:process.env.VAULTOR_MEMORY_VERSION,writingAssistant:'off'}));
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
      await tap(`document.querySelector(${JSON.stringify('[data-row-open="'+row.id+'"]')})`,'open known restored note');
      const body = await eventually(()=>evaluate(`document.querySelector(${JSON.stringify('.next-pane[data-note-id="'+row.id+'"] .tiptap')})?.textContent`),'read known restored note');
      assert.equal(body,noteText(row.title));
      assert.equal(await pointerMatches(),true);
      const activated = await request({kind:'snapshot'});
      const normalizePath = path=>path.replace(/^\\\\\?\\/,'').replaceAll('\\','/').toLowerCase();
      assert.equal(normalizePath(activated.path),normalizePath(destination));
      assert.equal(activated.collections.length,receipt.collections);
      const trace = await evaluate('window.__startupSwitchTrace.slice()');
      assert(trace.some(entry=>entry.kind==='open' && entry.event==='response' && entry.result==='ok'));
      console.log(JSON.stringify({restorePreparationMs:restoreMs,notes:count,collections:receipt.collections,archiveSHA256:receipt.archiveSHA256}));
      const library = '[...document.querySelectorAll("button.sidebar-nav")].find(b=>b.textContent.trim()==="Library")';
      const noteButton = `document.querySelector(${JSON.stringify('[data-row-open="'+row.id+'"]')})`;
      for (let sample=1;sample<=2;sample++) {
        await tap(library,'leave Library selected before quit');
        const sampler=await startMemory();
        const timing=await restart(sampler.enroll);
        await eventually(()=>evaluate("Boolean(document.querySelector('[data-ready=true][data-session-ready=true]'))"),'fresh process workspace ready');
        await tap(library,'select Library in fresh process');
        await eventually(()=>evaluate(`Boolean(${noteButton}?.getClientRects().length)`),'known Library row visible');
        const libraryMs=performance.now()-timing.processStart;
        await tap(noteButton,'open known note from Library');
        const actual=await eventually(()=>evaluate(`document.querySelector(${JSON.stringify('.next-pane[data-note-id="'+row.id+'"] .tiptap')})?.textContent`),'known note body visible');
        assert.equal(actual,noteText(row.title));
        const knownNoteMs=performance.now()-timing.processStart;
        const settledFrom=sampler.phase()+4000;
        await new Promise(resolve=>setTimeout(resolve,9000));
        const measurements=await sampler.stop();
        assert(measurements.length>=8 && measurements.every(row=>Number.isFinite(row.privateBytes)));
        const settled=measurements.filter(row=>row.ms>=settledFrom && row.webViews>0);
        assert(settled.length>=3,'at least three settled samples with owned WebView2');
        const ordered=settled.map(row=>row.privateBytes).sort((a,b)=>a-b);
        console.log(JSON.stringify({version:process.env.VAULTOR_MEMORY_VERSION,sample,libraryMs,knownNoteMs,
          debuggerAttachRetries:timing.debuggerAttachRetries,
          sampledPeakBytes:Math.max(...measurements.map(row=>row.privateBytes)),settledFrom,
          settledMedianBytes:(ordered[Math.floor((ordered.length-1)/2)]+ordered[Math.floor(ordered.length/2)])/2,
          samples:measurements}));
      }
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
