import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function qualifyUpdaterPage({app,eventually,directory,fixture}) {
  await mkdir(directory,{recursive:true});
  const evaluate=expression=>app.evaluate(expression);
  const buttons=`[...document.querySelectorAll('button')]`;
  const select=name=>`${buttons}.find(button=>button.textContent.trim()===${JSON.stringify(name)})`;
  const has=name=>evaluate(`Boolean(${select(name)})`);
  const body=text=>evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`);
  const status=text=>evaluate(`[...document.querySelectorAll('[role=status]')].some(item=>item.textContent.includes(${JSON.stringify(text)}))`);
  const hit=name=>evaluate(`(() => {
    const button=${select(name)};
    if (!button) return false;
    button.scrollIntoView({block:'nearest'});
    const r=button.getBoundingClientRect();
    return r.width>0 && r.height>0 && r.left>=0 && r.right<=innerWidth &&
      button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  })()`);
  async function press(key,code=key) {
    const windowsVirtualKeyCode={Enter:13,Tab:9,Space:32}[code];
    const event={key,code,windowsVirtualKeyCode};
    await app.send('Input.dispatchKeyEvent',key==='Enter'
      ? {...event,type:'keyDown',text:'\r',unmodifiedText:'\r'}
      : {...event,type:'rawKeyDown'});
    await app.send('Input.dispatchKeyEvent',{...event,type:'keyUp'});
  }
  async function size(width) {
    await app.send('Emulation.setDeviceMetricsOverride',{width,height:850,deviceScaleFactor:1,mobile:false});
    await eventually(()=>evaluate(`innerWidth===${width}`),'settled WebView width '+width);
  }
  async function capture(name) {
    const {data}=await app.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    await writeFile(join(directory,name+'.png'),Buffer.from(data,'base64'));
  }
  async function enterOn(name) {
    await eventually(()=>hit(name),'visible hit target for '+name);
    await evaluate(`${select(name)}.focus(); true`);
    await press('Enter');
  }
  const check='Check for updates';
  const download='Download update';
  const install='Update and restart';
  await eventually(()=>evaluate("Boolean(document.querySelector('[data-ready=true][data-session-ready=true]'))"),'ready Library before Settings');
  await evaluate("document.querySelector('button[title=Settings]').click(); true");
  await eventually(()=>has('Application and Storage'),'Settings category');
  await evaluate(`${select('Application and Storage')}.click(); true`);
  await eventually(()=>has(check),'installed Windows updater');
  const prefix=fixture?'candidate':'stock';
  for (const width of [1440,850]) {
    await size(width);
    await eventually(()=>hit(check),'visible Check for updates at '+width);
    await capture(prefix+'-resting-'+width);
  }
  if (!fixture) return;

  async function offer(kind) {
    fixture.setCase(kind);
    await enterOn(check);
    await eventually(()=>has(download),'pre-download offer for '+kind);
    assert(await body('Synthetic target release notes'));
    assert.equal(fixture.requests(),0,'Check must not fetch installer bytes');
    assert(!await has(install),'Unverified offer must not enable Install');
  }
  async function ready() {
    await eventually(()=>has(install),'verified installer');
    assert(await status('Ready to install'));
  }

  await size(1440);
  await offer('throttled');
  await press('Tab');
  await eventually(()=>evaluate("document.activeElement?.textContent.trim()==='Download update'"),'Tab moved from Check to Download');
  await press('Enter');
  await eventually(()=>evaluate("!!document.querySelector('progress[value]') && /About .* remaining/.test(document.body.innerText)"),'known-length transfer with measured ETA');
  assert(await evaluate("document.activeElement?.textContent.trim()==='Download update'"),'Download retains focus while busy');
  await capture('candidate-progress-1440');
  await ready();
  assert.equal(fixture.requests(),1);
  console.log('1440 CSS px: keyboard Check → Tab → Download, measured ETA, focus retention, verified Ready.');

  await size(850);
  await offer('unknown');
  await enterOn(download);
  await eventually(()=>evaluate("!!document.querySelector('progress:not([value])') && /[KM]iB received/.test(document.body.innerText)"),'unknown-length body with byte count');
  assert(!await body('remaining'));
  await capture('candidate-unknown-850');
  await ready();
  console.log('850 CSS px: unknown length stayed indeterminate while receiving bytes.');

  await offer('stallRecover');
  await enterOn(download);
  await eventually(()=>status('Waiting for more installer data'),'waiting notice');
  await eventually(()=>status('Retrying the download from the beginning'),'stall triggered retry');
  await capture('candidate-retry-850');
  await ready();
  assert.equal(fixture.requests(),2);
  assert.equal(fixture.rangeRequests(),0);
  console.log('Stalled response retried from byte zero without a Range request.');

  await offer('stallAlways');
  await enterOn(download);
  await eventually(()=>status('no installer bytes arrived again after one retry'),'bounded second stall');
  assert.equal(fixture.requests(),2);
  assert(!await has(install));
  assert(await body('official GitHub Releases'));
  assert(await hit('Retry download'));
  await capture('candidate-exhausted-850');

  await offer('tampered');
  await enterOn(download);
  await eventually(()=>status('installer signature verification failed'),'signature refusal');
  assert.equal(fixture.requests(),1);
  assert(!await has(install));
  await assert.rejects(()=>app.invoke('install_next_update',{version:'0.28.1'}),/verify the installer first/);
  await capture('candidate-signature-refusal-850');
  console.log('Repeated stall and altered signed bytes refused installation. The genuine payload reached Ready; no installer was launched.');
}
