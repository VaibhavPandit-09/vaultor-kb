import type {JSONContent} from '@tiptap/core';
import SyncedNotePane from './SyncedNotePane';
import { invoke } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import AppModal from '../components/modals/AppModal';
import { linkedCommand } from './linked';
import GitHubRepositorySetup from './GitHubRepositorySetup';
import SyncedFiles from './SyncedFiles';
import { native } from './media';

type Sample = 'plan' | 'checklist';
type Catalog = { account: string; repository: string; visibility?: 'PUBLIC' | 'PRIVATE'; defaultBranch: string | null; branches: string[] };
type Repository = 'notesSandbox';
type RepositoryLabel = { name: string; public: boolean };
type RepositoryChoice = { choice: string; label: RepositoryLabel };
type Condition = 'online' | 'offline' | 'competingEdit' | 'loseConfirmation' | 'revoke' | 'expireAccess' | 'loseRefreshReply' | 'toggleIncompleteSnapshot';
type Request =
  | { op: 'status' | 'disconnect' | 'listBranches' | 'listRepositories' }
  | { op: 'connect'; repository: Repository }
  | { op: 'pollAuthorization' | 'approveDevice' | 'cancelAuthorization' | 'expireDeviceCode'; id: string }
  | { op: 'selectRepository'; choice: string }
  | { op: 'createPrivateRepository'; name: string }
  | { op: 'selectBranch'; branch: string }
  | { op: 'prepareEmptyLibrary'; repository: string }
  | { op: 'selectFolder'; path: string | null }
  | { op: 'search'; query: string }
  | { op: 'open'; sample: Sample }
  | { op: 'openNote'; path: string }
  | { op: 'closeNote'; session: string }
  | { op: 'saveDocument'; session: string; content: JSONContent }
  | { op: 'pullBranch'; branch: string }
  | { op: 'resolve'; session: string; review: string; keepLocal: boolean }
  | { op: 'save'; session: string; markdown: string }
  | { op: 'pull' | 'sync'; session: string }
  | { op: 'scenario'; session: string; condition: Condition };

type NoteView = {
  session: string;
  sample?: Sample;
  path?: string;
  editable?: boolean;
  content?: JSONContent | null;
  readOnlyReason?: string;
  conflictReview?: string | null;
  markdown: string;
  local: 'cached' | 'queued' | 'protectedDraft';
  conflict: 'changed' | 'deleted' | 'created' | null;
  cachedMarkdown: string | null;
  attempt?: 'none' | 'confirmed' | 'retry';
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
  branch: string | null;
  connection: 'disconnected' | 'connected' | 'offline' | 'reconnectRequired' | 'revoked';
  authorization: {
    status: 'disconnected' | 'awaitingApproval' | 'connected' | 'cancelled' | 'expired' | 'reconnectRequired' | 'revoked';
    connectionHandle: string | null;
    authorization: DeviceInstructions | null;
  };
  catalog?: Catalog | null;
  repositoryPicker?: boolean;
  canCreateRepository?: boolean | null;
  installationUrl?: string | null;
  selectedRepository?: RepositoryLabel | null;
  repositories?: RepositoryChoice[] | null;
  paths?: string[];
  folder?: string | null;
  matches?: string[] | null;
  feedback?: string | null;
  simulation?: boolean;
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
  cached: 'Available offline.',
  queued: 'Saved locally. Changes waiting to sync.',
  protectedDraft: 'Newer draft protected on this device. The earlier write must be confirmed first.',
};

const conflicts: Record<NonNullable<NoteView['conflict']>, string> = {
  changed: 'The online file changed. Your local edit is protected.',
  deleted: 'The online file was deleted. Your local edit is protected.',
  created: 'A file now exists online at this location. Your local edit is protected.',
};

const requestFixture = (workspace: string, request: Request, connectionHandle: string | null = null) =>
  invoke<View>('synced_library_fixture', { workspace, request, connectionHandle });

async function requestSetup(workspace: string, request: Request, connectionHandle: string | null = null): Promise<View> {
  const result = await invoke<Pick<View, 'authorization' | 'branch' | 'catalog' | 'repositoryPicker' | 'canCreateRepository' | 'installationUrl' | 'selectedRepository' | 'repositories' | 'paths' | 'folder' | 'matches' | 'feedback' | 'simulation' | 'note'>>('synced_library_setup', {
    workspace, request: request.op === 'connect' ? { op: 'connect' } : request, connectionHandle,
  });
  const status = result.authorization.status;
  const connection = status === 'connected' || status === 'reconnectRequired' || status === 'revoked'
    ? status : 'disconnected';
  return { ...result, connection, repository: null };
}

export default function SyncedLibraryFixture({
  workspace, close, onBlockingChange, production = false, integrated,
}: {
  workspace: string;
  integrated?: {setupOpen: boolean; sidebar: HTMLElement; editor: HTMLElement; openSetup: () => void};
  production?: boolean;
  close: () => void;
  onBlockingChange: (blocking: boolean) => void;
}) {
  const requestSync = production ? requestSetup : requestFixture;
  const [repositories, setRepositories] = useState<RepositoryChoice[] | null>(null);
  const [choice, setChoice] = useState('');
  const [alternateLocation, setAlternateLocation] = useState('');
  const [canCreateRepository, setCanCreateRepository] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<{ id: string; text: string }>();
  const [showConnection, setShowConnection] = useState(false);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [view, setView] = useState<View>();
  const [recentPath, setRecentPath] = useState<string>();
  const returnToFile = useRef(false);
  const sidebarLocation = useRef<HTMLDetailsElement>(null);
  const [documentDraft, setDocumentDraft] = useState<JSONContent>();
  const [editorEpoch, refreshEditor] = useState(0);
  const [markdown, setMarkdown] = useState('');
  const [folderPath, setFolderPath] = useState('');
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [confirmRepositoryCopy, setConfirmRepositoryCopy] = useState(false);
  const [confirmLocalCopy, setConfirmLocalCopy] = useState(false);
  const running = useRef(false);
  const alive = useRef(false);
  const cancelledAttempt = useRef<string | undefined>(undefined);
  const cancelling = useRef(false);
  const loadedRepositories = useRef<string | null>(null);
  const loadedLocations = useRef<string | null>(null);
  const waitingForConsent = useRef(false);
  const destination = alternateLocation || catalog?.defaultBranch || catalog?.branches[0];
  const note = view?.note;
  const device = view?.authorization.authorization;
  const dirty = note != null && (integrated ? documentDraft != null : markdown !== note.markdown);
  const locked = busy || dirty;
  const hasGrant = view?.connection === 'connected' || view?.connection === 'offline';

  useEffect(() => {
    if (busy || note || !returnToFile.current || integrated?.setupOpen) return;
    returnToFile.current = false;
    const row = sidebarLocation.current?.querySelector<HTMLButtonElement>('button[aria-current="true"]');
    row?.focus({preventScroll: true});
    row?.scrollIntoView?.({block: 'nearest'});
  }, [busy, note, integrated?.setupOpen]);

  useEffect(() => {
    alive.current = true;
    setRecentPath(undefined);
    returnToFile.current = false;
    loadedRepositories.current = null;
    loadedLocations.current = null;
    waitingForConsent.current = false;
    running.current = true;
    let current = true;
    onBlockingChange(true);
    void requestSync(workspace, { op: 'status' }).then(result => {
      if (!current) return;
      setView(result);
      setCatalog(result.catalog ?? null);
      setRepositories(null);
      setChoice('');
      setAlternateLocation('');
      setCanCreateRepository(false);
      setShowConnection(false);
      setMarkdown(result.note?.markdown ?? '');
      setFolderPath(result.folder ?? '');
      setQuery('');
      setMatches(null);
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
  }, [workspace, onBlockingChange, requestSync]);

  const perform = async (request: Request) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    if (request.op === 'listRepositories') {
      waitingForConsent.current = false;
      setChoice('');
    }
    if (request.op === 'selectRepository') {
      loadedLocations.current = null;
      setAlternateLocation('');
    }
    onBlockingChange(true);
    let remainsDirty = dirty;
    const wasCancelled = () => request.op === 'pollAuthorization' && request.id === cancelledAttempt.current;
    try {
      const result = await requestSync(workspace, request, view?.authorization.connectionHandle);
      if (!alive.current || wasCancelled()) return;
      setView(result);
      if (integrated && request.op === 'openNote' && result.note?.path) setRecentPath(result.note.path);
      if (integrated && request.op === 'closeNote' && !result.note) returnToFile.current = true;
      if (request.op === 'selectRepository' || request.op === 'selectBranch' || request.op === 'selectFolder') setRecentPath(undefined);
      if (integrated && view?.branch && !hasGrant && result.connection === 'connected' && request.op === 'pollAuthorization') {
        close();
        if (!result.note) returnToFile.current = true;
      }
      setConfirmRepositoryCopy(false);
      setConfirmLocalCopy(false);
      if (result.catalog) setCatalog(result.catalog);
      else if (result.connection !== 'connected' || request.op === 'connect' || request.op === 'selectRepository') setCatalog(null);
      if (request.op === 'listRepositories' || request.op === 'createPrivateRepository') {
        setRepositories(result.repositories ?? []);
        setCanCreateRepository(result.canCreateRepository === true);
      }
      if (result.connection !== 'connected' || request.op === 'selectRepository') {
        setRepositories(null);
        setChoice('');
      }
      setMarkdown(result.note?.markdown ?? '');
      if (integrated) {
        setDocumentDraft(undefined);
        if (['openNote','pullBranch','resolve','sync'].includes(request.op)) refreshEditor(value=>value+1);
      }
      if (request.op === 'selectRepository' || request.op === 'selectBranch' || request.op === 'selectFolder') {
        setFolderPath(result.folder ?? '');
        setQuery('');
        setMatches(null);
      }
      if (request.op === 'pullBranch' || request.op === 'save' || request.op === 'resolve' || request.op === 'sync') {
        setQuery('');
        setMatches(null);
      }
      if (request.op === 'search') setMatches(result.matches ?? null);
      if (request.op === 'selectBranch') {
        setShowConnection(false);
        if (production && !view?.branch && result.branch && result.authorization.connectionHandle) {
          const files = await requestSync(workspace, { op: 'pullBranch', branch: result.branch }, result.authorization.connectionHandle);
          if (alive.current) setView(files);
        }
      }
      remainsDirty = false;
    } catch (failure) {
      if (alive.current && !wasCancelled()) {
        setError(String(failure));
        if (production && request.op !== 'saveDocument') {
          const status = await requestSetup(workspace, { op: 'status' }).catch(() => undefined);
          if (alive.current && status) {
            setView(status);
            if (status.connection !== 'connected') {
              setCatalog(null);
              setRepositories(null);
              setChoice('');
            }
          }
        }
      }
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
      const result = await requestSync(workspace, { op: 'cancelAuthorization', id });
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

  useEffect(() => {
    const handle = view?.authorization.connectionHandle;
    if (view?.connection !== 'connected') {
      loadedRepositories.current = null;
      loadedLocations.current = null;
      waitingForConsent.current = false;
      return;
    }
    if (!production || locked || !handle || view.branch) return;
    if (view.repositoryPicker && !view.selectedRepository && loadedRepositories.current !== handle) {
      loadedRepositories.current = handle;
      void perform({op:'listRepositories'});
    } else if (view.selectedRepository && loadedLocations.current !== view.selectedRepository.name) {
      loadedLocations.current = view.selectedRepository.name;
      void perform({op:'listBranches'});
    }
  });

  useEffect(() => {
    if (!production || locked || view?.connection !== 'connected') return;
    const returned = () => {
      if (!waitingForConsent.current || document.visibilityState === 'hidden' || running.current) return;
      void perform({op:'listRepositories'});
    };
    const focused = () => {
      if (document.visibilityState !== 'hidden') returned();
    };
    window.addEventListener('focus', focused);
    document.addEventListener('visibilitychange', returned);
    return () => {
      window.removeEventListener('focus', focused);
      document.removeEventListener('visibilitychange', returned);
    };
  });

  const openDeviceApproval = async () => {
    if (!device || device.verificationUri !== 'https://github.com/login/device') return;
    let copied = false;
    try {
      await native('clipboardWrite', null, device.userCode);
      copied = true;
    } catch {
      // The visible code remains selectable.
    }
    if (!alive.current) return;
    setCopyFeedback({ id: device.id, text: copied ? 'Code copied. Paste it on GitHub to continue.' : 'Select and copy the code shown above.' });
    try {
      await linkedCommand({op:'web',url:device.verificationUri});
    } catch {
      if (alive.current) setError('Could not open the GitHub device approval page. Open https://github.com/login/device in your browser.');
    }
  };

  const openRepositorySetup = async (url: string) => {
    try {
      if (url === view?.installationUrl || url === 'https://github.com/settings/installations') waitingForConsent.current = true;
      await linkedCommand({ op: 'web', url });
    } catch {
      waitingForConsent.current = false;
      if (alive.current) setError('Could not open GitHub. Try again.');
    }
  };
  const dismiss = () => {
    if (running.current || cancelling.current) return;
    if (dirty) {
      setError('Save locally before closing Synced Library or changing notes.');
      return;
    }
    close();
  };

  const scenario = (condition: Condition) => {
    if (note) void perform({ op: 'scenario', session: note.session, condition });
  };

  const conflictActions = production && note?.conflictReview && <div className="next-sync-fixture-actions">
    {confirmLocalCopy ? <>
      <p>Keep your edit based on the reviewed online version? Sync will still be required.</p>
      <button type="button" className="library-button" disabled={locked || !hasGrant}
        onClick={() => void perform({ op: 'resolve', session: note.session, review: note.conflictReview!, keepLocal: true })}>Confirm keep local</button>
      <button type="button" className="library-button" onClick={() => setConfirmLocalCopy(false)}>Cancel</button>
    </> : <button type="button" className="library-button" disabled={locked || !hasGrant || confirmRepositoryCopy}
      onClick={() => setConfirmLocalCopy(true)}>Keep my edit…</button>}
    {confirmRepositoryCopy ? <>
      <p>Discard the saved local edit and use the reviewed online version?</p>
      <button type="button" className="library-button" disabled={locked || !hasGrant}
        onClick={() => void perform({ op: 'resolve', session: note.session, review: note.conflictReview!, keepLocal: false })}>Discard local edit</button>
      <button type="button" className="library-button" onClick={() => setConfirmRepositoryCopy(false)}>Cancel</button>
    </> : <button type="button" className="library-button" disabled={locked || !hasGrant || confirmLocalCopy}
      onClick={() => setConfirmRepositoryCopy(true)}>Use online version…</button>}
  </div>;

  const browsing = integrated && view?.branch && createPortal(
    <details key={JSON.stringify([view.branch,view.folder,view.selectedRepository?.name])}
      ref={sidebarLocation} className="next-synced-location">
      <summary>{view.selectedRepository?.name ?? 'Synced Library'} <small>· Synced</small></summary>
      <div className="next-sidebar-navigation">
        {!hasGrant && <button className="library-button library-button-primary" disabled={locked}
          onClick={()=>{setShowConnection(false);integrated.openSetup();void perform({op:'connect',repository:'notesSandbox'});}}>Reconnect account</button>}
        <form role="search" aria-label="Search synced files" className="next-sync-fixture-actions" onSubmit={event=>{
          event.preventDefault();
          if (!locked && query.trim()) void perform({op:'search',query});
        }}>
          <input type="search" aria-label="Search files offline" placeholder="Search saved files" value={query} disabled={locked}
            onChange={event=>{setQuery(event.target.value);setMatches(null);}}/>
          <button className="library-button" disabled={locked || !query.trim()}>Search</button>
          {matches && <button type="button" className="library-button" disabled={locked} onClick={()=>{setQuery('');setMatches(null);}}>Clear search</button>}
        </form>
        <SyncedFiles paths={view.paths ?? []} matches={matches} root={view.folder ?? ''} disabled={locked}
          filesFirst openPath={note?.path ?? recentPath} onOpen={path=>void perform({op:'openNote',path})}/>
        <button className="library-button" disabled={locked || !hasGrant}
          onClick={()=>void perform({op:'pullBranch',branch:view.branch!})}>Refresh files</button>
        {hasGrant && <button className="library-button" disabled={locked} onClick={integrated.openSetup}>Connection settings</button>}
        {error && !note && <p role="alert">{error}</p>}
      </div>
    </details>, integrated.sidebar);
  const editor = integrated && note?.path && createPortal(
    <SyncedNotePane key={note.session + ':' + editorEpoch} id={note.session} path={note.path} markdown={note.markdown}
      content={note.editable === false ? null : note.content} readOnlyReason={note.readOnlyReason} busy={busy} dirty={dirty}
      pending={note.local !== 'cached'} connection={hasGrant} error={error} conflict={note.conflict && conflicts[note.conflict] || undefined}
      onlineMarkdown={note.cachedMarkdown} changed={content=>{
        const changed = JSON.stringify(content) !== JSON.stringify(note.content);
        setDocumentDraft(changed ? content : undefined);
        setError('');
        onBlockingChange(changed);
      }} save={()=>{if(documentDraft)void perform({op:'saveDocument',session:note.session,content:documentDraft});}}
      sync={()=>void perform({op:'sync',session:note.session})} close={()=>void perform({op:'closeNote',session:note.session})}
      conflictActions={conflictActions}/>, integrated.editor);

  return <>{browsing}{editor}{(!integrated || integrated.setupOpen) && createPortal(
    <AppModal open title={production ? "Synced Library" : "Synced Library fixture"} widthClassName="max-w-2xl"
      description={production ? "Browse files, work offline, and choose when to sync your changes." : "Sample repository using simulated GitHub responses on this device."}
      onClose={dismiss}>
      <div className="next-sync-fixture">
        {production && (view?.branch || hasGrant) && <button type="button" className="library-button next-sync-connection-settings"
          aria-expanded={showConnection} disabled={locked} onClick={() => setShowConnection(!showConnection)}>
          Connection settings
        </button>}
        {(!production || (!device && !hasGrant) || showConnection) && <div className="next-sync-fixture-actions">
          {(!production || !hasGrant) && <button type="button" className="library-button library-button-primary"
            disabled={locked || !!device || hasGrant}
            onClick={() => void perform({ op: 'connect', repository: 'notesSandbox' })}>
            {production ? (view?.authorization.status === 'expired' ? 'Get a new code' : view?.branch ? 'Reconnect account' : 'Connect GitHub') : view?.repository ? 'Reconnect mock repository' : 'Connect mock repository'}
          </button>}
          {(!production || showConnection) && view && view.connection !== 'disconnected' && !device &&
            <button type="button" className="library-button" disabled={locked}
              onClick={() => void perform({ op: 'disconnect' })}>Disconnect</button>}
        </div>}
        {device && <section aria-label={production ? "GitHub device approval" : "Simulated GitHub device approval"}>
          <h3>Approve this device</h3>
          <p>Copy the code and paste it on GitHub. Vaultor will continue when you approve.</p>
          <code className="next-sync-device-code">{device.userCode}</code>
          <p role="status">{copyFeedback?.id === device.id ? copyFeedback.text : 'Waiting for approval'}</p>
          <div className="next-sync-fixture-actions">
            {production && !view?.simulation && <button type="button" className="library-button library-button-primary"
              onClick={()=>void openDeviceApproval()}>Copy code &amp; open GitHub</button>}
            {(!production || view?.simulation) && <button type="button" className="library-button" disabled={locked}
              onClick={() => void perform({ op: 'approveDevice', id: device.id })}>Approve simulated device</button>}
            <button type="button" className="library-button" disabled={dirty}
              onClick={() => void cancelAuthorization(device.id)}>Cancel authorization</button>
            {!production && <button type="button" className="library-button" disabled={locked}
              onClick={() => void perform({ op: 'expireDeviceCode', id: device.id })}>Expire test code</button>}
          </div>
        </section>}
        {view?.authorization.status === 'expired' && <p role="status">The approval code expired. Get a new code to continue.</p>}
        {view?.authorization.status === 'cancelled' && <p role="status">Authorization cancelled.</p>}
        {view && (production || view.repository) && (!device || view.branch) && <div className="next-sync-fixture-actions">
          {(!production || !view.branch || showConnection) && <>
          {view.selectedRepository && (!production || !catalog || showConnection) && <p>
            Repository: {view.selectedRepository.name} ({view.selectedRepository.public ? 'public' : 'private'})
            {view.selectedRepository.public && '. Synced edits in this repository will be public.'}
          </p>}
          {view.connection === 'connected' && view.repositoryPicker && <>
            {production && view.installationUrl && (!view.selectedRepository || showConnection) && <GitHubRepositorySetup
              installationUrl={view.installationUrl} disabled={locked} hasChoices={Boolean(repositories?.length)}
              loading={repositories === null && !error} settings={showConnection}
              open={url => void openRepositorySetup(url)}
              create={canCreateRepository ? name => void perform({ op: 'createPrivateRepository', name }) : undefined}/>}
            {(!production || showConnection || Boolean(error) || repositories?.length === 0) &&
              <button type="button" className="library-button" disabled={locked}
                onClick={() => void perform({ op: 'listRepositories' })}>{production ? 'Check access again' : repositories ? 'Refresh repositories' : 'Load repositories'}</button>}
            {repositories?.length ? <form className="next-sync-setup-stack" aria-label="Select GitHub repository"
              onSubmit={event => { event.preventDefault(); if (!locked && choice) void perform({ op: 'selectRepository', choice }); }}>
              <fieldset className="next-sync-repo-picker" disabled={locked}>
                <legend>Choose a repository</legend>
                {repositories.map(item => <label key={item.choice} className="next-sync-repo-option">
                  <input type="radio" name="sync-repository" value={item.choice} checked={choice === item.choice}
                    onChange={() => setChoice(item.choice)}/>
                  <span>{item.label.name}</span><small>{item.label.public ? 'Public' : 'Private'}</small>
                </label>)}
              </fieldset>
              <button type="submit" className="library-button library-button-primary" disabled={locked || !choice}>Use repository</button>
            </form> : !production && repositories && <p role="status">No repositories with write access yet.</p>}
          </>}
          {view.connection === 'connected' && (!view.repositoryPicker || view.selectedRepository) && <>
            {(!production || showConnection || Boolean(error) || catalog?.branches.length === 0) &&
              <button type="button" className="library-button" disabled={locked}
                onClick={() => void perform({ op: 'listBranches' })}>{catalog ? 'Check locations again' : 'Load locations'}</button>}
            {catalog && <>
              {(!production || showConnection) && <p>{catalog.account} · {catalog.repository}</p>}
              {catalog.visibility === 'PUBLIC' && !view.selectedRepository && <p>Synced edits in this repository will be public.</p>}
              {catalog.branches.length && production && !view.branch ? <section className="next-sync-setup-stack" aria-label="Library destination">
                <h3>Library destination</h3>
                <p>{catalog.repository} · {destination} · All folders</p>
                {view.selectedRepository?.public && <p>Anyone can read changes you sync to this public repository.</p>}
                {catalog.branches.length > 1 && <details>
                  <summary>Change sync location</summary>
                  <label htmlFor="next-sync-advanced-location">Location</label>
                  <select id="next-sync-advanced-location" value={destination} disabled={locked}
                    onChange={event => setAlternateLocation(event.target.value)}>
                    {catalog.branches.map(branch => <option key={branch} value={branch}>
                      {branch}{branch === catalog.defaultBranch ? ' (default)' : ''}
                    </option>)}
                  </select>
                </details>}
                <button type="button" className="library-button library-button-primary" disabled={locked || !destination}
                  onClick={() => destination && void perform({ op: 'selectBranch', branch: destination })}>Open library</button>
              </section> : catalog.branches.length ? <>
                <label htmlFor="next-sync-branch">Location</label>
                <select id="next-sync-branch" value={view.branch ?? ''} disabled={locked}
                  onChange={event => void perform({ op: 'selectBranch', branch: event.target.value })}>
                  <option value="" disabled>Choose a location</option>
                  {catalog.branches.map(branch => <option key={branch} value={branch}>
                    {branch}{branch === catalog.defaultBranch ? ' (default)' : ''}
                  </option>)}
                </select>
              </> : production && view.selectedRepository && !view.selectedRepository.public && catalog.visibility === 'PRIVATE'
                ? <>
                  <p>This private repository is empty. Vaultor will add a starter note so you can begin syncing.</p>
                  <button type="button" className="library-button library-button-primary" disabled={locked}
                    onClick={() => void perform({ op: 'prepareEmptyLibrary', repository: catalog.repository })}>Prepare library</button>
                </>
                : <p role="status">There is no sync location yet. Choose an initialized repository or an empty private repository.</p>}
            </>}
          </>}
          </>}
          {production && view.branch && <>
            {showConnection && hasGrant && <form aria-label="Choose a folder to sync" className="next-sync-fixture-actions"
              onSubmit={event => { event.preventDefault(); if (!locked && folderPath) void perform({op:'selectFolder',path:folderPath}); }}>
              <label htmlFor="next-sync-folder">Folder to sync</label>
              <input id="next-sync-folder" placeholder="Notes/Journal" value={folderPath} disabled={locked}
                onChange={event=>setFolderPath(event.target.value)}/>
              <button type="submit" className="library-button" disabled={locked || !folderPath || folderPath === view.folder}>Use folder</button>
              {view.folder && <button type="button" className="library-button" disabled={locked}
                onClick={()=>void perform({op:'selectFolder',path:null})}>Use all folders</button>}
            </form>}
            {!integrated && <><button type="button" className="library-button" disabled={locked || !hasGrant}
              onClick={() => void perform({ op: 'pullBranch', branch: view.branch! })}>Refresh files</button>
            <form role="search" aria-label="Search synced files" className="next-sync-fixture-actions"
              onSubmit={event=>{event.preventDefault();if (!locked && query.trim()) void perform({op:'search',query});}}>
              <label htmlFor="next-sync-search">Search files offline</label>
              <input id="next-sync-search" type="search" value={query} disabled={locked}
                onChange={event=>{setQuery(event.target.value);setMatches(null);}}/>
              <button type="submit" className="library-button" disabled={locked || !query.trim()}>Search</button>
              {matches && <button type="button" className="library-button" disabled={locked}
                onClick={()=>{setQuery('');setMatches(null);}}>Clear search</button>}
            </form>
            <SyncedFiles key={JSON.stringify([view.selectedRepository?.name, view.branch, view.folder])}
              paths={view.paths ?? []} matches={matches} root={view.folder ?? ''}
              openPath={note?.path} disabled={locked}
              onOpen={path => void perform({ op: 'openNote', path })}/></>}
          </>}
          {view.branch && !production && <>
            <label htmlFor="next-sync-sample">Sample note</label>
            <select id="next-sync-sample" value={note?.sample ?? ''} disabled={locked}
              onChange={event => void perform({ op: 'open', sample: event.target.value as Sample })}>
              <option value="" disabled>Choose a sample</option>
              <option value="plan">Project plan</option>
              <option value="checklist">Checklist</option>
            </select>
          </>}
        </div>}
        {production && view?.branch && view.selectedRepository?.public && !showConnection &&
          <p>This connection is public. Anyone can read changes you sync.</p>}
        {view && <div role="status" className="next-sync-fixture-status">
          {!production ? <p>{connectionStatus[view.connection]}</p> : !device && view.branch &&
            <p>{view.connection === 'connected' ? 'Connected. Refresh files to get the latest online changes.'
              : 'Disconnected. Your local files and saved changes are still available.'}</p>}
          {production && view.branch && <p>Folder: {view.folder ?? 'All folders'}</p>}
          {matches && <p>{matches.length === 1 ? '1 matching file' : `${matches.length} matching files`}</p>}
          {view.feedback && <p>{view.feedback}</p>}
          {note && <>
            <p>{dirty ? 'Unsaved changes in this editor.' : localStatus[note.local]}</p>
            {note.conflict && <p>{conflicts[note.conflict]}</p>}
            {note.attempt === 'confirmed' && <p>One fixture write confirmed.</p>}
            {note.attempt === 'retry' && <p>Write unconfirmed. Pull or retry when available.</p>}
          </>}
        </div>}
        {error && <p role="alert">{error}</p>}
        {!integrated && note && <>
          {note.editable === false && <p>This file is read-only because the editor cannot safely preserve its line endings.</p>}
          <label htmlFor="next-sync-markdown">Markdown</label>
          <textarea id="next-sync-markdown" rows={7} spellCheck={false} value={markdown} disabled={busy} readOnly={note.editable === false}
            onKeyDown={event => {
              if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                if (!busy && dirty && note.editable !== false) void perform({ op: 'save', session: note.session, markdown });
              }
            }}
            onChange={event => {
              setMarkdown(event.target.value);
              setError('');
              onBlockingChange(event.target.value !== note.markdown);
            }}/>
          <div className="next-sync-fixture-actions">
            <button type="button" className="library-button" disabled={busy || !dirty || note.editable === false}
              onClick={() => void perform({ op: 'save', session: note.session, markdown })}>Save locally</button>
            {!production && <button type="button" className="library-button" disabled={locked || !hasGrant}
              onClick={() => void perform({ op: 'pull', session: note.session })}>Pull fixture</button>}
            <button type="button" className="library-button" disabled={locked || !hasGrant || (production && (note.local === 'cached' || !!note.conflict))}
              onClick={() => void perform({ op: 'sync', session: note.session })}>{production ? 'Sync now' : 'Sync fixture'}</button>
          </div>
          {note.conflict && note.cachedMarkdown !== null && <details>
            <summary>Review conflicting changes</summary>
            <pre>{note.cachedMarkdown}</pre>
          </details>}
          {conflictActions}
          {!production && hasGrant && <details>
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
              <button type="button" className="library-button" disabled={locked}
                onClick={() => scenario('toggleIncompleteSnapshot')}>Toggle incomplete snapshot</button>
            </div>
          </details>}
        </>}
      </div>
    </AppModal>,
    document.body,
  )}</>;
}
