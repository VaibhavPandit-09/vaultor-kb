import assert from 'node:assert/strict';
export async function measureStartup({request,restart,evaluate,send,eventually}) {
  const title='Palette inspection fixture';
  const note=await request({kind:'createNote',title,collection:null});
  const document={type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'alpha beta gamma'}]}]};
  await request({kind:'save',id:note.id,title,revision:note.revision,content:document});
  await restart();
  const button=(label,scope='document')=>`[...${scope}.querySelectorAll('button')].find(b=>b.getClientRects().length&&(b.getAttribute('aria-label')===${JSON.stringify(label)}||b.title===${JSON.stringify(label)}||b.textContent.trim()===${JSON.stringify(label)}))`;
  const click=async(expr,label)=>{
    const pt=await eventually(()=>evaluate(`(()=>{const b=${expr};if(!b||b.disabled)return false;const r=b.getBoundingClientRect(), x=Math.round(r.left+r.width/2),y=Math.round(r.top+r.height/2);return b.contains(document.elementFromPoint(x,y))&&{x,y}})()`),label);
    await send('Input.dispatchMouseEvent',{type:'mousePressed',...pt,button:'left',buttons:1,clickCount:1});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',...pt,button:'left',buttons:0,clickCount:1});
  };
  const key=async(name,number)=>{
    const code=name;
    await send('Input.dispatchKeyEvent',name==='Enter'?{type:'keyDown',key:name,code,windowsVirtualKeyCode:number,text:'\r',unmodifiedText:'\r'}:{type:'rawKeyDown',key:name,code,windowsVirtualKeyCode:number});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:name,code,windowsVirtualKeyCode:number});
  };
  const size=width=>send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
  await size(1440);
  await click(`document.querySelector(${JSON.stringify('[data-row-open="'+note.id+'"]')})`,'open disposable note from Library');
  const editor='document.querySelector(\'.workspace-pane-slot[data-focused=true]:not([hidden]) .tiptap\')';
  await eventually(()=>evaluate(`Boolean(${editor}?.editor)`),'mounted editor');
  const select=()=>evaluate(`(()=>{const e=${editor}; e.focus(); e.editor.commands.setTextSelection({from:1,to:6}); return e.editor.state.selection.to===6})()`);
  for(const mode of ['contextual','docked']){
    if(mode==='docked'){
      await size(1440);
      await click(button('Settings'),'open Settings');
      await click(button('Layout & previews'),'open layout settings');
      await click(button('Dock formatting toolbar'),'enable dock');
      await click(button('Close settings'),'close Settings');
    }
    for(const width of [1440,900]){
      if (width===900 && mode==='contextual') {
        await click(button('Split active note'),'split disposable note');
      }
      await size(width);
      const scope=mode==='docked'
        ?"document.querySelector('.workspace-pane-slot[data-focused=true]:not([hidden]) .next-editor-toolbar-slot[data-docked=true]')"
        :"document.querySelector('.workspace-pane-slot[data-focused=true]:not([hidden]) .next-editor-tools[data-selection=true]')";
      for(const kind of ['font','highlight']){
        assert(await select());
        const label='Choose '+kind+' color',action='Apply last '+kind+' color';
        const choose=button(label,`(${scope}??document.createElement('div'))`);
        const reuse=button(action,`(${scope}??document.createElement('div'))`);
        const menu=`document.querySelector(${JSON.stringify('[role=menu][aria-label="'+label+'"]')})`;
        const before=await eventually(()=>evaluate(`(()=>{const b=${choose},a=${reuse};if(!b||!a||b.disabled||a.disabled)return false;
          const r=b.getBoundingClientRect(),p=a.getBoundingClientRect(),i=b.querySelector('svg')?.getBoundingClientRect(),s=a.querySelector('i')?.getBoundingClientRect();
          b.focus();return {choosePopup:b.getAttribute('aria-haspopup'),reusePopup:a.getAttribute('aria-haspopup'),
          chevronVisible:!!i&&i.width>0&&i.left>=r.left-1&&i.right<=r.right+1,reuseSwatchVisible:!!s&&s.width>0&&s.left>=p.left-1&&s.right<=p.right+1,
          hitTargets:[b,a].map(el=>{const q=el.getBoundingClientRect();return el.contains(document.elementFromPoint(q.x+q.width/2,q.y+q.height/2))}),
          horizontalOverlap:Math.min(r.right,p.right)>Math.max(r.left,p.left)+1};})()`),'palette and reuse controls visible');
        console.log(JSON.stringify({phase:'before palette Enter',mode,width,kind,before,focused:await evaluate('document.activeElement?.getAttribute("aria-label")')}));
        await key('Enter',13);
        const opened=await eventually(()=>evaluate(`(()=>{const m=${menu};if(!m?.contains(document.activeElement))return false;const r=m.getBoundingClientRect();return {menuInside:r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1,focusRole:document.activeElement.getAttribute('role')};})()`),'palette receives settled keyboard focus').catch(async error=>{
          const state=await evaluate(`({active:document.activeElement?.getAttribute('aria-label'),expanded:${choose}?.getAttribute('aria-expanded'),
            menu:!!${menu},selection:${editor}?.editor.state.selection.toJSON()})`);
          console.log(JSON.stringify({mode,width,kind,state}));
          throw error;
        });
        await key('Escape',27);
        const returns=await eventually(()=>evaluate(`!${menu}&&{trigger:document.activeElement===${choose}}`),'Escape dismisses palette');
        assert.deepEqual(await evaluate(`${editor}.editor.getJSON()`),document);
        console.log(JSON.stringify({mode,width,kind,before,opened,focusReturned:returns.trigger,contentUnchanged:true}));
      }
    }
  }
  await send('Emulation.clearDeviceMetricsOverride');
  assert.deepEqual((await request({kind:'read',id:note.id})).content,document);
}
