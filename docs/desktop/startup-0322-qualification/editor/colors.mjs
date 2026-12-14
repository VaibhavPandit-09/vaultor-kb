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
  const key=async(name,number,modifiers=0)=>{
    const code=name==='z'?'KeyZ':name;
    await send('Input.dispatchKeyEvent',name==='Enter'?{type:'keyDown',key:name,code,windowsVirtualKeyCode:number,modifiers,text:'\r',unmodifiedText:'\r'}:{type:'rawKeyDown',key:name,code,windowsVirtualKeyCode:number,modifiers});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:name,code,windowsVirtualKeyCode:number,modifiers});
  };
  const size=width=>send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
  await size(1440);
  const importButton=button('Import and transfers');
  const importMenu=`document.querySelector('[role=menu][aria-label="Import and transfers"]')`;
  assert(await evaluate(`Boolean(${importButton}?.querySelector('.lucide-chevron-down')?.getClientRects().length)`));
  await click(importButton,'open Import using its chevron trigger');
  await eventually(()=>evaluate(`Boolean(${importMenu}?.contains(document.activeElement))`),'Import focuses a menu option');
  await key('Escape',27);
  await eventually(()=>evaluate(`!${importMenu}&&document.activeElement===${importButton}`),'Import Escape restores focus');
  console.log(JSON.stringify({importChevron:true,importMenuOpens:true,importEscapeRestoredFocus:true}));
  await click(`document.querySelector(${JSON.stringify('[data-row-open="'+note.id+'"]')})`,'open disposable note from Library');
  const editor='document.querySelector(\'.workspace-pane-slot[data-focused=true]:not([hidden]) .tiptap\')';
  await eventually(()=>evaluate(`Boolean(${editor}?.editor)`),'mounted editor');
  const select=()=>evaluate(`(()=>{const e=${editor}; e.focus(); e.editor.commands.setTextSelection(1); e.editor.commands.setTextSelection({from:1,to:6}); return e.editor.state.selection.to===6})()`);
  let qualified=0;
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
      if(width===900) await eventually(()=>evaluate("Number(document.querySelector('.next-panes')?.dataset.count)===2"),'narrow two-pane session');
      const scope=mode==='docked'
        ?"document.querySelector('.workspace-pane-slot[data-focused=true]:not([hidden]) .next-editor-toolbar-slot[data-docked=true]')"
        :"document.querySelector('.workspace-pane-slot[data-focused=true]:not([hidden]) .next-editor-tools[data-selection=true]')";
      for(const kind of ['font','highlight']){
        assert(await select());
        const label='Choose '+kind+' color',action='Apply last '+kind+' color';
        const choose=button(label,`(${scope}??document.createElement('div'))`);
        const reuse=button(action,`(${scope}??document.createElement('div'))`);
        const menu=`document.querySelector(${JSON.stringify('[role=menu][aria-label="'+label+'"]')})`;
        const geometry=()=>evaluate(`(()=>{
          const rect=el=>{const r=el.getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(Math.round)};
          const summary=el=>el&&{tag:el.tagName,className:typeof el.className==='string'?el.className:el.getAttribute('class'),
            label:el.getAttribute('aria-label'),inert:!!el.closest('[inert]'),rect:rect(el)};
          const inspect=el=>{
            if(!el)return null;
            const r=el.getBoundingClientRect(),top=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
            const ancestors=[];
            for(let a=el.parentElement;a&&a!==document.body;a=a.parentElement){
              const style=getComputedStyle(a);
              if(/hidden|auto|clip|scroll/.test(style.overflowX+' '+style.overflowY)||a.matches('.workspace-pane-slot,.next-editor-tools')){
                ancestors.push({...summary(a),overflow:[style.overflowX,style.overflowY],
                  scroll:[a.scrollLeft,a.scrollTop,a.clientWidth,a.clientHeight,a.scrollWidth,a.scrollHeight],
                  animations:a.getAnimations().map(animation=>animation.playState)});
              }
            }
            return {element:summary(el),top:summary(top),isHit:el.contains(top),ancestors};
          };
          return {viewport:[innerWidth,innerHeight],active:summary(document.activeElement),palette:inspect(${choose}),reuse:inspect(${reuse}),
            panes:[...document.querySelectorAll('.workspace-pane-slot')].map(el=>({...summary(el),hidden:el.hidden,entering:el.dataset.entering,transform:getComputedStyle(el).transform}))};
        })()`);
        if(width===900 && mode==='docked'){
          console.log(JSON.stringify({phase:'first layout observation',mode,width,kind,...await geometry()}));
          const afterLayout=await eventually(async()=>{
            const first=await geometry();
            if(first.viewport[0]!==width || !first.palette || !first.reuse)return false;
            await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
            const next=await geometry();
            if(!next.palette || !next.reuse)return false;
            const settled=next.panes.every(pane=>pane.hidden || pane.entering==='false') &&
              [...next.palette.ancestors,...next.reuse.ancestors].every(item=>!item.animations.includes('running'));
            return settled && JSON.stringify(first.panes)===JSON.stringify(next.panes) &&
              JSON.stringify(first.palette.element.rect)===JSON.stringify(next.palette.element.rect) && next;
          },'narrow docked pane and toolbar finish layout transitions');
          console.log(JSON.stringify({phase:'settled layout',mode,width,kind,...afterLayout}));
          assert(afterLayout.palette.isHit && afterLayout.reuse.isHit,'Settled narrow docked controls are covered or clipped');
        }
        const before=await eventually(()=>evaluate(`(()=>{const b=${choose},a=${reuse};if(!b||!a||b.disabled||a.disabled)return false;
          const r=b.getBoundingClientRect(),p=a.getBoundingClientRect(),i=b.querySelector('svg')?.getBoundingClientRect(),s=a.querySelector('i')?.getBoundingClientRect();
          return {choosePopup:b.getAttribute('aria-haspopup'),reusePopup:a.getAttribute('aria-haspopup'),
          chevronVisible:!!i&&i.width>0&&i.left>=r.left-1&&i.right<=r.right+1,reuseSwatchVisible:!!s&&s.width>0&&s.left>=p.left-1&&s.right<=p.right+1,
          hitTargets:[b,a].map(el=>{const q=el.getBoundingClientRect();return el.contains(document.elementFromPoint(q.x+q.width/2,q.y+q.height/2))}),
          horizontalOverlap:Math.min(r.right,p.right)>Math.max(r.left,p.left)+1};})()`),'palette and reuse controls visible');
        assert(before.choosePopup==='menu' && before.reusePopup===null && before.chevronVisible && before.reuseSwatchVisible && !before.horizontalOverlap);
        console.log(JSON.stringify({phase:'before focus transfer',mode,width,kind,before}));
        await evaluate(`${reuse}.focus();true`);
        await eventually(()=>evaluate(`document.activeElement===${reuse}`),'reuse trigger survives debugger focus');
        await key('Tab',9);
        await eventually(()=>evaluate(`document.activeElement===${choose}`),'Tab advances to palette trigger');
        if(width===900 && mode==='docked') console.log(JSON.stringify({phase:'after Tab to palette',mode,width,kind,...await geometry()}));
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
        assert.equal(returns.trigger,true);
        assert.equal(opened.menuInside,true);
        await key('Enter',13);
        await eventually(()=>evaluate(`Boolean(${menu}?.contains(document.activeElement))`),'palette opens again');
        await key('ArrowRight',39);
        const choice=await evaluate(`document.activeElement?.getAttribute('title')`);
        assert(choice);
        await key('Enter',13);
        const markType=kind==='font'?'textStyle':'highlight';
        const mark=()=>evaluate(`(${editor}.editor.getJSON().content[0].content[0].marks??[]).find(mark=>mark.type===${JSON.stringify(markType)})?.attrs?.color`);
        await eventually(async()=>await mark()===choice,'only explicit swatch selection applies the chosen color');
        await key('z',90,2);
        await eventually(async()=>JSON.stringify(await evaluate(`${editor}.editor.getJSON()`))===JSON.stringify(document),'undo selected color');
        assert(await select());
        await eventually(()=>evaluate(`Boolean(${reuse}&&! ${reuse}.disabled)`),'last-color action available after undo');
        await evaluate(`${reuse}.focus();true`);
        await eventually(()=>evaluate(`document.activeElement===${reuse}`),'reuse remains keyboard focusable');
        await key('Enter',13);
        await eventually(async()=>await mark()===choice,'only explicit reuse applies the last color');
        assert.equal(await evaluate(`Boolean(${menu})`),false);
        await key('z',90,2);
        await eventually(async()=>JSON.stringify(await evaluate(`${editor}.editor.getJSON()`))===JSON.stringify(document),'undo last-color reuse');
        if(mode==='contextual'){
          await key('Escape',27);
          await eventually(()=>evaluate(`!${scope} && document.activeElement===${editor}`),'leaving contextual toolbar dismisses it and returns to the note');
          const stayedDismissed=await evaluate(`(()=>{
            const e=${editor}, {from,to}=e.editor.state.selection;
            if(from===to)return false;
            e.editor.commands.setTextSelection({from,to});
            return {from,to};
          })()`);
          assert(stayedDismissed,'Escape retained a text selection');
          assert(await evaluate(`!${scope}`),'the unchanged selection must stay dismissed');
          assert(await select());
          await eventually(()=>evaluate(`Boolean(${scope})`),'changing selection brings back the contextual toolbar');

        }
        qualified++;
        console.log(JSON.stringify({mode,width,kind,before,opened,focusReturned:returns.trigger,escapeLeftContentUnchanged:true,choice,reuseMatched:true,undoRestoredContent:true,contextualExitDismissed:mode==='contextual'}));
      }
    }
  }
  await send('Emulation.clearDeviceMetricsOverride');
  assert.deepEqual((await request({kind:'read',id:note.id})).content,document);
  assert.equal(qualified,8);
  return qualified;
}
