import assert from 'node:assert/strict';

export async function measureStartup({evaluate,send,eventually}) {
  await eventually(()=>evaluate("Boolean(document.querySelector('[data-ready=true][data-session-ready=true]'))"),'ready installed Library');
  const press = async (key,code,windowsVirtualKeyCode) => {
    await send('Input.dispatchKeyEvent',key==='Enter'?{type:'keyDown',key,code,windowsVirtualKeyCode,text:'\r',unmodifiedText:'\r'}:{type:'rawKeyDown',key,code,windowsVirtualKeyCode});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode});
  };
  const observations=[];
  for(const width of [1440,900]){
    await send('Emulation.setDeviceMetricsOverride',{width,height:850,deviceScaleFactor:1,mobile:false});
    await eventually(()=>evaluate(`innerWidth===${width}`),'viewport applied');
    for(const label of ['Import and transfers','Workspace transfers']){
      const trigger=`document.querySelector(${JSON.stringify('button[aria-label="'+label+'"]')})`;
      const menu=`document.querySelector(${JSON.stringify('[role="menu"][aria-label="'+label+'"]')})`;
      const before=await evaluate(`(()=>{
        const button=${trigger}; if(!button?.getClientRects().length)return null;
        button.focus();
        const r=button.getBoundingClientRect(),panel=button.closest('.next-primary-actions,.next-workspace-actions').getBoundingClientRect();
        const peer=button.parentElement.querySelector('button:not([aria-haspopup])').getBoundingClientRect();
        return {text:button.textContent.trim(),icons:button.querySelectorAll('svg').length,title:button.title,
          popup:button.getAttribute('aria-haspopup'),focused:document.activeElement===button,
          triggerInside:r.left>=panel.left-1&&r.right<=panel.right+1,
          overlap:Math.min(r.right,peer.right)>Math.max(r.left,peer.left)+1};
      })()`);
      assert(before, label+' is visible');
      console.log(JSON.stringify({width,label,before}));
      await press('Enter','Enter',13);
      const opened=await eventually(()=>evaluate(`(()=>{
        const menu=${menu},trigger=${trigger}; if(!menu)return null;
        const r=menu.getBoundingClientRect(),a=trigger.getBoundingClientRect();
        const items=[...menu.querySelectorAll('[role="menuitem"]')];
        if(!items.length)return null;
        return {placement:menu.dataset.menuPlacement,inside:r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1,
          anchorGap:Math.round(Math.min(Math.abs(a.bottom-r.top),Math.abs(a.top-r.bottom))),
          firstFocus:document.activeElement===items[0],labels:items.map(b=>b.textContent.trim()),
          itemClipping:items.some(b=>b.scrollWidth>b.clientWidth+1)};
      })()`),'opened '+label);
      await press('Escape','Escape',27);
      const closed=await eventually(()=>evaluate(`!${menu}&&{focusReturned:document.activeElement===${trigger},expanded:${trigger}.getAttribute('aria-expanded')}`),'Escape closes '+label);
      const observation={width,label,before,opened,closed};
      observations.push(observation);
      console.log(JSON.stringify(observation));
    }
  }
  await send('Emulation.clearDeviceMetricsOverride',{});
  assert.equal(observations.length,4);
}
