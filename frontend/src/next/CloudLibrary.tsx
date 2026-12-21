import { useEffect, useRef, useState } from 'react';
import {createPortal} from 'react-dom';
import AppModal from '../components/modals/AppModal';
import type { JSONContent } from '@tiptap/core';
import SyncedNotePane from './SyncedNotePane';
import SyncedFiles from './SyncedFiles';

type File = { editor: string; path: string; markdown: string; editable: boolean; content?: JSONContent | null; readOnlyReason?: string; pending: boolean; protected: boolean; conflict?: string; onlineMarkdown?: string };
type FixtureOutcome = 'approved' | 'cancelled' | 'differentAccount';
type View = {
  location: string;
  opened: boolean;
  hasSavedFiles: boolean;
  paths: string[];
  folders?: string[];
  matches: string[] | null;
  file: File | null;
  online: boolean;
  pendingReturn: string | null;
  connectionNotice: string | null;
};
export type CloudRequest =
  | { op: 'status' | 'openLibrary' | 'refresh' | 'closeFile' | 'beginFixtureSignIn' | 'workOffline' | 'fixtureExpireSession' | 'fixturePartialRefresh' }
  | { op: 'fixtureReturn'; state: string; outcome: FixtureOutcome }
  | { op: 'search'; query: string }
  | { op: 'open'; path: string }
  | { op: 'save'; editor: string; markdown: string }
  | { op: 'saveDocument'; editor: string; content: JSONContent };

export type CloudMounts = { sidebar: HTMLElement | null; editor: HTMLElement | null };

export default function CloudLibrary({ request, close, onBlockingChange, mounts, nativeReader = false, openOnMount = false,
  reconnect, cancelReconnect, reconnectDisclosure }: {
  request: (request: CloudRequest) => Promise<View>;
  mounts?: CloudMounts;
  nativeReader?: boolean;
  openOnMount?: boolean;
  reconnect?: () => Promise<{ connected: boolean; message: string }>;
  cancelReconnect?: () => void;
  reconnectDisclosure?: string;
  close: () => void;
  onBlockingChange: (blocked: boolean) => void;
}) {
  const [view, setView] = useState<View>();
  const [query, setQuery] = useState('');
  const [document, setDocument] = useState<JSONContent>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [confirmReconnect, setConfirmReconnect] = useState(false);
  const [connectionMessage, setConnectionMessage] = useState('');
  const running = useRef(false);
  const initialRequest = useRef(request);
  const dirty = Boolean(view?.file && document);

  async function execute(action: CloudRequest) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    setConnectionMessage('');
    try {
      const next = await request(action);
      setView(next);
      setDocument(undefined);
    } catch (failure) {
      setError(typeof failure === 'string' ? failure : 'Synced Library could not complete this step.');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    let active = true;
    const open = openOnMount;
    if (open) {
      running.current = true;
      setBusy(true);
    }
    initialRequest.current({op: open ? 'openLibrary' : 'status'}).then(initial => {
      if (active) setView(initial);
    }).catch(failure => {
      if (active) setError(typeof failure === 'string' ? failure : 'Connection status could not be loaded.');
    }).finally(() => {
      if (active && open) {
        running.current = false;
        setBusy(false);
      }
    });
    return () => { active = false; };
  }, [openOnMount]);
  useEffect(() => {
    onBlockingChange(dirty || busy);
    return () => onBlockingChange(false);
  }, [dirty, busy, onBlockingChange]);

  async function reconnectAccount() {
    if (!reconnect || running.current) return;
    if (reconnectDisclosure && !confirmReconnect) {
      setConfirmReconnect(true);
      return;
    }
    running.current = true;
    setConfirmReconnect(false);
    setBusy(true);
    setConnecting(true);
    setConnectionMessage('');
    try {
      const result = await reconnect();
      if (result.connected) setError('');
      setConnectionMessage(result.message);
    } catch (failure) {
      setConnectionMessage(typeof failure === 'string' ? failure : 'Could not reconnect. Saved files and edits are still available.');
    } finally {
      running.current = false;
      setBusy(false);
      setConnecting(false);
    }
  }

  const returnFromFixture = (outcome: FixtureOutcome) => {
    if (view?.pendingReturn) void execute({op: 'fixtureReturn', state: view.pendingReturn, outcome});
  };

  const browser = view?.opened && !view.file && <>
        <form role="search" aria-label="Search synced files" className="next-sync-fixture-actions"
          onSubmit={event => {event.preventDefault(); void execute({op:'search',query});}}>
          <input aria-label="Search files offline" placeholder="Search files offline" type="search" value={query} disabled={busy} onChange={event => setQuery(event.target.value)}/>
          <button type="submit" className="library-button" disabled={busy}>Search</button>
          {(query || view.matches) && <button type="button" className="library-button" disabled={busy}
            onClick={() => {setQuery(''); void execute({op:'search',query:''});}}>Clear search</button>}
          <button type="button" className="library-button" disabled={busy || (!nativeReader && (!view.online || !!view.pendingReturn))}
            onClick={() => {setQuery(''); void execute({op:'refresh'});}}>Refresh files</button>
          {!nativeReader && view.online && <button type="button" className="library-button" disabled={busy}
            onClick={() => void execute({op:'fixturePartialRefresh'})}>Simulate partial refresh</button>}
        </form>
        <SyncedFiles paths={view.paths} folderPaths={view.folders ?? []} matches={view.matches} root="" disabled={busy}
          onOpen={path => void execute({op:'open',path})}/>
      </>;
  const pane = view?.file && <SyncedNotePane key={view.file.editor}
        id={view.file.editor} path={view.file.path} markdown={view.file.markdown}
        content={view.file.content} readOnlyReason={view.file.readOnlyReason}
        busy={busy} dirty={dirty} pending={view.file.pending} connection={false}
        error={error} conflict={view.file.conflict} onlineMarkdown={view.file.onlineMarkdown}
        changed={content => setDocument(JSON.stringify(content) === JSON.stringify(view.file?.content) ? undefined : content)}
        save={() => { if (document && view.file) void execute({op:'saveDocument',editor:view.file.editor,content:document}); }}
        close={() => void execute({op:'closeFile'})}/>;
  const connection = <>{!view && (error
        ? <button type="button" className="library-button" disabled={busy}
            onClick={() => void execute({op: openOnMount ? 'openLibrary' : 'status'})}>{openOnMount ? 'Retry opening library' : 'Retry connection status'}</button>
        : <p role="status">{openOnMount ? 'Opening library…' : 'Checking connection…'}</p>)}
      {view && nativeReader && !view.file && <section className="next-sync-setup-stack" aria-label="Library location">
        {(!view.opened || !mounts?.sidebar) && <h3>{view.location}</h3>}
        <p>Sync is unavailable. Local edits are kept on this device.</p>
        {view.connectionNotice && <p role="status">{view.connectionNotice}</p>}
        {error && <p role="alert">{error}</p>}
        {connectionMessage && <p role="status">{connectionMessage}</p>}
        {reconnect && view.opened && <>
          {confirmReconnect && <p id="cloud-reconnect-disclosure">{reconnectDisclosure}</p>}
          <button type="button" className={confirmReconnect || error.startsWith('Reconnect') ? "library-button library-button-primary" : "library-button"} disabled={busy}
            aria-describedby={confirmReconnect ? 'cloud-reconnect-disclosure' : undefined}
            onClick={() => void reconnectAccount()}>{confirmReconnect ? 'Agree and reconnect' : 'Reconnect account'}</button>
          {(confirmReconnect || (connecting && cancelReconnect)) && <button type="button" className="library-button"
            onClick={() => confirmReconnect ? setConfirmReconnect(false) : cancelReconnect?.()}>Cancel sign-in</button>}
        </>}
        {!view.opened && <button type="button" className="library-button library-button-primary" disabled={busy}
          onClick={() => void execute({op:'openLibrary'})}>{view.hasSavedFiles ? 'Open saved files' : 'Download files'}</button>}
      </section>}
      {view && !nativeReader && !view.file && <section className="next-sync-setup-stack" aria-label="Connection">
        {view.pendingReturn ? <>
          <h3>Test account approval</h3>
          <button type="button" className="library-button library-button-primary" disabled={busy}
            onClick={() => returnFromFixture('approved')}>Approve test account</button>
          <button type="button" className="library-button" disabled={busy}
            onClick={() => returnFromFixture('differentAccount')}>Return with a different account</button>
          <button type="button" className="library-button" disabled={busy}
            onClick={() => returnFromFixture('cancelled')}>Cancel test sign-in</button>
        </> : view.online ? <>
          <h3>{view.opened ? 'Test account connected' : 'Library destination'}</h3>
          {(!view.opened || !mounts?.sidebar) && <p>{view.location}</p>}
          {!view.opened && <button type="button" className="library-button library-button-primary" disabled={busy}
            onClick={() => void execute({op: 'openLibrary'})}>Open library</button>}
          {view.opened && <button type="button" className="library-button" disabled={busy}
            onClick={() => void execute({op: 'workOffline'})}>Work offline</button>}
        </> : <>
          {view.hasSavedFiles && !view.connectionNotice && <p role="status">Offline. Saved files are available.</p>}
          <button type="button" className="library-button library-button-primary" disabled={busy}
            onClick={() => void execute({op: 'beginFixtureSignIn'})}>{view.hasSavedFiles ? 'Reconnect account' : 'Connect test account'}</button>
          {!view.opened && view.hasSavedFiles && <button type="button" className="library-button" disabled={busy}
            onClick={() => void execute({op: 'openLibrary'})}>Open saved library</button>}
        </>}
        {view.connectionNotice && <p role="status">{view.connectionNotice}</p>}
        {view.opened && !view.online && !view.pendingReturn && !view.connectionNotice &&
          <button type="button" className="library-button" disabled={busy}
            onClick={() => void execute({op: 'fixtureExpireSession'})}>Simulate session expiry</button>}
      </section>}</>;
  const feedback = <>{busy && <p role="status">Working…</p>}
    {error && !view?.file && (!nativeReader || !view) && <p role="alert">{error}</p>}</>;
  if (view?.opened && mounts?.sidebar && mounts.editor) {
    return <>
      {createPortal(<details open className="next-synced-location">
        <summary>{view.location}</summary>
        {connection}
        {browser}
        {feedback}
        <button type="button" className="library-button" disabled={busy || dirty} onClick={close}>Close synced library</button>
      </details>, mounts.sidebar)}
      {pane && createPortal(pane, mounts.editor)}
    </>;
  }
  return <AppModal open title="Synced Library" description="Browse saved files and edit them offline." widthClassName="max-w-2xl"
    onClose={() => {
      if (running.current) return;
      if (dirty) { setError('Save locally before closing this file.'); return; }
      close();
    }}>
    <div className="next-sync-fixture">
      {connection}
      {browser}
      {pane}
      {feedback}
    </div>
  </AppModal>;
}
