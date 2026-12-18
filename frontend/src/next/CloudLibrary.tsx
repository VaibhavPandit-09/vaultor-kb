import { useEffect, useRef, useState } from 'react';
import AppModal from '../components/modals/AppModal';
import SyncedFiles from './SyncedFiles';

type File = { editor: string; path: string; markdown: string; editable: boolean; pending: boolean; protected: boolean; conflict?: string; onlineMarkdown?: string };
type View = { location: string; opened: boolean; paths: string[]; matches: string[] | null; file: File | null };
export type CloudRequest =
  | { op: 'status' | 'openLibrary' | 'refresh' | 'closeFile' }
  | { op: 'search'; query: string }
  | { op: 'open'; path: string }
  | { op: 'save'; editor: string; markdown: string };

export default function CloudLibrary({ request, close, onBlockingChange }: {
  request: (request: CloudRequest) => Promise<View>;
  close: () => void;
  onBlockingChange: (blocked: boolean) => void;
}) {
  const [view, setView] = useState<View>();
  const [query, setQuery] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const dirty = Boolean(view?.file && text !== view.file.markdown);

  async function execute(action: CloudRequest) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await request(action);
      setView(next);
      setText(next.file?.markdown ?? '');
    } catch (failure) {
      setError(typeof failure === 'string' ? failure : 'Synced Library could not complete this step.');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    onBlockingChange(dirty || busy);
    return () => onBlockingChange(false);
  }, [dirty, busy, onBlockingChange]);

  return <AppModal open title="Synced Library" description="Browse saved files and edit them offline." widthClassName="max-w-2xl"
    onClose={() => {
      if (running.current) return;
      if (dirty) { setError('Save locally before closing this file.'); return; }
      close();
    }}>
    <div className="next-sync-fixture">
      {!view && <button type="button" className="library-button library-button-primary" disabled={busy}
        onClick={() => void execute({op:'status'})}>Find library location</button>}
      {view && !view.opened && <section className="next-sync-setup-stack" aria-label="Library destination">
        <h3>Library destination</h3><p>{view.location}</p>
        <button type="button" className="library-button library-button-primary" disabled={busy}
          onClick={() => void execute({op:'openLibrary'})}>Open library</button>
      </section>}
      {view?.opened && !view.file && <>
        <form role="search" aria-label="Search synced files" className="next-sync-fixture-actions"
          onSubmit={event => {event.preventDefault(); void execute({op:'search',query});}}>
          <input aria-label="Search files offline" type="search" value={query} disabled={busy} onChange={event => setQuery(event.target.value)}/>
          <button type="submit" className="library-button" disabled={busy}>Search</button>
          <button type="button" className="library-button" disabled={busy}
            onClick={() => {setQuery(''); void execute({op:'search',query:''});}}>Clear search</button>
          <button type="button" className="library-button" disabled={busy}
            onClick={() => {setQuery(''); void execute({op:'refresh'});}}>Refresh files</button>
        </form>
        <SyncedFiles paths={view.paths} matches={view.matches} root="" disabled={busy}
          onOpen={path => void execute({op:'open',path})}/>
      </>}
      {view?.file && <section className="next-sync-setup-stack">
        <button type="button" className="library-button" disabled={busy || dirty}
          onClick={() => void execute({op:'closeFile'})}>Back to files</button>
        <h3>{view.file.path}</h3>
        <p role="status">{dirty ? 'Unsaved changes' : view.file.protected ? 'Protected draft' :
          view.file.pending ? 'Saved locally. Changes waiting to sync.' : 'Available offline.'}</p>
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
