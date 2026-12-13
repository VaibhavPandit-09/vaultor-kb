import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';

const editor = '[contenteditable=true][aria-label="Note body 1"]';
const review = 'aside[aria-label="Writing inspector"]';
const inlineCorrection = '[role=dialog][aria-label="Writing suggestions"]';
const typo = 'I have teh answer.';
const owned = '--internal-writing-worker';

function resources(parent) {
  assert(Number.isSafeInteger(parent) && parent>0);
  return JSON.parse(execFileSync('pwsh',['-NoProfile','-Command',String.raw`
    $ErrorActionPreference='Stop'
    $appPid=${parent}
    $app=Get-Process -Id $appPid
    $children=@(Get-CimInstance Win32_Process -Filter "ParentProcessId=$appPid" |
      Where-Object { $_.CommandLine -match '(?:^|\s)${owned}(?:\s|$)' } | ForEach-Object {
        $process=Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
        if ($process) { @{pid=$process.Id; privateBytes=$process.PrivateMemorySize64;
          workingSetBytes=$process.WorkingSet64; cpuSeconds=$process.CPU} }
      })
    @{app=@{pid=$app.Id;privateBytes=$app.PrivateMemorySize64;workingSetBytes=$app.WorkingSet64;cpuSeconds=$app.CPU};
      workers=$children} | ConvertTo-Json -Depth 4 -Compress
  `],{encoding:'utf8',timeout:15000,windowsHide:true}));
}

export async function verifyInstalledWriting({app,request,eventually,restart,doc,includeW5=false}) {
  const title='Disposable writing qualification';
  const note=await request({kind:'createNote',title,collection:null});
  await request({kind:'save',id:note.id,title,revision:note.revision,content:doc(typo)});
  await restart();
  const evaluate=expression=>app().evaluate(expression);
  const writing=payload=>app().invoke('writing',{request:payload});
  const selector=JSON.stringify(editor);
  const workerProbe=()=>resources(app().child.pid);
  const log=(phase,data)=>console.log(JSON.stringify({writingPhase:phase,...data}));

  async function click(selector,label) {
    await eventually(()=>evaluate(`(() => {
      const target=document.querySelector(${JSON.stringify(selector)});
      if(!target || target.disabled || !target.getClientRects().length)return false;
      target.click();return true;
    })()`),label);
  }
  async function button(label,scope='') {
    await eventually(()=>evaluate(`(() => {
      const root=${scope?'document.querySelector('+JSON.stringify(scope)+')':'document'};
      const item=[...(root?.querySelectorAll('button')??[])].find(b=>b.textContent.trim()===${JSON.stringify(label)}&&!b.disabled&&b.getClientRects().length);
      if(!item)return false;
      item.click();return true;
    })()`),label);
  }
  const openSettings=async()=>{
    await click('button[title="Settings"]','open installed Settings');
    await button('Writing Assistant','.settings-rail');
  };
  const closeSettings=()=>click('button[aria-label="Close settings"]','close installed Settings');
  const enable='button[role="switch"][aria-label="Live writing feedback"]';
  const status=async()=>await writing({op:'status'});
  const noWorker=async(label)=>{
    assert.equal((await status()).initialized,false,label);
    const sample=workerProbe();
    assert.equal(sample.workers.length,0,label);
    log(label,sample);
  };
  const selectText=async(all=false)=>evaluate(`(() => {
    const body=document.querySelector(${selector});
    body.focus();
    const range=document.createRange();
    range.selectNodeContents(body.querySelector('p'));
    if(!${all})range.collapse(false);
    getSelection().removeAllRanges();getSelection().addRange(range);
  })()`);
  const text=()=>evaluate(`document.querySelector(${selector})?.textContent`);

  await click('button[data-row-open="'+note.id+'"]','open managed writing note');
  await eventually(async()=>await text()===typo,'open saved writing text');
  await selectText(true);
  await eventually(()=>evaluate("Boolean(document.querySelector('.next-inspector-toggle'))"),'manual review is available by default');
  await noWorker('idle-default-off');

  async function typing(label) {
    await selectText();
    await evaluate(`(() => {
      const target=document.querySelector(${selector});
      window.__writingProbe=[];
      let start;
      const before=()=>{start=performance.now();};
      const after=()=>{const since=start;if(since!==undefined)requestAnimationFrame(()=>window.__writingProbe.push(performance.now()-since));};
      target.addEventListener('beforeinput',before);
      target.addEventListener('input',after);
      window.__clearWritingProbe=()=>{target.removeEventListener('beforeinput',before);target.removeEventListener('input',after);};
    })()`);
    for(let i=0;i<12;i++)await app().send('Input.insertText',{text:'x'});
    const values=await eventually(()=>evaluate('window.__writingProbe.length >= 12 && window.__writingProbe'),label);
    await evaluate('window.__clearWritingProbe()');
    values.sort((a,b)=>a-b);
    log(label,{samples:values.length,rendererBeforeInputToNextFrameMs:{median:values[Math.floor(values.length/2)],max:values.at(-1)}});
  }

  await typing('typing-off');
  await openSettings();
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(enable)}).getAttribute('aria-checked')`),'false');
  async function addWord(scope,word) {
    await evaluate(`(() => {
      const select=document.querySelector('[aria-label="Dictionary scope"]');
      select.value=${JSON.stringify(scope)};
      select.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    const label=scope==='personal'?'Personal dictionary':'Workspace dictionary';
    const region='[aria-label="'+label+'"]';
    const input=region+' input[aria-label="Word to add"]';
    await eventually(()=>evaluate(`(() => {const field=document.querySelector(${JSON.stringify(input)});
      if(!field||field.disabled)return false;
      field.focus();return true;})()`),label+' ready');
    await app().send('Input.insertText',{text:word});
    await button('Add word',region);
    await eventually(()=>evaluate(`Boolean(document.querySelector(${JSON.stringify(region+' [aria-label="Remove '+word+'"]')}))`),word+' persisted');
  }
  await addWord('personal','vaultorpersonal');
  await addWord('workspace','vaultorworkspace');
  assert.deepEqual((await writing({op:'dictionaryList',scope:'personal'})).words,['vaultorpersonal']);
  assert.deepEqual((await writing({op:'dictionaryList',scope:'workspace'})).words,['vaultorworkspace']);
  await noWorker('dictionaries-idle-with-live-off');
  await closeSettings();

  await typing('typing-before-manual-review');
  await selectText();
  assert.equal(await evaluate(`(() => {
    window.__inspectorEditor = document.querySelector(${selector});
    return Boolean(window.__inspectorEditor);
  })()`),true,'Capture the existing editor identity inside WebView2');
  const metrics=(width,height)=>app().send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  const placement=value=>eventually(()=>evaluate(`document.querySelector(${JSON.stringify(review)})?.dataset.placement===${JSON.stringify(value)}`),value+' inspector placement');
  await metrics(1280,820);
  await click('.next-inspector-toggle','open Writing from toolbar');
  await placement('docked');
  await noWorker('inspector-open-idle');
  const resizer=review+' [role=separator]';
  await evaluate(`document.querySelector(${JSON.stringify(resizer)}).focus()`);
  for(const type of ['rawKeyDown','keyUp']) {
    await app().send('Input.dispatchKeyEvent',{type,key:'End',code:'End',windowsVirtualKeyCode:35});
  }
  await eventually(()=>evaluate(`document.querySelector(${JSON.stringify(resizer)}).getAttribute('aria-valuenow')==='448'`),'keyboard resize');
  await app().send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  assert.equal(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(review)})).animationName`),'none');
  const {x,y}=await evaluate(`(() => {
    const bounds=document.querySelector(${JSON.stringify(resizer)}).getBoundingClientRect();
    return {x:bounds.left+bounds.width/2,y:bounds.top+90};
  })()`);
  await app().send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
  await app().send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+48,y,button:'left',buttons:1,pointerType:'mouse'});
  await app().send('Input.dispatchMouseEvent',{type:'mouseReleased',x:x+48,y,button:'left',buttons:0,clickCount:1});
  await eventually(()=>evaluate(`document.querySelector(${JSON.stringify(resizer)}).getAttribute('aria-valuenow')==='400'`),'pointer resize');
  await app().send('Emulation.setEmulatedMedia',{features:[]});
  await metrics(780,640);
  await placement('drawer');
  assert.equal(await evaluate(`window.__inspectorEditor===document.querySelector(${selector})`),true,'Inspector resize preserves the mounted editor');
  await evaluate(`document.querySelector(${JSON.stringify(resizer)}).focus()`);
  for(const type of ['rawKeyDown','keyUp']) {
    await app().send('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  }
  await eventually(()=>evaluate(`!document.querySelector(${JSON.stringify(review)})`),'Escape closes the narrow inspector');
  await eventually(()=>evaluate(`document.activeElement === document.querySelector(${selector})`),'focus returns to the editor');
  log('inspector-layout',{dock:true,drawer:true,keyboard:true,pointer:true,reducedMotion:true,sameEditor:true});
  await app().send('Emulation.clearDeviceMetricsOverride');
  await selectText();
  await evaluate(`(() => {
    window.__imeProbe=[];
    for(const type of ['compositionstart','compositionupdate','compositionend']){
      document.querySelector(${selector}).addEventListener(type,event=>window.__imeProbe.push([type,event.data]),{once:true});
    }
  })()`);
  await app().send('Input.imeSetComposition',{text:'にほん',selectionStart:3,selectionEnd:3});
  await app().send('Input.insertText',{text:'日本'});
  await eventually(async()=>String(await text()).endsWith('日本'),'committed CDP composition');
  const ime=await evaluate('window.__imeProbe');
  assert(ime.some(([event])=>event==='compositionstart')&&ime.some(([event])=>event==='compositionend'));
  log('cdp-composition',{startAndEnd:true,textCommitted:true});
  await noWorker('post-typing-and-composition');

  const current=await text();
  await eventually(async()=>JSON.stringify((await request({kind:'read',id:note.id})).content).includes(current),'typing saved before review');
  await selectText(true);
  await button('Review writing');
  await eventually(()=>evaluate(`Boolean(document.querySelector(${JSON.stringify(review)}))`),'formatting action opens the Writing inspector');
  assert.equal((await status()).initialized,false,'Opening the inspector is lazy');
  await button('Check current paragraph',review);
  const ignore='Ignore “teh” in this note';
  const replacement='Replace “teh” with “the”';
  const hasButton=label=>evaluate(`[...document.querySelectorAll(${JSON.stringify(review+' button')})].some(b=>b.textContent.trim()===${JSON.stringify(label)})`);
  await eventually(()=>hasButton(ignore),'scoped review returned expected word');
  const active=workerProbe();
  assert.equal(active.workers.length,1);
  log('active-after-paragraph',active);
  await button(ignore,review);
  await eventually(()=>evaluate("document.body.innerText.includes('Finding ignored in this note.')"),'ignore saved');
  await button('Check note',review);
  await eventually(()=>evaluate(`[...document.querySelectorAll(${JSON.stringify(review+' [role=status]')})].some(p=>p.textContent.includes('findings in this section')||p.textContent.includes('No findings in this section'))`),'full note review after ignore');
  assert.equal(await hasButton(ignore),false,'ignored context stays suppressed on a fresh native check');
  await button('Clear ignored findings for this note',review);
  await eventually(()=>evaluate("document.body.innerText.includes('Ignored findings cleared.')"),'clear ignored context');
  await button('Check note',review);
  await eventually(()=>hasButton(replacement),'cleared context restored in native review');
  log('active-after-full-note',workerProbe());
  if(includeW5){
    await eventually(()=>evaluate(`(() => {
      const action=[...document.querySelectorAll(${JSON.stringify(review+' button')})].find(item=>item.textContent.trim()==='teh');
      if(!action)return false;
      action.focus();action.click();return true;
    })()`),'navigate to the exact Writing finding');
    await eventually(()=>evaluate(`[...document.querySelector(${selector}).querySelectorAll('.next-writing-review-focus')]
      .map(mark=>mark.textContent).join('')==='teh'`),'manual finding emphasizes only the exact typo');
    assert.equal(await text(),current,'Emphasis leaves the editor text untouched');
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(review)}).contains(document.activeElement)`),true,
      'Manual finding navigation leaves focus within the inspector');
  }
  await button(replacement,review);
  if(includeW5)await eventually(()=>evaluate(`!document.querySelector(${selector}).querySelector('.next-writing-review-focus')`),
    'applying a suggestion clears the obsolete emphasis');
  await eventually(async()=>String(await text()).includes('I have the answer.'),'suggestion changed only the intended prose');
  await eventually(async()=>!(await hasButton(replacement))&&await evaluate(`[...document.querySelectorAll(${JSON.stringify(review+' [role=status]')})].some(item=>/findings in this section/.test(item.textContent))`),
    'applied revision refreshes while the manual inspector stays open');
  log('manual-refresh-with-live-off',{refreshed:true});
  await click(review+' button[aria-label="Close inspector"]','close writing review');
  await eventually(async()=>!(await status()).initialized,'worker shutdown after close');
  await noWorker('after-review-close');
  await evaluate(`document.querySelector(${selector}).focus()`);
  for(const type of ['rawKeyDown','keyUp']){
    await app().send('Input.dispatchKeyEvent',{type,key:'z',code:'KeyZ',windowsVirtualKeyCode:90,modifiers:2});
  }
  await eventually(async()=>await text()===current,'one editor Undo restores exact original typo and neighboring text');
  const settled=[];
  for(let cycle=1;cycle<=3;cycle++){
    await typing('cycle-'+cycle+'-typing');
    const expectedText=await text();
    await eventually(async()=>JSON.stringify((await request({kind:'read',id:note.id})).content)
      .includes(expectedText),'cycle '+cycle+' edits saved');
    await noWorker('cycle-'+cycle+'-before-review');
    await selectText(true);
    await button('Review writing');
    assert.equal((await status()).initialized,false,'Opening review leaves the worker stopped');
    const samples=[];
    let worker;
    for(let check=1;check<=3;check++){
      await button('Check note',review);
      await eventually(()=>hasButton(replacement),'cycle '+cycle+' check '+check+' returned the expected suggestion');
      const sample=workerProbe();
      assert.equal(sample.workers.length,1);
      const current=sample.workers[0];
      worker??=current.pid;
      assert.equal(current.pid,worker,'One review reuses its worker across checks');
      samples.push(current.privateBytes);
    }
    const [first]=samples;
    // Allow allocator noise while rejecting substantial accumulation in this short fixture.
    assert(Math.max(...samples)-first<=16*1024*1024,'Private memory grew across checks in one review');
    settled.push(samples.at(-1));
    log('repeated-review',{cycle,worker,privateBytes:samples});
    assert.equal(await text(),expectedText,'Review does not edit the note');
    await click(review+' button[aria-label="Close inspector"]','close review after cycle '+cycle);
    await eventually(async()=>!(await status()).initialized,'worker stopped after cycle '+cycle);
    await noWorker('cycle-'+cycle+'-after-close');
  }
  assert(Math.max(...settled)-settled[0]<=16*1024*1024,'Settled worker memory grew across review cycles');

  await openSettings();
  await eventually(()=>evaluate(`document.querySelector(${JSON.stringify(enable)})?.getAttribute('aria-checked')==='false'`),'live stayed Off throughout manual review');
  await noWorker('post-disable');
  await closeSettings();
  console.log('Installed Writing: offline on-demand review, CDP composition, dictionaries, ignores, exact Undo, three repeated review cycles and worker exit.');

  await openSettings();
  await click(enable,'enable the live writing default');
  await eventually(()=>evaluate(`document.querySelector('[aria-label="Live feedback level"]')?.value==='essential'`),'default opt-in mode is Essential');
  await closeSettings();
  await noWorker('live-enabled-before-edit');
  const finding=()=>evaluate("Boolean(document.querySelector('.next-writing-spelling'))");
  await typing('typing-live-enabled');
  await eventually(finding,'debounced live underline');
  log('live-active',workerProbe());
  await eventually(async()=>!(await status()).initialized,'live idle timeout shuts down the worker');
  await noWorker('live-after-idle-timeout');

  await selectText();
  await evaluate(`(() => {
    window.__liveImeEvents=[];
    for(const type of ['compositionstart','compositionupdate','compositionend']){
      document.querySelector(${selector}).addEventListener(type,event=>window.__liveImeEvents.push([type,event.data]),{once:true});
    }
  })()`);
  await app().send('Input.imeSetComposition',{text:'にほん',selectionStart:3,selectionEnd:3});
  const activeComposition=()=>evaluate(`(() => {
    const body=document.querySelector(${selector});
    const marks=body.querySelectorAll('.next-writing-spelling,.next-writing-grammar,.next-writing-style');
    return body.hasAttribute('data-writing-composing') && body.textContent.endsWith('にほん') &&
      !document.querySelector('.next-writing-status button[aria-haspopup=dialog]') &&
      [...marks].every(mark=>getComputedStyle(mark).textDecorationLine==='none');
  })()`);
  try {
    await eventually(activeComposition,'live composition hides stale findings without replacing IME text');
    // Hold composition beyond the live debounce to check the actual cold worker stays off.
    await new Promise(resolve=>setTimeout(resolve,450));
    assert.equal(await activeComposition(),true,'Live findings stay hidden throughout composition');
    await noWorker('live-during-ime-composition');
    await app().send('Input.insertText',{text:'日本'});
    await eventually(async()=>String(await text()).endsWith('日本'),'live IME text committed');
    assert.deepEqual((await evaluate('window.__liveImeEvents')).map(([event])=>event),
      ['compositionstart','compositionupdate','compositionend']);
  } catch(error) {
    log('live-ime-event-diagnostic',{events:await evaluate('window.__liveImeEvents')});
    throw error;
  }
  const exactSpellingAnchor=()=>evaluate(`(() => {
    const body=document.querySelector(${selector});
    const findings=document.querySelector('.next-writing-status button[aria-haspopup=dialog]');
    if(!body || body.hasAttribute('data-writing-composing') || !findings)return false;
    for(const mark of body.querySelectorAll('.next-writing-spelling[data-writing-hit]')){
      if(mark.textContent!=='teh' || !getComputedStyle(mark).textDecorationLine.includes('underline'))continue;
      const bounds=mark.getBoundingClientRect();
      if(!bounds.width || !bounds.height)continue;
      const x=bounds.left+bounds.width/2, y=bounds.top+bounds.height/2;
      if(mark.contains(document.elementFromPoint(x,y)))return {x,y};
    }
    return false;
  })()`);
  const hit=await eventually(exactSpellingAnchor,'live checks resume after composition with a visible, clickable “teh” finding');
  const beforeSuggestion=await text();
  await app().send('Input.dispatchMouseEvent',{type:'mousePressed',...hit,button:'left',buttons:1,clickCount:1});
  await app().send('Input.dispatchMouseEvent',{type:'mouseReleased',...hit,button:'left',buttons:0,clickCount:1});
  await eventually(()=>evaluate(`Boolean(document.querySelector(${JSON.stringify(inlineCorrection)}))`),'anchored writing suggestion');
  await eventually(()=>evaluate("Boolean(document.querySelector('.next-writing-correction:not([aria-modal])'))"),'correction remains nonmodal');
  await button('Replace teh with the',inlineCorrection);
  await eventually(async()=>String(await text()).includes('I have the answer.'),'apply live suggestion');
  await eventually(()=>evaluate(`document.activeElement===document.querySelector(${selector})`),'focus returned to the editor');
  for(const type of ['rawKeyDown','keyUp']){
    await app().send('Input.dispatchKeyEvent',{type,key:'z',code:'KeyZ',windowsVirtualKeyCode:90,modifiers:2});
  }
  await eventually(async()=>await text()===beforeSuggestion,'one Undo restores the live correction exactly');
  await eventually(exactSpellingAnchor,'the exact “teh” finding refreshes after Undo');
  if(includeW5){
    const openSuggestion=async()=>{
      await eventually(exactSpellingAnchor,'a fresh exact “teh” finding');
      await click('.next-writing-status button[aria-haspopup=dialog]','open the anchored live correction');
    };
    const resume=async()=>{
      await selectText();
      await app().send('Input.insertText',{text:' x'});
      await eventually(exactSpellingAnchor,'typo is available after resetting the fixture decision');
    };
    for(const scope of ['personal','workspace']){
      await openSuggestion();
      const before=await text();
      await button(`Add “teh” to ${scope} dictionary`,inlineCorrection);
      await eventually(async()=> (await writing({op:'dictionaryList',scope})).words.includes('teh'),scope+' word persisted');
      await eventually(()=>evaluate(`!document.querySelector(${JSON.stringify(inlineCorrection)})`),'inline dictionary action closes');
      assert.equal(await text(),before);
      await writing({op:'dictionaryRemove',scope,word:'teh'});
      await resume();
    }
    await openSuggestion();
    const before=await text();
    await button('Ignore “teh” in this note',inlineCorrection);
    await eventually(()=>evaluate("document.querySelector('.next-writing-status')?.textContent.includes('Finding ignored in this note.')"),
      'inline note ignore confirmed');
    assert.equal(await text(),before);
    assert.equal(await exactSpellingAnchor(),false);
    await writing({op:'clearIgnored',resource_id:note.id});
    await resume();
    console.log('Installed W5 Writing: exact non-editing inspector emphasis and inline personal, workspace and note-ignore actions.');
  }
  await openSettings();
  assert.equal(workerProbe().workers.length,1,'A live worker is active before opt-out');
  await click(enable,'disable live Writing Assistant with an active worker');
  await eventually(async()=>!(await status()).initialized,'opt-out releases live worker');
  await noWorker('live-after-disable');
  assert.equal(await finding(),false,'Off clears inline findings');
  await closeSettings();
  console.log('Installed Live Writing: debounced scoped inline findings, IME fencing, exact Undo, idle shutdown and active-worker opt-out.');
}
