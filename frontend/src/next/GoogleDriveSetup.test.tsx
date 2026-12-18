// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, expect, it, vi } from 'vitest';
import { EscapeManagerProvider } from '../lib/escape/EscapeManagerProvider';
import { SharedNoteDocuments } from '../lib/sharedNoteDocuments';
import GoogleDriveSetup from './GoogleDriveSetup';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', async original => ({ ...await original<object>(), invoke }));
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('admits a consented folder into the regular editor and saves locally without writeback', async () => {
  const id = 'fixture-note';
  const path = 'Nested/Field notes.md';
  const content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Read offline' }] }] };
  let editor: Editor | undefined;
  const prepare = SharedNoteDocuments.prototype.prepare;
  vi.spyOn(SharedNoteDocuments.prototype, 'prepare').mockImplementation(function (this: SharedNoteDocuments, instance, scope) {
    editor = instance;
    prepare.call(this, instance, scope);
  });
  invoke.mockImplementation((_command, { action }) => {
    if (action.op === 'connect') return Promise.resolve({ root: 'my-drive' });
    if (action.op === 'folders') return Promise.resolve({ folders: action.parent === 'my-drive' ? [{ id: 'selected', name: 'Projects' }] : [], more: false });
    if (action.op === 'select') return Promise.resolve(null);
    const op = action.request.op;
    return Promise.resolve({
      location: 'Projects', opened: op !== 'status', hasSavedFiles: true, paths: [path], matches: null,
      file: ['open', 'saveDocument'].includes(op) ? {
        editor: id, path, markdown: 'Read offline', content, editable: true, pending: op === 'saveDocument', protected: false,
      } : null,
    });
  });
  render(<EscapeManagerProvider><GoogleDriveSetup workspace="fixture" close={() => {}} onBlockingChange={() => {}}/></EscapeManagerProvider>);

  const connect = screen.getByRole('button', { name: 'Connect Google Drive' }) as HTMLButtonElement;
  expect(connect.disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(connect);
  fireEvent.click(await screen.findByRole('button', { name: 'Projects' }));
  await screen.findByText('My Drive / Projects');
  fireEvent.click(screen.getByRole('button', { name: 'Use this folder' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open saved files' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open folder Nested' }));
  fireEvent.click(screen.getByRole('button', { name: 'Field notes.md' }));
  await screen.findByRole('region', { name: 'Synced note' });
  await waitFor(() => expect(editor?.isInitialized).toBe(true));
  act(() => { editor!.commands.insertContentAt(1, 'Edit '); });
  fireEvent.click(screen.getByRole('button', { name: 'Save locally' }));
  await screen.findByText(/Saved locally · Sync unavailable/);
  expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
  expect(invoke.mock.calls.map(([, args]) => args.action.request?.op ?? args.action.op)).toEqual([
    'connect', 'folders', 'folders', 'select', 'status', 'openLibrary', 'open', 'saveDocument',
  ]);
  expect(invoke.mock.calls.at(-1)![1].action.request).toMatchObject({ editor: id, content: { type: 'doc' } });
});
