import assert from 'node:assert/strict';

export async function verifyInstalledHighlights({app, request, eventually, doc, restart}) {
  const title = 'Installed color and highlight fixture';
  const note = await request({kind:'createNote',title,collection:null});
  const saved = await request({kind:'save',id:note.id,title,revision:note.revision,content:doc('🧭 Shared highlight')});
  await restart();

  async function click(selector, label) {
    await eventually(() => app().evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`), label);
    await app().evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  }
  async function choose(text) {
    await eventually(() => app().evaluate(`(() => {
      const action = [...document.querySelectorAll('[role=menuitem], [role=menu] button')].find(button =>
        button.getClientRects().length && !button.disabled && button.textContent.trim() === ${JSON.stringify(text)});
      if (!action) return false;
      action.click();
      return true;
    })()`), text);
  }
  const row = 'button[data-row-open="'+note.id+'"]';
  await click('button[aria-label="Import and transfers"]', 'Library Import launcher');
  const importMenu = await eventually(() => app().evaluate(`(() => {
    const action = [...document.querySelectorAll('[role=menu] button')].find(button =>
      button.textContent.trim() === 'Import files…');
    return action && getComputedStyle(action).textAlign;
  })()`), 'visible Import menu');
  assert.match(importMenu,/^(left|start)$/);
  const escape = () => app().evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
  await escape();
  await click('button[aria-label="Library actions"]', 'Library More launcher');
  await eventually(() => app().evaluate(`[...document.querySelectorAll('[role=menu] button')].some(button =>
    button.getClientRects().length && button.textContent.trim() === 'New note')`), 'visible Library More actions');
  await escape();

  await click(row, 'open disposable color note');
  const editor = '[contenteditable=true][aria-label="Note body 1"]';
  await eventually(() => app().evaluate(`document.querySelector(${JSON.stringify(editor)})?.textContent === '🧭 Shared highlight'`), 'managed editor');
  await app().evaluate(`(() => {
    const body = document.querySelector(${JSON.stringify(editor)});
    body.focus();
    const range = document.createRange();
    range.selectNodeContents(body.querySelector('p'));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  })()`);
  await click('button[aria-label="Choose highlight color"]', 'highlight palette');
  await choose('green');
  await click('button[aria-label="Choose font color"]', 'font color palette');
  await choose('purple');
  await eventually(() => app().evaluate(`[...document.querySelectorAll('button')].some(button =>
    button.getAttribute('aria-label') === 'Apply last highlight color' && button.title === 'Apply green')
    && [...document.querySelectorAll('button')].some(button =>
    button.getAttribute('aria-label') === 'Apply last font color' && button.title === 'Apply purple')`),
  'both last-color controls reflect the palette choices');
  await click('button[aria-label="Apply last highlight color"]', 'reuse last highlight color');
  await click('button[aria-label="Apply last font color"]', 'reuse last font color');
  await app().evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{
    key:'s', code:'KeyS', ctrlKey:true, bubbles:true, cancelable:true
  }))`);
  const colored = await eventually(async () => {
    const current = await request({kind:'read',id:note.id});
    return current.revision !== saved.revision && current.content.content[0].content[0].marks?.length === 2 && current;
  }, 'committed UI-applied color marks');
  const paragraph = colored.content.content[0];
  const marks = paragraph.content[0].marks;
  assert.deepEqual(marks.map(mark=>mark.type).sort(),['highlight','textStyle']);
  const highlight = marks.find(mark=>mark.type==='highlight');
  assert.equal(highlight.attrs.color,'green');
  assert.ok(highlight.attrs.id);
  assert.equal(marks.find(mark=>mark.type==='textStyle').attrs.color,'purple');
  await restart();
  const reopenedEditor = await app().evaluate(`Boolean(document.querySelector(${JSON.stringify(editor)}))`);
  if (reopenedEditor) await click('button[aria-label="Return to Library"]', 'leave restored editor before reopen');
  await click(row, 'reopen saved color note');
  await eventually(() => app().evaluate(`(() => {
    const node = document.querySelector(${JSON.stringify(editor)});
    const mark = node?.querySelector('mark[data-color="green"]');
    const span = node?.querySelector('span.next-font-color[data-color="purple"]');
    return mark?.textContent === '🧭 Shared highlight' && span?.textContent === mark.textContent
      && mark.style.backgroundColor && getComputedStyle(span).color !== getComputedStyle(mark).color;
  })()`), 'reopened note displays both marks');

  const twins = await request({kind:'createNote',title:'Repeated occurrence fixture',collection:null});
  const occurrences = ['First: ', 'Second: '].map(text => ({
    ...paragraph,content:[{type:'text',text},...paragraph.content],
  }));
  await request({kind:'save',id:twins.id,title:twins.title,revision:twins.revision,
    content:{type:'doc',content:occurrences}});
  await click('button[aria-label="Return to Library"]', 'return to Library before highlight jump');
  const openBrowser = async () => {
    await eventually(() => app().evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find(button =>
        button.textContent.trim() === 'Highlights' && !button.disabled && button.getClientRects().length);
      if (!button) return false;
      button.click();
      return true;
    })()`), 'Highlights launcher');
  };
  const twinRows = "[aria-label='Highlight results'] button";
  const repeatedRows = `[...document.querySelectorAll(${JSON.stringify(twinRows)})].filter(button =>
    !button.disabled && button.querySelector('strong')?.textContent === 'Repeated occurrence fixture')`;
  const waitForRepeatedRows = () => eventually(() => app().evaluate(`(${repeatedRows}).length === 2`),
    'two repeated-mark results');
  const selectSecond = async () => {
    await waitForRepeatedRows();
    // Newest-first ties can reverse the document order of a shared mark.
    const found = await app().evaluate(`(() => {
      const matches = (${repeatedRows}).filter(button =>
        button.querySelector('span')?.textContent === 'Second: 🧭 Shared highlight');
      if (matches.length !== 1) return false;
      matches[0].click();
      return true;
    })()`);
    assert.equal(found,true,'Identify the second document occurrence by its visible context');
  };
  await openBrowser();
  await selectSecond();
  let jumpState;
  try {
    await eventually(async () => {
      jumpState = await app().evaluate(`(() => {
        const body = document.querySelector(${JSON.stringify(editor)});
        const selection = getSelection();
        const paragraphs = [...(body?.querySelectorAll('p') ?? [])];
        return {selected:selection.toString(),
          anchor:paragraphs.findIndex(p=>p.contains(selection.anchorNode)),
          focus:paragraphs.findIndex(p=>p.contains(selection.focusNode)),
          dialogOpen:Boolean(document.querySelector('[role=dialog]')),
          status:[...document.querySelectorAll('[role=status], [role=alert]')].map(node=>node.textContent).slice(-8)};
      })()`);
      return jumpState.selected === '🧭 Shared highlight' && jumpState.anchor === 1 && jumpState.focus === 1 && !jumpState.dialogOpen;
    }, 'exact second occurrence with non-BMP selection');
  } catch (error) {
    throw new Error(`Second occurrence did not select the required range: ${JSON.stringify(jumpState)}`, {cause:error});
  }

  await openBrowser();
  await waitForRepeatedRows();
  const beforeRevision = await request({kind:'read',id:twins.id});
  await request({kind:'save',id:twins.id,title:twins.title,revision:beforeRevision.revision,
    content:{type:'doc',content:[...occurrences,...doc('New saved revision').content]}});
  await selectSecond();
  await eventually(() => app().evaluate(`[...document.querySelectorAll('[role=status]')].some(node =>
    node.textContent.includes('saved highlight location could not be confirmed'))`), 'stale revision refusal');
  await escape();

  const current = await request({kind:'read',id:twins.id});
  await request({kind:'draft',id:twins.id,baseRevision:current.revision,token:'highlight-qualification',
    sequence:1,title:twins.title,content:doc('Protected fixture draft')});
  await openBrowser();
  await selectSecond();
  await eventually(() => app().evaluate(`[...document.querySelectorAll('[role=status]')].some(node =>
    node.textContent.includes('protected draft'))`), 'protected draft refusal');
  assert.deepEqual((await request({kind:'readDraft',id:twins.id})).content,doc('Protected fixture draft'));
  await escape();
  console.log('Installed Highlights: Library menus, editor palettes, last-color controls, save/reopen, second shared-ID UTF-16 occurrence and stale revision and protected draft refusals.');
}

export async function verifyWorkspaceHighlights({app,request,eventually,doc}) {
  await eventually(()=>app().evaluate(
    "document.querySelector('.workspace-pane-slot[data-focused=true] .next-note-bar')?.dataset.saveStatus==='saved'"),
  'preceding writing editor is saved before paging starts');
  const managedMark={type:'highlight',attrs:{id:'w3-shared-id',color:'green'}};
  const duplicate='🧭 W3 duplicate';
  const marked=(text,mark=managedMark)=>({type:'text',text,marks:[mark]});
  const paragraph=(...content)=>({type:'paragraph',content});
  const twins=await request({kind:'createNote',title:'W3 repeated highlight fixture',collection:null});
  const crowded=await request({kind:'createNote',title:'W3 paging fixture',collection:null});
  const repeated=paragraph(marked(duplicate),{type:'text',text:' / '},marked(duplicate));
  const many=Array.from({length:51},(_,index)=>paragraph(marked('W3 paging boundary '+index,{
    type:'highlight',attrs:{id:'w3-page-'+index,color:'purple'},
  })));
  await request({kind:'save',id:twins.id,title:twins.title,revision:twins.revision,content:{type:'doc',content:[repeated]}});
  await request({kind:'save',id:crowded.id,title:crowded.title,revision:crowded.revision,content:{type:'doc',content:many}});
  const evaluate=expression=>app().evaluate(expression);
  const exactButton=(name,scope='document')=>eventually(()=>evaluate(`(() => {
    const button=[...(${scope}?.querySelectorAll('button')??[])].find(node=>
      !node.disabled&&node.getClientRects().length&&node.textContent.trim()===${JSON.stringify(name)});
    if(!button)return false;
    button.click();return true;
  })()`),name);
  const field=(value)=>app().send('Input.insertText',{text:value});
  const key=async(key,windowsVirtualKeyCode,text)=>{
    const event={key,code:key,windowsVirtualKeyCode};
    await app().send('Input.dispatchKeyEvent',text?{...event,type:'keyDown',text,unmodifiedText:text}:{...event,type:'rawKeyDown'});
    await app().send('Input.dispatchKeyEvent',{...event,type:'keyUp'});
  };
  const workspace="document.querySelector('#next-workspace-highlights')";
  const inspector="document.querySelector('aside[aria-label=\"Note highlights inspector\"]')";
  const search='input[aria-label="Search highlights"]';
  const rowSelector='[data-highlight-row]';
  const findRows=(scope,count)=>eventually(()=>evaluate(`${scope}?.querySelectorAll(${JSON.stringify(rowSelector)}).length===${count}`),
    count+' scoped highlights');
  const openWorkspace=async()=>{
    await exactButton('Highlights');
    await eventually(()=>evaluate(`!${workspace}.hidden && !document.querySelector('[aria-label="Highlights"][role=dialog]')`),'nonmodal workspace Highlights');
  };
  const searchWorkspace=async(value)=>{
    await evaluate(`(() => {const search=${workspace}.querySelector(${JSON.stringify(search)});search.focus();search.select();})()`);
    await field(value);
  };
  const selectRow=(scope,index)=>eventually(()=>evaluate(`(() => {
    const row=${scope}?.querySelectorAll(${JSON.stringify(rowSelector)})[${index}];
    if(!row||row.disabled)return false;
    row.click();return true;
  })()`),'select exact highlight row '+index);
  const originalEditor=await evaluate(`(() => {
    const editor=document.querySelector('.workspace-pane-slot[data-focused=true] .tiptap');
    window.__w3OriginalEditor=editor;
    return Boolean(editor);
  })()`);
  assert(originalEditor,'Start with the open editor from installed writing qualification');

  await app().send('Emulation.setDeviceMetricsOverride',{width:1680,height:900,deviceScaleFactor:1,mobile:false});
  await openWorkspace();
  await searchWorkspace('W3 paging boundary');
  await findRows(workspace,50);
  await exactButton('purple',workspace);
  await findRows(workspace,50);
  const color=await evaluate(`${workspace}.querySelector('mark').style.backgroundColor`);
  assert.equal(color,'rgb(233, 213, 255)','Result excerpt displays the same purple as the editor');
  await exactButton('Next results',workspace);
  await findRows(workspace,1);
  await exactButton('Previous results',workspace);
  await findRows(workspace,50);
  await exactButton('Next results',workspace);
  await findRows(workspace,1);
  await exactButton('Open beside',workspace);
  await eventually(()=>evaluate(`(() => {
    const current=document.querySelector('.workspace-pane-slot[data-focused=true] .tiptap');
    return ${workspace}.hidden && current?.textContent.includes('W3 paging boundary') &&
      window.__w3OriginalEditor.isConnected && window.__w3OriginalEditor!==current;
  })()`),'open result beside while retaining the original mounted editor');
  await openWorkspace();
  assert.equal(await evaluate(`${workspace}.querySelector(${JSON.stringify(search)}).value`),'W3 paging boundary');
  assert.equal(await evaluate(`document.activeElement.getAttribute('data-highlight-row') === ${workspace}.querySelector('[data-highlight-row]').getAttribute('data-highlight-row')`),true);
  await findRows(workspace,1);
  await exactButton('All colors',workspace);
  await searchWorkspace('W3 duplicate');
  await findRows(workspace,2);
  // The candidate's note-title order uses ascending document positions within a note.
  await evaluate(`${workspace}.querySelectorAll(${JSON.stringify(rowSelector)})[0].focus()`);
  await key('ArrowDown',40);
  assert.equal(await evaluate(`document.activeElement===${workspace}.querySelectorAll(${JSON.stringify(rowSelector)})[1]`),true);
  await key('Enter',13,'\r');
  let jump;
  try {
    await eventually(async()=>{
      jump=await evaluate(`(() => {
        const selection=getSelection();
        const anchor=selection.anchorNode;
        const paragraph=(anchor?.nodeType===1?anchor:anchor?.parentElement)?.closest('p');
        const selected=selection.toString();
        const outcome={opened:${workspace}.hidden,selected,start:null,end:null,
          status:[...${workspace}.querySelectorAll('[role=status], [role=alert]')].map(node=>node.textContent)};
        if(!paragraph?.contains(selection.focusNode))return outcome;
        const prefix=document.createRange();
        prefix.selectNodeContents(paragraph);
        prefix.setEnd(selection.anchorNode,selection.anchorOffset);
        outcome.start=prefix.toString().length;
        prefix.setEnd(selection.focusNode,selection.focusOffset);
        outcome.end=prefix.toString().length;
        return outcome;
      })()`);
      return jump.opened&&jump.selected===duplicate&&jump.start===duplicate.length+3&&jump.end===2*duplicate.length+3;
    },'exact second identical non-BMP occurrence in one paragraph');
  } catch(error) {
    throw new Error('Exact keyboard jump did not reach the second occurrence: '+JSON.stringify(jump),{cause:error});
  }
  console.log(JSON.stringify({workspaceHighlightsPhase:'second-occurrence',start:jump.start,end:jump.end}));

  await exactButton('Note highlights');
  await findRows(inspector,2);
  await selectRow(inspector,0);
  await eventually(()=>evaluate(`(() => {
    const selection=getSelection();
    const anchor=selection.anchorNode;
    const paragraph=(anchor?.nodeType===1?anchor:anchor?.parentElement)?.closest('p');
    if(!paragraph?.contains(selection.focusNode)||selection.toString()!==${JSON.stringify(duplicate)})return false;
    const prefix=document.createRange();
    prefix.selectNodeContents(paragraph);
    prefix.setEnd(selection.anchorNode,selection.anchorOffset);
    return Boolean(${inspector})&&prefix.toString().length===0;
  })()`),'inspector selects the first occurrence and stays open');
  await openWorkspace();
  await findRows(workspace,2);
  const before=await request({kind:'read',id:twins.id});
  await request({kind:'save',id:twins.id,title:twins.title,revision:before.revision,
    content:{type:'doc',content:[paragraph({type:'text',text:'Moved first. '},...repeated.content)]}});
  await selectRow(workspace,1);
  await eventually(()=>evaluate(`${workspace}.textContent.includes('saved highlight location could not be confirmed')`),'moved revision refused');
  assert.equal(await evaluate(`${workspace}.hidden`),false);
  await exactButton('Refresh highlights',workspace);
  await findRows(workspace,2);
  const current=await request({kind:'read',id:twins.id});
  const protectedContent=doc('W3 protected fixture draft');
  await request({kind:'draft',id:twins.id,baseRevision:current.revision,token:'w3-highlight-qualification',
    sequence:1,title:twins.title,content:protectedContent});
  await selectRow(workspace,1);
  await eventually(()=>evaluate(`${workspace}.textContent.includes('protected draft')`),'protected note refused');
  assert.deepEqual((await request({kind:'readDraft',id:twins.id})).content,protectedContent);
  await exactButton('Back to workspace',workspace);
  await eventually(()=>evaluate("document.activeElement?.textContent?.trim()==='Highlights'"),'workspace trigger regains focus');
  await app().send('Emulation.clearDeviceMetricsOverride');
  console.log('Installed W3 Highlights: workspace browsing, 51-row paging and return state, stored swatch color, open beside, keyboard focus and second identical occurrence, scoped inspector, moved revision refusal and exact protected draft retention.');
}
