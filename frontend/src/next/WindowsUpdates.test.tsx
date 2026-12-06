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
