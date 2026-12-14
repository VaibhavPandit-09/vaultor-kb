import assert from 'node:assert/strict';
import {Script} from 'node:vm';

export async function measureStartup({request,evaluate:inPage,send,eventually}) {
  const evaluate=source=>{new Script(source);return inPage(source);};
  const note=await request({kind:'createNote',title:'Titlebar qualification',collection:null});
  const row=`document.querySelector(${JSON.stringify('[data-row-open="'+note.id+'"]')})`;
  const activity='document.querySelector(".next-activity > button")';
  const menu='document.querySelector("[role=dialog][aria-label=Activity]")';
  const point=async expression=>eventually(()=>evaluate(`(()=>{const target=${expression};
    if(!target?.getClientRects().length)return null;
    const r=target.getBoundingClientRect(),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
    return target.contains(document.elementFromPoint(x,y))?{x,y}:null;})()`),'expected button receives pointer');
  const click=async expression=>{
    const coordinates=await point(expression);
    await send('Input.dispatchMouseEvent',{type:'mousePressed',...coordinates,button:'left',buttons:1,clickCount:1});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',...coordinates,button:'left',buttons:0,clickCount:1});
  };
  const key=async(name,vk)=>{
    await send('Input.dispatchKeyEvent',name==='Enter'
      ?{type:'keyDown',key:name,code:name,windowsVirtualKeyCode:vk,text:'\r',unmodifiedText:'\r'}
      :{type:'rawKeyDown',key:name,code:name,windowsVirtualKeyCode:vk});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:name,code:name,windowsVirtualKeyCode:vk});
  };
  const resize=async(width,height)=>{
    await send('Emulation.clearDeviceMetricsOverride',{});
    await evaluate(`window.__TAURI_INTERNALS__.invoke('plugin:window|set_size',{
      label:'main',value:{Logical:{width:${width},height:${height}}}
    })`);
    let actual;
    for(let attempt=0;attempt<25;attempt++){
      actual=await evaluate('[innerWidth,innerHeight,devicePixelRatio]');
      if(actual[0]===width&&actual[1]===height)break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    const native=actual[0]===width&&actual[1]===height;
    console.log(JSON.stringify({requested:[width,height],actual,native}));
    if(!native){
      await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
      await eventually(()=>evaluate(`innerWidth===${width}&&innerHeight===${height}`),'emulated viewport resized');
    }
  };
  await resize(1440,900);
  await click(`[...document.querySelectorAll('.sidebar-nav')].find(b=>b.textContent.trim()==='Library')`);
  await click(row);
  await eventually(()=>evaluate('Boolean(document.querySelector(".next-pane .tiptap"))'),'note editor ready');
  for(const [width,height,sidebar] of [[1028,780,288],[1440,900,288],[760,780,400]]){
    await resize(width,height);
    await evaluate(`document.querySelector('.next-shell').style.setProperty('--next-sidebar-width','${sidebar}px')`);
    await eventually(()=>evaluate(`document.querySelector(".next-main").clientWidth===${width-sidebar}`),"sidebar allocation settled");
    const geometry=await evaluate(`(()=>{
      const controls=document.querySelector('.next-window-controls');
      const win=controls.getBoundingClientRect();
      const measure=button=>{
        const r=button.getBoundingClientRect(),target=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        return {name:button.getAttribute('aria-label')??button.textContent.trim(),left:r.x,right:r.right,
          hit:button.contains(target),actual:target?.closest('button')?.getAttribute('aria-label')??null};
      };
      return {viewport:[innerWidth,innerHeight],main:document.querySelector('.next-main').clientWidth,windowLeft:win.x,
        controls:[...controls.querySelectorAll('button')].map(measure),
        actions:[...document.querySelectorAll('.next-desktop-toolbar button:not(.journey-trail button)')].filter(b=>b.getClientRects().length).map(measure)};
    })()`);
    console.log(JSON.stringify(geometry));
    assert(geometry.controls.length===3&&geometry.controls.every(control=>control.hit));
    assert(geometry.actions.some(action=>action.name==='Activity'));
    assert(geometry.actions.every(action=>action.hit&&action.right<=geometry.windowLeft));
    if(width===1028){
      await click(activity);
      await eventually(()=>evaluate(`Boolean(${menu})`),'Activity opened by pointer');
      await key('Escape',27);
      await eventually(()=>evaluate(`!${menu}`),'Activity closed after pointer use');
    }
    await evaluate(`${activity}.focus()`);
    await key('Enter',13);
    await eventually(()=>evaluate(`Boolean(${menu})`),'Activity opened by keyboard');
    await key('Escape',27);
    await eventually(()=>evaluate(`!${menu} && document.activeElement===${activity}`),'Escape returns Activity focus');
    if(sidebar===400){
      const application='document.querySelector("button[aria-label=\\"Application menu\\"]")';
      await evaluate(`${application}.focus()`);
      await key('Enter',13);
      const labels=await eventually(()=>evaluate(`(()=>{const m=document.querySelector('[role=menu][aria-label="Application menu"]');
        return m&&[...m.querySelectorAll('[role=menuitem]')].map(item=>item.textContent.trim());})()`),'compact Application menu');
      for(const label of ['Highlights','Writing','Note highlights']) assert(labels.some(text=>text.startsWith(label)));
      await key('Escape',27);
      await eventually(()=>evaluate(`document.activeElement===${application} && !document.querySelector('[role=menu]')`),'Escape returns Application menu focus');
    }
  }
  console.log('Activity and adjacent controls passed geometry, pointer and keyboard checks.');
}
