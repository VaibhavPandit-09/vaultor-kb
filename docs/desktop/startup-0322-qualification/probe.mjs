import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {buildArchive,noteText} from './fixture.mjs';

export async function measureStartup({dir,transfer,request,restart,evaluate,eventually}) {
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
    console.log(JSON.stringify({notes:count,phase:'open restored workspace'}));
    const opened = await request({kind:'open',path:destination});
    assert.equal(opened.collections.length,receipt.collections);
    console.log(JSON.stringify({notes:count,phase:'verify fixture Library page'}));
    const firstPage = await request({kind:'list',collection:null});
    assert(firstPage.items.length > 0 && firstPage.items.every(item=>item.title.startsWith('Startup fixture note ')));

    console.log(JSON.stringify({notes:count,phase:'restart restored workspace'}));
    const timing = await restart();
    console.log(JSON.stringify({notes:count,phase:'open rendered fixture row'}));
    const row = await eventually(()=>evaluate(`(() => {
      const header = [...document.querySelectorAll('button.sidebar-nav')]
        .find(button=>button.textContent.trim()==='Library');
      if (!document.querySelector('[data-ready=true][data-session-ready=true]')) return false;
      const row = [...document.querySelectorAll('[data-row-open]')]
        .find(node=>node.getClientRects().length && node.getAttribute('aria-label')?.startsWith('Startup fixture note '));
      if (!row && header && header.getAttribute('aria-current')!=='page') header.click();
      if (!row) return false;
      const id = row.dataset.rowOpen;
      const title = row.getAttribute('aria-label');
      row.click();
      return {id,title};
    })()`), 'visible Library row opened');
    assert.match(row.title,/^Startup fixture note \d{5}$/);
    console.log(JSON.stringify({notes:count,phase:'read rendered note body'}));
    const actual = await eventually(()=>evaluate(`(() => {
      const editor = document.querySelector(${JSON.stringify('.next-pane[data-note-id="'+row.id+'"] .tiptap')});
      return editor?.textContent || false;
    })()`),'fixture note visible in editor');
    assert.equal(actual,noteText(row.title));
    console.log(JSON.stringify({...receipt, restoreMs, debuggerReadyMs:timing.debuggerReadyMs,
      debuggerAttachRetries:timing.debuggerAttachRetries, processToLibraryNoteMs:performance.now()-timing.processStart,
      cache:'fresh process; OS and filesystem caches were not flushed'}));
  }
}
