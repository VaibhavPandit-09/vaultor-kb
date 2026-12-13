import assert from 'node:assert/strict';

export async function qualifyInstalledConversion({app,request,eventually,restart}) {
  const title='Disposable selection conversion';
  const paragraph=content=>({type:'paragraph',content});
  const text=(value,marks)=>({type:'text',text:value,...(marks?{marks}:{})});
  const wrapped='A narrow editor wraps this single paragraph based on available space. '.repeat(6).trim();
  const original={type:'doc',content:[
    paragraph([text('Keep '),text('alpha',[{type:'bold'}]),{type:'hardBreak'},
      text('bravo',[{type:'link',attrs:{href:'https://example.invalid'}}]),text(' end')]),
    paragraph([text(wrapped)]),
    paragraph([text('Join first',[{type:'bold'}])]),
    paragraph([text('to second',[{type:'italic'}])]),
  ]};
  const note=await request({kind:'createNote',title,collection:null});
  await request({kind:'save',id:note.id,title,revision:note.revision,content:original});
  await restart();
  const selector='.next-pane[data-note-id="'+note.id+'"] .tiptap[contenteditable=true]';
  const evaluate=expression=>app().evaluate(expression);
  const click=async(selector,label)=>eventually(()=>evaluate(`(() => {
    const button=document.querySelector(${JSON.stringify(selector)});
    if(!button?.getClientRects().length||button.disabled)return false;
    button.click();return true;
  })()`),label);
  const openNote=async()=>{
    const library='button[aria-label="Return to Library"]';
    if(await evaluate(`Boolean(document.querySelector(${JSON.stringify(library)})?.getClientRects().length)`))await click(library,'return to Library');
    await click('button[data-row-open="'+note.id+'"]','open the conversion fixture through Library');
    await eventually(()=>evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`),'fixture editor ready');
  };
  const select=async(paragraphIndex,first,last,assertWrapped=false)=>{
    const result=await evaluate(`(() => {
      const editor=document.querySelector(${JSON.stringify(selector)});
      const paragraph=editor.querySelectorAll(':scope > p')[${paragraphIndex}];
      const walk=document.createTreeWalker(paragraph,NodeFilter.SHOW_TEXT);
      const nodes=[];while(walk.nextNode())nodes.push(walk.currentNode);
      const from=nodes[${first}],to=nodes[${last}];
      const range=document.createRange();
      range.setStart(from,0);range.setEnd(to,to.length);
      editor.focus();
      const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      const rectangles=[...range.getClientRects()].filter(rect=>rect.width&&rect.height);
      const hit=rectangles.find(rect=>rect.top>=0&&rect.bottom<=innerHeight);
      return {lineCount:new Set(rectangles.map(rect=>Math.round(rect.top))).size,
        x:hit?.left+Math.min(8,hit?.width/2),y:hit&&(hit.top+hit.bottom)/2};
    })()`);
    if(assertWrapped)assert(result.lineCount>1,'Fixture must visibly wrap in the installed editor');
    await eventually(()=>evaluate("!document.querySelector('.next-editor-tools[data-selection=true] button[aria-label=\"Convert to\"]')?.disabled && Boolean(document.querySelector('.next-editor-tools[data-selection=true] button[aria-label=\"Convert to\"]'))"),'conversion toolbar from selected existing text');
    return result;
  };
  const convert=async label=>eventually(()=>evaluate(`(() => {
    const action=[...document.querySelectorAll('[role="menu"][aria-label="Convert to"] [role=menuitem]')]
      .find(button=>button.textContent.trim()===${JSON.stringify(label)}&&!button.disabled);
    if(!action)return false;action.click();return true;
  })()`),'activate '+label);
  const key=async(key,code,keyCode,modifiers)=>{
    for(const type of ['rawKeyDown','keyUp'])await app().send('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode:keyCode,modifiers});
  };
  const read=()=>request({kind:'read',id:note.id});
  await openNote();
  await select(0,1,2);
  await click('.next-editor-tools[data-selection=true] button[aria-label="Convert to"]','open visible Convert to');
  await convert('Numbered list');
  const checkNumbered=()=>evaluate(`(() => {
    const editor=document.querySelector(${JSON.stringify(selector)});
    const list=editor.querySelector(':scope > ol');
    return editor.querySelector(':scope > p')?.textContent==='Keep ' &&
      list?.children.length===2 && list.children[0].querySelector('strong')?.textContent==='alpha' &&
      list.children[1].querySelector('a')?.textContent==='bravo' &&
      list.nextElementSibling?.textContent===' end' && document.activeElement===editor;
  })()`);
  await eventually(checkNumbered,'two marked numbered items, unchanged surroundings and editor focus');
  await key('z','KeyZ',90,2);
  await eventually(()=>evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}+' > p > br'))`),'one Undo restores the original explicit break');
  await key('z','KeyZ',90,10);
  await eventually(checkNumbered,'Redo restores the selected list');

  await app().send('Emulation.setDeviceMetricsOverride',{width:775,height:800,deviceScaleFactor:1,mobile:false});
  const hit=await select(2,0,0,true);
  assert(Number.isFinite(hit.x)&&Number.isFinite(hit.y),'The wrapped selection has a visible pointer target');
  await app().send('Input.dispatchMouseEvent',{type:'mousePressed',button:'right',buttons:2,clickCount:1,x:hit.x,y:hit.y});
  await app().send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'right',buttons:0,clickCount:1,x:hit.x,y:hit.y});
  await convert('Checklist');
  const persisted=await eventually(async()=>{
    const value=await read();
    const blocks=value.content.content;
    const list=blocks.find(block=>block.type==='taskList');
    return list?.content?.length===1&&list.content[0].content[0].content[0].text===wrapped?value.content:false;
  },'autosaved one checklist item for the visually wrapped paragraph');
  await restart();
  await openNote();
  await eventually(()=>evaluate(`(() => {
    const editor=document.querySelector(${JSON.stringify(selector)});
    return editor.querySelector(':scope > ol')?.children.length===2 &&
      editor.querySelector(':scope > ul[data-type=taskList]')?.children.length===1;
  })()`),'converted note rendered after process restart');
  assert.deepEqual((await read()).content,persisted,'Exact converted JSON survives restart');
  await evaluate(`(() => {
    const editor=document.querySelector(${JSON.stringify(selector)});
    const first=[...editor.querySelectorAll(':scope > p > strong')].find(mark=>mark.textContent==='Join first').firstChild;
    const second=[...editor.querySelectorAll(':scope > p > em')].find(mark=>mark.textContent==='to second').firstChild;
    editor.focus();
    getSelection().setBaseAndExtent(first,first.length,second,0);
    document.dispatchEvent(new Event('selectionchange'));
  })()`);
  await click('.next-editor-tools[data-selection=true] button[aria-label="Convert to"]','open Convert to for the selected paragraph boundary');
  await convert('Join selected lines');
  await eventually(()=>evaluate(`[...document.querySelector(${JSON.stringify(selector)}).querySelectorAll(':scope > p')]
    .some(p=>p.textContent==='Join first to second'&&p.querySelector('strong')&&p.querySelector('em'))`),
    'joining just the boundary preserves text and both marks');
  const check=selector+' > ul[data-type=taskList] input[type=checkbox]';
  await click(check,'check the first task');
  await evaluate(`(() => {
    const editor=document.querySelector(${JSON.stringify(selector)});
    const line=editor.querySelector(':scope > ul[data-type=taskList] li p');
    const range=document.createRange();
    range.selectNodeContents(line);
    editor.focus();getSelection().removeAllRanges();getSelection().addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  })()`);
  await click('.next-editor-tools[data-selection=true] button[aria-label="Convert to"]','open Convert to on the checked item');
  await convert('Bulleted list');
  await eventually(()=>evaluate("document.querySelector('[role=dialog]')?.textContent.includes('Checked states')"),
    'changing a checked item requests confirmation');
  await eventually(()=>evaluate(`(() => {
    const confirm=[...document.querySelectorAll('[role=dialog] button')].find(button=>button.textContent.trim()==='Convert');
    if(!confirm)return false;confirm.click();return true;
  })()`),'confirm removal of the checked state');
  await eventually(()=>evaluate(`document.activeElement===document.querySelector(${JSON.stringify(selector)}) &&
    Boolean(document.querySelector(${JSON.stringify(selector+' > ul:not([data-type])')}))`),
    'the confirmed list conversion returned focus to the editor');
  console.log('Installed editor conversion: explicit and visually wrapped lines, preserved marks and prose, Undo/Redo, pointer conversion, durable reopen, boundary join and checked-state confirmation focus.');
}
