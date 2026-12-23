// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, expect, it, vi } from 'vitest';
import { EscapeManagerProvider } from '../lib/escape/EscapeManagerProvider';
import { SharedNoteDocuments } from '../lib/sharedNoteDocuments';
import GoogleDriveSetup from './GoogleDriveSetup';
import SyncedLibraryEntry from './SyncedLibraryEntry';
import SyncedFiles from './SyncedFiles';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', async original => ({ ...await original<object>(), invoke }));
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  invoke.mockReset();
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
    if (action.op === 'saved') return Promise.resolve({ name: null });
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
  fireEvent.click(screen.getByRole('button', { name: 'Open library' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open folder Nested' }));
  fireEvent.click(screen.getByRole('button', { name: 'Field notes.md' }));
  await screen.findByRole('region', { name: 'Synced note' });
  await waitFor(() => expect(editor?.isInitialized).toBe(true));
  act(() => { editor!.commands.insertContentAt(1, 'Edit '); });
  fireEvent.click(screen.getByRole('button', { name: 'Save locally' }));
  await screen.findByText(/Saved locally · Sync unavailable/);
  expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
  expect(invoke.mock.calls.map(([, args]) => args.action.request?.op ?? args.action.op)).toEqual([
    'saved', 'connect', 'folders', 'folders', 'select', 'openLibrary', 'open', 'saveDocument',
  ]);
  expect(invoke.mock.calls.at(-1)![1].action.request).toMatchObject({ editor: id, content: { type: 'doc' } });
});


it('hands GitHub selection back to the normal Library without opening a cloud transport', async () => {
  const openGitHub = vi.fn();
  invoke.mockResolvedValue(false);
  render(<EscapeManagerProvider><SyncedLibraryEntry workspace="fixture" close={() => {}}
    onBlockingChange={() => {}} cloudPreview githubAvailable openGitHub={openGitHub}/></EscapeManagerProvider>);
  fireEvent.click(screen.getByRole('radio', {name: 'GitHub'}));
  fireEvent.click(screen.getByRole('button', {name: 'Continue'}));
  expect(openGitHub).toHaveBeenCalledOnce();
  expect(invoke.mock.calls.map(([command]) => command)).toEqual([
    'onedrive_native_available', 'google_drive_native_available',
  ]);
});

it('returns from Microsoft consent to the destination and opens the files in one action', async () => {
  let consented = false;
  let attempts = 0;
  invoke.mockImplementation(async (command, args) => {
    if (command === 'onedrive_native_available') return true;
    if (command === 'google_drive_native_available') return false;
    if (command === 'onedrive_native_auth') {
      consented = ++attempts === 2;
      return { connected: consented, message: consented ? 'Destination verified.' : 'Sign-in cancelled.' };
    }
    if (command !== 'onedrive_native_library') throw new Error(command);
    if (!consented) throw 'Connect an account first.';
    return {
      location: 'Apps / Vaultor', opened: args.request.op === 'openLibrary',
      hasSavedFiles: false, paths: ['Journal/From another tool.md'], file: null,
    };
  });
  render(<EscapeManagerProvider><SyncedLibraryEntry workspace="fixture" close={() => {}}
    onBlockingChange={() => {}} cloudPreview githubAvailable={false}/></EscapeManagerProvider>);
  fireEvent.click(await screen.findByRole('radio', {name:'OneDrive'}));
  expect(screen.queryByRole('radio', {name:'Google Drive'})).toBeNull();
  await waitFor(() => expect((screen.getByRole('button', {name:'Continue'}) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', {name:'Continue'}));
  fireEvent.click(await screen.findByRole('button', {name:'Sign in with Microsoft'}));
  await screen.findByText('Sign-in cancelled.');
  expect(screen.queryByRole('button', {name:'Open library'})).toBeNull();
  fireEvent.click(screen.getByRole('button', {name:'Sign in with Microsoft'}));
  await screen.findByText('Apps / Vaultor');
  fireEvent.click(screen.getByRole('button', {name:'Open library'}));
  expect(await screen.findByRole('button', {name:'Open folder Journal'})).toBeTruthy();
  expect(screen.queryByRole('button', {name:'Download files'})).toBeNull();
});


it('opens a saved Drive library without starting sign-in', async () => {
  invoke.mockImplementation(async (_command, { action }) => {
    if (action.op === 'saved') return { name: 'Projects' };
    if (action.op === 'openSaved') return null;
    if (action.request?.op === 'openLibrary') {
      return { location: 'Projects', opened: true, paths: ['Nested/External.md'], file: null };
    }
    throw new Error('Unexpected provider request');
  });
  render(<EscapeManagerProvider><GoogleDriveSetup workspace="fixture" close={() => {}} onBlockingChange={() => {}}/></EscapeManagerProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Open saved library' }));
  expect(await screen.findByRole('button', { name: 'Open folder Nested' })).toBeTruthy();
  expect(invoke.mock.calls.map(([, args]) => args.action.request?.op ?? args.action.op)).toEqual([
    'saved', 'openSaved', 'openLibrary',
  ]);
});


it('keeps cloud-only folders navigable and leaves the GitHub path-only view unchanged', () => {
  const { rerender } = render(<SyncedFiles root="" matches={null} paths={['Journal/Note.md']}
    folderPaths={['Journal', 'Journal/Nested empty', 'Journal/Unsupported only']} disabled={false} onOpen={() => {}}/>);
  fireEvent.click(screen.getByRole('button', {name:'Open folder Journal'}));
  for (const name of ['Nested empty', 'Unsupported only']) {
    fireEvent.click(screen.getByRole('button', {name:'Open folder '+name}));
    expect(screen.getByText('Journal/'+name)).toBeTruthy();
    expect(screen.getByText('No supported files in this folder.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', {name:'Parent folder'}));
  }
  rerender(<SyncedFiles root="" matches={null} paths={['Journal/Note.md']} disabled={false} onOpen={() => {}}/>);
  expect(screen.queryByRole('button', {name:'Open folder Nested empty'})).toBeNull();
  expect(screen.queryByRole('button', {name:'Open folder Unsupported only'})).toBeNull();
  expect(screen.getByRole('button', {name:'Note.md'})).toBeTruthy();
});

it.each(['Google Drive', 'OneDrive'])('reconnects %s inside the open Library and leaves refresh and edits separate', async provider => {
  const path = 'Nested/Local edit.md';
  const isDrive = provider === 'Google Drive';
  let attempts = 0;
  let reconnected = false;
  const operations: string[] = [];
  const mounts = { sidebar: document.createElement('div'), editor: document.createElement('div') };
  document.body.append(mounts.sidebar, mounts.editor);
  invoke.mockImplementation(async (command, args) => {
    if (command === 'onedrive_native_available') return !isDrive;
    if (command === 'google_drive_native_available') return isDrive;
    if (args.action?.op === 'saved') return { name: 'Projects' };
    if (args.action?.op === 'openSaved') return null;
    if (command === 'onedrive_native_auth' || args.action?.op === 'connect') {
      operations.push('reconnect');
      reconnected = ++attempts > 1;
      if (isDrive && !reconnected) throw 'Sign-in cancelled.';
      return { connected: reconnected, message: 'Sign-in cancelled.' };
    }
    const op = args.request?.op ?? args.action.request.op;
    operations.push(op);
    if (op === 'refresh' && !reconnected) throw 'Reconnect to refresh files. Saved files and local edits are still available.';
    return {
      location: 'Projects', opened: op !== 'status', hasSavedFiles: true, paths: ['Nested/Another.md', path],
      folders: ['Nested', 'Nested/Empty'], file: op === 'open' ? {
        editor: 'local', path, markdown: 'Pending content', content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Pending content' }] }] },
        editable: true, pending: true, protected: true,
      } : null,
    };
  });
  const props = { workspace: 'fixture', close: () => {}, onBlockingChange: () => {}, mounts };
  try {
    render(<EscapeManagerProvider>{isDrive ? <GoogleDriveSetup {...props}/>
      : <SyncedLibraryEntry {...props} cloudPreview githubAvailable={false}/>}</EscapeManagerProvider>);
    if (isDrive) {
      fireEvent.click(await screen.findByRole('button', { name: 'Open saved library' }));
    } else {
      fireEvent.click(await screen.findByRole('radio', { name: 'OneDrive' }));
      await waitFor(() => expect((screen.getByRole('button', {name:'Continue'}) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Open library' }));
    }
    fireEvent.click(await screen.findByRole('button', { name: 'Open folder Nested' }));
    expect(screen.getAllByText('Projects')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Local edit.md' }));
    await screen.findByText(/Saved locally · Sync unavailable/);
    fireEvent.click(screen.getByRole('button', { name: 'Close synced note' }));
    const currentNote = await screen.findByRole('button', { name: 'Local edit.md' });
    expect(currentNote.getAttribute('aria-current')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(currentNote));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh files' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: 'Reconnect account' }).classList.contains('library-button-primary')).toBe(true);
    for (let attempt = 0; attempt < 2; attempt++) {
      fireEvent.click(screen.getByRole('button', { name: 'Reconnect account' }));
      if (isDrive) fireEvent.click(screen.getByRole('button', { name: 'Agree and reconnect' }));
      await screen.findByText(attempt === 0 ? 'Sign-in cancelled.' : /Account reconnected/);
      expect(screen.getByRole('button', { name: 'Local edit.md' })).toBe(currentNote);
      if (attempt === 0) {
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.getAllByRole('button', { name: 'Reconnect account' })).toHaveLength(1);
      }
    }
    const files = screen.getByRole('region', { name: 'Synced files' });
    expect(files.querySelector('.next-sync-file-list button')).toBe(currentNote);
    expect(document.activeElement).toBe(currentNote);
    expect(operations.slice(-3)).toEqual(['refresh', 'reconnect', 'reconnect']);
    fireEvent.click(screen.getByRole('button', { name: 'Local edit.md' }));
    await screen.findByText(/Saved locally · Sync unavailable/);
    expect(screen.getByText('Pending content')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
  } finally {
    cleanup();
    mounts.sidebar.remove();
    mounts.editor.remove();
  }
});
