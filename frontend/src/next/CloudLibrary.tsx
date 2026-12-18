import { useEffect, useRef, useState } from 'react';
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
  matches: string[] | null;
  file: File | null;
  online: boolean;
  pendingReturn: string | null;
  connectionNotice: string | null;
};
export type CloudRequest =
  | { op: 'status' | 'openLibrary' | 'refresh' | 'closeFile' | 'beginFixtureSignIn' | 'workOffline' }
  | { op: 'fixtureReturn'; state: string; outcome: FixtureOutcome }
  | { op: 'search'; query: string }
  | { op: 'open'; path: string }
  | { op: 'save'; editor: string; markdown: string }
  | { op: 'saveDocument'; editor: string; content: JSONContent };

export default function CloudLibrary({ request, close, onBlockingChange, nativeReader = false, openOnMount = false }: {
  request: (request: CloudRequest) => Promise<View>;
  nativeReader?: boolean;
  openOnMount?: boolean;
  close: () => void;
  onBlockingChange: (blocked: boolean) => void;
}) {
  const [view, setView] = useState<View>();
  const [query, setQuery] = useState('');
  const [text, setText] = useState('');
  const [document, setDocument] = useState<JSONContent>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const initialRequest = useRef(request);
  const dirty = Boolean(view?.file && (nativeReader ? document : text !== view.file.markdown));

  async function execute(action: CloudRequest) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await request(action);
      setView(next);
      setText(next.file?.markdown ?? '');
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

  const returnFromFixture = (outcome: FixtureOutcome) => {
    if (view?.pendingReturn) void execute({op: 'fixtureReturn', state: view.pendingReturn, outcome});
  };

  return <AppModal open title="Synced Library" description="Browse saved files and edit them offline." widthClassName="max-w-2xl"
    onClose={() => {
      if (running.current) return;
      if (dirty) { setError('Save locally before closing this file.'); return; }
      close();
    }}>
    <div className="next-sync-fixture">
      {!view && (error
        ? <button type="button" className="library-button" disabled={busy}
            onClick={() => void execute({op: openOnMount ? 'openLibrary' : 'status'})}>{openOnMount ? 'Retry opening library' : 'Retry connection status'}</button>
        : <p role="status">{openOnMount ? 'Opening library…' : 'Checking connection…'}</p>)}
      {view && nativeReader && !view.file && <section className="next-sync-setup-stack" aria-label="Library location">
        <h3>{view.location}</h3>
        <p>Sync is unavailable. Local edits are kept on this device.</p>
        {view.connectionNotice && <p role="status">{view.connectionNotice}</p>}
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
          <p>{view.location}</p>
          {!view.opened && <button type="button" className="library-button library-button-primary" disabled={busy}
            onClick={() => void execute({op: 'openLibrary'})}>Open library</button>}
          {view.opened && <button type="button" className="library-button" disabled={busy}
            onClick={() => void execute({op: 'workOffline'})}>Work offline</button>}
        </> : <>
          {view.hasSavedFiles && <p role="status">Offline. Saved files are available.</p>}
          <button type="button" className="library-button library-button-primary" disabled={busy}
            onClick={() => void execute({op: 'beginFixtureSignIn'})}>{view.hasSavedFiles ? 'Reconnect test account' : 'Connect test account'}</button>
          {!view.opened && view.hasSavedFiles && <button type="button" className="library-button" disabled={busy}
            onClick={() => void execute({op: 'openLibrary'})}>Open saved library</button>}
        </>}
        {view.connectionNotice && <p role="status">{view.connectionNotice}</p>}
      </section>}
      {view?.opened && !view.file && <>
        <form role="search" aria-label="Search synced files" className="next-sync-fixture-actions"
          onSubmit={event => {event.preventDefault(); void execute({op:'search',query});}}>
          <input aria-label="Search files offline" type="search" value={query} disabled={busy} onChange={event => setQuery(event.target.value)}/>
          <button type="submit" className="library-button" disabled={busy}>Search</button>
          <button type="button" className="library-button" disabled={busy}
            onClick={() => {setQuery(''); void execute({op:'search',query:''});}}>Clear search</button>
          <button type="button" className="library-button" disabled={busy || (!nativeReader && (!view.online || !!view.pendingReturn))}
            onClick={() => {setQuery(''); void execute({op:'refresh'});}}>Refresh files</button>
        </form>
        <SyncedFiles paths={view.paths} matches={view.matches} root="" disabled={busy}
          onOpen={path => void execute({op:'open',path})}/>
      </>}
      {nativeReader && view?.file && <SyncedNotePane key={view.file.editor}
        id={view.file.editor} path={view.file.path} markdown={view.file.markdown}
        content={view.file.content} readOnlyReason={view.file.readOnlyReason}
        busy={busy} dirty={dirty} pending={view.file.pending} connection={false}
        error="" conflict={view.file.conflict} onlineMarkdown={view.file.onlineMarkdown}
        changed={content => setDocument(JSON.stringify(content) === JSON.stringify(view.file?.content) ? undefined : content)}
        save={() => { if (document && view.file) void execute({op:'saveDocument',editor:view.file.editor,content:document}); }}
        close={() => void execute({op:'closeFile'})}/>}
      {!nativeReader && view?.file && <section className="next-sync-setup-stack">
        <button type="button" className="library-button" disabled={busy || dirty}
          onClick={() => void execute({op:'closeFile'})}>Back to files</button>
        <h3>{view.file.path}</h3>
        <p role="status">{dirty ? 'Unsaved changes' : view.file.protected ? 'Protected draft' :
          view.file.pending ? (nativeReader ? 'Saved locally. Sync is unavailable.' : 'Saved locally. Changes waiting to sync.') : 'Available offline.'}</p>
        <textarea aria-label="Markdown" rows={8} value={text} readOnly={!view.file.editable}
          onChange={event => setText(event.target.value)} disabled={busy}/>
        <button type="button" className="library-button library-button-primary" disabled={busy || !dirty}
          onClick={() => view.file && void execute({op:'save',editor:view.file.editor,markdown:text})}>Save locally</button>
        {view.file.conflict && <section aria-label="Review conflicting changes">
          <h4>Review conflicting changes</h4><p>{view.file.conflict}</p>
          {view.file.onlineMarkdown && <pre aria-label="Online version">{view.file.onlineMarkdown}</pre>}
        </section>}
      </section>}
      {busy && <p role="status">Working…</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  </AppModal>;
}
