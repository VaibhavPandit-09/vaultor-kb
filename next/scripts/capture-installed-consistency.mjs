import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function captureInstalledConsistency({app,eventually,directory}){
  await mkdir(directory,{recursive:true});
  const geometry=[];
  const evaluate=expression=>app().evaluate(expression);
  const click=(selector,remember=false)=>eventually(()=>evaluate(`(() => {
    const control=document.querySelector(${JSON.stringify(selector)});
    if(!control?.getClientRects().length||control.disabled)return false;
    if(${remember}){control.focus({preventScroll:true});window.__w5Source=control;}
    control.click();return true;
  })()`),selector);
  const key=async(key,code,windowsVirtualKeyCode,modifiers)=>{
    for(const type of ['rawKeyDown','keyUp'])await app().send('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode,modifiers});
  };
  const viewport=(width,height)=>app().send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  const reduced=()=>app().send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  const settings='button[title="Settings"]',closeSettings='button[aria-label="Close settings"]';
  const setTheme=async(value,label)=>{
    await click(settings);
    await eventually(()=>evaluate(`(() => {
      const control=[...document.querySelectorAll('[role=radiogroup][aria-label=Theme] button')].find(button=>button.textContent===${JSON.stringify(label)});
      if(!control)return false;
      control.click();return true;
    })()`),'select '+label);
    await eventually(()=>evaluate(`document.documentElement.dataset.theme===${JSON.stringify(value)}`),label+' applied');
    await click(closeSettings);
  };
  const capture=async(name,selector,menu=false)=>{
    const receipt=await eventually(()=>evaluate(`(() => {
      const panel=document.querySelector(${JSON.stringify(selector)});
      const box=panel?.getBoundingClientRect();
      if(!box?.width||box.left<0||box.top<0||box.right>innerWidth+1||box.bottom>innerHeight+1||
        (${menu}&&!panel.contains(document.activeElement)))return false;
      const action=panel.querySelector('button,select'),style=getComputedStyle(panel);
      return {width:innerWidth,height:innerHeight,theme:document.documentElement.dataset.theme,
        panes:document.querySelectorAll('.workspace-pane-slot:not([hidden]):not([inert])').length,
        x:box.left,y:box.top,panelWidth:box.width,panelHeight:box.height,align:action&&getComputedStyle(action).textAlign,
        text:style.color,surface:style.backgroundColor,placement:panel.dataset.menuPlacement,
        panelFocused:panel.contains(document.activeElement),motion:panel.getAnimations().length};
    })()`),name+' is visible within the viewport');
    if(menu){
      assert.match(receipt.align,/^(left|start)$/);
      assert.ok(receipt.panelWidth<=321,'action menu remains content-sized and bounded');
      assert.equal(receipt.motion,0,'reduced motion is honored');
    }
    const {data}=await app().send('Page.captureScreenshot',{format:'png',fromSurface:true});
    const png=Buffer.from(data,'base64');
    assert.equal(png.subarray(1,4).toString(),'PNG');
    await writeFile(join(directory,name+'.png'),png);
    geometry.push({name,...receipt});
    console.log(JSON.stringify({capture:name,...receipt}));
    await writeFile(join(directory,'geometry.json'),JSON.stringify(geometry,null,2));
  };
  const escapeTo=async(selector,source=false)=>{
    await key('Escape','Escape',27);
    let state;
    try{
      await eventually(async()=>{
        state=await evaluate(`(() => {
          const expected=${source?'window.__w5Source':'document.querySelector('+JSON.stringify(selector)+')'};
          const focused=document.activeElement;
          return {expectedConnected:Boolean(expected?.isConnected),restored:expected===focused,
            focusLabel:focused?.getAttribute('aria-label'),focusTag:focused?.tagName,
            paneIsFocused:expected?.closest('.workspace-pane-slot')?.dataset.focused,
            menuOpen:Boolean(document.querySelector('[role=menu]'))};
        })()`);
        return state.restored&&!state.menuOpen&&(!source||state.paneIsFocused==='true');
      },'Escape restores '+selector);
    }catch(error){throw new Error('Escape focus result: '+JSON.stringify(state),{cause:error});}
  };
  const initialNote=await evaluate("document.querySelector('.workspace-pane-slot[data-focused=true] [data-note-id]')?.dataset.noteId");
  assert(initialNote,'Start from the saved disposable formatting note');
  await viewport(1520,880);
  await reduced();
  await setTheme('light','Light');
  await click('button[aria-label="Return to Library"]');
  const importButton='button[aria-label="Import and transfers"]';
  await click(importButton);
  await capture('01-light-library-import','[role=menu][aria-label="Import and transfers"]',true);
  await escapeTo(importButton);
  const more='button[aria-label="Library actions"]';
  await click(more);
  await capture('02-light-library-more','[role=menu][aria-label="Library actions"]',true);
  await escapeTo(more);

  const openRow='button[data-row-open="'+initialNote+'"]';
  await evaluate(`(() => {
    const row=document.querySelector(${JSON.stringify(openRow)}).closest('[role=row]');
    row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:innerWidth-1,clientY:innerHeight-1}));
  })()`);
  await capture('03-light-library-edge-context','.next-context-menu',true);
  await key('End','End',35);
  await eventually(()=>evaluate("document.activeElement?.closest('.next-context-menu') && document.activeElement.matches('button:not(:disabled)')"),
    'keyboard reaches the edge context actions');
  await key('Escape','Escape',27);

  const importPaths=[join(directory,'synthetic-garden-study-and-long-seasonal-seed-trial-comparison-for-the-managed-import-review.md'),
    join(directory,'short-garden-fixture.txt')];
  await writeFile(importPaths[0],'# Synthetic garden note\n');
  await writeFile(importPaths[1],'Disposable short note\n');
  await evaluate(`window.dispatchEvent(new CustomEvent('vaultor-next-transfer',{detail:{op:'files',paths:${JSON.stringify(importPaths)}}}))`);
  await eventually(()=>evaluate("document.querySelectorAll('.next-import-choice select').length===2"),'installed managed import choices');
  await evaluate("document.querySelector('.next-import-choice select').focus()");
  await key('Tab','Tab',9);
  await key('Tab','Tab',9,8);
  await capture('04-light-import-review','.app-modal-window');
  await key('Escape','Escape',27);
  await click(openRow);

  await setTheme('dark','Dark');
  await click('button[aria-label="Split active note"]');
  await eventually(()=>evaluate(`document.querySelectorAll('.workspace-pane-slot:not([hidden]):not([inert])').length===2 &&
    document.activeElement===document.querySelector('.workspace-pane-slot[data-focused=true] .tiptap')`),
  'wide split is mounted and the new editor owns focus');
  const organize='.workspace-pane-slot[data-focused=true] button[aria-label="Organize note"]';
  await click(organize,true);
  await capture('05-dark-split-editor-overflow','.next-context-menu',true);
  await escapeTo(organize,true);
  await viewport(780,710);
  await setTheme('oled','OLED');
  await click(settings);
  const settingsMore='button[aria-label="Settings actions"]';
  await click(settingsMore);
  await capture('06-oled-narrow-settings-overflow','[role=menu][aria-label="Settings actions"]',true);
  await escapeTo(settingsMore);
  await click(closeSettings);
  await app().send('Emulation.clearDeviceMetricsOverride');
  await app().send('Emulation.setEmulatedMedia',{features:[]});
  console.log('Installed W5 capture: Library Import and More, lower-right context, managed import choices, split editor overflow and narrow OLED Settings.');
}
