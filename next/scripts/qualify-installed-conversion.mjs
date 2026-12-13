import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';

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
  let note=await request({kind:'createNote',title,collection:null});
  await request({kind:'save',id:note.id,title,revision:note.revision,content:original});
  await restart();
  let selector='.next-pane[data-note-id="'+note.id+'"] .tiptap[contenteditable=true]';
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
      return {lineCount:new Set(rectangles.map(rect=>Math.round(rect.top))).size};
    })()`);
    if(assertWrapped)assert(result.lineCount>1,'Fixture must visibly wrap in the installed editor');
    await eventually(()=>evaluate("!document.querySelector('.next-editor-tools[data-selection=true] button[aria-label=\"Convert to\"]')?.disabled && Boolean(document.querySelector('.next-editor-tools[data-selection=true] button[aria-label=\"Convert to\"]'))"),'conversion toolbar from selected existing text');
    return result;
  };
  const pointerState=async()=>evaluate(`(() => {
    const owner=document.querySelector(${JSON.stringify(selector)});
    const selection=owner.editor.state.selection;
    return {length:getSelection().toString().length,from:selection.from,to:selection.to,
      editorFocus:document.activeElement===owner};
  })()`);
  const rightClick=async(label)=>{
    const expected=await pointerState();
    assert(expected.length>0 && expected.to>expected.from, label+' requires matching DOM and editor selections');
    // Use integer WebView coordinates and confirm both DOM and ProseMirror
    // agree that the point is inside the selection after hover/layout.
    const hit=await eventually(async()=>{
      const point=await evaluate(`(() => {
        const owner=document.querySelector(${JSON.stringify(selector)});
        const selection=getSelection();
        if(!selection.rangeCount||selection.isCollapsed||!owner?.contains(selection.anchorNode)||
           !owner.contains(selection.focusNode))return false;
        const range=selection.getRangeAt(0);
        const view=owner.editor.view;
        const {from,to}=view.state.selection;
        for(const box of range.getClientRects()){
          const left=Math.max(0,box.left),right=Math.min(innerWidth,box.right);
          const top=Math.max(0,box.top),bottom=Math.min(innerHeight,box.bottom);
          if(right-left<4||bottom-top<4)continue;
          for(const part of [0.5,0.25,0.75]){
            const x=Math.round(left+(right-left)*part),y=Math.round((top+bottom)/2);
            const target=document.elementFromPoint(x,y);
            const caret=document.caretRangeFromPoint(x,y);
            const pos=view.posAtCoords({left:x,top:y})?.pos;
            if(owner.contains(target)&&caret&&range.isPointInRange(caret.startContainer,caret.startOffset)&&
               pos>from&&pos<to)return {x,y,pos};
          }
        }
        return false;
      })()`);
      if(!point)return false;
      await app().send('Input.dispatchMouseEvent',{type:'mouseMoved',x:point.x,y:point.y});
      return evaluate(`new Promise(resolve=>requestAnimationFrame(()=>{
        const owner=document.querySelector(${JSON.stringify(selector)});
        const {from,to}=owner.editor.state.selection;
        const pos=owner.editor.view.posAtCoords({left:${point.x},top:${point.y}})?.pos;
        const target=document.elementFromPoint(${point.x},${point.y});
        resolve(from===${expected.from}&&to===${expected.to}&&
          getSelection().toString().length===${expected.length}&&pos>from&&pos<to&&owner.contains(target)
          ? {x:${point.x},y:${point.y},pos}:false);
      }))`);
    },label+' has a stable pointer target inside the editor selection');
    await evaluate(`(() => {
      const owner=document.querySelector(${JSON.stringify(selector)});
      const trace=[];
      const listeners=['pointerdown','mousedown','contextmenu','mouseup','selectionchange'].map(type=>{
        const listener=event=>{
          const {from,to}=owner.editor.state.selection;
          trace.push({type,button:event.button,inside:owner.contains(event.target),
            length:getSelection().toString().length,from,to});
        };
        document.addEventListener(type,listener,true);
        return [type,listener];
      });
      window.__vaultorConversionPointerTrace=()=>{
        for(const [type,listener] of listeners)document.removeEventListener(type,listener,true);
        delete window.__vaultorConversionPointerTrace;
        return trace;
      };
    })()`);
    let afterPress;
    let afterRelease;
    try{
      const pointer={button:'right',clickCount:1,x:hit.x,y:hit.y};
      await app().send('Input.dispatchMouseEvent',{type:'mousePressed',buttons:2,...pointer});
      afterPress=await pointerState();
      await app().send('Input.dispatchMouseEvent',{type:'mouseReleased',buttons:0,...pointer});
      afterRelease=await pointerState();
      await eventually(()=>evaluate("Boolean(document.querySelector('.next-context-menu[aria-label=\"Convert to\"]'))"),
        label+' opens the editor pointer menu');
    }finally{
      const events=await evaluate('window.__vaultorConversionPointerTrace()');
      console.log('Conversion pointer trace: '+JSON.stringify({label,hit,before:expected,afterPress,afterRelease,events}));
    }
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
  await select(2,0,0,true);
  await key('F10','F10',121,8);
  await eventually(()=>evaluate("Boolean(document.querySelector('.next-context-menu[aria-label=\"Convert to\"]'))"),
    'wrapped selection opens the keyboard menu');
  await key('Escape','Escape',27,0);
  await eventually(()=>evaluate("!document.querySelector('.next-context-menu[aria-label=\"Convert to\"]')"),
    'Escape dismisses the keyboard menu');
  await select(2,0,0,true);
  await rightClick('wrapped selection');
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
  const resetFixture=async(title,content)=>{
    note=await request({kind:'createNote',title,collection:null});
    await request({kind:'save',id:note.id,title,revision:note.revision,content});
    selector='.next-pane[data-note-id="'+note.id+'"] .tiptap[contenteditable=true]';
    await restart();
    await openNote();
  };

  const clickLabel=async(label,scope='document')=>eventually(()=>evaluate(`(() => {
    const button=[...(${scope}?.querySelectorAll('button')??[])].find(node=>!node.disabled&&node.getClientRects().length&&node.textContent.trim()===${JSON.stringify(label)});
    if(!button)return false;button.click();return true;
  })()`),label);
  const openConvert=()=>click('.next-editor-tools[data-selection=true] button[aria-label="Convert to"]','open selection Convert to');
  const savedAs=async(check,label)=>eventually(async()=>{
    const saved=await read();
    return check(saved.content.content)?saved.content:false;
  },label);

  const match='🧭 Exact conversion highlight';
  const savedHighlight={type:'highlight',attrs:{id:'installed-conversion-repeat',color:'green',createdAt:'2026-12-13T00:00:00Z'}};
  const foreground={type:'textStyle',attrs:{color:'blue'}};
  const lineBreak={type:'hardBreak'};
  await resetFixture('Rich partial conversion',{type:'doc',content:[paragraph([
    text('Before '),text(match,[savedHighlight,foreground,{type:'bold'}]),lineBreak,
    text(match,[savedHighlight,foreground,{type:'link',attrs:{href:'https://example.invalid'}}]),text(' after'),
  ])]});
  const seeded=(await read()).content;
  // Resetting a draft uses the editor's canonical representation, which includes
  // schema defaults and canonical mark order even when the fixture seed omits them.
  const baseline=await evaluate(`document.querySelector(${JSON.stringify(selector)})?.editor?.getJSON()`);
  assert.equal(baseline?.content[0]?.content.filter(node=>node.type==='hardBreak').length,1);
  assert.deepEqual(baseline.content[0].content.map(node=>node.text),seeded.content[0].content.map(node=>node.text));
  const checkRich=()=>{
    const id=JSON.stringify(savedHighlight.attrs.id);
    return evaluate(`(() => {
      const body=document.querySelector(${JSON.stringify(selector)});
      const list=body?.querySelector(':scope > ol');
      const highlights=list?.querySelectorAll('mark[data-highlight-id]');
      return body?.querySelector(':scope > p')?.textContent==='Before ' && list?.children.length===2 &&
        list.nextElementSibling?.textContent===' after' && highlights?.length===2 &&
        [...highlights].every(node=>node.dataset.highlightId===${id}&&node.textContent===${JSON.stringify(match)}) &&
        Boolean(list.children[0].querySelector('strong')) && Boolean(list.children[1].querySelector('a'));
    })()`);
  };
  const waitForOneUndo=async(label)=>{
    await key('z','KeyZ',90,2);
    await eventually(()=>evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}+' > p > br'))`),label+' restores the explicit line');
    await eventually(async()=>isDeepStrictEqual((await read()).content,baseline),label+' restores exact saved rich JSON');
  };
  await select(0,1,2);
  await openConvert();
  await convert('Numbered list');
  await eventually(checkRich,'toolbar converted only the two rich selected lines');
  await savedAs(blocks=>blocks[1]?.type==='orderedList','toolbar result committed');
  await waitForOneUndo('one toolbar conversion Undo');
  await select(0,1,2);
  await rightClick('rich partial selection');
  await convert('Numbered list');
  await eventually(checkRich,'right-click converted only the two rich selected lines');
  await savedAs(blocks=>blocks[1]?.type==='orderedList','right-click result committed');
  await waitForOneUndo('one right-click conversion Undo');
  await key('z','KeyZ',90,10);
  const richSaved=await savedAs(blocks=>blocks[1]?.type==='orderedList','right-click Redo committed');
  const convertedItems=richSaved.content[1].content;
  assert.equal(convertedItems.length,2);
  for(const [index,item] of convertedItems.entries()){
    const marks=item.content[0].content[0].marks;
    assert(marks.some(mark=>mark.type==='highlight'&&mark.attrs.id===savedHighlight.attrs.id&&mark.attrs.color==='green'));
    assert(marks.some(mark=>mark.type==='textStyle'&&mark.attrs.color==='blue'));
    assert(marks.some(mark=>mark.type===(index===0?'bold':'link')));
  }
  await restart();
  await openNote();
  assert.deepEqual((await read()).content,richSaved);
  await eventually(checkRich,'saved rich conversion reopened');
  await app().send('Emulation.setDeviceMetricsOverride',{width:1500,height:850,deviceScaleFactor:1,mobile:false});
  await clickLabel('Note highlights');
  const inspector='aside[aria-label="Note highlights inspector"]';
  await eventually(()=>evaluate(`(() => {
    const rows=[...(document.querySelector(${JSON.stringify(inspector)})?.querySelectorAll('[data-highlight-row]')??[])];
    return rows.length===2&&rows.every(row=>row.textContent.includes(${JSON.stringify(match)}))
      &&rows[0].dataset.highlightRow!==rows[1].dataset.highlightRow;
  })()`),'two distinct saved occurrences for the same highlight ID and text');
  await eventually(()=>evaluate(`(() => {
    const rows=document.querySelector(${JSON.stringify(inspector)})?.querySelectorAll('[data-highlight-row]');
    if(rows?.length!==2||rows[1].disabled)return false;
    rows[1].click();return true;
  })()`),'activate the second identical saved occurrence');
  await eventually(()=>evaluate(`(() => {
    const body=document.querySelector(${JSON.stringify(selector)});
    const selection=getSelection(), second=body?.querySelector(':scope > ol > li:nth-child(2)');
    if(!second?.contains(selection.anchorNode)||!second.contains(selection.focusNode)||selection.toString()!==${JSON.stringify(match)})return false;
    const prefix=document.createRange();
    prefix.selectNodeContents(second.querySelector('p'));prefix.setEnd(selection.anchorNode,selection.anchorOffset);
    return prefix.toString().length===0&&selection.toString().length===${match.length};
  })()`),'exact second nested UTF-16 Highlights jump after reopen');
  await app().send('Emulation.clearDeviceMetricsOverride');
  console.log('Installed rich conversion: both entry points, one Undo each, exact saved marks after restart, and the second shared-ID UTF-16 Highlights occurrence.');

  await resetFixture('Structured conversion previews',{type:'doc',content:[
    paragraph([text('Keep'),text('\t  padded  ',[{type:'bold'}]),lineBreak,text('  line\t',[{type:'italic'}]),text('after')]),
    paragraph([text('Name\tValue'),lineBreak,text('"A\tB"\tvalue'),lineBreak,text('short')]),
    paragraph([text('  Straße  ',[{type:'bold'}])]),
  ]});
  await select(2,0,0);
  await click('.next-editor-tools[data-selection=true] button[aria-label="Transform text"]','open Transform text');
  await clickLabel('UPPERCASE',`document.querySelector('[role="menu"][aria-label="Transform text"]')`);
  await savedAs(blocks=>blocks.some(block=>block.content?.[0]?.text==='  STRASSE  '&&block.content[0].marks.some(mark=>mark.type==='bold')),
    'uppercase preserves selected whitespace and mark');
  await select(0,1,2);
  await openConvert();
  await convert('Code block');
  await eventually(()=>evaluate("document.querySelector('[role=dialog]')?.textContent.includes('formatting, links and highlights')"),
    'code conversion warns before losing marks');
  await clickLabel('Convert',`document.querySelector('[role=dialog]')`);
  await savedAs(blocks=>blocks[0]?.content?.[0]?.text==='Keep'&&blocks[1]?.type==='codeBlock'&&
    blocks[1].content[0].text==='\t  padded  \n  line\t'&&blocks[2]?.content?.[0]?.text==='after','exact code whitespace and unchanged surroundings');

  await select(2,0,2);
  await openConvert();
  await convert('Text to table…');
  await eventually(()=>evaluate(`(() => {
    const select=document.querySelector('[role=dialog] select');
    if(!select)return false;
    select.value='\t';select.dispatchEvent(new Event('change',{bubbles:true}));return true;
  })()`),'choose the explicit tab delimiter');
  await click('[role=dialog] label:nth-of-type(2) input','choose first-row headers');
  await eventually(()=>evaluate("document.querySelector('[role=dialog] th')?.textContent==='Name'"),'preview displays the selected header row');
  await eventually(()=>evaluate("[...document.querySelectorAll('[role=dialog] button')].some(button=>button.textContent==='Convert to table'&&button.disabled)"),
    'uneven rows require an explicit choice');
  await click('[role=dialog] label:nth-of-type(3) input','pad short rows deliberately');
  await clickLabel('Convert to table',`document.querySelector('[role=dialog]')`);
  const tableSaved=await savedAs(blocks=>{
    const table=blocks.find(block=>block.type==='table');
    return table?.content[0]?.content[0]?.type==='tableHeader'&&table.content[1]?.content[0]?.content[0]?.content[0]?.text==='A\tB'&&
      !table.content[2]?.content[1]?.content[0]?.content?.length;
  },'converted quote, tab data, headers and empty padded cell committed');
  await evaluate(`(() => {
    const cell=document.querySelector(${JSON.stringify(selector)}+' table td p');
    const editor=document.querySelector(${JSON.stringify(selector)});
    editor.focus();getSelection().collapse(cell.firstChild,1);
    document.dispatchEvent(new Event('selectionchange'));
  })()`);
  await eventually(()=>evaluate(`(() => {
    const state=document.querySelector(${JSON.stringify(selector)})?.editor?.state;
    return state?.selection.empty&&state.selection.$from.depth>0&&state.selection.$from.node(1).type.name==='table';
  })()`),'editor caret settled inside the table');
  await key('F10','F10',121,8);
  await convert('Table to TSV (whole table)');
  await eventually(()=>evaluate("document.querySelector('[role=dialog]')?.textContent.includes('whole table')"),'whole-table TSV scope confirmed');
  await clickLabel('Convert',`document.querySelector('[role=dialog]')`);
  await savedAs(blocks=>blocks.some(block=>block.type==='paragraph'&&block.content?.[0]?.text==='Name\tValue\r\n"A\tB"\tvalue\r\nshort\t'),
    'quoted TSV committed from the whole table');
  await key('z','KeyZ',90,2);
  await eventually(async()=>isDeepStrictEqual((await read()).content,tableSaved),'one Undo restores the exact table');
  console.log('Installed structured conversion: marked Unicode case change, confirmed exact code whitespace, explicit table preview and padding, quoted TSV and one Undo.');

}
