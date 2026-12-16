import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function qualifyUpdaterPage({app,eventually,directory,fixture}) {
  await mkdir(directory,{recursive:true});
  const evaluate=expression=>app.evaluate(expression);
  const control='.next-installation-controls';
  const buttons=`[...document.querySelectorAll('${control} button')]`;
  const select=name=>`${buttons}.find(button=>button.textContent.trim()===${JSON.stringify(name)})`;
  const has=name=>evaluate(`Boolean(${select(name)})`);
  const status=text=>evaluate(`[...document.querySelectorAll('${control} [role=status]')].some(item=>item.textContent.includes(${JSON.stringify(text)}))`);
  const summary=`document.querySelector('${control} summary')`;
  const pane="document.querySelector('.settings-content')";
  const visible=selector=>evaluate(`(() => {
    const element=${selector};
    if (!element) return false;
    const area=${pane}.getBoundingClientRect();
    const r=element.getBoundingClientRect();
    return r.width>0 && r.height>0 && r.left>=area.left && r.right<=area.right &&
      r.top>=area.top && r.bottom<=area.bottom &&
      element.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  })()`);
  async function press(key) {
    const event={key,code:key,windowsVirtualKeyCode:{Enter:13,Tab:9}[key]};
    await app.send('Input.dispatchKeyEvent',key==='Enter'
      ? {...event,type:'keyDown',text:'\r',unmodifiedText:'\r'}
      : {...event,type:'rawKeyDown'});
    await app.send('Input.dispatchKeyEvent',{...event,type:'keyUp'});
  }
  async function size({width,height,dpr}) {
    await app.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:dpr,mobile:false});
    await eventually(()=>evaluate(`innerWidth===${width} && innerHeight===${height} && devicePixelRatio===${dpr}`),
      'settled WebView '+width+'x'+height+' at '+dpr);
    await evaluate(`${pane}.scrollTop=0; true`);
  }
  async function capture(name) {
    const {data}=await app.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    await writeFile(join(directory,name+'.png'),Buffer.from(data,'base64'));
  }
  async function enterOn(name) {
    await eventually(()=>visible(select(name)),'fully visible hit target for '+name);
    await evaluate(`${select(name)}.focus(); true`);
    await press('Enter');
  }
  const check='Check for updates';
  const download='Download update';
  const install='Update and restart';
  await eventually(()=>evaluate("Boolean(document.querySelector('[data-ready=true][data-session-ready=true]'))"),'ready Library before Settings');
  await evaluate("document.querySelector('button[title=Settings]').click(); true");
  const category="[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Application and Storage')";
  await eventually(()=>evaluate(`Boolean(${category})`),'Settings category');
  await evaluate(`${category}.click(); true`);
  await eventually(()=>has(check),'installed Windows updater');

  const views=[
    {width:1440,height:850,dpr:1,label:'1440'},
    {width:850,height:700,dpr:1,label:'850'},
    {width:680,height:480,dpr:1.25,label:'compact-scaled'},
  ];
  await size(views[0]);
  await evaluate(`${summary}.focus(); true`);
  await press('Enter');
  await eventually(()=>evaluate(`${summary}.parentElement.open`),'keyboard-expanded installed notes');
  await press('Tab');
  assert(await evaluate("document.activeElement?.textContent.trim()==='Earlier release notes on GitHub'"),
    'Tab reaches the installed notes link');
  for (const view of views) {
    await size(view);
    await eventually(()=>visible(select(check)),'Check before expanded installed notes at '+view.label);
    await capture('expanded-'+view.label);
  }
  if (!fixture) return;

  await size(views[0]);
  fixture.setCase('throttled');
  await enterOn(check);
  await eventually(()=>has(download),'pre-download offer with long target notes');
  assert(await evaluate(`document.querySelector('${control} .next-update-offer').textContent.length>4000`));
  assert.equal(fixture.requests(),0,'Check must not fetch installer bytes');
  assert(!await has(install),'Unverified offer must not enable Install');

  for (const view of views) {
    await size(view);
    await eventually(()=>visible(select(download)),'Download before both sets of notes at '+view.label);
    await capture('offer-'+view.label);
  }
  await evaluate(`${select(check)}.focus(); true`);
  await press('Tab');
  assert(await evaluate(`document.activeElement===${select(download)}`),'Tab reaches Download before release notes');
  await press('Enter');
  await eventually(()=>evaluate(`/About .* remaining/.test(document.querySelector('${control}')?.textContent)`),'advancing download with measured ETA');
  await eventually(()=>visible(`document.querySelector('${control} .next-update-transfer')`),'full progress panel in compact first viewport');
  await capture('progress-compact-scaled');
  await eventually(()=>has(install),'verified installer');
  assert(await status('Ready to install'));
  assert.equal(fixture.requests(),1);
  assert.equal(fixture.rangeRequests(),0);
  assert(await evaluate(`document.activeElement===${select(install)}`),'Focus stayed on the primary action through verification');
  for (const view of views) {
    await size(view);
    await eventually(()=>visible(select(install)),'Install before both sets of notes at '+view.label);
    assert(await evaluate(`${summary}.parentElement.open`),'Installed notes remain expanded');
    await capture('ready-'+view.label);
  }
  console.log('Expanded installed and long target notes: Check, Download, full progress panel and verified Install stayed in the first viewport; keyboard focus stayed on the primary action.');
  return ()=>enterOn(install);
}
