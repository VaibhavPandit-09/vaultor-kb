import { invoke } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import AppModal from '../components/modals/AppModal';
import CloudLibrary, { type CloudMounts, type CloudRequest } from './CloudLibrary';

type Folder = { id: string; name: string };
type Page = { folders: Folder[]; more: boolean };

export default function GoogleDriveSetup({ workspace, close, onBlockingChange, mounts }: {
  workspace: string; mounts?: CloudMounts; close: () => void; onBlockingChange: (active: boolean) => void;
}) {
  const [consent, setConsent] = useState(false);
  const [saved, setSaved] = useState<string>();
  const [trail, setTrail] = useState<Folder[]>([]);
  const [page, setPage] = useState<Page>();
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const invokeDrive = <T,>(action: object) => invoke<T>('google_drive_native', { workspace, action });

  useEffect(() => {
    let active = true;
    void invoke<{ name: string | null }>('google_drive_native', { workspace, action: { op: 'saved' } })
      .then(result => { if (active) setSaved(result.name ?? undefined); })
      .catch(() => {});
    return () => { active = false; };
  }, [workspace]);

  async function run(task: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    onBlockingChange(true);
    setError('');
    try { await task(); }
    catch (failure) { setError(typeof failure === 'string' ? failure : 'Google Drive is unavailable.'); }
    finally {
      running.current = false;
      setBusy(false);
      onBlockingChange(false);
    }
  }

  async function list(nextTrail: Folder[], next = false) {
    const parent = nextTrail.at(-1);
    if (!parent) return;
    const response = await invokeDrive<Page>({ op: 'folders', parent: parent.id, next });
    setPage(previous => next && previous
      ? { folders: [...previous.folders, ...response.folders], more: response.more }
      : response);
    setTrail(nextTrail);
  }

  function end() {
    if (running.current) return;
    void invokeDrive({ op: 'disconnect' }).catch(() => {});
    close();
  }

  if (opened) return <CloudLibrary nativeReader openOnMount mounts={mounts} close={end} onBlockingChange={onBlockingChange}
    request={(request: CloudRequest) => invokeDrive({ op: 'library', request })}
    cancelReconnect={() => void invokeDrive({ op: 'cancel' }).catch(() => {})}
    reconnectDisclosure="Google grants access across your Drive. Vaultor opens files only inside the folder you chose."
    reconnect={async () => {
      await invokeDrive({ op: 'connect', acknowledged: true, reconnect: true });
      return { connected: true, message: 'Account reconnected. Refresh files when you’re ready.' };
    }}/>;

  return <AppModal open title={trail.length ? "Choose a folder" : "Connect to Google Drive"} onClose={end} description="Choose where this library is stored. Saved files stay available offline.">
    <div className="next-sync-setup-stack">
      {!trail.length ? <>
        {saved && <>
          <p>{saved}</p>
          <button type="button" className="library-button library-button-primary" disabled={busy} onClick={() => void run(async () => {
            await invokeDrive({op: 'openSaved'});
            setOpened(true);
          })}>Open saved library</button>
        </>}
        <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)}/>
          {' '}I understand Google grants access across my Drive. Vaultor only opens files within the folder I choose.
        </label>
        <button type="button" className={saved ? "library-button" : "library-button library-button-primary"} disabled={busy || !consent} onClick={() => void run(async () => {
          const { root } = await invokeDrive<{ root: string }>({ op: 'connect', acknowledged: consent });
          const first = [{ id: root, name: 'My Drive' }];
          setTrail(first);
          await list(first);
        })}>Connect Google Drive</button>
      </> : <>
        <p>{trail.map(folder => folder.name).join(' / ')}</p>
        {trail.length > 1 && <button type="button" className="library-button" disabled={busy}
          onClick={() => void run(() => list(trail.slice(0, -1)))}>Parent folder</button>}
        <ul>{page?.folders.map(folder => <li key={folder.id}><button type="button" className="library-button" disabled={busy}
          onClick={() => void run(() => list([...trail, folder]))}>{folder.name}</button></li>)}</ul>
        {page?.more && <button type="button" className="library-button" disabled={busy}
          onClick={() => void run(() => list(trail, true))}>More folders</button>}
        {error && <button type="button" className="library-button" disabled={busy}
          onClick={() => void run(() => list(trail))}>Retry listing</button>}
        <button type="button" className="library-button library-button-primary" disabled={busy || !page}
          onClick={() => void run(async () => {
            try {
              await invokeDrive({ op: 'select', folder: trail.at(-1)?.id });
              setOpened(true);
            } catch (failure) {
              setTrail([]);
              setPage(undefined);
              throw failure;
            }
          })}>Open library</button>
      </>}
      {busy && <p role="status">Connecting or loading folders…</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  </AppModal>;
}
