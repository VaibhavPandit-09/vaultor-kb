// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import WindowsUpdates from './WindowsUpdates';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({invoke}));

afterEach(() => {
  cleanup();
  invoke.mockReset();
});

async function check(version:string, notes:string|null) {
  invoke.mockImplementation(async command => {
    if (command === 'next_update_info') return ['0.28.0', true];
    if (command === 'stage_next_update') return {version, notes};
    throw Error('Unexpected command: '+command);
  });
  const install = vi.fn(async (_version:string) => {});
  render(<WindowsUpdates install={install}/>);
  expect(screen.queryByRole('button', {name:'Update and restart'})).toBeNull();
  fireEvent.click(await screen.findByRole('button', {name:'Check for updates'}));
  const offer = await screen.findByRole('region', {name:'Release notes for '+version});
  return {offer, install};
}

it('shows the exact target notes as text before a deliberate install', async () => {
  const notes = 'Reopening saved notes is faster.\n<img src=x onerror=alert(1)>';
  const {offer, install} = await check('0.28.1', notes);
  expect(offer.textContent).toContain(notes);
  expect(offer.querySelector('img')).toBeNull();
  expect(offer.querySelector('a')).toBeNull();
  expect(install).not.toHaveBeenCalled();
  fireEvent.click(within(offer).getByRole('button', {name:'Update and restart'}));
  expect(install).toHaveBeenCalledWith('0.28.1');
});

it('points to release history when target notes are unavailable', async () => {
  const {offer} = await check('0.28.1', null);
  expect(offer.textContent).toContain('Release notes for this version are unavailable here.');
  expect([...offer.querySelectorAll('p')].map(paragraph => paragraph.textContent)).toContain(
    'This screen shows notes for the target version only. For changes after 0.28.0 through 0.28.1, see GitHub Releases at https://github.com/VaibhavPandit-09/vaultor-kb/releases.',
  );
});

it('labels a skipped-version offer as target-only and names the history range', async () => {
  const {offer} = await check('0.28.4', 'You can now recover drafts more quickly.');
  expect(offer.textContent).toContain('target version only');
  expect(offer.textContent).toContain('after 0.28.0 through 0.28.4');
});

it.each([
 ['0.29.0','Linked Markdown preserves a newer draft'],
 ['0.29.1','Three-dot menus in the Library, editor, and Settings are more consistent.'],
 ['0.29.2','Select text in a managed note to apply a highlight'],
 ['0.30.0','Open Review writing in the side inspector for managed notes'],
 ['0.31.0','Select existing text in a managed note and choose Convert to'],
])('shows bundled notes for installed version %s without checking for an update',async(version, expectedNote)=>{
 invoke.mockImplementation(async command=>{
  if(command==='next_update_info')return [version,true];
  throw Error('Unexpected command: '+command);
 });
 render(<WindowsUpdates/>);
 fireEvent.click(screen.getByText("What's New"));
 const section=screen.getByRole('region',{name:'Installed release notes'});
 expect(await within(section).findByRole('heading',{name:'Vaultor Next '+version})).toBeTruthy();
 expect(section.textContent).toContain(expectedNote);
 expect(within(section).getByRole('link',{name:'Earlier release notes on GitHub'}))
  .toHaveProperty('href','https://github.com/VaibhavPandit-09/vaultor-kb/releases');
 expect(invoke.mock.calls.map(([command])=>command)).toEqual(['next_update_info']);
});

it('does not substitute older bundled notes for an unknown installed version',async()=>{
 invoke.mockResolvedValue(['99.0.0',true]);
 render(<WindowsUpdates/>);
 fireEvent.click(screen.getByText("What's New"));
 await screen.findByRole('heading',{name:'Vaultor Next 99.0.0'});
 expect(screen.getByText('Notes for this version are not bundled.')).toBeTruthy();
 expect(screen.queryByText(/Linked Markdown preserves a newer draft/)).toBeNull();
 fireEvent.click(screen.getByRole('link',{name:'Earlier release notes on GitHub'}));
 await vi.waitFor(()=>expect(invoke).toHaveBeenCalledWith('workspace',{request:{kind:'linked',request:{op:'web',url:'https://github.com/VaibhavPandit-09/vaultor-kb/releases'}}}));
});

it('keeps the update button disabled during the native check and retains a separate disclosure',async()=>{
 let finish!: (offer:null)=>void;
 invoke.mockImplementation(command=>command==='next_update_info'
   ? Promise.resolve(['0.29.2',true])
   : new Promise<null>(resolve=>{finish=resolve;}));
 render(<WindowsUpdates install={vi.fn()}/>);
 const button=await screen.findByRole<HTMLButtonElement>('button',{name:'Check for updates'});
 expect(button.classList.contains('library-button')).toBe(true);
 fireEvent.click(button);
 expect(button.disabled).toBe(true);
 const summary=screen.getByText("What's New").closest('summary')!;
 const details=summary.closest('details')!;
 expect(details.open).toBe(false);
 expect(summary.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
 fireEvent.click(summary);
 expect(details.open).toBe(true);
 expect(button.disabled).toBe(true);
 finish(null);
 await vi.waitFor(()=>expect(button.disabled).toBe(false));
 expect(details.open).toBe(true);
 fireEvent.click(summary);
 expect(details.open).toBe(false);
});

it('clears a stale offer, opens only official releases and requires a new check before install', async () => {
  const {install} = await check('0.32.7', 'Old offer');
  invoke.mockRejectedValueOnce('Windows update: installer download failed (download interrupted again after one retry).');
  fireEvent.click(screen.getByRole('button', {name:'Check for updates'}));
  const retry = await screen.findByRole('button', {name:'Retry update check'});
  expect(screen.getByRole('status').textContent).toContain('installer download failed');
  expect(screen.queryByRole('button', {name:'Update and restart'})).toBeNull();
  expect(screen.queryByText('Old offer')).toBeNull();
  const url = 'https://github.com/VaibhavPandit-09/vaultor-kb/releases';
  const link = screen.getByRole('link', {name:'official GitHub Releases'});
  expect(link.getAttribute('href')).toBe(url);
  invoke.mockRejectedValueOnce(Error('browser unavailable'));
  fireEvent.click(link);
  expect(invoke).toHaveBeenLastCalledWith('workspace',{request:{kind:'linked',request:{op:'web',url}}});
  await screen.findByText('Could not open GitHub. Visit '+url+' in your browser.');
  invoke.mockResolvedValueOnce({version:'0.32.7', notes:'New offer'});
  fireEvent.click(retry);
  expect(invoke).toHaveBeenLastCalledWith('stage_next_update');
  await screen.findByText('New offer');
  expect(screen.queryByText('official GitHub Releases')).toBeNull();
  expect(screen.queryByText(/Could not open GitHub/)).toBeNull();
  expect(install).not.toHaveBeenCalled();
});

it('does not retry a failed signature check or launch an installer', async () => {
  invoke.mockResolvedValueOnce(['0.32.5', true])
    .mockRejectedValueOnce('Windows update: installer signature verification failed.');
  const install = vi.fn();
  render(<WindowsUpdates install={install}/>);
  fireEvent.click(await screen.findByRole('button', {name:'Check for updates'}));
  await screen.findByText(/installer signature verification failed/);
  expect(screen.getByText(/Do not run this installer/)).toBeTruthy();
  expect(screen.queryByText('official GitHub Releases')).toBeNull();
  expect(screen.queryByRole('button', {name:'Update and restart'})).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(install).not.toHaveBeenCalled();
});
