import assert from 'node:assert/strict';

export async function verifyInstalledFormatting({app,request,eventually,restart}) {
  const title='W4 disposable formatting';
  const note=await request({kind:'createNote',title,collection:null});
  const identity={id:'w4-original-highlight',color:'green',createdAt:'2026-12-13T00:00:00Z'};
  const content={type:'doc',content:[{type:'paragraph',content:[
    {type:'text',text:'alpha',marks:[{type:'highlight',attrs:identity},{type:'bold'}]},
    {type:'text',text:' beta'},
  ]}]};
  await request({kind:'save',id:note.id,title,revision:note.revision,content});
  await restart();

  const evaluate=expression=>app().evaluate(expression);
  const key=async(key,code,windowsVirtualKeyCode,options={})=>{
    const event={key,code,windowsVirtualKeyCode,...options};
    await app().send('Input.dispatchKeyEvent',{type:options.text?'keyDown':'rawKeyDown',...event});
    await app().send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode,modifiers:options.modifiers});
  };
  const notePane='.workspace-pane-slot[data-focused=true]:not([hidden]) .next-pane[data-note-id="'+note.id+'"]';
  const body=notePane+' .tiptap';
  const dock=notePane+' .next-editor-toolbar-slot[data-docked=true]';
  const toolbar=dock+' [role=toolbar]';
  const highlight=dock+' button[aria-label="Choose highlight color"]';
  const foreground=dock+' button[aria-label="Choose font color"]';
  const swatch=(label,name)=>'[role=menu][aria-label="'+label+'"] [role=menuitemradio][title="'+name+'"]';
  const visible=selector=>evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`);
  const click=(selector,label)=>eventually(()=>evaluate(`(() => {
    const target=document.querySelector(${JSON.stringify(selector)});
    if(!target||target.disabled||!target.getClientRects().length)return false;
    target.click();return true;
  })()`),label);
  const choose=(scope,label)=>eventually(()=>evaluate(`(() => {
    const item=[...(document.querySelector(${JSON.stringify(scope)})?.querySelectorAll('button')??[])]
      .find(button=>button.textContent.trim()===${JSON.stringify(label)}&&!button.disabled&&button.getClientRects().length);
    if(!item)return false;
    item.click();return true;
  })()`),label);
  const openNote=async()=>{
    const library='button[aria-label="Return to Library"]';
    if(await visible(library))await click(library,'return to Library from restored session');
    await click('button[data-row-open="'+note.id+'"]','open W4 managed note from Library');
    await eventually(()=>visible(body),'mounted W4 editor');
  };
  const metrics=width=>app().send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
  const selectAlpha=()=>evaluate(`(() => {
    const editor=document.querySelector(${JSON.stringify(body)});
    editor.focus();
    const first=document.createTreeWalker(editor.querySelector('p'),NodeFilter.SHOW_TEXT).nextNode();
    const range=document.createRange();range.setStart(first,0);range.setEnd(first,5);
    getSelection().removeAllRanges();getSelection().addRange(range);
  })()`);
  const settings=()=>click('button[title="Settings"]','open Settings');
  const closeSettings=()=>click('button[aria-label="Close settings"]','close Settings');

  await metrics(1680);
  await openNote();
  assert.equal(await visible(dock),false,'The formatting row is optional by default');
  assert.equal(await visible(notePane+' button[aria-label="Note formatting"]'),true,'Format has a visible disclosure by default');
  await evaluate(`Boolean(window.__w4Editor=document.querySelector(${JSON.stringify(body)}))`);
  await settings();
  await choose('.settings-rail','Layout & previews');
  const toggle='button[role=switch][aria-label="Dock formatting toolbar"]';
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(toggle)}).getAttribute('aria-checked')`),'false');
  await click(toggle,'enable docked formatting');
  await choose('.settings-rail','Workspace');
  await evaluate(`(() => {
    const color=document.querySelector('.next-highlight-alias-settings select');
    color.value='blue';color.dispatchEvent(new Event('change',{bubbles:true}));
    document.querySelector('.next-highlight-alias-settings input').focus();
  })()`);
  await app().send('Input.insertText',{text:'Reference'});
  await choose('.next-highlight-alias-settings','Save name');
  await eventually(async()=>((await request({kind:'snapshot'})).settings.highlightAliases?.blue==='Reference'),'workspace alias persisted');
  await closeSettings();
  await eventually(()=>visible(toolbar),'docked toolbar');
  assert.equal(await evaluate(`window.__w4Editor===document.querySelector(${JSON.stringify(body)})`),true);
  assert.equal(await visible(notePane+' button[aria-label="Note formatting"]'),false);
  await selectAlpha();
  assert.equal(await evaluate("getSelection().toString()"),'alpha');
  assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(notePane+' [role=toolbar][aria-label="Note formatting"]')}).length`),1);
  assert.equal(await visible(notePane+' .next-editor-tools[data-selection=true]'),false);

  await eventually(()=>evaluate(`document.querySelector(${JSON.stringify(highlight)})?.disabled===false`),'selection enables the color split buttons');
  await evaluate(`document.querySelector(${JSON.stringify(highlight)}).focus()`);
  await key('Enter','Enter',13,{text:'\r',unmodifiedText:'\r'});
  const green=swatch('Choose highlight color','green');
  await eventually(()=>evaluate(`document.querySelector(${JSON.stringify(green)})?.getAttribute('aria-checked')==='true'`),'color palette shows current saved color');
  const blue=swatch('Choose highlight color','Reference');
  await evaluate(`document.querySelector(${JSON.stringify(blue)}).focus()`);
  await key('ArrowRight','ArrowRight',39);
  assert.equal(await evaluate(`document.activeElement!==document.querySelector(${JSON.stringify(blue)})`),true,'Swatches support keyboard navigation');
  await key('Escape','Escape',27);
  await eventually(()=>evaluate(`document.activeElement===document.querySelector(${JSON.stringify(highlight)})`),'Escape returns focus to palette trigger');
  await click(highlight,'open highlight color again');
  await click(blue,'choose workspace alias with its stored color');
  await eventually(()=>evaluate(`document.querySelector(${JSON.stringify(body+' mark[data-highlight-id="w4-original-highlight"]')})?.getAttribute('data-color')==='blue'`),
    'recolor the complete occurrence without replacing its identity');
  assert.equal(await evaluate("getSelection().toString()"),'alpha');
  await click(foreground,'open foreground palette');
  await click(swatch('Choose font color','purple'),'apply purple to the same selection');
  await click(dock+' button[aria-label="Undo"]','undo only foreground color');
  await eventually(()=>evaluate(`!document.querySelector(${JSON.stringify(body+' .next-font-color')})`),'font color undone');
  assert.equal(await evaluate(`Boolean(document.querySelector(${JSON.stringify(body+' mark[data-color=blue]')})?.closest('strong')||document.querySelector(${JSON.stringify(body+' strong mark[data-color=blue], '+body+' mark[data-color=blue] strong')}))`),true,'Undo preserves highlight and bold');
  await click(dock+' button[aria-label="Apply last font color"]','reuse purple');
  await click(dock+' button[aria-label="Apply last highlight color"]','reuse Reference blue');
  await key('s','KeyS',83,{modifiers:2});
  const saved=await eventually(async()=>{
    const result=await request({kind:'read',id:note.id});
    const marks=result.content.content[0].content[0].marks??[];
    const found=marks.find(mark=>mark.type==='highlight')?.attrs;
    return found?.id===identity.id&&found.color==='blue'&&marks.some(mark=>mark.type==='textStyle'&&mark.attrs.color==='purple')&&result;
  },'saved exact reused colors and original mark ID');
  assert.equal(saved.content.content[0].content[0].marks.find(mark=>mark.type==='highlight').attrs.createdAt,identity.createdAt);
  await click('button[aria-label="Split active note"]','open a second view of the same managed note');
  await eventually(()=>evaluate(`[...document.querySelectorAll('[data-docked=true] [role=toolbar]')].filter(node=>node.getClientRects().length).length===2`),'two docked editors in wide layout');
  await metrics(780);
  await eventually(()=>evaluate(`(() => {
    const row=document.querySelector(${JSON.stringify(toolbar)});
    return row?.getClientRects().length && row.scrollWidth<=row.clientWidth+2 && window.__w4Editor.isConnected && !document.querySelector('.next-editor-tools[data-selection=true]');
  })()`),'narrow formatting stays contained without duplicate tools or editor remount');
  await app().send('Emulation.clearDeviceMetricsOverride');
  assert.equal(await evaluate("localStorage.getItem('vaultor-next.docked-formatting')"),'true','dock choice is stored before shutdown');
  console.log('Installed W4 before reopen: mode toggle, alias, keyboard focus, exact colors and history, wide split and narrow layout passed.');
  await restart();
  assert.equal(await evaluate("localStorage.getItem('vaultor-next.docked-formatting')"),'true','dock choice survives the same WebView profile');
  await openNote();
  await eventually(()=>visible(toolbar),'docked preference persists across restart');
  assert.equal(await evaluate(`Boolean(document.querySelector(${JSON.stringify(body+' mark[data-color=blue]')})&&document.querySelector(${JSON.stringify(body+' .next-font-color[data-color=purple]')}))`),true);
  console.log('Installed W4 formatting: opt-in and persisted dock, exact selection and focus, preset alias, stable recolor identity, independent font Undo and reuse, same-note split, narrow bounds, and committed colors after reopen.');
}
