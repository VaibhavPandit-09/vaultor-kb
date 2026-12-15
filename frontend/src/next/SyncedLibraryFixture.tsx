import { invoke } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import AppModal from '../components/modals/AppModal';

type Sample = 'plan' | 'checklist';
type Condition = 'online' | 'offline' | 'competingEdit' | 'loseConfirmation';
type Request =
  | { op: 'open'; sample: Sample }
  | { op: 'save'; session: string; markdown: string }
  | { op: 'pull' | 'sync'; session: string }
  | { op: 'scenario'; session: string; condition: Condition };

type View = {
  session: string;
  markdown: string;
  offline: boolean;
  local: 'cached' | 'queued' | 'protectedDraft';
  conflict: 'changed' | 'deleted' | 'created' | null;
  cachedMarkdown: string | null;
  attempt: 'none' | 'confirmed' | 'retry';
};

const localStatus: Record<View['local'], string> = {
  cached: 'Showing the cached snapshot.',
  queued: 'Saved locally. Waiting to sync.',
  protectedDraft: 'Newer draft protected on this device. The earlier write must be confirmed first.',
};

const conflicts: Record<NonNullable<View['conflict']>, string> = {
  changed: 'The fixture copy changed. Your local edit is protected.',
  deleted: 'The fixture copy was deleted. Your local edit is protected.',
  created: 'A fixture copy now exists at this path. Your local edit is protected.',
};

export default function SyncedLibraryFixture({
  workspace, close, onBlockingChange,
}: {
  workspace: string;
  close: () => void;
  onBlockingChange: (blocking: boolean) => void;
}) {
  const [sample, setSample] = useState<Sample>('plan');
  const [view, setView] = useState<View>();
  const [markdown, setMarkdown] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const alive = useRef(false);
  const dirty = view !== undefined && markdown !== view.markdown;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      onBlockingChange(false);
    };
  }, [onBlockingChange]);

  const perform = async (request: Request) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    onBlockingChange(true);
    let remainsDirty = dirty;
    try {
      const result = await invoke<View>('synced_library_fixture', { workspace, request });
      if (!alive.current) return;
      setView(result);
      setMarkdown(result.markdown);
      if (request.op === 'open') setSample(request.sample);
      remainsDirty = false;
    } catch (failure) {
      if (alive.current) setError(String(failure));
    } finally {
      running.current = false;
      if (alive.current) {
        setBusy(false);
        onBlockingChange(remainsDirty);
      }
    }
  };

  const dismiss = () => {
    if (running.current) return;
    if (dirty) {
      setError('Save locally before closing the fixture or changing notes.');
      return;
    }
    close();
  };

  return createPortal(
    <AppModal open title="Synced Library fixture" widthClassName="max-w-2xl"
      description="Disposable samples and simulated sync on this device."
      onClose={dismiss}>
      <div className="next-sync-fixture">
        <div className="next-sync-fixture-actions">
          <label htmlFor="next-sync-sample">Sample note</label>
          <select id="next-sync-sample" value={view ? sample : ''} disabled={busy || dirty}
            onChange={event => void perform({ op: 'open', sample: event.target.value as Sample })}>
            <option value="" disabled>Choose a sample</option>
            <option value="plan">Project plan</option>
            <option value="checklist">Checklist</option>
          </select>
        </div>
        {view && <div role="status" aria-live="polite" className="next-sync-fixture-status">
          <p>{view.offline ? 'Offline simulation. Showing last-known fixture state.' : 'Local fixture available.'}</p>
          <p>{dirty ? 'Unsaved changes in this editor.' : localStatus[view.local]}</p>
          {view.conflict && <p>{conflicts[view.conflict]}</p>}
          {view.attempt === 'confirmed' && <p>One fixture write confirmed.</p>}
          {view.attempt === 'retry' && <p>Write unconfirmed. Pull or retry when available.</p>}
        </div>}
        {error && <p role="alert">{error}</p>}
        {view && <>
          <label htmlFor="next-sync-markdown">Markdown</label>
          <textarea id="next-sync-markdown" rows={7} spellCheck={false} value={markdown} disabled={busy}
            onChange={event => {
              setMarkdown(event.target.value);
              setError('');
              onBlockingChange(event.target.value !== view.markdown);
            }}/>
          <div className="next-sync-fixture-actions">
            <button type="button" className="library-button" disabled={busy || !dirty}
              onClick={() => void perform({ op: 'save', session: view.session, markdown })}>Save locally</button>
            <button type="button" className="library-button" disabled={busy || dirty}
              onClick={() => void perform({ op: 'pull', session: view.session })}>Pull fixture</button>
            <button type="button" className="library-button" disabled={busy || dirty}
              onClick={() => void perform({ op: 'sync', session: view.session })}>Sync fixture</button>
          </div>
          {view.conflict && view.cachedMarkdown !== null && <details>
            <summary>View cached fixture copy</summary>
            <pre>{view.cachedMarkdown}</pre>
          </details>}
          <details>
            <summary>Simulation controls</summary>
            <div className="next-sync-fixture-actions">
              <button type="button" className="library-button" disabled={busy || dirty}
                onClick={() => void perform({ op: 'scenario', session: view.session, condition: view.offline ? 'online' : 'offline' })}>
                {view.offline ? 'Go online' : 'Simulate offline'}
              </button>
              <button type="button" className="library-button" disabled={busy || dirty}
                onClick={() => void perform({ op: 'scenario', session: view.session, condition: 'loseConfirmation' })}>Lose next confirmation</button>
              <button type="button" className="library-button" disabled={busy || dirty}
                onClick={() => void perform({ op: 'scenario', session: view.session, condition: 'competingEdit' })}>Add competing edit</button>
            </div>
          </details>
        </>}
      </div>
    </AppModal>,
    document.body,
  );
}
