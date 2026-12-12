import assert from 'node:assert/strict';

export async function verifyInstalledSettings(app, eventually) {
  const state = () => app.evaluate(`(() => {
    const summary = document.querySelector('.next-installation-controls summary');
    const button = [...document.querySelectorAll('.next-installation-controls button')]
      .find(button => button.textContent.trim() === 'Check for updates');
    const chevron = summary.querySelector('svg');
    return {
      bordered:getComputedStyle(button).borderTopWidth === '1px' && getComputedStyle(button).backgroundColor !== 'rgba(0, 0, 0, 0)',
      fullRow:summary.offsetWidth === summary.parentElement.offsetWidth && summary.offsetHeight >= 36,
      open:summary.parentElement.open,
      chevron:chevron?.getAttribute('aria-hidden') === 'true',
      rotated:getComputedStyle(chevron).transform === 'matrix(-1, 0, 0, -1, 0, 0)',
      focus:document.activeElement === summary && getComputedStyle(summary).outlineWidth === '2px',
      updateFocused:document.activeElement === button && getComputedStyle(button).outlineWidth === '2px'
    };
  })()`);
  const rest = await state();
  assert.deepEqual([rest.bordered,rest.fullRow,rest.chevron,rest.open,rest.rotated],[true,true,true,false,false]);
  async function key(name,code,text) {
    await app.send('Input.dispatchKeyEvent',{type:'keyDown',key:name,code:name,windowsVirtualKeyCode:code,...(text&&{text,unmodifiedText:text})});
    await app.send('Input.dispatchKeyEvent',{type:'keyUp',key:name,code:name,windowsVirtualKeyCode:code});
  }
  await app.evaluate("document.querySelector('.next-installation-controls summary').focus()");
  await key('Enter',13,'\r');
  await eventually(async()=>{const value=await state();return value.open&&value.rotated&&value.focus;},'keyboard opens and focuses installed notes');
  await key('Enter',13,'\r');
  assert.equal((await state()).open,false);
  await key('Tab',9);
  assert.equal((await state()).updateFocused,true);

  const choose = label => app.evaluate(`[...document.querySelectorAll('.settings-rail button')]
    .find(button => button.textContent.trim() === ${JSON.stringify(label)}).click()`);
  await choose('Hosting');
  const hosting = await eventually(()=>app.evaluate(`(() => {
    const disclosure=[...document.querySelectorAll('.next-settings-disclosure summary')]
      .find(summary=>summary.textContent.trim()==='Advanced hosting settings');
    const start=[...document.querySelectorAll('.settings-section button')]
      .find(button=>button.textContent.trim()==='Start hosting');
    return disclosure && start && {
      open:disclosure.parentElement.open,
      fullRow:disclosure.offsetWidth===disclosure.parentElement.offsetWidth,
      marker:Boolean(disclosure.querySelector('svg')),
      button:getComputedStyle(start).borderTopWidth==='1px'
    };
  })()`), 'installed hosting disclosure and action');
  assert.deepEqual(hosting,{open:false,fullRow:true,marker:true,button:true});
  await choose('Application and Storage');
  await eventually(()=>app.evaluate("Boolean(document.querySelector('.next-installation-controls summary'))"),'return to installation settings');
  console.log('Installed Settings: bordered update button, keyboard focus, full-row chevron, and adjacent Hosting controls.');
}
