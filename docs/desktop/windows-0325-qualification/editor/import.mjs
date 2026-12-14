import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';

export async function measureStartup({evaluate,send,eventually,pid}) {
  await eventually(()=>evaluate("Boolean(document.querySelector('[data-ready=true][data-session-ready=true]'))"),'ready installed Library');
  const press = async (key,code,windowsVirtualKeyCode) => {
    await send('Input.dispatchKeyEvent',key==='Enter'?{type:'keyDown',key,code,windowsVirtualKeyCode,text:'\r',unmodifiedText:'\r'}:{type:'rawKeyDown',key,code,windowsVirtualKeyCode});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode});
  };
  assert(Number.isSafeInteger(pid) && pid > 0);
  const picker = (close=false) => execFileSync('pwsh',['-NoProfile','-Command',`
    $ErrorActionPreference='Stop'
    Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class VaultorFixturePicker {
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string cls,string title);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window,out uint process);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window,uint message,IntPtr w,IntPtr l);
}
'@
    $window=[VaultorFixturePicker]::FindWindow('#32770','Import managed file copies')
    if ($window -eq [IntPtr]::Zero) { 'closed'; return }
    [uint32]$ownerProcess=0
    [void][VaultorFixturePicker]::GetWindowThreadProcessId($window,[ref]$ownerProcess)
    if ($ownerProcess -ne ${pid}) { throw 'Picker is not owned by the disposable app' }
    if (${close?'$true':'$false'}) {
      if (![VaultorFixturePicker]::PostMessage($window,16,[IntPtr]::Zero,[IntPtr]::Zero)) { throw 'Could not close fixture picker' }
    }
    'open'
  `],{encoding:'utf8',windowsHide:true,timeout:8000}).trim()==='open';
  const observations=[];
  for(const width of [1440,900]){
    await send('Emulation.setDeviceMetricsOverride',{width,height:850,deviceScaleFactor:1,mobile:false});
    await eventually(()=>evaluate(`innerWidth===${width}`),'viewport applied');
    for(const label of ['Import and transfers']){
      const trigger=`document.querySelector(${JSON.stringify('button[aria-label="'+label+'"]')})`;
      const menu=`document.querySelector(${JSON.stringify('[role="menu"][aria-label="'+label+'"]')})`;
      const before=await evaluate(`(()=>{
        const button=${trigger}; if(!button?.getClientRects().length)return null;
        button.focus();
        const r=button.getBoundingClientRect(),panel=button.closest('.next-primary-actions,.next-workspace-actions').getBoundingClientRect();
        const peer=button.parentElement.querySelector('button:not([aria-haspopup])').getBoundingClientRect();
        return {text:button.textContent.trim(),icons:button.querySelectorAll('svg').length,chevronVisible:[...button.querySelectorAll('.lucide-chevron-down')].some(icon=>{const r=icon.getBoundingClientRect(),s=getComputedStyle(icon);return r.width>0&&r.height>0&&s.visibility==='visible'&&r.left>=button.getBoundingClientRect().left&&r.right<=button.getBoundingClientRect().right+1}),title:button.title,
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
        if(!items.length||document.activeElement!==items[0])return null;
        return {placement:menu.dataset.menuPlacement,inside:r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1,
          anchorGap:Math.round(Math.min(Math.abs(a.bottom-r.top),Math.abs(a.top-r.bottom))),
          firstFocus:document.activeElement===items[0],labels:items.map(b=>b.textContent.trim()),
          itemClipping:items.some(b=>b.scrollWidth>b.clientWidth+1)};
      })()`),'opened '+label);
      const pickerBeforeSelection=label==='Import and transfers' ? picker() : null;
      await press('Escape','Escape',27);
      const closed=await eventually(()=>evaluate(`!${menu}&&{focusReturned:document.activeElement===${trigger},expanded:${trigger}.getAttribute('aria-expanded')}`),'Escape closes '+label);
      const observation={width,label,before,opened,closed,pickerBeforeSelection};
      assert(before.focused && before.triggerInside && !before.overlap && opened.inside && !opened.itemClipping);
      assert(opened.firstFocus && closed.focusReturned && closed.expanded==='false');
      if(label==='Import and transfers'){
        assert(before.chevronVisible && !pickerBeforeSelection);
        await press('Enter','Enter',13);
        await eventually(()=>evaluate(`document.activeElement===${menu}?.querySelector('[role="menuitem"]')`),'Import menu focus before selecting file action');
        await press('Enter','Enter',13);
        await eventually(()=>picker(),'native picker after explicit Import files selection');
        assert(picker(true));
        await eventually(()=>!picker(),'fixture picker dismissed');
        observation.pickerOpenedAfterSelection=true;
      }
      observations.push(observation);
      console.log(JSON.stringify(observation));
    }
  }
  await send('Emulation.clearDeviceMetricsOverride',{});
  assert.equal(observations.length,2)
  return observations.length;;
}
