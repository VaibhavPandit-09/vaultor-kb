import { invoke } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import AppModal from '../components/modals/AppModal';

type Sample = 'plan' | 'checklist';
type Branch = 'main' | 'review';
type Repository = 'notesSandbox';
type Condition = 'online' | 'offline' | 'competingEdit' | 'loseConfirmation' | 'revoke' | 'expireAccess' | 'loseRefreshReply';
type Request =
  | { op: 'status' | 'disconnect' }
  | { op: 'connect'; repository: Repository }
  | { op: 'pollAuthorization' | 'approveDevice' | 'cancelAuthorization' | 'expireDeviceCode'; id: string }
  | { op: 'selectBranch'; branch: Branch }
  | { op: 'open'; sample: Sample }
  | { op: 'save'; session: string; markdown: string }
  | { op: 'pull' | 'sync'; session: string }
  | { op: 'scenario'; session: string; condition: Condition };

type NoteView = {
  session: string;
  sample: Sample;
  markdown: string;
  local: 'cached' | 'queued' | 'protectedDraft';
  conflict: 'changed' | 'deleted' | 'created' | null;
  cachedMarkdown: string | null;
  attempt: 'none' | 'confirmed' | 'retry';
};

type DeviceInstructions = {
  id: string;
  verificationUri: string;
  userCode: string;
  pollAfterMs: number;
  expiresInMs: number;
};

type View = {
  repository: Repository | null;
  branch: Branch | null;
  connection: 'disconnected' | 'connected' | 'offline' | 'reconnectRequired' | 'revoked';
  authorization: {
    status: 'disconnected' | 'awaitingApproval' | 'connected' | 'cancelled' | 'expired' | 'reconnectRequired' | 'revoked';
    connectionHandle: string | null;
    authorization: DeviceInstructions | null;
  };
  note: NoteView | null;
};

const connectionStatus: Record<View['connection'], string> = {
  disconnected: 'Mock repository disconnected. Cached notes remain available.',
  connected: 'Mock repository connected.',
  offline: 'Offline simulation. Cached notes and local saves remain available.',
  reconnectRequired: 'Reconnect to sync. Cached notes and local edits are still available.',
  revoked: 'Mock access revoked. Local edits and cached notes remain available.',
};

const localStatus: Record<NoteView['local'], string> = {
  cached: 'Showing the cached snapshot.',
  queued: 'Saved locally. Waiting to sync.',
  protectedDraft: 'Newer draft protected on this device. The earlier write must be confirmed first.',
};

const conflicts: Record<NonNullable<NoteView['conflict']>, string> = {
  changed: 'The repository copy changed. Your local edit is protected.',
  deleted: 'The repository copy was deleted. Your local edit is protected.',
  created: 'A repository copy now exists at this path. Your local edit is protected.',
};

const requestFixture = (workspace: string, request: Request, connectionHandle: string | null = null) =>
  invoke<View>('synced_library_fixture', { workspace, request, connectionHandle });

export default function SyncedLibraryFixture({
  workspace, close, onBlockingChange,
}: {
  workspace: string;
  close: () => void;
  onBlockingChange: (blocking: boolean) => void;
}) {
  const [repository, setRepository] = useState<Repository | ''>('');
  const [view, setView] = useState<View>();
  const [markdown, setMarkdown] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const running = useRef(false);
  const alive = useRef(false);
  const cancelledAttempt = useRef<string | undefined>(undefined);
  const cancelling = useRef(false);
  const note = view?.note;
  const device = view?.authorization.authorization;
  const dirty = note != null && markdown !== note.markdown;
  const locked = busy || dirty;
  const hasGrant = view?.connection === 'connected' || view?.connection === 'offline';

  useEffect(() => {
    alive.current = true;
    running.current = true;
    let current = true;
    onBlockingChange(true);
    void requestFixture(workspace, { op: 'status' }).then(result => {
      if (!current) return;
      setView(result);
      setRepository(result.repository ?? '');
      setMarkdown(result.note?.markdown ?? '');
    }).catch(failure => {
      if (current) setError(String(failure));
    }).finally(() => {
      if (!current) return;
      running.current = false;
      setBusy(false);
      onBlockingChange(false);
    });
    return () => {
      current = false;
      alive.current = false;
      onBlockingChange(false);
    };
  }, [workspace, onBlockingChange]);

  const perform = async (request: Request) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    onBlockingChange(true);
    let remainsDirty = dirty;
    const wasCancelled = () => request.op === 'pollAuthorization' && request.id === cancelledAttempt.current;
    try {
      const result = await requestFixture(workspace, request, view?.authorization.connectionHandle);
      if (!alive.current || wasCancelled()) return;
      setView(result);
      setMarkdown(result.note?.markdown ?? '');
      remainsDirty = false;
    } catch (failure) {
      if (alive.current && !wasCancelled()) setError(String(failure));
    } finally {
      running.current = false;
      if (alive.current && !wasCancelled()) {
        setBusy(false);
        onBlockingChange(remainsDirty);
      }
    }
  };

  const cancelAuthorization = async (id: string) => {
    if (cancelling.current) return;
    cancelling.current = true;
    cancelledAttempt.current = id;
    setBusy(true);
    setError('');
    onBlockingChange(true);
    try {
      const result = await requestFixture(workspace, { op: 'cancelAuthorization', id });
      if (alive.current) setView(result);
    } catch (failure) {
      if (alive.current) setError(String(failure));
    } finally {
      cancelling.current = false;
      if (alive.current) {
        setBusy(false);
        onBlockingChange(false);
      }
    }
  };

  useEffect(() => {
    if (!device || busy || device.id === cancelledAttempt.current) return;
    const timer = window.setTimeout(() => {
      void perform({ op: 'pollAuthorization', id: device.id });
    }, Math.max(150, device.pollAfterMs));
    return () => window.clearTimeout(timer);
  });

  const dismiss = () => {
    if (running.current || cancelling.current) return;
    if (dirty) {
      setError('Save locally before closing the fixture or changing notes.');
      return;
    }
    close();
  };

  const scenario = (condition: Condition) => {
    if (note) void perform({ op: 'scenario', session: note.session, condition });
  };

  return createPortal(
    <AppModal open title="Synced Library fixture" widthClassName="max-w-2xl"
      description="Sample repository using simulated GitHub responses on this device."
      onClose={dismiss}>
      <div className="next-sync-fixture">
        <div className="next-sync-fixture-actions">
          <label htmlFor="next-sync-repo">Repository</label>
          <select id="next-sync-repo" value={repository} disabled={locked}
            onChange={event => setRepository(event.target.value as Repository | '')}>
            <option value="" disabled>Choose a sample repository</option>
            <option value="notesSandbox">Notes sandbox</option>
          </select>
          <button type="button" className="library-button"
            disabled={locked || !repository || !!device || hasGrant}
            onClick={() => { if (repository) void perform({ op: 'connect', repository }); }}>
            {view?.repository ? 'Reconnect mock repository' : 'Connect mock repository'}
          </button>
          {view?.repository && view.connection !== 'disconnected' &&
            <button type="button" className="library-button" disabled={locked}
              onClick={() => void perform({ op: 'disconnect' })}>Disconnect</button>}
        </div>
        {device && <section aria-label="Simulated GitHub device approval">
          <p>Simulation code <strong>{device.userCode}</strong></p>
          <p>Live authorization would use {device.verificationUri}. Approve the simulated device here.</p>
          <div className="next-sync-fixture-actions">
            <button type="button" className="library-button" disabled={locked}
              onClick={() => void perform({ op: 'approveDevice', id: device.id })}>Approve simulated device</button>
            <button type="button" className="library-button" disabled={dirty}
              onClick={() => void cancelAuthorization(device.id)}>Cancel authorization</button>
            <button type="button" className="library-button" disabled={locked}
              onClick={() => void perform({ op: 'expireDeviceCode', id: device.id })}>Expire test code</button>
          </div>
        </section>}
        {view?.authorization.status === 'expired' && <p role="status">The approval code expired.</p>}
        {view?.authorization.status === 'cancelled' && <p role="status">Authorization cancelled.</p>}
        {view?.repository && (!device || view.branch) && <div className="next-sync-fixture-actions">
          <label htmlFor="next-sync-branch">Branch</label>
          <select id="next-sync-branch" value={view.branch ?? ''} disabled={locked}
            onChange={event => void perform({ op: 'selectBranch', branch: event.target.value as Branch })}>
            <option value="" disabled>Choose a branch</option>
            <option value="main">main</option>
            <option value="review">review</option>
          </select>
          {view.branch && <>
            <label htmlFor="next-sync-sample">Sample note</label>
            <select id="next-sync-sample" value={note?.sample ?? ''} disabled={locked}
              onChange={event => void perform({ op: 'open', sample: event.target.value as Sample })}>
              <option value="" disabled>Choose a sample</option>
              <option value="plan">Project plan</option>
              <option value="checklist">Checklist</option>
            </select>
          </>}
        </div>}
        {view && <div role="status" className="next-sync-fixture-status">
          <p>{connectionStatus[view.connection]}</p>
          {note && <>
            <p>{dirty ? 'Unsaved changes in this editor.' : localStatus[note.local]}</p>
            {note.conflict && <p>{conflicts[note.conflict]}</p>}
            {note.attempt === 'confirmed' && <p>One fixture write confirmed.</p>}
            {note.attempt === 'retry' && <p>Write unconfirmed. Pull or retry when available.</p>}
          </>}
        </div>}
        {error && <p role="alert">{error}</p>}
        {note && <>
          <label htmlFor="next-sync-markdown">Markdown</label>
          <textarea id="next-sync-markdown" rows={7} spellCheck={false} value={markdown} disabled={busy}
            onChange={event => {
              setMarkdown(event.target.value);
              setError('');
              onBlockingChange(event.target.value !== note.markdown);
            }}/>
          <div className="next-sync-fixture-actions">
            <button type="button" className="library-button" disabled={busy || !dirty}
              onClick={() => void perform({ op: 'save', session: note.session, markdown })}>Save locally</button>
            <button type="button" className="library-button" disabled={locked || !hasGrant}
              onClick={() => void perform({ op: 'pull', session: note.session })}>Pull fixture</button>
            <button type="button" className="library-button" disabled={locked || !hasGrant}
              onClick={() => void perform({ op: 'sync', session: note.session })}>Sync fixture</button>
          </div>
          {note.conflict && note.cachedMarkdown !== null && <details>
            <summary>Review cached repository copy</summary>
            <pre>{note.cachedMarkdown}</pre>
          </details>}
          {hasGrant && <details>
            <summary>Simulation controls</summary>
            <div className="next-sync-fixture-actions">
              <button type="button" className="library-button" disabled={locked}
                onClick={() => scenario(view.connection === 'offline' ? 'online' : 'offline')}>
                {view.connection === 'offline' ? 'Go online' : 'Simulate offline'}
              </button>
              <button type="button" className="library-button" disabled={locked}
                onClick={() => scenario('loseConfirmation')}>Lose next confirmation</button>
              <button type="button" className="library-button" disabled={locked}
                onClick={() => scenario('competingEdit')}>Add competing edit</button>
              <button type="button" className="library-button" disabled={locked}
                onClick={() => scenario('revoke')}>Simulate revoked access</button>
              <button type="button" className="library-button" disabled={locked}
                onClick={() => scenario('expireAccess')}>Expire test access token</button>
              <button type="button" className="library-button" disabled={locked}
                onClick={() => scenario('loseRefreshReply')}>Lose next refresh reply</button>
            </div>
          </details>}
        </>}
      </div>
    </AppModal>,
    document.body,
  );
}
