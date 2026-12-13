import assert from 'node:assert/strict';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function qualifyInstalledHighlightsTrash({app, request, eventually, doc, restart, external}) {
  const evaluate=expression=>app().evaluate(expression);
  const send=(method,params)=>app().send(method,params);
  const visibleButton=(name,scope='document')=>`[...(${scope}?.querySelectorAll('button')??[])].find(button=>
    button.getClientRects().length && !button.disabled &&
    (button.getAttribute('aria-label')||button.textContent.trim())===${JSON.stringify(name)})`;
  const click=(name,scope)=>eventually(()=>evaluate(`(() => {
    const button=${visibleButton(name,scope)};
    if(!button)return false;
    button.click();return true;
  })()`),name);
  const ready=()=>eventually(()=>evaluate("Boolean(document.querySelector('[data-ready=true][data-session-ready=true]'))"),'installed Library state');
  const key=async(key,code,windowsVirtualKeyCode,modifiers=0)=>{
    for(const type of ['rawKeyDown','keyUp'])await send('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode,modifiers});
  };
  const escape=()=>key('Escape','Escape',27);
  const menu="document.querySelector('.next-context-menu')";
  const dialog="document.querySelector('[role=dialog]')";
  const review=title=>eventually(()=>evaluate(`${dialog}?.textContent.includes(${JSON.stringify(title)})`),title);
  const row=id=>`[data-row-open="${id}"]`;
  const showRow=id=>eventually(()=>evaluate(`Boolean(document.querySelector(${JSON.stringify(row(id))})?.getClientRects().length)`),'visible Library row');
  const focusRow=async id=>{
    await showRow(id);
    await evaluate(`document.querySelector(${JSON.stringify(row(id))}).focus()`);
  };
  const awaitNoDialog=()=>eventually(()=>evaluate(`!${dialog}`),'confirmation dismissed');

  const path=join(external,'highlights-trash-fixture');
  await mkdir(path);
  const file='Linked trash sentinel.md';
  const original=Buffer.from('# Linked trash sentinel\r\n\r\nThese original bytes must remain.\r\n');
  await writeFile(join(path,file),original);
  const linked=data=>request({kind:'linked',request:data});
  const source=await linked({op:'register',path});
  const opened=await linked({op:'open',source:source.id,path:file});
  assert(opened.documentId,'durable linked resource ID');
  const linkedId='linked:'+opened.documentId;
  const title='Review and restore this managed note';
  const note=await request({kind:'createNote',title,collection:null});
  const content=doc('Preserve this exact text');
  await request({kind:'save',id:note.id,title,revision:note.revision,content});
  const saved=await request({kind:'read',id:note.id});
  const preferences=await request({kind:'preferences'});
  await request({kind:'preferences',value:{...preferences,theme:'dark',sidebarOpen:true}});
  await restart();
  await ready();
  await eventually(()=>evaluate("document.documentElement.classList.contains('dark')"),'Dark theme');

  const panel="document.querySelector('#next-workspace-highlights:not([hidden])')";
  const libraryIdle=()=>eventually(()=>evaluate(
    "Boolean(document.querySelector('.next-library[aria-busy=false]')?.getClientRects().length)"),
  'visible Library ready for input');
  const closeHighlights=async()=>{
    await click('Back to workspace',panel);
    // Closing Highlights restores keyboard focus on the next animation frame.
    await eventually(()=>evaluate(`!${panel} && document.activeElement?.matches('button[aria-controls="next-workspace-highlights"]')`),
      'Highlights closed and focus returned');
    await libraryIdle();
  };
  const count=text=>eventually(()=>evaluate(`${panel}?.querySelector('.next-highlight-status [role=status]')?.textContent===${JSON.stringify(text)}`),text);
  async function geometry(label) {
    const state=await evaluate(`(() => {
      const panel=${panel};
      const toolbar=document.querySelector('.next-desktop-toolbar').getBoundingClientRect();
      const bounds=panel.getBoundingClientRect();
      const controls=[panel.querySelector('h2'),...panel.querySelectorAll('.next-highlight-filters input,.next-highlight-filters select,.next-highlight-status button')];
      return {width:innerWidth,toolbarBottom:toolbar.bottom,titleTop:controls[0].getBoundingClientRect().top,
        inBounds:controls.every(node=>{const r=node.getBoundingClientRect();return r.width>0&&r.top>=toolbar.bottom&&r.left>=bounds.left&&r.right<=bounds.right;}),
        selected:[...panel.querySelectorAll('select')].map(select=>select.selectedOptions[0].textContent)};
    })()`);
    assert(state.inBounds,`Highlights controls crossed the caption or panel at ${label}: ${JSON.stringify(state)}`);
    assert.deepEqual(state.selected,['All collections','Group by note on this page']);
    console.log(JSON.stringify({installedHighlights:label,...state}));
  }
  await click('Highlights');
  await count('0 saved highlights');
  await geometry('Dark empty');
  await click('Refresh highlights',panel);
  await count('0 saved highlights');
  await geometry('Dark empty after Refresh');
  await closeHighlights();

  const marked=doc('An indexed highlight');
  marked.content[0].content[0].marks=[{type:'highlight',attrs:{id:'installed-trash-layout-mark',color:'green'}}];
  const markedNote=await request({kind:'createNote',title:'Installed geometry highlight',collection:null});
  await request({kind:'save',id:markedNote.id,title:markedNote.title,revision:markedNote.revision,content:marked});
  await click('Highlights');
  await count('1 saved highlight');
  assert(await evaluate(`Boolean(${panel}.querySelector('[data-highlight-row]'))`));
  await geometry('Dark populated');
  const wide=await evaluate('innerWidth');
  try {
    await send('Emulation.setDeviceMetricsOverride',{width:680,height:640,deviceScaleFactor:1,mobile:false});
    await eventually(()=>evaluate('innerWidth===680'),'narrow WebView viewport');
    await geometry('Dark populated, narrow CSS viewport');
  } finally {
    await send('Emulation.clearDeviceMetricsOverride',{});
  }
  await eventually(()=>evaluate(`innerWidth===${wide}`),'original WebView viewport restored');
  await closeHighlights();

  async function point(selector) {
    return eventually(()=>evaluate(`(() => {
      const node=document.querySelector(${JSON.stringify(selector)});
      if(!node?.getClientRects().length)return null;
      const box=node.getBoundingClientRect(),x=box.left+box.width/2,y=box.top+box.height/2;
      return node.contains(document.elementFromPoint(x,y))?{x,y}:null;
    })()`),'hit-tested '+selector);
  }
  const mouse=(type,point,button,buttons)=>send('Input.dispatchMouseEvent',{type,...point,button,buttons,clickCount:type==='mouseMoved'?0:1});
  async function beginDrag(id,state) {
    const selector=row(id);
    await showRow(id);
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`);
    const from=await point(selector);
    await mouse('mouseMoved',from,'none',0);
    await mouse('mousePressed',from,'left',1);
    await mouse('mouseMoved',{x:from.x+10,y:from.y},'left',1);
    const trash='.sidebar-nav[data-trash-drop]';
    const target=await point(trash);
    await mouse('mouseMoved',target,'left',1);
    await eventually(()=>evaluate(`document.querySelector('${trash}').dataset.dropState===${JSON.stringify(state)}`),'Trash target '+state);
    return ()=>mouse('mouseReleased',target,'left',0);
  }
  async function checkMenuStyle(entry) {
    let rowStyle;
    try {
      rowStyle=await eventually(()=>evaluate(`(() => {
        const action=${visibleButton('Move to Trash…',menu)};
        if(!action)return null;
        const icon=action.querySelector('.menu-icon');
        return {danger:action.classList.contains('menu-destructive'), icon:Boolean(icon?.querySelector('.lucide-trash-2')),
          color:getComputedStyle(action).color,
          background:getComputedStyle(action.closest('.next-context-menu')).backgroundColor,
          iconColor:icon && getComputedStyle(icon).color};
      })()`),entry+' shows styled Move to Trash');
    } catch(error) {
      const state=await evaluate(`(() => ({
        menus:[...document.querySelectorAll('.next-context-menu [role=menuitem]')].map(node=>node.textContent.trim()).slice(0,24),
        libraryBusy:document.querySelector('.next-library')?.getAttribute('aria-busy'),
        focus:document.activeElement?.className, hasFocus:document.hasFocus(), width:innerWidth
      }))()`);
      throw new Error(entry+' did not show the required menu action: '+JSON.stringify(state),{cause:error});
    }
    assert(rowStyle.danger && rowStyle.icon);
    assert.equal(rowStyle.iconColor,rowStyle.color);
    const values=color=>color.match(/[\d.]+/g).map(Number);
    const luminance=rgb=>rgb.slice(0,3).map(value=>value/255)
      .map(value=>value<=0.04045?value/12.92:((value+0.055)/1.055)**2.4)
      .reduce((total,value,index)=>total+value*[0.2126,0.7152,0.0722][index],0);
    const surface=values(rowStyle.background);
    const alpha=surface[3]??1;
    const onWhite=surface.slice(0,3).map(value=>value*alpha+255*(1-alpha));
    assert((luminance(values(rowStyle.color))+0.05)/(luminance(onWhite)+0.05)>=4.5,
      'Dark menu text contrast over the popup surface');
  }
  const more='[data-resource-id="'+note.id+'"] button[aria-haspopup=menu]';
  async function openFromMore() {
    await libraryIdle();
    await showRow(note.id);
    await evaluate(`document.querySelector(${JSON.stringify(more)}).scrollIntoView({block:'center'})`);
    const target=await point(more);
    await mouse('mouseMoved',target,'none',0);
    await mouse('mousePressed',target,'left',1);
    await mouse('mouseReleased',target,'left',0);
  }
  await openFromMore();
  await checkMenuStyle('Library three-dot');
  await escape();
  const notePoint=await point(row(note.id));
  await mouse('mouseMoved',notePoint,'none',0);
  await mouse('mousePressed',notePoint,'right',2);
  await mouse('mouseReleased',notePoint,'right',0);
  await checkMenuStyle('Library right-click');
  await escape();
  await focusRow(note.id);
  await key('F10','F10',121,8);
  await checkMenuStyle('Library Shift+F10');
  await escape();
  await focusRow(note.id);
  await key('Delete','Delete',46);
  await review('Move resources to Trash');
  await click('Cancel',dialog);
  await awaitNoDialog();

  let release=await beginDrag(linkedId,'invalid');
  await release();
  assert(await evaluate(`!${dialog}`),'linked original cannot open Trash confirmation');
  assert.deepEqual(await readFile(join(path,file)),original);

  release=await beginDrag(note.id,'valid');
  await escape();
  await release();
  assert(await evaluate(`!${dialog}`),'Escape cancels before review');
  await showRow(note.id);
  release=await beginDrag(note.id,'valid');
  await release();
  await review('Move resources to Trash');
  await click('Cancel',dialog);
  await awaitNoDialog();
  await showRow(note.id);

  release=await beginDrag(note.id,'valid');
  await release();
  await review('Move resources to Trash');
  await click('Confirm',dialog);
  await awaitNoDialog();
  await eventually(()=>evaluate(`!document.querySelector(${JSON.stringify(row(note.id))})`),'moved note disappears from Library');
  await restart();
  await ready();
  await click('Trash');
  await openFromMore();
  await click('Restore resources',menu);
  await review('Restore resources');
  await click('Confirm',dialog);
  await awaitNoDialog();
  await click('Library');
  await showRow(note.id);
  const restored=await request({kind:'read',id:note.id});
  assert.equal(restored.revision,saved.revision);
  assert.deepEqual(restored.content,saved.content);
  await showRow(linkedId);
  assert.deepEqual(await readFile(join(path,file)),original,'linked original bytes after restart and Restore');
  await linked({op:'remove',source:source.id});
  console.log('Installed Highlights and Trash: Dark geometry, narrow viewport, menu and keyboard, cancelled and confirmed drag, full restart and Restore, exact linked original bytes.');
}
