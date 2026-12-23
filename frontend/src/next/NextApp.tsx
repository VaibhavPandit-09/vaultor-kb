import {rememberColor,type ColorKind} from './editorColors';
import HighlightsBrowser,{matchesHighlight,resolveHighlight,type HighlightRow,type HighlightTarget} from './HighlightsBrowser';
import type {ArrangePin,PinArrangement} from './pinArrangement';
import ResourceReferences,{type ReferencesProvider,type OpenReference} from '../components/ResourceReferences';
import {focusReference} from '../lib/referenceNavigation';
import {listen} from '@tauri-apps/api/event';
import {invoke,isTauri} from '@tauri-apps/api/core';
import SyncedLibraryEntry from './SyncedLibraryEntry';
import SyncedLibraryFixture from './SyncedLibraryFixture';
import {canInsertDrop,captureEditorDrop,EditorDropCaret,editorDropTarget,insertDroppedLinks} from '../lib/editorDrop';
import {usePointerDrag} from '../components/usePointerDrag';
import type {DragPoint} from '../lib/pointerDrag';
import {MenuAction} from '../components/MenuAction';
import {getTagPillStyle} from '../lib/tagColors';
import WorkspacePaneDividers from '../components/WorkspacePaneDividers';
import {paneWeights,restorePaneWeights} from '../lib/paneSizing';
import {useWorkspaceStartup} from './useWorkspaceStartup';
import FilePreview from './FilePreview';
import PinnedBrowser from './PinnedBrowser';
import SidebarResizeHandle from './SidebarResizeHandle';
import WorkspacePaneLayout from '../components/WorkspacePaneLayout';
import NoteTitle from '../components/NoteTitle';
import {DragHoverLease} from '../lib/dragHover';
import {resourceKind} from '../lib/resourceKinds';
import SaveIndicator from '../components/SaveIndicator';
import JourneyBar from '../components/JourneyBar';
import {decodeJourneys,boundSession} from './journeyReceipt';
import {PaneNavigation} from '../lib/paneNavigation';
import JourneyViewport from '../components/JourneyViewport';
import OpenNotes from '../components/OpenNotes';
import QuickAccess from './QuickAccess';
import {normalizeSidebarSections} from '../lib/sidebarPreferences';
import SidebarShortcut from '../components/SidebarShortcutSurface';
import CollectionBreadcrumb from '../components/CollectionBreadcrumb';
import {useResourcePresentation} from './presentation';
import AppModal from '../components/modals/AppModal';
import {sideBySideCapacity} from '../lib/paneCapacity';
import {createPortal} from 'react-dom';
import LibraryOrientation from '../components/LibraryOrientation';
import NoteOrientation from '../components/NoteOrientation';
import {BrowseHeading,BrowsePagination} from '../components/BrowsePresentation';
import WorkspaceBrowser from './WorkspaceBrowser';
import DesktopSettingsDialog from './DesktopSettingsDialog';
import CommandPalette,{type DesktopCommand} from './CommandPalette';
import {behaviorKeys,accents,binding,commandDefinitions,defaults,decodeSession,shortcut,type Preferences,type Screen,type WorkspaceSession,type BrowserMemory} from './desktopState';
import RenameResource from './RenameResource';
import {flushAttachments,copyResources,pasteResources,media,native} from './media';
import {FileView} from './MediaView';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type SetStateAction, type MouseEvent, type KeyboardEvent } from 'react';
import NextHelp from './NextHelp';
import { open } from '@tauri-apps/plugin-dialog';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { DownloadCloud, FolderOpen, Plus, Library, Moon, X, BookOpen, MoreHorizontal, PanelRight, CheckSquare, FolderPlus, FolderInput, FolderMinus, Pencil, RefreshCw, Tags, Pin, Trash2, Settings, Command, Clock, Highlighter, List, FlaskConical } from 'lucide-react';
import { SharedNoteDocuments } from '../lib/sharedNoteDocuments';
import { createThemeTransitionController, themeOriginAt } from '../lib/themeTransition';
import { command, type Note, type Snapshot, type Page, type Cursor, type Draft, type DraftSummary, type Collection, type MembershipReceipt } from './client';
import { focusWithoutScroll, useEscapeLayer } from '../lib/escape/escape';
import { contextSelection, listShortcutTarget, usePageSelection, type PickModifiers } from './selection';
import ContextMenu, { type ContextRequest, type ContextAction } from './ContextMenu';
import OrganizeDialog, { type OrganizationRequest } from './OrganizeDialog';
import { EditingSession } from './editing';
import NextEditor from './NextEditor';
import WorkspaceInspector from './WorkspaceInspector';
import {liveWritingEnabled} from './writing';
import NextActivity from './NextActivity';
import TransferControls,{WorkspaceActions} from './TransferControls';
import {showTransfer,transfer,useTasks} from './transfers';
import {org} from './client';
import {TagBrowser,TagPicker,LifecycleReview,type Tag} from './Organization';
import CollectionTree from './CollectionTree';
import { collectionPaths } from './collections';
import { ResourceRow } from './LibraryList';
import RecoveryReview from './RecoveryReview';
import SearchBar from './SearchBar';
import {clearSearchControls,defaultCriteria,isFiltered,searchControlsChanged,type Criteria} from './searchState';
import {useStableEvent} from './useStableEvent';
import type {ListCursor,SearchCursor} from './client';
import LinkedSources from './LinkedSources';
import LinkedPane from './LinkedPane';
import LinkedReview from './LinkedReview';
import {revealMarkdownHeading} from '../lib/linked/linkNavigation';
import {LinkedEditingSession,linkedCommand} from './linked';
import type {LinkedSource,LinkedDocument,LinkedDraftSummary,LinkedInspection,LinkedRequest} from './linkedTypes';
import SidebarFrame from '../components/SidebarFrame';
import LibraryPopover from '../components/LibraryPopover';
import DesktopToolbar from './DesktopToolbar';
import CompanionNavigator,{type CompanionView} from './CompanionNavigator';
import {initialHistory,visit,step} from './desktopNavigation';
import type {CSSProperties} from 'react';
import {Search,FileText} from 'lucide-react';
import ReviewInbox,{ReviewButton,type ReviewTarget} from '../components/ReviewInbox';
import {reviewsChanged} from '../lib/reviews';
import {nextReviewSource} from './reviews';
import ExplorerDrag from './ExplorerDrag';
import ArchivedSources from './ArchivedSources';

type InternalDrag={ids:string[];source:string|null;collectionId?:string;canTrash?:boolean;title:string;workspace:string};
const getReferences:ReferencesProvider=async(id,direction,page,signal)=>{
  signal?.throwIfAborted();
  const result=await media<Awaited<ReturnType<ReferencesProvider>>>({op:'references',id,direction,page});
  signal?.throwIfAborted();
  return result;
};

const formattingKey='vaultor-next.docked-formatting';

export default function NextApp() {
  const [dockedFormatting,setDockedFormatting]=useState(()=>{
    try{return localStorage.getItem(formattingKey)==='true';}
    catch{return false;}
  });
  const toggleDockedFormatting=(value:boolean)=>{
    try{localStorage.setItem(formattingKey,String(value));}
    catch{/* The current window still honors the setting. */}
    setDockedFormatting(value);
  };
  const [screen,setScreen]=useState<Screen>('resources'),[preferences,setPreferences]=useState<Preferences>(defaults),[preferencesReady,setPreferencesReady]=useState(false),[preferencesError,setPreferencesError]=useState(''),[settingsOpen,setSettingsOpen]=useState(false),[filePreview,setFilePreview]=useState<{id:string;title:string;source?:string}>(),[palette,setPalette]=useState(false),[sessionReady,setSessionReady]=useState(false);
  const behaviorWorkspace=useRef('');
  const [paneSizes,setPaneSizes]=useState<Record<string,number>>({});
  const browserMemories=useRef<Partial<Record<Screen,BrowserMemory>>>({});
  const rememberBrowser=useStableEvent((kind:'collections'|'tags'|'sources',value:BrowserMemory)=>{
    browserMemories.current[kind]=value;
    if(kind==='sources'){
      clearTimeout(positionWrite.current);
      positionWrite.current=setTimeout(()=>void persistSession().catch(error=>setError(String(error))),500);
    }
  });
  const [savingPreferences,setSavingPreferences]=useState(false);const preferenceGeneration=useRef(0);
  const preferencesRef=useRef(preferences),preferencesQueue=useRef<Promise<unknown>>(Promise.resolve()),sessionValue=useRef<WorkspaceSession|undefined>(undefined);
  preferencesRef.current=preferences;
  const [criteria,setCriteria]=useState<Criteria>(defaultCriteria),[queryBusy,setQueryBusy]=useState(false),[queryError,setQueryError]=useState(''),[searchFocused,setSearchFocused]=useState(false),[showLoading,setShowLoading]=useState(false);
  const criteriaRef=useRef(criteria),loadEpoch=useRef(0),searchInput=useRef<HTMLInputElement>(null),firstSearch=useRef(true);
  const browseContext=useRef<{collection:string|null;trail:(Cursor|null)[]}|null>(null),restoring=useRef<(Cursor|null)[]|null>(null);
  useLayoutEffect(()=>{criteriaRef.current=criteria;},[criteria]);
  const requestPage=useCallback((collection:string|null,cursor:Cursor|null=null,filter=criteriaRef.current):Promise<Page>=>isFiltered(filter)?command({kind:'search',options:{kind:filter.kind??null,query:filter.query,content:filter.content,order:filter.order,view:filter.view??'library',tag:filter.tag??null,tags:filter.tags,anyTag:filter.anyTag,collection},cursor:cursor as SearchCursor|null}):command({kind:'list',collection,cursor:cursor as ListCursor|null}),[]);
  const [snapshot,setSnapshot]=useState<Snapshot>();
  const [fixtureAvailable,setFixtureAvailable]=useState(false),[fixtureWorkspace,setFixtureWorkspace]=useState<string>();
  const [syncSetupAvailable,setSyncSetupAvailable]=useState(false);
  const [syncedSidebar,setSyncedSidebar]=useState<HTMLDivElement|null>(null);
  const [syncedEditor,setSyncedEditor]=useState<HTMLDivElement|null>(null);
  const [cloudFixture,setCloudFixture]=useState(false),[nativeCloud,setNativeCloud]=useState(false);
  const [cloudWorkspace,setCloudWorkspace]=useState<string>();
  const cloudPreview=cloudFixture||nativeCloud;
  const activeCloudWorkspace=cloudPreview&&cloudWorkspace===snapshot?.path ? cloudWorkspace : undefined;
  useEffect(()=>{
    if(!isTauri())return;
    let active=true;
    const available=(command:string)=>invoke<boolean>(command).then(value=>value===true).catch(()=>false);
    void available('cloud_provider_fixture_available').then(value=>{if(active)setCloudFixture(value);});
    void Promise.all([available('onedrive_native_available'),available('google_drive_native_available')])
      .then(results=>{if(active)setNativeCloud(results.some(Boolean));});
    return ()=>{active=false;};
  },[]);
  const fixtureBlocking=useRef(false);
  const setFixtureBlocking=useCallback((value:boolean)=>{fixtureBlocking.current=value;},[]);
  useEffect(()=>{
    if(!isTauri())return;
    let current=true;
    void invoke<boolean>('synced_library_setup_available').then(available=>{
      if(current)setSyncSetupAvailable(available);
    }).catch(()=>{});
    void invoke<boolean>('synced_library_fixture_available').then(available=>{
      if(current)setFixtureAvailable(available);
    }).catch(()=>{});
    return ()=>{current=false;};
  },[]);
  const [inbox,setInbox]=useState<ReviewTarget|null>();
  const [archivedSourceWorkspace,setArchivedSourceWorkspace]=useState<string>();
  const [dragExport,setDragExport]=useState<{ids:string[];workspace:string}>();
  const [tagging,setTagging]=useState<string[]>(),[orgVersion,setOrgVersion]=useState(0),[recents,setRecents]=useState<{id:string;title:string;source?:string;path?:string;kind?:string}[]>([]),[lifecycle,setLifecycle]=useState<{title:string;description:string;apply:()=>Promise<void>}>();
  const [page,setPage]=useState<Page>({items:[],next:null,total:0});
  const [collection,setCollection]=useState<string|null>(null);
  const [trail,setTrail]=useState<(Cursor|null)[]>([null]);
  const navigationDeps=useRef<ConstructorParameters<typeof PaneNavigation>[0]>(()=>{throw Error('Navigation not ready');});
  const [navigation]=useState(()=>new PaneNavigation(()=>navigationDeps.current()));
  const journeys=useSyncExternalStore(navigation.subscribe,navigation.snapshot);
  const paneViews=useMemo(()=>journeys.panes.map(p=>({id:p.id,key:p.slotId??p.paneId})),[journeys.panes]);
  const panes=useMemo(()=>paneViews.map(view=>view.id),[paneViews]);
  const sizingIds=paneViews.map(view=>view.key),sizes=paneWeights(sizingIds,paneSizes);
  const pageDetails=useResourcePresentation(page.items.map(item=>item.id),snapshot?.path,orgVersion);
  const noteDetails=useResourcePresentation(panes,snapshot?.path,orgVersion);
  const resourceDetails=panes.length?noteDetails:pageDetails;
  const setPanes=useCallback((value:SetStateAction<string[]>)=>{
    const state=navigation.snapshot(),ids=typeof value==='function'?value(state.panes.map(p=>p.id)):value,used=new Set<string>();
    const sessions=[...state.sessions],visible=ids.map((id,index)=>{let pane=[state.panes[index],...sessions].find(p=>p?.id===id&&!used.has(p.paneId));if(!pane){const meta=noteMetadataRef.current.get(id);pane={paneId:crypto.randomUUID(),id,cursor:0,history:[{visitId:crypto.randomUUID(),resourceId:id,title:meta?.title??id}]};sessions.push(pane);}used.add(pane.paneId);return pane;});
    navigation.restore(visible,visible.find(p=>p.paneId===state.activePaneId)?.paneId??visible.at(-1)?.paneId??null,navigation.exportSession().positions,[...sessions.filter(s=>visible.some(v=>v.paneId===s.paneId)),...sessions.filter(s=>!visible.some(v=>v.paneId===s.paneId)).slice(-(64-visible.length))]);
  },[navigation]);

  const [companionScroll,setCompanionScroll]=useState<Record<string,number>>({});
  const [sidebarOpen,setSidebarOpen]=useState(true),[chosenCompanion,setCompanion]=useState<CompanionView>('shortcuts'),[activePane,setActivePane]=useState(0);
  const [dragCompanion,setDragCompanion]=useState<CompanionView>();
  const companion=dragCompanion??chosenCompanion;
  const [dragDiscovery,setDragDiscovery]=useState('');
  const [hoverDiscovery]=useState(()=>new DragHoverLease(feedback=>setDragDiscovery(feedback.label)));
  useEffect(()=>()=>hoverDiscovery.clear(),[hoverDiscovery]);
  const [history,setHistory]=useState(initialHistory),historyMove=useRef(false);
  const activeJourney=journeys.panes.find(pane=>pane.paneId===journeys.activePaneId);
  const canNavigateBack=activeJourney?activeJourney.cursor>0:history.index>0;
  const canNavigateForward=activeJourney?activeJourney.cursor<activeJourney.history.length-1:history.index<history.entries.length-1;

  const [noteMetadata,setNoteMetadata]=useState(()=>new Map<string,{title:string;source?:string;path?:string}>());
  const noteMetadataRef=useRef(noteMetadata);useLayoutEffect(()=>{noteMetadataRef.current=noteMetadata;},[noteMetadata]);
  const mainElement=useRef<HTMLElement>(null),shown=useRef(false);
  useLayoutEffect(()=>{if(!snapshot||!preferencesReady||shown.current)return;shown.current=true;void getCurrentWindow().show?.().catch(e=>setError(String(e)));},[snapshot,preferencesReady]);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[help,setHelp]=useState(false),[helpTopic,setHelpTopic]=useState('');
  const [form,setForm]=useState<{id?:string;name:string;parentId:string|null;error?:string}|null>(null);
  const [organizing,setOrganizing]=useState<OrganizationRequest|null>(null);
  const [menu,setMenu]=useState<ContextRequest|null>(null),[notice,setNotice]=useState('');
  const [listOwnsFocus,setListOwnsFocus]=useState(false),[focusNote,setFocusNote]=useState<string|null>(null);
  const [drafts,setDrafts]=useState<DraftSummary[]>([]);
  const [review,setReview]=useState<{draft:Draft;saved:Note;error?:string}>();
  const [,render]=useState(0);
  const [sources,setSources]=useState<LinkedSource[]>([]),[externalDrafts,setExternalDrafts]=useState<LinkedDraftSummary[]>([]);
  const [linkedReview,setLinkedReview]=useState<{doc:LinkedDocument;inspection:LinkedInspection;recovering:boolean;beside:boolean}>();
  const linkedRecoveryRefresh=useRef<()=>Promise<void>>(async()=>{});
  const [external]=useState(()=>new LinkedEditingSession(persisted=>{render(v=>v+1);if(persisted)void linkedRecoveryRefresh.current().catch(e=>setError(String(e)));}));
  const workspaceGeneration = useRef(0);
  useEffect(()=>{
    linkedRecoveryRefresh.current=async()=>{
      const workspace=workspaceGeneration.current;
      try{
        const drafts=await linkedCommand<LinkedDraftSummary[]>({op:'drafts'});
        if(workspace===workspaceGeneration.current)setExternalDrafts(drafts);
      }catch(error){
        if(workspace===workspaceGeneration.current)throw error;
      }
    };
  },[]);

  const [documents]=useState(()=>new SharedNoteDocuments());
  const [theme]=useState(()=>createThemeTransitionController());
  const reviewHandler=useRef<(id:string)=>Promise<void>>(async()=>{});
  const [highlightIndexVersion,setHighlightIndexVersion]=useState(0);
  const [session]=useState(()=>new EditingSession(id=>{render(v=>v+1);if(id){setHighlightIndexVersion(value=>value+1);setDrafts(old=>old.filter(d=>d.id!==id));}},id=>void reviewHandler.current(id).catch(e=>setError(String(e)))));
  const currentCollection=useRef<string|null>(null),operating=useRef(false);
  useLayoutEffect(()=>{
    for(const id of panes){const note=external.get(id)??session.get(id);if(note)navigation.rename(id,note.title);}
    setNoteMetadata(old=>{const next=new Map(old);for(const id of panes){const linked=external.get(id),note=session.get(id);if(linked||note){next.delete(id);next.set(id,linked?{title:linked.title,source:linked.sourceId,path:linked.path}:{title:note!.title});}}while(next.size>64)next.delete(next.keys().next().value!);return next;});
    setActivePane(index=>Math.min(index,Math.max(0,panes.length-1)));
    if(historyMove.current)historyMove.current=false;else setHistory(old=>visit(old,panes.length?{kind:'notes',ids:[...panes]}:{kind:'browse',browse:{screen,collection,criteria}}));

  },[panes,session,external,screen,collection,criteria,navigation]);
  const listElement=useRef<HTMLElement>(null),scrolls=useRef(new Map<string,number>());
  const scopeKey=JSON.stringify([snapshot?.path,collection,trail.length,criteria]);
  const selectionScope=JSON.stringify([snapshot?.path,collection,trail.at(-1),criteria]);
  const order=useMemo(()=>page.items.map(item=>item.id),[page.items]);
  const selection=usePageSelection(selectionScope,order);
  const cursorRef=useRef<Cursor|null>(null);
  useLayoutEffect(()=>{cursorRef.current=trail.at(-1)??null;},[trail]);
  const selectPage=useRef<HTMLInputElement>(null);
  useLayoutEffect(()=>{if(selectPage.current)selectPage.current.indeterminate=selection.state.ids.length>0&&selection.state.ids.length<order.length;},[selection.state.ids.length,order.length]);
  useEscapeLayer({active:screen==='resources'&&!panes.length&&listOwnsFocus&&selection.state.ids.length>0,priority:150,close:selection.clear,restoreFocusOnEscape:false});
  const focusRow=useCallback((id?:string)=>{
    const rows=[...document.querySelectorAll<HTMLButtonElement>('[data-row-open]')];
    const target=rows.find(row=>row.dataset.rowOpen===id)??rows[0]??document.querySelector<HTMLElement>('[data-list-focus]');target?.focus({preventScroll:true});
    target?.scrollIntoView?.({block:'nearest'});
  },[]);
  const focusLinked=useCallback((source:string,path:string)=>{const buttons=[...document.querySelectorAll<HTMLButtonElement>('[data-linked-navigation]')];(buttons.find(button=>button.dataset.linkedSource===source&&button.dataset.linkedPath===path)??buttons.find(button=>button.dataset.linkedSource===source)??document.querySelector<HTMLButtonElement>('[aria-label="Link external folder"]'))?.focus({preventScroll:true});},[]);
  const paths=useMemo(()=>collectionPaths(snapshot?.collections??[]),[snapshot?.collections]);
  useLayoutEffect(()=>{if(listElement.current)listElement.current.scrollTop=scrolls.current.get(scopeKey)??0;},[page,scopeKey,panes.length]);
  const recentRequest=useRef(0);
  // Recent activity enriches navigation; it must not gate opening or editing a resource.
  const updateRecent=useCallback((request:{op:'recents'}|{op:'recent';id:string;title:string;source:string|null;path:string|null})=>{
    const sequence=++recentRequest.current;
    void org<typeof recents>(request).then(value=>{if(sequence===recentRequest.current)setRecents(value);}).catch(()=>{});
  },[]);
  const refresh=useCallback(async(reset=true, preserveMenu=false)=>{
    const generation=workspaceGeneration.current;
    const epoch=++loadEpoch.current;setQueryBusy(false);
    const [state,list,recovery,linkedSources,linkedRecovery]=await Promise.all([command<Snapshot>({kind:'snapshot'}),requestPage(currentCollection.current,reset?null:cursorRef.current),command<DraftSummary[]>({kind:'drafts'}),linkedCommand<LinkedSource[]>({op:'sources'}),linkedCommand<LinkedDraftSummary[]>({op:'drafts'})]);
    if(generation!==workspaceGeneration.current)return;
    if(behaviorWorkspace.current!==state.path){behaviorWorkspace.current=state.path;setRecents([]);setPreferences(old=>({...old,...Object.fromEntries(behaviorKeys.map(key=>[key,state.settings.behavior?.[key]??defaults[key]]))}));}
    setSnapshot(state);setOrgVersion(v=>v+1);setDrafts(recovery);setSources(linkedSources);setExternalDrafts(linkedRecovery);
    updateRecent({op:'recents'});
    if(epoch!==loadEpoch.current)return;
    if(!preserveMenu)setMenu(null);
    setPage(list);if(reset)setTrail([null]);
  },[requestPage,updateRecent]);
  const refreshHostedOrganization=useStableEvent((path: string)=>{
    if(snapshot?.path===path)void refresh(true,true).catch(error=>setError(String(error)));
  });
  const run=useCallback(async(action:()=>Promise<void>,flush=true,onFailure?:(error:unknown)=>void)=>{
    if(operating.current){onFailure?.('Finish the current workspace operation and try again.');return;}operating.current=true;setBusy(true);setError('');
    try{if(flush){await flushAttachments();await session.flushAll();await external.protectAll();session.releaseViews();external.releaseViews();setNoteMetadata(old=>{const changed=[...session.ids()].map(id=>session.get(id)!).filter(note=>old.get(note.id)?.title!==note.title);if(!changed.length)return old;const next=new Map(old);for(const note of changed)next.set(note.id,{...next.get(note.id),title:note.title});while(next.size>64)next.delete(next.keys().next().value!);return next;});}await action();}catch(e){if(onFailure)onFailure(e);else setError(String(e));}finally{operating.current=false;setBusy(false);}
  },[session,external]);
  const toggleHelp=useStableEvent(()=>void run(async()=>{if(!help){setHighlightsOpen(false);setHelpTopic('');}setHelp(value=>!value);}));
  useEscapeLayer({active:help,priority:200,close:toggleHelp,restoreFocusOnEscape:false});
  const inspectDraft=useCallback(async(id:string)=>{
    if(session.dirty(id))await session.protect(id);
    const [draft,saved]=await Promise.all([command<Draft>({kind:'readDraft',id}),command<Note>({kind:'read',id})]);
    setReview({draft,saved});setDrafts(await command({kind:'drafts'}));
  },[session]);
  useEffect(()=>{reviewHandler.current=inspectDraft;},[inspectDraft]);
  const retryManagedSave=useStableEvent((id:string)=>void run(async()=>{
    // A per-note control cannot first flush the conflicting note or its unrelated peers.
    if(session.status(id)==='conflict'){await inspectDraft(id);return;}
    await flushAttachments();await session.flush(id);
  },false));
  const saveLinked=useCallback((id:string)=>{
    const linked=external.get(id);
    if(!linked?.editable||external.locked(id)||!sources.some(source=>source.id===linked.sourceId&&source.available!==false))return;
    void run(async()=>{await external.save(id);},false);
  },[external,run,sources]);
  useEffect(()=>{void command<Partial<Preferences>>({kind:'preferences'}).then(saved=>{setPreferences({...defaults,...saved,sidebarSections:normalizeSidebarSections(saved.sidebarSections),shortcuts:saved.shortcuts??{}});setPreferencesReady(true);return refresh();}).catch(e=>{setPreferencesReady(true);setSessionReady(true);setError(String(e));shown.current=true;void getCurrentWindow().show?.().catch(()=>{});});return()=>theme.dispose();},[refresh,theme]);
  useEffect(()=>{session.releaseInactive(panes);external.releaseInactive(panes);},[panes,session,external]);
  const positionWrite=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);useEffect(()=>()=>clearTimeout(positionWrite.current),[]);
  const persistSession=useStableEvent(async()=>{if(sessionReady&&sessionValue.current)await command({kind:'session',path:snapshot!.path,value:boundSession({...sessionValue.current,journeys:navigation.exportSession()})});});
  const recordPosition=(pane:string,visit:string,position:Parameters<typeof navigation.recordPosition>[2])=>{navigation.recordPosition(pane,visit,position);clearTimeout(positionWrite.current);positionWrite.current=setTimeout(()=>void persistSession().catch(e=>setError(String(e))),700);};
  const closeNext=useCallback((quit:boolean)=>void run(async()=>{
    if(quit&&fixtureBlocking.current)throw Error('Save locally and finish the Synced Library operation before quitting.');
    await persistSession();
    await preferencesQueue.current;
    await invoke('close_next',{quit});
  }),[persistSession,run]);
  useEffect(()=>{
    let disposed=false;
    const listeners:(()=>void)[]=[];
    const register=(pending:Promise<()=>void>)=>void pending.then(unlisten=>{if(disposed)unlisten();else listeners.push(unlisten);}).catch(e=>setError(String(e)));
    register(getCurrentWindow().onCloseRequested(event=>{event.preventDefault();closeNext(false);}));
    register(listen('next-quit-requested',()=>closeNext(true)));
    register(listen('next-activity-open',()=>document.querySelector<HTMLButtonElement>('.next-activity button[aria-expanded="false"]')?.click()));
    register(listen<string>('next-host-workspace-changed',event=>refreshHostedOrganization(event.payload)));
    const keyboard=(event:globalThis.KeyboardEvent)=>{
      if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.getModifierState?.('AltGraph'))return;
      if(!(event.ctrlKey||event.metaKey)||event.key.toLowerCase()!=='s')return;
      event.preventDefault();
      const pane=event.target instanceof Element?event.target.closest<HTMLElement>('[data-note-id]')?.dataset.noteId:undefined;
      if(pane?.startsWith('linked:'))saveLinked(pane);
      else void run(async()=>{});
    };
    window.addEventListener('keydown',keyboard);return()=>{disposed=true;listeners.forEach(remove=>remove());window.removeEventListener('keydown',keyboard);};
  },[run,saveLinked,closeNext,refreshHostedOrganization]);
  const [explorerDrag,setExplorerDrag]=useState(false);
  useEffect(()=>{let disposed=false,remove:(()=>void)|undefined;void getCurrentWindow().onDragDropEvent(event=>{setExplorerDrag(event.payload.type==='enter'||event.payload.type==='over');if(event.payload.type==='drop'&&event.payload.paths.length)showTransfer({op:'folder',paths:event.payload.paths});}).then(fn=>{if(disposed)fn();else remove=fn;});return()=>{disposed=true;remove?.();};},[]);
  const selectCollection=useCallback((id:string|null)=>void run(async()=>{
    setHelp(false);setHighlightsOpen(false);setScreen('resources');setPanes([]);const epoch=++loadEpoch.current;setQueryBusy(false);browseContext.current=null;currentCollection.current=id;setCollection(id);setQueryError('');let list:Page;try{list=await requestPage(id);}catch(e){setPage({items:[],next:null,total:0});setTrail([null]);if(isFiltered(criteriaRef.current)){setQueryError(String(e));return;}throw e;}if(epoch!==loadEpoch.current)return;setMenu(null);setNotice('');setPage(list);setTrail([null]);setOrganizing(null);
  }),[run,requestPage,setPanes]);
  const [dragging,setDragging]=useState<InternalDrag>();
  const [editorDropCaret]=useState(()=>new EditorDropCaret());
  const dragHighlight=useRef<HTMLElement|undefined>(undefined);
  const [dropError,setDropError]=useState('');
  const [dragLabel,setDragLabel]=useState('');
  const previewTrigger=useRef<HTMLElement|null>(null);
  const openRequest=useRef(0);
  const previewDismissals=useRef(0);
  const closePreview=useStableEvent(()=>{
    previewDismissals.current++;
    const focused=document.activeElement;
    const restoreFocus=focused===document.body||focused?.closest('.next-resource-preview');
    setFilePreview(undefined);
    const trigger=previewTrigger.current;
    previewTrigger.current=null;
    if(restoreFocus)requestAnimationFrame(()=>{if(trigger?.isConnected)trigger.focus({preventScroll:true});});
  });
  useEffect(()=>{
    if(filePreview?.source&&!sources.some(source=>source.id===filePreview.source&&source.available!==false))closePreview();
  },[filePreview,sources,closePreview]);
  const [highlightsOpen,setHighlightsOpen]=useState(false);
  const highlightsTrigger=useRef<HTMLButtonElement>(null);
  const closeHighlights=()=>{
    setHighlightsOpen(false);
    requestAnimationFrame(()=>{
      const trigger=highlightsTrigger.current;
      const applicationMenu=mainElement.current?.querySelector<HTMLButtonElement>('.next-toolbar-actions [aria-label="Application menu"]')??null;
      focusWithoutScroll(trigger?.getClientRects().length?trigger:applicationMenu);
    });
  };
  const [highlightJump,setHighlightJump]=useState<{paneId:string;target:HighlightTarget}>();
  const jumpToHighlight=async(item:HighlightRow,beside:boolean,isCurrent:()=>boolean,sourceNote?:string)=>{
    const workspace=workspaceGeneration.current;
    const origin=navigation.snapshot().activePaneId;
    const stillCurrent=()=>isCurrent()&&workspace===workspaceGeneration.current&&
      (!sourceNote||navigation.snapshot().panes.some(pane=>pane.paneId===origin&&pane.id===sourceNote)
        &&navigation.snapshot().activePaneId===origin);
    let failure:{message:string;canOpen?:boolean}|undefined;
    await run(async()=>{
      if(item.resourceId.startsWith('linked:')){failure={message:'Only managed notes support highlight jumps.'};return;}
      if(session.dirty(item.resourceId)){failure={message:'Save or review the current draft, then refresh Highlights.'};return;}
      const target=await resolveHighlight(item);
      if(!stillCurrent())return;
      if(target.status==='unsaved_draft'){failure={message:'This note has a protected draft. Review it in Recovery first.'};return;}
      if(target.status==='trashed'||target.status==='missing_resource'){failure={message:'This note is no longer available in Highlights.'};return;}
      if(!matchesHighlight(item,target)){
        failure={message:'The saved highlight location could not be confirmed. Refresh Highlights or open the note.',canOpen:true};
        return;
      }
      const cached=session.get(item.resourceId);
      if(cached&&cached.revision!==target.committedRevision){
        failure={message:'The open editor shows a different revision. Reopen the note and refresh Highlights.'};return;
      }
      const canSplit=()=>navigation.snapshot().panes.length<Math.min(preferencesRef.current.maxVisiblePanes,
        sideBySideCapacity(mainElement.current?.clientWidth??0));
      if(beside&&!canSplit()){
        failure={message:'There is no room beside the current pane. Choose the highlight to open it in the workspace.'};return;
      }
      let allowed=false;
      await navigation.open(item.resourceId,{destination:beside?'new':undefined,focus:true,throwOnFailure:true,managedOnly:true,
        allowCommit:()=>{
          allowed=stillCurrent()&&(!beside||canSplit())&&!session.dirty(item.resourceId)&&
            session.get(item.resourceId)?.revision===target.committedRevision;
          return allowed;
        }});
      if(workspace!==workspaceGeneration.current)return;
      if(!allowed){
        if(stillCurrent())failure={message:'The note or pane changed during navigation. Refresh Highlights and try again.'};
        return;
      }
      const view=navigation.snapshot();
      const pane=view.panes.find(p=>p.paneId===view.activePaneId&&p.id===item.resourceId);
      const note=session.get(item.resourceId);
      if(!pane||!note||note.revision!==target.committedRevision||session.dirty(item.resourceId)){
        failure={message:'The note changed during navigation. No text was selected.'};return;
      }
      setHighlightJump({paneId:pane.paneId,target});
      setHighlightsOpen(false);
    },false,error=>{failure={message:String(error)};});
    return failure;
  };
  const openNote=(id:string,beside=preferencesRef.current.openBeside,keyboard=false,targetPane?:number,kindHint?:string)=>(async()=>{
    if(operating.current)return;
    const request=++openRequest.current;
    const dismissals=previewDismissals.current;
    const trigger=document.activeElement instanceof HTMLElement?document.activeElement:null;
    const kind=kindHint??page.items.find(item=>item.id===id)?.kind??session.get(id)?.kind;
    try{
      if(id.startsWith('linked:')&&!external.get(id)){
        const pdf=await linkedCommand<{name:string;source:string}|null>({op:'pdfInfo',id:id.slice(7)});
        if(request!==openRequest.current||operating.current)return;
        if(pdf){
          if(dismissals!==previewDismissals.current)return;
          if(!filePreview)previewTrigger.current=trigger;
          setError('');setHelp(false);setFilePreview({id,title:pdf.name,source:pdf.source});
          return;
        }
      }
      // A file preview neither displaces a pane nor publishes a linked draft.
      // Resolve its active identity without freezing every mounted editor.
      if(!id.startsWith('linked:')&&kind!=='note'&&!external.get(id)&&!noteMetadataRef.current.get(id)?.source){
        const items=await media<{id:string;title:string;kind:string}[]>({op:'summaries',ids:[id]});
        if(request!==openRequest.current||operating.current)return;
        const file=items?.find?.(item=>item.id===id&&item.kind==='file');
        if(file){
          if(dismissals!==previewDismissals.current)return;
          if(!filePreview)previewTrigger.current=trigger;
          setError('');setHelp(false);setFilePreview({id,title:file.title});
          updateRecent({op:'recent',id,title:file.title,source:null,path:null});
          return;
        }
      }
      if(request!==openRequest.current||operating.current)return;
      await run(async()=>{
        setHelp(false);
        if(beside&&panes.includes(id)){await navigation.split(id);return;}
        await navigation.open(id,{destination:beside?'new':targetPane!==undefined?'here':undefined,sourcePaneId:targetPane!==undefined?journeys.panes[targetPane]?.paneId:undefined,intent:targetPane!==undefined?'link':'direct',focus:keyboard||preferencesRef.current.focusEditor,throwOnFailure:true});
      });
    }catch(error){if(request===openRequest.current)setError(String(error));}
  })();
  navigationDeps.current=()=>({max:preferencesRef.current.maxVisiblePanes,behavior:preferencesRef.current.noteOpening==='fill'||preferencesRef.current.openBeside?'fill':'replace',capacity:()=>preferencesRef.current.maxVisiblePanes,
    load:async(id:string)=>{let note=session.get(id),linked=external.get(id);if(!note&&!linked){if(id.startsWith('linked:')){const doc=await linkedCommand<LinkedDocument>({op:'openId',id:id.slice(7)});if(doc.draft){setLinkedReview({doc,inspection:doc.current??{current:{}},recovering:true,beside:false});throw Error('Review protected linked draft before navigation');}external.adopt(doc);linked=doc;}else{const opened=await media<{draft:boolean;note:Note}>({op:'open',id});if(opened.draft){await inspectDraft(id);throw Error('Review protected draft before navigation');}session.adopt(opened.note);note=opened.note;}}
      const title=linked?.title??note!.title;updateRecent({op:'recent',id,title,source:linked?.sourceId??null,path:linked?.path??null});return {id,title,type:note?.kind==='file'?'file':'note',createdAt:'',updatedAt:'',tags:[]};},
    save:async(id:string)=>{if(external.get(id))await external.protect(id);else await session.flush(id);},preview:r=>setFilePreview({id:r.id,title:r.title}),committed:(id:string,focus:boolean)=>{setHighlightsOpen(false);if(focus)setFocusNote(id);}});
  useEffect(()=>{const index=journeys.panes.findIndex(p=>p.paneId===journeys.activePaneId);if(index>=0){setActivePane(index);navigation.activate(journeys.panes[index].paneId);}},[journeys.panes,journeys.activePaneId,navigation]);
  const acceptLinked=(doc:LinkedDocument,beside=false,follow=false)=>{setHelp(false);updateRecent({op:'recent',id:doc.id,title:doc.title,source:doc.sourceId,path:doc.path});
    if(!external.get(doc.id)||!external.dirty(doc.id)){if(doc.content.content?.length)documents.acceptSaved(doc.id,doc.content);external.adopt(doc);}
    if(beside&&panes.includes(doc.id))return navigation.split(doc.id);return navigation.open(doc.id,{destination:beside?'new':follow?'here':undefined,intent:follow?'link':'direct',focus:preferencesRef.current.focusEditor,throwOnFailure:true}).catch(e=>setError(String(e)));
  };
  const openLinked=(request:LinkedRequest,beside=preferencesRef.current.openBeside)=>void run(async()=>{
    const doc=await linkedCommand<LinkedDocument>(request);
    if(doc.draft&&(!external.get(doc.id)||!external.dirty(doc.id))){setLinkedReview({doc,inspection:doc.current??{current:{}},recovering:true,beside});return;}
    await acceptLinked(doc,beside,request.op==='follow');
    const fragment=request.op==='follow'?request.href.split('#').slice(1).join('#'):'';
    if(fragment){
      let frames=0;
      const reveal=()=>{
        const views=[...document.querySelectorAll<HTMLElement>('[data-note-id]')].filter(pane=>pane.dataset.noteId===doc.id);
        const target=views.at(-1)?.querySelector<HTMLElement>('.tiptap,[aria-label="Read-only Markdown preview"]');
        if(target)revealMarkdownHeading(target,fragment);
        else if(++frames<18)requestAnimationFrame(reveal);
      };
      requestAnimationFrame(reveal);
    }
  });
  const reviewLinked=(id:string)=>void run(async()=>{
    const doc=await external.reviewSnapshot(id);
    const inspected=await linkedCommand<LinkedInspection>({op:'inspect',id:doc.documentId});
    setLinkedReview({doc,inspection:inspected,recovering:false,beside:false});
  });
  const discardLinked=()=>void run(async()=>{
    if(!linkedReview)return;const {doc}=linkedReview;
    await external.discard(doc.id,doc.draft);
    const latest=await linkedCommand<LinkedDocument>({op:'openId',id:doc.documentId});
    if(latest.editable)documents.acceptSaved(doc.id,latest.content);external.adopt(latest);setPanes(old=>old.map(id=>id===doc.id?latest.id:id));if(!panes.includes(doc.id))setPanes([latest.id]);setLinkedReview(undefined);await linkedRecoveryRefresh.current();
  });
  const reloadLinked=(id:string)=>void run(async()=>{
    const doc=await linkedCommand<LinkedDocument>({op:'openId',id:id.slice(7)});
    if(doc.draft){setLinkedReview({doc,inspection:doc.current??{current:{}},recovering:true,beside:false});return;}
    if(doc.content.content?.length)documents.acceptSaved(id,doc.content);
    external.adopt(doc);
  });
  const resolveLinked=()=>void run(async()=>{
    if(!linkedReview)return;const result=await linkedCommand<LinkedDocument>({op:'resolve',id:linkedReview.doc.documentId});
    documents.acceptSaved(result.id,result.content);external.adopt(result);setLinkedReview(undefined);setPanes(old=>old.includes(result.id)?old:[result.id]);await linkedRecoveryRefresh.current();
  });
  const refreshSources=useStableEvent(async()=>{await refresh();});
  const tasks=useTasks();
  const reviewMerge=tasks.find(task=>task.kind==='workspace-merge'&&task.workspace===snapshot?.path&&task.state==='completed')?.id;
  useEffect(()=>{if(reviewMerge)reviewsChanged();},[reviewMerge]);
  const openReviewTarget=async(id:string)=>{
    if(operating.current)throw new Error('Finish the current workspace operation before opening this resource.');
    await navigation.open(id,{focus:false,throwOnFailure:true});
    return ()=>{
      const state=navigation.snapshot();
      const active=state.panes.find(pane=>pane.paneId===state.activePaneId&&pane.id===id);
      if(active)navigation.activate(active.paneId,true);
      else document.querySelector<HTMLElement>('[data-preview-close]')?.focus({preventScroll:true});
    };
  };
  const [linkedChange,setLinkedChange]=useState(0);
  const watchedWorkspace=snapshot?.path;
  useEffect(()=>{
    if(!watchedWorkspace)return;
    let live=true,remove:(()=>void)|undefined,timer:ReturnType<typeof setTimeout>|undefined;
    void listen<string>('next-linked-change',event=>{
      if(!live||event.payload!==watchedWorkspace)return;
      clearTimeout(timer);
      timer=setTimeout(()=>setLinkedChange(value=>value+1),125);
    }).then(cancel=>{if(live)remove=cancel;else cancel();}).catch(()=>{});
    return()=>{live=false;clearTimeout(timer);remove?.();};
  },[watchedWorkspace]);
  const linkedIndexCompletion=tasks.find(task=>(task.kind==='linked-index'||task.kind==='managed-text-index')&&task.workspace===snapshot?.path&&task.finished)?.id;
  const refreshAfterIndex=useStableEvent(()=>{void refresh().catch(error=>setError(String(error)));});
  useEffect(()=>{if(linkedIndexCompletion||linkedChange)refreshAfterIndex();},[linkedIndexCompletion,linkedChange,refreshAfterIndex]);
  const searchLinkedSource=useStableEvent((source:string)=>{void run(async()=>{setHelp(false);setHighlightsOpen(false);setScreen('resources');setPanes([]);currentCollection.current=null;setCollection(null);changeCriteria({...defaultCriteria,view:'source:'+source,content:true});});});
  const attachedSourceActions=useStableEvent((source:string,path:string,label:string,element:HTMLElement)=>{
    const identify=()=>linkedCommand<{id:string}>({op:'identify',source,path});
    sourceMenu(label,element,[
      {label:/\.pdf$/i.test(path)?'Preview PDF':'Open Markdown',run:()=>openExternalPath(source,path)},
      ...(/\.pdf$/i.test(path)?[]:[{label:'Open beside',run:()=>openExternalPath(source,path,true)}]),
      {label:'Add to collection…',run:()=>void identify().then(({id})=>organize([id],'add')).catch(e=>setError(String(e)))},
      {label:'Assign tags…',run:()=>void identify().then(({id})=>setTagging([id])).catch(e=>setError(String(e)))},
      {label:'Pin resource',run:()=>void identify().then(({id})=>metadata({op:'pin',ids:[id],value:true})).catch(e=>setError(String(e)))},
      ...linkedFileActions(()=>identify().then(({id})=>id)),
    ]);
  });
  const returnToLibrary=()=>void run(async()=>{setHelp(false);setHighlightsOpen(false);const id=panes[activePane];setPanes([]);requestAnimationFrame(()=>focusRow(id));});
  const closePane=(index:number)=>void run(async()=>{const id=panes[index],next=panes.filter((_,position)=>position!==index);await navigation.close(journeys.panes[index].paneId);if(next.length)setFocusNote(next[Math.min(index,next.length-1)]);else{const linked=external.get(id);if(linked){if(preferences.autoCompanion)setCompanion('sources');setSidebarOpen(true);requestAnimationFrame(()=>focusLinked(linked.sourceId,linked.path));}else requestAnimationFrame(()=>focusRow(id));}});
  const openRemembered=(id:string,beside=preferencesRef.current.openBeside)=>openNote(id,beside,true);
  const moveHistory=(direction:number,workspace=false)=>void run(async()=>{setHighlightsOpen(false);if(!workspace&&activeJourney){if(direction<0?canNavigateBack:canNavigateForward)await navigation.history(direction<0?-1:1);return;}const next=step(history,direction);if(next.index===history.index)return;const route=next.entries[next.index];if(route.kind==='notes')for(const id of route.ids){if(session.get(id)||external.get(id))continue;if(id.startsWith('linked:')){const doc=await linkedCommand<LinkedDocument>({op:'openId',id:id.slice(7)});if(doc.id!==id)throw Error('This source was replaced; reopen it from Linked sources.');if(doc.draft){setLinkedReview({doc,inspection:doc.current??{current:{}},recovering:true,beside:false});return;}external.adopt(doc);}else {const opened=await media<{note:Note;draft:boolean}>({op:'open',id});if(opened.draft){await inspectDraft(id);return;}session.adopt(opened.note);}}if(route.kind==='library'){setScreen('resources');currentCollection.current=null;setCollection(null);criteriaRef.current=defaultCriteria;setCriteria(defaultCriteria);setPage(await requestPage(null,null,defaultCriteria));setTrail([null]);}if(route.kind==='browse'){setScreen(route.browse.screen);currentCollection.current=route.browse.collection;setCollection(route.browse.collection);criteriaRef.current=route.browse.criteria;setCriteria(route.browse.criteria);setPage(await requestPage(route.browse.collection,null,route.browse.criteria));setTrail([null]);}setHelp(false);historyMove.current=true;setHistory(next);setPanes(route.kind==='notes'?[...route.ids]:[]);setFocusNote(route.kind==='notes'?route.ids.at(-1)!:null);if(route.kind!=='notes')requestAnimationFrame(()=>focusRow(panes[activePane]));});
  const focusSearch=()=>void run(async()=>{
    setHelp(false);setHighlightsOpen(false);setScreen('resources');setPanes([]);
    if(criteriaRef.current.view==='trash')changeCriteria(defaultCriteria);
    requestAnimationFrame(()=>searchInput.current?.focus());
  });
  const switchWorkspace=async(path:string,create=false)=>{if(fixtureBlocking.current)throw Error("Save locally and finish the Synced Library operation before switching workspaces.");openRequest.current++;await persistSession();await preferencesQueue.current;const opened=await command<Snapshot>({kind:create?'new':'open',path});if(opened?.path===snapshot?.path)return;workspaceGeneration.current++;setFixtureWorkspace(undefined);setCloudWorkspace(undefined);setExternalDrafts([]);setFilePreview(undefined);previewTrigger.current=null;setSessionReady(false);setSettingsOpen(false);setHelp(false);setHighlightsOpen(false);setHighlightJump(undefined);setInbox(undefined);setDragExport(undefined);setArchivedSourceWorkspace(undefined);setScreen('resources');browserMemories.current={};browseContext.current=null;restoring.current=null;criteriaRef.current=defaultCriteria;setCriteria(defaultCriteria);for(const id of session.ids())session.forget(id);for(const id of external.ids())external.forget(id);documents.clear();historyMove.current=true;setHistory(initialHistory);navigation.reset();setNoteMetadata(new Map());setPanes([]);currentCollection.current=null;setCollection(null);await refresh();};
  const commitPreferences=(next:Preferences,origin?:HTMLElement)=>{if(origin&&next.theme!==preferences.theme)theme.apply(next.theme==='system'?(window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):next.theme,themeOriginAt(origin));if(next.sidebarOpen!==preferences.sidebarOpen)setSidebarOpen(next.sidebarOpen);setPreferences(next);setPreferencesError('');setSavingPreferences(true);const generation=++preferenceGeneration.current;preferencesQueue.current=preferencesQueue.current.catch(()=>{}).then(async()=>{await command({kind:'preferences',value:Object.fromEntries(Object.entries(next).filter(([key])=>!behaviorKeys.some(k=>k===key)))});if(snapshot?.path)await command({kind:'behavior',path:snapshot.path,value:Object.fromEntries(behaviorKeys.map(key=>[key,next[key]]))});}).catch(e=>setPreferencesError(String(e))).finally(()=>{if(generation===preferenceGeneration.current)setSavingPreferences(false);});};
  const rememberEditorColor=(kind:ColorKind,color:string)=>{
    const current=preferencesRef.current;
    const next={...current,...rememberColor(current,kind,color)};
    preferencesRef.current=next;
    commitPreferences(next);
  };
  const savePreferences=(next:Preferences,origin?:HTMLElement)=>{if(next.maxVisiblePanes<panes.length){void run(async()=>{try{await navigation.setCapacity(next.maxVisiblePanes);commitPreferences(next,origin);}catch(e){setPreferencesError(String(e));throw e;}});}else commitPreferences(next);};
  useEffect(()=>{session.setAutosaveDelay(preferences.autosaveDelay);},[session,preferences.autosaveDelay]);
  const setAppearance=(value:'light'|'dark'|'oled',element:HTMLElement)=>{savePreferences({...preferences,theme:value},element);};
  useEffect(()=>{if(!preferencesReady)return;const system=window.matchMedia?.('(prefers-color-scheme: dark)');const apply=()=>theme.apply(preferences.theme==='system'?(system?.matches?'dark':'light'):preferences.theme);apply();system?.addEventListener('change',apply);document.documentElement.dataset.animation=preferences.motion;document.documentElement.dataset.density=preferences.density;document.documentElement.style.setProperty('--accent',accents[preferences.accent]??accents.blue);document.documentElement.style.setProperty('--primary',accents[preferences.accent]??accents.blue);document.documentElement.style.setProperty('--ui-opacity',String(preferences.opacity));return()=>system?.removeEventListener('change',apply);},[preferencesReady,preferences.theme,preferences.motion,preferences.accent,preferences.opacity,preferences.density,theme]);
  const openExternalPath=useStableEvent((source:string,path:string,beside:boolean=preferencesRef.current.openBeside)=>{
    if(!/\.pdf$/i.test(path))return openLinked({op:'open',source,path},beside);
    void linkedCommand<{id:string}>({op:'identify',source,path}).then(item=>openNote(item.id)).catch(error=>setError(String(error)));
  });
  const sourceMenu=useStableEvent((label:string,element:HTMLElement,actions:ContextAction[])=>{const rect=element.getBoundingClientRect();setMenu({label,source:element,scope:selectionScope,x:rect.left,y:rect.bottom,actions});});
  const organize=useCallback((ids:string[],mode:OrganizationRequest['mode']='add')=>void run(async()=>{
    setOrganizing({ids:[...ids],source:mode==='add'?null:currentCollection.current,mode});
  }),[run]);
  const changePage=(forward:boolean)=>void run(async()=>{
    const nextTrail=forward?[...trail,page.next]:trail.slice(0,-1);if(!nextTrail.length)return;
    const epoch=++loadEpoch.current;setQueryBusy(false);try{const list=await requestPage(collection,nextTrail.at(-1)??null);if(epoch!==loadEpoch.current)return;setMenu(null);setNotice('');setPage(list);setTrail(nextTrail);requestAnimationFrame(()=>focusRow());}catch(e){if(isFiltered(criteria)){setQueryError(String(e));return;}throw e;}
  });
  const changeCriteria=(next:Criteria)=>{
    if(!isFiltered(criteria)&&isFiltered(next))browseContext.current={collection,trail:[...trail]};
    if(isFiltered(criteria)&&!isFiltered(next)){restoring.current=browseContext.current?.collection===collection?browseContext.current.trail:null;browseContext.current=null;}
    ++loadEpoch.current;setQueryBusy(true);setQueryError('');setMenu(null);setCriteria(next);
  };
  useEffect(()=>{
    if(firstSearch.current){firstSearch.current=false;return;}
    let cancelled=false;const epoch=++loadEpoch.current,target=restoring.current??[null];restoring.current=null;
    const timer=setTimeout(()=>{void requestPage(currentCollection.current,target.at(-1)??null,criteria).then(result=>{if(cancelled||epoch!==loadEpoch.current)return;setPage(result);setTrail(target);setQueryBusy(false);setQueryError('');}).catch(e=>{if(!cancelled&&epoch===loadEpoch.current){setQueryBusy(false);setQueryError(String(e));setPage({items:[],total:0,next:null});setTrail([null]);}});},criteria.query?220:0);
    return()=>{clearTimeout(timer);cancelled=true;};
  },[criteria,requestPage]);
  useEffect(()=>{if(!queryBusy){setShowLoading(false);return;}const timer=setTimeout(()=>setShowLoading(true),180);return()=>clearTimeout(timer);},[queryBusy]);
  useEscapeLayer({active:screen==='resources'&&!panes.length&&(searchFocused||(listOwnsFocus&&searchControlsChanged(criteria))),priority:125,restoreFocusOnEscape:false,close:()=>{if(searchControlsChanged(criteria))changeCriteria(clearSearchControls(criteria));else focusRow();}});
  const resolve=(choice:'restore'|'discard'|'park')=>void run(async()=>{
    if(!review)return;const {draft,saved}=review;
    setReview(current=>current?.draft===draft?{...current,error:undefined}:current);
    try{
      await external.protectAll();
      const alreadyOpen=panes.includes(draft.id);
      if(choice!=='park'&&(alreadyOpen||choice==='restore'))for(const id of session.ids()){
        if(id===draft.id)continue;
        // A different note's conflict must keep its journal, not block this review.
        if(session.status(id)==='conflict')await session.protect(id);else await session.flush(id);
      }
      if(choice==='park'){
        await session.park(draft.id);
        setPanes(old=>old.filter(id=>id!==draft.id));
      }else{
        let note=saved,rebased:Draft|undefined;
        await session.park(draft.id,async()=>{
          if(choice==='discard'){
            await command({kind:'discardDraft',id:draft.id,token:draft.token,sequence:draft.sequence});
            if(alreadyOpen)note=await command<Note>({kind:'read',id:draft.id});
          }else{
            rebased=await command<Draft>({kind:'rebaseDraft',id:draft.id,token:draft.token,sequence:draft.sequence,revision:saved.revision});
            note={...saved,title:rebased.title,content:rebased.content};
          }
        });
        if(alreadyOpen||choice==='restore'){
          session.adopt(note,rebased);
          documents.acceptSaved(draft.id,note.content);
          if(!alreadyOpen)setPanes([draft.id]);
        }
      }
    }catch(failure){
      setReview(current=>current?.draft===draft?{...current,error:String(failure)}:current);
      return;
    }
    setReview(current=>current?.draft===draft?undefined:current);setError('');setDrafts(await command({kind:'drafts'}));await refresh();
  },false);
  const membership=(add:string|null,remove:string|null)=>void run(async()=>{
    if(!organizing)return;
    const result=await command<MembershipReceipt>({kind:'bulkMembership',ids:organizing.ids,add,remove});
    selection.clear();setOrganizing(null);await refresh();
    setNotice(`${result.requested} notes organized · ${result.added} added, ${result.removed} removed, ${result.unchanged} unchanged`);requestAnimationFrame(()=>focusRow());
  });
  const metadata=(request:Record<string,unknown>,returnFocus?:HTMLElement|null)=>void run(async()=>{await org(request);setOrgVersion(v=>v+1);await refresh();setNotice('Organization updated');}).finally(()=>{if(returnFocus)requestAnimationFrame(()=>{if(returnFocus.isConnected)returnFocus.focus({preventScroll:true});});});
  const forgetResources=(ids:string[])=>{const removed=new Set(ids);setPanes(old=>old.filter(id=>!removed.has(id)));for(const id of ids)navigation.markUnavailable(id);for(const id of ids){session.forget(id);}setHistory(initialHistory);};
  const lifecycleChange=(ids:string[]|null,action:'trash'|'restore'|'purge')=>{void run(async()=>{const count=ids?.length??(await command<Page>({kind:'search',options:{query:'',content:false,collection:null,order:'created',view:'trash'}})).total;setLifecycle({title:action==='purge'?'Permanently delete resources':action==='restore'?'Restore resources':'Move resources to Trash',description:action==='purge'?`Delete ${count} resources${ids?'':' across all Trash pages'}. This cannot be undone. Protected drafts are kept; Activity reports failures.`:action==='trash'?`Move ${count} managed resources to recoverable Trash. External linked files stay untouched.`:'Restore identity, content, tags, pins and surviving memberships. Deleted collections are not recreated.',apply:async()=>{await session.flushAll();await external.protectAll();if(action==='purge'){await transfer({op:'purge',ids});setNotice('Permanent deletion queued · see Activity');}else{await org({op:'trash',ids,restore:action==='restore'});if(action==='trash')forgetResources(ids!);selection.clear();await refresh();
      if(action==='restore'){
        const list=listElement.current;
        const epoch=loadEpoch.current;
        requestAnimationFrame(()=>{
          if(list===listElement.current&&list?.isConnected&&!list.closest('[hidden]')&&
            epoch===loadEpoch.current&&document.activeElement===document.body)focusRow();
        });
      }}}});});};
  const deleteCollection=(c:Collection,trash:boolean)=>void run(async()=>{const plan=await org<{collections:string[];exclusive:string[];generation:number}>({op:'collectionPlan',id:c.id});setLifecycle({title:'Delete collection hierarchy',description:`Remove ${plan.collections.length} collections. ${trash?`Trash ${plan.exclusive.length} exclusive managed resources; shared resources stay active.`:'Keep every resource accessible in Library.'} Collection hierarchy restoration is not supported.`,apply:async()=>{await session.flushAll();await org({op:'deleteCollection',id:c.id,plan:JSON.stringify(plan),trash});if(trash)forgetResources(plan.exclusive);currentCollection.current=null;setCollection(null);await refresh();}});});
  const browseOrganization=(view:string,tag?:Pick<Tag,'id'|'name'>)=>void run(async()=>{setHelp(false);setHighlightsOpen(false);setScreen(view==='pinned'?'pins':'resources');setPanes([]);currentCollection.current=null;setCollection(null);if(view!=='pinned')changeCriteria({...defaultCriteria,view,tag:tag?.id,tagName:tag?.name});else{selection.clear();setQueryBusy(false);}requestAnimationFrame(()=>focusRow());});
  const activeCollection=snapshot?.collections.find(c=>c.id===collection);
  const collectionAncestors=useMemo(()=>{const result:Collection[]=[];let parent=activeCollection?.parentId;const seen=new Set<string>();while(parent&&!seen.has(parent)){seen.add(parent);const c=snapshot?.collections.find(c=>c.id===parent);if(!c)break;result.unshift(c);parent=c.parentId;}return result;},[activeCollection,snapshot?.collections]);
  const manage=(c:Collection)=>{if(preferences.autoCompanion)setCompanion('collections');setSidebarOpen(true);setForm({id:c.id,name:c.name,parentId:c.parentId});};
  const createNote=(target:string|null=collection)=>void run(async()=>{setHelp(false);setHighlightsOpen(false);setScreen('resources');const note=await command<Note>({kind:'createNote',title:'Untitled note',collection:target});currentCollection.current=target;setCollection(target);selection.clear();session.adopt(note);setPanes([note.id]);setFocusNote(note.id);await refresh();});
  const showMenu=useCallback((label:string,event:MouseEvent<HTMLElement>|KeyboardEvent<HTMLElement>,actions:ContextAction[],source?:HTMLElement)=>{
    const anchor=event.type==='click'?event.currentTarget:undefined;
    const target=anchor??source??event.currentTarget;const rect=target.getBoundingClientRect();
    setMenu({label,scope:selectionScope,source:target,anchor,x:'clientX'in event&&event.clientX?event.clientX:rect.left,y:'clientY'in event&&event.clientY?event.clientY:rect.bottom,actions});
  },[selectionScope]);
  const linkedFileActions=(id:()=>Promise<string>):ContextAction[]=>[
    {label:'Open externally',run:()=>void run(async()=>{await linkedCommand({op:'external',id:(await id()).slice(7),reveal:false});},false)},
    {label:'Reveal in Explorer',run:()=>void run(async()=>{await linkedCommand({op:'external',id:(await id()).slice(7),reveal:true});},false)},
    {label:'Copy path',run:()=>void run(async()=>{
      const result=await linkedCommand<{path:string}>({op:'location',id:(await id()).slice(7)});
      await native('clipboardWrite',null,result.path);
    },false)},
    {label:'Copy resource link',run:()=>void run(async()=>{await copyResources([await id()],'links',null,snapshot?.path);},false)},
  ];
  const [referenceResource,setReferenceResource]=useState<{id:string;title:string;type?:string}>();
  const duplicateResources=(ids:string[])=>{
    if(!snapshot||!ids.length||ids.some(id=>id.startsWith('linked:')))return;
    void run(async()=>{
      await transfer({op:'duplicate',ids,workspace:snapshot.path});
      setNotice('Duplication queued · see Activity');
    });
  };
  const openReference:OpenReference=async(resource,locator)=>{
    await openNote(resource.id);
    if(!locator||resource.id.startsWith('linked:'))return;
    for(let attempt=0;attempt<8;attempt++){
      const note=session.get(resource.id);
      if(!note||String(note.revision)!==locator.revision||session.dirty(resource.id)){
        setNotice('The saved occurrence changed. Opened the source without selecting it.');
        return;
      }
      const pane=[...document.querySelectorAll<HTMLElement>('[data-note-id]')].find(node=>node.dataset.noteId===resource.id);
      const editor=(pane?.querySelector('.tiptap') as (HTMLElement&{editor?:import('@tiptap/core').Editor})|null)?.editor;
      if(editor&&!editor.isDestroyed){
        if(!focusReference(editor,locator.path,locator.targetId))setNotice('The saved occurrence could not be selected.');
        return;
      }
      await new Promise(resolve=>setTimeout(resolve,30));
    }
    setNotice('The saved occurrence could not be selected.');
  };
  const resourceMenu=useStableEvent((id:string,event:MouseEvent<HTMLElement>|KeyboardEvent<HTMLElement>,forced?:{ids:string[];file?:boolean;pinned?:boolean})=>{
    if(busy||queryBusy)return;
    const inEditor=panes.includes(id);const next=forced??(inEditor?{ids:[id]}:contextSelection(selection.state,order,id));if(!inEditor&&!forced)selection.context(id);
    let source:HTMLElement|undefined;
    if(inEditor||forced||event.type==='click')source=event.currentTarget;
    else if('key' in event&&event.target instanceof HTMLElement)source=event.target;
    else {
      const focused=document.activeElement;
      source=focused instanceof HTMLElement&&event.currentTarget.contains(focused)&&focused.contains(event.target as Node)
        ?focused:event.currentTarget.querySelector<HTMLButtonElement>('[data-row-open]')??undefined;
    }
    const actions:ContextAction[]=[];
    const hasLinked=next.ids.some(resource=>resource.startsWith('linked:'));
    if(!inEditor&&!forced&&criteria.view==='trash'){showMenu(`${next.ids.length} trashed resources`,event,[{label:'Restore resources',run:()=>lifecycleChange(next.ids,'restore')},{label:'Permanently delete…',icon:Trash2,destructive:true,run:()=>lifecycleChange(next.ids,'purge')},{label:'Select this page',run:selection.all}],source);return;}
    const isFile=forced?.file||page.items.find(item=>item.id===id)?.kind==='file';
    if(next.ids.length===1&&isFile)actions.push({label:'Open external copy',run:()=>void run(async()=>{setNotice(await native('open',id));},false)},{label:'Reveal prepared copy',run:()=>void run(async()=>{setNotice(await native('reveal',id));},false)});
    const workspace=snapshot?.path;
    if(workspace&&next.ids.length<=16&&!hasLinked&&(forced?.file&&next.ids.length===1||next.ids.every(id=>page.items.some(row=>row.id===id&&row.kind==='file')))){
      actions.push({label:'Prepare Explorer drag…',run:()=>setDragExport({ids:next.ids,workspace})});
    }
    const renameId=renameTarget(next.ids);
    if(renameId)actions.push({label:'Rename…',hint:inEditor||forced?undefined:'F2',run:()=>renameResource(renameId)});
    if(next.ids.length===1)actions.push({label:isFile?'Open file':'Open note',icon:BookOpen,run:()=>openNote(id,false,true)},{label:'Open beside',icon:PanelRight,run:()=>openNote(id,true,true)});
    if(!hasLinked)actions.push({label:'Duplicate resources',hint:inEditor?undefined:'Ctrl+D',run:()=>duplicateResources(next.ids)});
    if(next.ids.length===1)actions.push({label:'Used in / links…',run:()=>void media<{id:string;title:string;kind:string}[]>({op:'summaries',ids:[id]}).then(([resource])=>{
      if(resource)setReferenceResource({id:resource.id,title:resource.title,type:resource.kind});
    }).catch(error=>setError(String(error)))});
    actions.push({label:'Copy resource references',hint:'Ctrl+C',run:()=>void run(async()=>{await copyResources(next.ids,'copy',collection,snapshot?.path);setNotice('Resource identities copied');},false)},{label:'Copy resource links',run:()=>void run(async()=>{await copyResources(next.ids,'links',collection,snapshot?.path);setNotice('Resource links copied');},false)});
    // A split pane can show a note opened outside the collection behind it.
    const ownsMembership=collection&&(!inEditor||noteDetails.get(id)?.collections.some(member=>member.id===collection));
    if(ownsMembership)actions.push({label:'Cut memberships',hint:inEditor?undefined:'Ctrl+X',run:()=>void run(async()=>{await copyResources(next.ids,'cut',collection,snapshot?.path);setNotice('Memberships marked for move');},false)});
    actions.push({label:'Assign tags…',run:()=>setTagging([...next.ids])},{label:next.ids.every(id=>forced?.pinned??resourceDetails.get(id)?.pinned)?'Unpin resources':'Pin resources',run:()=>metadata({op:'pin',ids:next.ids,value:!next.ids.every(id=>forced?.pinned??resourceDetails.get(id)?.pinned)})});
    if(!hasLinked)actions.push({label:'Move to Trash…',icon:Trash2,destructive:true,run:()=>lifecycleChange(next.ids,'trash')},{label:'Export selected resources…',run:()=>showTransfer({op:'export',ids:next.ids})},{label:'Export selected archive…',run:()=>showTransfer({op:'archiveSelection',ids:next.ids})});
    if(hasLinked)actions.push({label:'Export relationship data…',run:()=>showTransfer({op:'export',ids:next.ids,format:'graph'})});
    if(next.ids.every(id=>id.startsWith('linked:')))actions.push({label:'Export current Markdown files…',run:()=>showTransfer({op:'export',ids:next.ids,format:'original'})});
    actions.push({label:`Add ${next.ids.length===1?(hasLinked?'resource':'note'):next.ids.length+(hasLinked?' resources':' notes')} to collection…`,icon:FolderPlus,separator:true,run:()=>organize(next.ids,'add')});
    if(ownsMembership)actions.push({label:'Move to collection…',icon:FolderInput,run:()=>organize(next.ids,'move')},{label:'Remove from this collection…',icon:FolderMinus,run:()=>organize(next.ids,'remove')});
    if(!inEditor&&!forced)actions.push({label:'Select this page',icon:CheckSquare,separator:true,hint:'Ctrl+A',run:selection.all},{label:'Clear selection',run:selection.clear});
    showMenu(`${next.ids.length} selected ${next.ids.length===1?'note':'notes'}`,event,actions,source);
  });
  const collectionMenu=(c:Collection,event:MouseEvent<HTMLElement>|KeyboardEvent<HTMLElement>)=>showMenu(c.name,event,[{label:'Open collection',icon:FolderOpen,run:()=>selectCollection(c.id)},{label:c.pinned?'Unpin collection':'Pin collection',icon:Pin,run:()=>metadata({op:'pinCollection',id:c.id,value:!c.pinned})},{label:'New note here',icon:Plus,run:()=>createNote(c.id)},{label:'New child collection',icon:FolderPlus,run:()=>setForm({name:'',parentId:c.id})},{label:'Export collection archive…',run:()=>showTransfer({op:'archiveSelection',collection:c.id})},{label:'Rename or move collection…',icon:Pencil,separator:true,run:()=>manage(c)},{label:'Delete hierarchy…',run:()=>deleteCollection(c,false)},{label:'Delete hierarchy and Trash exclusive resources…',run:()=>deleteCollection(c,true)}],event.currentTarget.closest('[data-collection-id]')?.querySelector<HTMLElement>('[data-collection-open]')??event.currentTarget);
  const backgroundMenu=(event:MouseEvent<HTMLElement>|KeyboardEvent<HTMLElement>)=>{if(queryBusy)return;showMenu(activeCollection?.name??criteria.tagName??(criteria.view?.startsWith('source:')?'Linked source results':criteria.view==='trash'?'Trash':criteria.view==='pinned'?'Pinned':criteria.view==='recent'?'Recents':'Library'),event,[{label:'New note',icon:Plus,run:()=>createNote()},{label:collection?'New child collection':'New collection',icon:FolderPlus,run:()=>setForm({name:'',parentId:collection})},...(activeCollection?[{label:'Export collection archive…',run:()=>showTransfer({op:'archiveSelection',collection:activeCollection.id})},{label:'Rename or move collection…',icon:Pencil,run:()=>manage(activeCollection)}]:[]),{label:'Paste resources here',disabled:!collection,run:()=>void run(async()=>{await pasteResources(collection,snapshot?.path);await refresh();setNotice('Memberships pasted');})},{label:'Select this page',icon:CheckSquare,disabled:!order.length,separator:true,run:selection.all},{label:'Refresh',icon:RefreshCw,run:()=>void run(()=>refresh(isFiltered(criteria)))}]);};
  const pickSelection=selection.pick;
  const activate=useStableEvent((id:string,event:PickModifiers)=>{if(busy||queryBusy)return;pickSelection(id,event,criteria.view==='trash');if(criteria.view==='trash')return;if(!event.ctrlKey&&!event.metaKey&&!event.shiftKey)openNote(id,preferencesRef.current.openBeside);});
  const rowPick=useStableEvent((id:string,event:PickModifiers,checkbox:boolean=false)=>{if(!busy&&!queryBusy)selection.pick(id,event,checkbox);});
  const rowOpen=useStableEvent((id:string,beside:boolean=false)=>{if(!busy&&!queryBusy&&criteria.view!=='trash')openNote(id,beside);});
  const clearDragHighlight=()=>{const node=dragHighlight.current;if(node){delete node.dataset.drop;delete node.dataset.dropState;delete node.dataset.dropIntent;}dragHighlight.current=undefined;};
  const dragTarget=(data:InternalDrag,point:DragPoint,under:Element|null)=>{
    const editorTarget=data.collectionId?undefined:editorDropTarget(under);
    const node=(editorTarget?.editor.view.dom??under?.closest<HTMLElement>(data.collectionId?'[data-collection-id],[data-collection-root]':'[data-collection-id],[data-pin-drop],[data-tag-drop],[data-pane-drop],[data-session-pane],[data-trash-drop]'))??undefined;
    let reason='',label='Choose a collection, tag, Pins or pane';
    if(data.workspace!==snapshot?.path)reason='Workspace changed. Start the drag again.';
    else if(!node)reason='This area cannot accept this drag';
    else if(data.collectionId){
      label=node.dataset.collectionId?'Move collection into '+(snapshot?.collections.find(c=>c.id===node.dataset.collectionId)?.name??'collection'):'Move collection to Top level';
      const item=snapshot?.collections.find(c=>c.id===data.collectionId);let parent:string|null|undefined=node.dataset.collectionId;const seen=new Set<string>();
      while(parent&&!seen.has(parent)){if(parent===data.collectionId){reason='A collection cannot move into itself or its descendants';break;}seen.add(parent);parent=snapshot?.collections.find(c=>c.id===parent)?.parentId;}
      if(!reason&&item?.parentId===(node.dataset.collectionId??null))reason='This collection is already under that parent';
    }else if(node.hasAttribute('data-trash-drop')){
      label='Move '+data.title+' to Trash · confirmation required';
      if(!data.canTrash||criteria.view==='trash')reason='Only managed Library notes can be dropped in Trash.';
      else if(busy||queryBusy)reason='Wait for the Library to finish updating.';
    }else if(editorTarget){
      label='Insert resource links here';
      if(!canInsertDrop(editorTarget))reason='Resource links require an editable managed note';
    }else if(node.dataset.paneDrop!==undefined||node.dataset.sessionPane){
      label='Open '+data.title+' in this pane';
      if(data.ids.length!==1)reason='Drop one resource onto a pane';
      else if(panes.includes(data.ids[0]))reason='This note is already visible. Use its Arrange handle to move it.';
    }
    else if(node.dataset.pinDrop)label='Pin '+(data.ids.length===1?data.title:data.ids.length+' resources');
    else if(node.dataset.tagDrop)label='Assign tag to '+(data.ids.length===1?data.title:data.ids.length+' resources');
    else if(node.dataset.collectionId){
      label=(point.shiftKey?'Move ':'Add ')+(data.ids.length===1?data.title:data.ids.length+' resources')+' '+(point.shiftKey?'to ':'to collection ')+(snapshot?.collections.find(c=>c.id===node.dataset.collectionId)?.name??'');
      if(node.dataset.collectionId===data.source)reason='Already in the source collection. Choose another collection.';
      else if(point.shiftKey&&!data.source)reason='Move requires a source collection. Release Shift to add from Library.';
    }
    return {node,reason,label,editorTarget};
  };
  const internalDrag=usePointerDrag<InternalDrag>({
    label:data=>data.title,
    start:data=>{setDragging(data);setDragLabel(data.title+' · choose a destination');setDropError('');},
    move:(data,point)=>{
      const under=document.elementFromPoint(point.x,point.y),category=under?.closest<HTMLElement>('[data-companion-target]');
      if(category){const view=category.dataset.companionTarget as CompanionView;hoverDiscovery.enter(view,point.x,point.y,'Pause to show '+view,()=>setDragCompanion(view));}else{hoverDiscovery.clear();setDragDiscovery('');}
      const {node,reason,label,editorTarget}=dragTarget(data,point,under);if(dragHighlight.current!==node)clearDragHighlight();
      if(node){dragHighlight.current=node;node.dataset.dropState=reason?'invalid':'valid';node.dataset.dropIntent=reason||label;if(!reason)node.dataset.drop='true';else delete node.dataset.drop;}
      if(editorTarget&&!reason)editorDropCaret.show(editorTarget,point.x,point.y);else editorDropCaret.clear();
      internalDrag.feedback(reason||label,!!reason);setDragLabel(reason||label);
    },
    drop:(data,point)=>{
      const {node:target,reason,editorTarget}=dragTarget(data,point,document.elementFromPoint(point.x,point.y));if(reason||!target){setDropError(reason||'Drop was not applied');return;}
      if(data.collectionId){const item=snapshot?.collections.find(c=>c.id===data.collectionId);if(item)void run(async()=>{await command({kind:'updateCollection',id:item.id,name:item.name,parentId:target.dataset.collectionId??null});await refresh();setNotice('Collection parent updated');});return;}
      if(editorTarget){
        try{
          const anchor=captureEditorDrop(editorTarget,point.x,point.y);
          void media<{id:string;title:string;kind:string}[]>({op:'summaries',ids:data.ids}).then(rows=>{
            if(rows.length!==data.ids.length)throw new Error('One or more resources are unavailable');
            insertDroppedLinks(anchor,rows.map(row=>({id:row.id,title:row.title,type:row.kind??'note'})));
          }).catch(error=>setDropError(String(error))).finally(anchor.dispose);
        }catch(error){setDropError(String(error));}
        return;
      }
      if(target.hasAttribute('data-trash-drop')){lifecycleChange(data.ids,'trash');return;}
      if(target.dataset.pinDrop){metadata({op:'pin',ids:data.ids,value:true});return;}
      if(target.dataset.tagDrop){metadata({op:'tagging',ids:data.ids,tag:target.dataset.tagDrop,add:true});return;}
      if(target.dataset.sessionPane){const index=journeys.panes.findIndex(p=>p.paneId===target.dataset.sessionPane);if(index>=0)openNote(data.ids[0],false,true,index);return;}
      if(target.dataset.paneDrop!==undefined){const index=Number(target.dataset.paneDrop);if(index<panes.length)openNote(data.ids[0],false,true,index);else openNote(data.ids[0],true,true);return;}
      const dest=target.dataset.collectionId;if(!dest)return;
      void run(async()=>{await command({kind:'bulkMembership',ids:data.ids,add:dest,remove:point.shiftKey?data.source:null});selection.clear();await refresh();setNotice('Collection memberships updated');});
    },
    end:()=>{editorDropCaret.clear();clearDragHighlight();hoverDiscovery.clear();setDragDiscovery('');setDragCompanion(undefined);setDragging(undefined);setDragLabel('');},
  },snapshot?.path);
  const startResourceDrag=useStableEvent((id:string,event:React.PointerEvent<HTMLElement>)=>{
    if(busy||queryBusy||criteria.view==='trash')return;
    const ids=selection.state.ids.includes(id)?[...selection.state.ids]:[id];
    const title=ids.length===1?(page.items.find(item=>item.id===id)?.title??noteMetadataRef.current.get(id)?.title??event.currentTarget.textContent?.trim()??'Resource'):ids.length+' resources';
    const fromLibrary=!!event.currentTarget.closest('.next-resource');
    const canTrash=fromLibrary&&ids.every(id=>page.items.some(item=>item.id===id&&!id.startsWith('linked:')&&(!item.kind||item.kind==='note')));
    internalDrag.begin(event,{ids,source:fromLibrary?collection:null,canTrash,title,workspace:snapshot?.path??''});
  });
  const startCollectionDrag=useStableEvent((id:string,event:React.PointerEvent<HTMLElement>)=>{if(!busy)internalDrag.begin(event,{ids:[],source:null,collectionId:id,title:snapshot?.collections.find(c=>c.id===id)?.name??'Collection',workspace:snapshot?.path??''});});
  const [renaming,setRenaming]=useState<Note|null>(null);
  const renameTarget=(ids:string[])=>ids.length===1&&!ids[0].startsWith('linked:')?ids[0]:undefined;
  const renameResource=(id:string)=>void run(async()=>{setRenaming(await command<Note>({kind:'read',id}));});
  const listKeys=(event:KeyboardEvent<HTMLElement>)=>{
    if(busy||queryBusy||event.defaultPrevented||event.nativeEvent.isComposing||event.keyCode===229||event.altKey||!listShortcutTarget(event.target))return;
    const row=(event.target as Element).closest<HTMLElement>('[data-resource-id]');
    const id=row?.dataset.resourceId??selection.state.focus;
    if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10')){event.preventDefault();if(row&&id)resourceMenu(id,event);else backgroundMenu(event);return;}
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='a'){event.preventDefault();event.stopPropagation();selection.all();return;}
    if((event.ctrlKey||event.metaKey)&&!event.shiftKey&&event.key.toLowerCase()==='d'&&criteria.view!=='trash'){
      const {ids}=id?contextSelection(selection.state,order,id):selection.state;
      if(ids.length&&ids.every(id=>!id.startsWith('linked:'))){event.preventDefault();duplicateResources(ids);}
      return;
    }
    const clipboardKey=event.key.toLowerCase();
    if((event.ctrlKey||event.metaKey)&&criteria.view!=='trash'&&
      (clipboardKey==='c'||(collection&&(clipboardKey==='x'||clipboardKey==='v')))){
      event.preventDefault();
      void run(async()=>{
        if(clipboardKey==='v'){
          await pasteResources(collection,snapshot?.path);
          await refresh();
          setNotice('Memberships pasted');
        }else{
          const ids=selection.state.ids.length?selection.state.ids:id?[id]:[];
          await copyResources(ids,clipboardKey==='x'?'cut':'copy',collection,snapshot?.path);
          setNotice(clipboardKey==='x'?'Memberships marked for move':'Resource identities copied');
        }
      },false);
      return;
    }
    if(event.key==='F2'&&id&&criteria.view!=='trash'){
      const target=renameTarget(contextSelection(selection.state,order,id).ids);
      if(target){event.preventDefault();selection.context(target);renameResource(target);}
      return;
    }
    if(event.key==='Delete'&&id){
      const {ids}=contextSelection(selection.state,order,id);
      if(criteria.view!=='trash'&&ids.some(target=>target.startsWith('linked:')))return;
      event.preventDefault();
      lifecycleChange(ids,criteria.view==='trash'?'purge':'trash');
      return;
    }
    if(event.ctrlKey||event.metaKey){if(!event.shiftKey)return;}
    if(event.key==='ArrowDown'||event.key==='ArrowUp'||event.key==='Home'||event.key==='End'){
      event.preventDefault();event.stopPropagation();const index=order.indexOf(id??order[0]);const direction=event.key==='Home'?-order.length:event.key==='End'?order.length:event.key==='ArrowDown'?1:-1;
      selection.move(direction,event);requestAnimationFrame(()=>focusRow(order[Math.max(0,Math.min(order.length-1,index+direction))]));
    }else if(event.key===' '&&id){event.preventDefault();selection.pick(id,event,true);}
    else if(event.key==='Enter'&&id&&criteria.view!=='trash'){event.preventDefault();openNote(id,false,true);}
  };
  const navigateBrowser=(next:Screen)=>void run(async()=>{setHelp(false);setHighlightsOpen(false);setMenu(null);selection.clear();setPanes([]);setScreen(next);requestAnimationFrame(()=>mainElement.current?.querySelector<HTMLElement>('input,button')?.focus({preventScroll:true}));});
  const toggleResourcePin=useStableEvent((id:string)=>metadata({op:'pin',ids:[id],value:!resourceDetails.get(id)?.pinned}));
  const tagChanged=(updated?:Tag)=>{if(updated&&criteriaRef.current.tag===updated.id)changeCriteria({...criteriaRef.current,tag:updated.name?updated.id:undefined,tagName:updated.name||undefined});setOrgVersion(v=>v+1);void refresh();};
  const openWorkspace=()=>void run(async()=>{const path=await open({directory:true,multiple:false,title:'Open Vaultor Next workspace'});if(path&&!Array.isArray(path))await switchWorkspace(path);});
  const arrangePin:ArrangePin=(source,target,after)=>{
    if(!snapshot||operating.current)return;
    const key=(item:typeof source)=>({id:item.id,collection:item.kind==='collection'});
    void run(async()=>{
      await org({op:'arrangePin',workspace:snapshot.path,source:key(source),target:key(target),after});
      setOrgVersion(version=>version+1);
    },false);
  };
  const companionShortcut=(item:{id:string;title:string;source?:string;path?:string;kind?:string},pinned=false,arrangement?:PinArrangement)=><SidebarShortcut {...arrangement?.attributes} data-internal-drag-source={!item.source||undefined} onPointerDown={event=>{if(!item.source&&(event.target as Element).closest(".sidebar-shortcut-open"))startResourceDrag(item.id,event);}} key={item.id} title={item.title} description={item.path??(pinned?'Pinned resource':'Recently opened')} icon={item.source?FileText:resourceKind(item.kind??'note').icon} isActive={panes.includes(item.id)} onClick={()=>item.source?openLinked({op:'openId',id:item.id.slice(7)}):openNote(item.id,undefined,false,undefined,item.kind)} actions={<div className="browse-row-actions">{arrangement?.grip}<LibraryPopover className="browse-icon-button" label={'Actions for '+item.title} trigger={<MoreHorizontal size={14}/>} menu>{close=><><button onClick={()=>{close();if(item.source)openLinked({op:'openId',id:item.id.slice(7)},true);else openNote(item.id,true);}}>Open beside</button>{pinned&&<button onClick={()=>{close();metadata({op:'pin',ids:[item.id],value:false});}}>Unpin resource</button>}</>}</LibraryPopover></div>}/>;
  const commandTargets=panes.length?(external.get(panes[activePane])?[]:[panes[activePane]]):screen==='resources'&&criteria.view!=='trash'?selection.state.ids:[];
  const pinCommandTargets=panes.length?[panes[activePane]]:commandTargets;
  const [inspectorWorkspace,setInspectorWorkspace]=useState<string>();
  const [inspectorView,setInspectorView]=useState<'writing'|'highlights'>('writing');
  const [inspectorHost,setInspectorHost]=useState<HTMLDivElement|null>(null);
  const inspectorOrigin=useRef<HTMLElement|null>(null);
  const inspectorTrigger=useRef<HTMLButtonElement>(null);
  const noteHighlightsTrigger=useRef<HTMLButtonElement>(null);
  const currentManagedNote=panes[activePane]?session.get(panes[activePane]):undefined;
  const inspectorNote=snapshot&&!preferences.focusMode
    &&currentManagedNote?.kind!=='file'?currentManagedNote:undefined;
  const inspectorOpen=Boolean(inspectorNote&&!highlightsOpen&&inspectorWorkspace===snapshot?.path);
  const writingInspector=inspectorOpen&&inspectorView==='writing';
  const noteHighlightsInspector=inspectorOpen&&inspectorView==='highlights';
  useEffect(()=>{setInspectorWorkspace(undefined);},[snapshot?.path]);
  const showInspector=(view:'writing'|'highlights')=>{
    if(!inspectorNote||!snapshot)return;
    if(!inspectorOpen||inspectorView!==view)inspectorOrigin.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
    setHighlightsOpen(false);
    setInspectorView(view);
    setInspectorWorkspace(snapshot.path);
  };
  const closeInspector=()=>{
    setInspectorWorkspace(undefined);
    requestAnimationFrame(()=>{
      const original=inspectorOrigin.current;
      const activeEditor=mainElement.current?.querySelector<HTMLElement>('.workspace-pane-slot[data-focused=true]:not([hidden]) .tiptap');
      const originalPane=original?.closest('.workspace-pane-slot');
      const visible=original?.isConnected&&original.getClientRects().length>0
        &&(!originalPane||originalPane.getAttribute('data-focused')==='true');
      focusWithoutScroll(visible?original:activeEditor??(inspectorView==='highlights'?noteHighlightsTrigger.current:inspectorTrigger.current));
    });
  };
  const openInspector=()=>showInspector('writing');
  const toggleInspector=()=>{if(writingInspector)closeInspector();else openInspector();};

  const desktopCommands:DesktopCommand[]=commandDefinitions.map(([id,label])=>({id,label,enabled:id==='writingInspector'?Boolean(inspectorNote):id==='back'?canNavigateBack:id==='forward'?canNavigateForward:id==='previousPane'||id==='nextPane'?panes.length>1:id==='split'?panes.length>0&&panes.length<preferences.maxVisiblePanes:id==='pinResource'?pinCommandTargets.length>0:['assignTags','exportResource'].includes(id)?commandTargets.length>0:!['split','closePane'].includes(id)||panes.length>0,run:()=>{switch(id){case 'writingInspector':toggleInspector();break;case 'workspace':openWorkspace();break;case 'assignTags':setTagging([...commandTargets]);break;case 'pinResource':metadata({op:'pin',ids:pinCommandTargets,value:true});break;case 'exportResource':showTransfer({op:'export',ids:commandTargets});break;case 'palette':setPalette(true);break;case 'settings':setSettingsOpen(true);break;case 'library':changeCriteria(defaultCriteria);selectCollection(null);break;case 'collections':case 'tags':case 'sources':navigateBrowser(id);break;case 'pinned':case 'recent':case 'trash':browseOrganization(id);break;case 'new':createNote();break;case 'search':focusSearch();break;case 'previousPane':case 'nextPane':{if(panes.length>1){const index=(activePane+(id==='nextPane'?1:-1)+panes.length)%panes.length;navigation.activate(journeys.panes[index].paneId,true);setActivePane(index);}break;}case 'previousSession':case 'nextSession':{void run(()=>navigation.cycleSession(id==='nextSession'?1:-1));break;}case 'back':moveHistory(-1);break;case 'forward':moveHistory(1);break;case 'help':toggleHelp();break;case 'split':if(panes[activePane])openRemembered(panes[activePane],true);break;case 'closePane':if(panes.length)closePane(activePane);break;}}}));
  const invokeShortcut=useStableEvent((event:globalThis.KeyboardEvent)=>{if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.getModifierState?.('AltGraph')||document.querySelector('[role=dialog],[role=alertdialog],[role=menu],.library-popover'))return;const resolved=shortcut(event);if(!resolved)return;const found=desktopCommands.find(c=>c.enabled!==false&&binding(c.id,preferences)===resolved);if(!found)return;event.preventDefault();found.run();});
  useEffect(()=>{window.addEventListener('keydown',invokeShortcut);return()=>window.removeEventListener('keydown',invokeShortcut);},[invokeShortcut]);
  useEffect(()=>{if(!preferences.autoCompanion)return;const next:CompanionView=!panes.length&&selection.state.ids.length?'collections':panes.length?(external.get(panes[activePane])?'sources':'sessions'):screen==='collections'?'collections':screen==='tags'||criteria.tag?'tags':screen==='sources'?'sources':collection?'collections':'shortcuts';setCompanion(next);},[preferences.autoCompanion,panes,activePane,external,screen,collection,criteria.tag,criteria.view,selection.state.ids.length]);
  useWorkspaceStartup(snapshot?.path,preferencesReady,async(path,isCurrent)=>{const state=snapshot;if(!state||state.path!==path)return;setSessionReady(false);const saved=preferencesRef.current.restoreSession?decodeSession(state.settings.session):undefined;const ids:string[]=[];if(saved){browserMemories.current=saved.browsers??{};setCompanionScroll(Object.fromEntries(Object.entries(saved.companionScroll??{}).filter(([,top])=>Number.isFinite(top)&&top>=0&&top<=1e7)));if(saved.history){historyMove.current=true;setHistory(saved.history);}if(saved.remembered)setNoteMetadata(new Map(saved.remembered.map(r=>[r.id,{title:r.title,source:r.source,path:r.path}])));setScreen(saved.browse.screen);currentCollection.current=saved.browse.collection&&state.collections.some(c=>c.id===saved.browse.collection)?saved.browse.collection:null;setCollection(currentCollection.current);criteriaRef.current=saved.browse.criteria;setCriteria(saved.browse.criteria);setSidebarOpen(saved.sidebar);setActivePane(saved.activePane);if(['shortcuts','collections','tags','sources','sessions','pins','recent'].includes(saved.companion))setCompanion(saved.companion==='pins'||saved.companion==='recent'?'shortcuts':saved.companion as CompanionView);for(const entry of saved.documents){try{if(entry.source){const doc=await linkedCommand<LinkedDocument>({op:'openId',id:entry.id.slice(7)});if(doc.draft){setNotice('Protected linked draft awaits Recovery review');continue;}if(!isCurrent())return;external.adopt(doc);setNoteMetadata(old=>new Map(old).set(doc.id,{title:doc.title,source:doc.sourceId,path:doc.path}));ids.push(doc.id);}else{const opened=await media<{note:Note;draft:boolean}>({op:'open',id:entry.id});if(opened.draft){setNotice('Protected draft awaits Recovery review');continue;}if(!isCurrent())return;session.adopt(opened.note);ids.push(entry.id);}}catch{setNotice('Some previous documents are unavailable; originals were not changed.');}}const restoredPage=await requestPage(currentCollection.current,null,saved.browse.criteria);if(!isCurrent())return;setPage(restoredPage);}else{setSidebarOpen(preferencesRef.current.sidebarOpen);setScreen(preferencesRef.current.startup==='library'?'resources':preferencesRef.current.startup);}if(isCurrent()){setPanes(ids);if(saved?.journeys&&decodeJourneys(saved.journeys)){const receipt=decodeJourneys(saved.journeys)!;navigation.restore(receipt.panes.filter(p=>ids.includes(p.id)).slice(0,preferencesRef.current.maxVisiblePanes),receipt.activePaneId,receipt.positions,receipt.sessions);}setPaneSizes(restorePaneWeights(navigation.snapshot().panes.map(p=>p.slotId??p.paneId),saved?.weights,saved?.ratio));setActivePane(Math.min(saved?.activePane??0,Math.max(0,navigation.snapshot().panes.length-1)));setSessionReady(true);}},e=>{setError(String(e));setSessionReady(true);});
  sessionValue.current={version:1,companionScroll,history,remembered:[...noteMetadata].map(([id,meta])=>({id,...meta})),browsers:browserMemories.current,journeys:navigation.exportSession(),documents:panes.map(id=>{const doc=external.get(id);return doc?{id,source:doc.sourceId,path:doc.path}:{id};}),activePane,weights:sizes,ratio:Math.round((sizes[0]??.5)*100),browse:{screen,collection,criteria},sidebar:sidebarOpen,companion:chosenCompanion};

  const sessionKey=JSON.stringify(sessionValue.current);
  useEffect(()=>{if(!sessionReady)return;const timer=setTimeout(()=>void persistSession().catch(e=>setError(String(e))),700);return()=>clearTimeout(timer);},[sessionKey,sessionReady,persistSession]);
  const saveFailure=session.saveFailure();
  const surfaceError=(error&&panes.some(id=>external.error(id)===error)?'':error)||journeys.issue?.message||'';
  const toggleHighlightsView=()=>{if(highlightsOpen)closeHighlights();else {setHelp(false);closePreview();setHighlightsOpen(true);}};
  const toggleNoteHighlights=()=>{if(noteHighlightsInspector)closeInspector();else showInspector('highlights');};
  return <div data-pointer-drag-owner className="next-shell" data-notes={panes.length>0} data-sidebar={sidebarOpen&&!preferences.focusMode} data-focus-mode={preferences.focusMode} data-trash-drag={dragging?.canTrash||undefined} style={{'--next-sidebar-width':preferences.sidebarWidth+'px'} as CSSProperties} data-ready={!!snapshot} data-session-ready={sessionReady} data-total={page.total}>
    {dropError&&<div className="organization-drop-status" role="alert"><span>{dropError}</span><button aria-label="Dismiss drop message" onClick={()=>setDropError('')}>×</button></div>}
    {explorerDrag&&<div className="next-explorer-drop" role="status">Drop files or folders to review managed import · originals stay untouched</div>}
    {dragLabel&&<div className="next-drag-status" role="status">{dragDiscovery||dragLabel}</div>}
    <div className="next-desktop-body">
      {dragLabel&&<div className="next-drop-destinations" aria-label="Drop destinations">
        {dragging?.collectionId?<div data-collection-root>Top level</div>:<>
          {Array.from({length:Math.min(preferences.maxVisiblePanes,panes.length+1)},(_,i)=>
            <div key={i} data-pane-drop={i}>Open in pane {i+1}{i>=panes.length?' · available':' · replace selected view'}</div>)}
          {dragging?.canTrash&&(!sidebarOpen||preferences.focusMode)&&
            <div data-trash-drop><Trash2 size={16} aria-hidden="true"/> Move to Trash</div>}
        </>}
      </div>}
      <SidebarFrame externalToggle floating={preferences.sidebarMode==='floating'} open={sidebarOpen&&!preferences.focusMode} focusMode={preferences.focusMode} pinned={preferences.sidebarMode!=='floating'} onReveal={()=>setSidebarOpen(true)} onHide={()=>setSidebarOpen(false)} onToggle={()=>setSidebarOpen(v=>!v)}><div className="next-sidebar">
      <div className="sidebar-primary"><button className="sidebar-nav" onClick={focusSearch}><Search size={16}/>Search workspace<span className="next-key-hint">{binding('search',preferences)}</span></button><button className="sidebar-nav" onClick={()=>{changeCriteria(defaultCriteria);selectCollection(null);}} aria-current={!panes.length&&screen==='resources'&&collection===null&&!criteria.tag&&(!criteria.view||criteria.view==='library')?'page':undefined}><Library size={17}/>Library</button><button className="sidebar-nav" onClick={()=>browseOrganization('recent')} aria-current={!panes.length&&screen==='resources'&&criteria.view==='recent'?'page':undefined}><Clock size={16}/>Recent</button><button className="sidebar-nav" onClick={()=>navigateBrowser('collections')} aria-current={!panes.length&&(screen==='collections'||screen==='resources'&&!!collection)?'page':undefined}><FolderOpen size={16}/>Collections</button><button data-pin-drop="true" className="sidebar-nav" onClick={()=>browseOrganization('pinned')} aria-current={!panes.length&&screen==='resources'&&criteria.view==='pinned'?'page':undefined}><Pin size={16}/>Pinned</button><button className="sidebar-nav" onClick={()=>navigateBrowser('tags')} aria-current={!panes.length&&(screen==='tags'||screen==='resources'&&!!criteria.tag)?'page':undefined}><Tags size={16}/>Tags</button><button className="sidebar-nav" onClick={()=>navigateBrowser('sources')} aria-current={!panes.length&&screen==='sources'?'page':undefined}><FolderInput size={16}/>Linked sources</button><button data-trash-drop className="sidebar-nav" onClick={()=>browseOrganization('trash')} aria-current={!panes.length&&screen==='resources'&&criteria.view==='trash'?'page':undefined}><Trash2 size={16}/>Trash</button>{snapshot&&<ReviewButton sidebar resource={null} workspace={snapshot.path} source={nextReviewSource} onOpen={()=>setInbox(null)}/>}<div className="next-primary-actions"><button className="next-sidebar-create" disabled={busy} onClick={()=>createNote()}><Plus size={16}/>New note</button><TransferControls collection={collection} collections={snapshot?.collections??[]} barrier={(action,onFailure)=>run(action,true,onFailure)} switchWorkspace={switchWorkspace} committed={()=>void refresh(false).catch(e=>setError(String(e)))}/></div>
      <button className="next-sidebar-collapse" aria-label="Collapse sidebar" onClick={()=>setSidebarOpen(false)}><PanelRight size={15}/></button></div><CompanionNavigator scroll={companionScroll} onScroll={(view,top)=>setCompanionScroll(old=>({...old,[view]:top}))} auto={preferences.autoCompanion} toggleAuto={()=>savePreferences({...preferences,autoCompanion:!preferences.autoCompanion})} view={companion} choose={view=>{setCompanion(view);savePreferences({...preferences,autoCompanion:false});}}><section id="next-category-panel-collections" role="tabpanel" aria-labelledby="next-category-collections" hidden={companion!=='collections'} className="next-sidebar-navigation"><div className="next-section"><span>Collections</span><button aria-label="New collection" disabled={busy} onClick={()=>setForm({name:'',parentId:collection})}><Plus size={16}/></button></div>
      {companion==='collections'&&<CollectionTree drag={startCollectionDrag} limit={12} collections={snapshot?.collections??[]} selected={collection} select={selectCollection} menu={collectionMenu}/>}<button onClick={()=>navigateBrowser('collections')}>Browse all collections</button>

</section>
<section id="next-category-panel-tags" role="tabpanel" hidden={companion!=='tags'} className="next-sidebar-navigation"><button onClick={()=>navigateBrowser('tags')}>Browse all tags</button>{companion==='tags'&&<TagBrowser compact choose={tag=>browseOrganization('library',tag)} revision={orgVersion} changed={updated=>{if(updated&&criteriaRef.current.tag===updated.id)changeCriteria({...criteriaRef.current,tag:updated.name?updated.id:undefined,tagName:updated.name||undefined});setOrgVersion(v=>v+1);void refresh();}}/>}</section><section id="next-category-panel-sources" role="tabpanel" aria-labelledby="next-category-sources" hidden={companion!=='sources'} className="next-sidebar-navigation">      <LinkedSources key={snapshot?.path} drag={startResourceDrag} searchSource={searchLinkedSource} fileMenu={attachedSourceActions} sources={sources} active={external.get(panes.at(-1)??'')?external.get(panes.at(-1)!)!.sourceId+':'+external.get(panes.at(-1)!)!.path:''} changed={refreshSources} openDocument={openExternalPath} menu={sourceMenu}/>
</section><section id="next-category-panel-sessions" role="tabpanel" aria-labelledby="next-category-sessions" hidden={companion!=='sessions'} className="next-sidebar-navigation next-session-list"><OpenNotes onResourceDrag={startResourceDrag} onActivateSession={sessionId=>void run(async()=>{const target=navigation.snapshot().sessions.find(p=>p.paneId===sessionId);if(target)await navigation.open(target.id,{sessionId,destination:preferencesRef.current.openBeside?'new':undefined,focus:true,throwOnFailure:true});})} nativeArrange onArrange={(id,target)=>void run(()=>navigation.arrangeSession(id,target,'swap'))} sessions={journeys.sessions} panes={journeys.panes} activeId={journeys.activePaneId} canSplit={panes.length<preferences.maxVisiblePanes} onOpen={id=>openRemembered(id)} onSplit={id=>openRemembered(id,true)} onClose={id=>void run(()=>navigation.closeSession(id))} onCloseOthers={keep=>void run(()=>navigation.closeOthers(keep))} onReorder={navigation.reorderSession}/></section><section id="next-category-panel-shortcuts" role="tabpanel" aria-labelledby="next-category-shortcuts" hidden={companion!=='shortcuts'} className="next-sidebar-navigation"><QuickAccess arrange={arrangePin} collectionDrag={startCollectionDrag} onCollection={selectCollection} unpinCollection={id=>metadata({op:'pinCollection',id,value:false})} preferences={preferences} save={savePreferences} active={companion==='shortcuts'} revision={orgVersion} recent={recents} shortcut={companionShortcut} viewAll={browseOrganization} error={preferencesError} saving={savingPreferences}/></section></CompanionNavigator>
      <div className="next-synced-sidebar" ref={setSyncedSidebar}/>
      {cloudPreview&&snapshot&&<button type="button" className="sidebar-nav"
        onClick={()=>{if(!fixtureBlocking.current)setCloudWorkspace(snapshot.path);}}>Set up synced storage</button>}
      <div className="next-sidebar-bottom">{(drafts.length+externalDrafts.length)>0&&<LibraryPopover label={`Recovery (${drafts.length+externalDrafts.length})`} trigger={<><RefreshCw size={15}/><span>Recovery · {drafts.length+externalDrafts.length}</span></>}>{close=><div className="next-recovery-list">{drafts.map(d=><button key={d.id} onClick={()=>{close();void run(()=>inspectDraft(d.id),false);}}>{d.title||'Untitled draft'}</button>)}{externalDrafts.map(d=><button key={d.id} title={d.path} onClick={()=>{close();openLinked({op:'recover',id:d.id});}}>{d.path}</button>)}</div>}</LibraryPopover>}
        <div className="next-workspace-actions"><button aria-label="Open workspace" title={snapshot?.path} disabled={busy} onClick={openWorkspace}><FolderOpen size={17}/><span>{snapshot?.path.split(/[\\/]/).filter(Boolean).at(-1)??'Workspace unavailable'}</span></button><WorkspaceActions onArchived={snapshot?()=>setArchivedSourceWorkspace(snapshot.path):undefined}/></div>
        <div className="next-sidebar-utilities"><button title="Settings" onClick={()=>setSettingsOpen(true)} aria-haspopup="dialog"><Settings size={16}/><span className="sr-only">Settings</span></button><button title={'Commands · '+binding('palette',preferences)} onClick={()=>setPalette(true)}><Command size={16}/><span className="sr-only">Commands</span></button><button title="Help Center" onClick={toggleHelp}><BookOpen size={16}/><span className="sr-only">Help Center</span></button></div>
      </div>
    <SidebarResizeHandle width={preferences.sidebarWidth} save={sidebarWidth=>savePreferences({...preferences,sidebarWidth})}/></div></SidebarFrame>
    <main ref={mainElement} className="next-main" onFocusCapture={event=>{
      const paneId=(event.target as Element).closest<HTMLElement>('[data-session-pane]')?.dataset.sessionPane;
      const index=navigation.snapshot().panes.findIndex(pane=>pane.paneId===paneId);
      if(paneId&&index>=0){setActivePane(index);navigation.activate(paneId);}
    }}>
<DesktopToolbar journey={journeys.panes[activePane]&&<JourneyBar backHint={binding('back',preferences)} forwardHint={binding('forward',preferences)} pane={journeys.panes[activePane]} motion={journeys.motion} animationMode={preferences.motion==='smooth'?'smooth':'snappy'} onJump={index=>void run(()=>navigation.jump(journeys.panes[activePane].paneId,index))}/>} sidebar={sidebarOpen&&!preferences.focusMode} toggle={()=>preferences.focusMode?savePreferences({...preferences,focusMode:false}):setSidebarOpen(v=>!v)} back={()=>moveHistory(-1)} forward={()=>moveHistory(1)} canBack={canNavigateBack} canForward={canNavigateForward} title={panes.length?(external.get(panes[activePane])?.title??session.get(panes[activePane])?.title??'Note workspace'):(snapshot?.path.split(/[\\/]/).filter(Boolean).at(-1)??'Vaultor')} search={focusSearch} split={panes.length>0&&panes.length<preferences.maxVisiblePanes?()=>openRemembered(panes[activePane],true):undefined}>{panes.length>0&&<button aria-label="Return to Library" onClick={returnToLibrary}><Library size={16}/><span>Library</span></button>}{snapshot&&<button type="button" ref={highlightsTrigger} className="next-compact-caption-action" aria-label="Highlights" title="Highlights" aria-pressed={highlightsOpen} aria-controls="next-workspace-highlights" onClick={toggleHighlightsView} disabled={busy}><Highlighter className="next-caption-icon" size={16}/><span>Highlights</span></button>}{inspectorNote&&<button type="button" ref={inspectorTrigger} className="next-inspector-toggle next-compact-caption-action" aria-label="Writing"
          aria-expanded={writingInspector} aria-controls={writingInspector?'next-workspace-inspector':undefined}
          title={'Writing inspector · '+binding('writingInspector',preferences)} onClick={toggleInspector}><PanelRight size={16}/><span>Writing</span></button>}{inspectorNote&&<button type="button" ref={noteHighlightsTrigger} className="next-compact-caption-action" aria-label="Note highlights" title="Note highlights"
          aria-expanded={noteHighlightsInspector} aria-controls={noteHighlightsInspector?'next-workspace-inspector':undefined}
          onClick={toggleNoteHighlights}><List className="next-caption-icon" size={16}/><span>Note highlights</span></button>}<NextActivity/><LibraryPopover menu label="Application menu" trigger={<MoreHorizontal size={16}/>}>{close=><>{panes.length>0&&<><MenuAction disabled={history.index===0} onClick={()=>{close();moveHistory(-1,true);}}>Workspace Back</MenuAction><MenuAction disabled={history.index===history.entries.length-1} onClick={()=>{close();moveHistory(1,true);}}>Workspace Forward</MenuAction></>}{snapshot&&<MenuAction onClick={()=>{close();toggleHighlightsView();}}>Highlights</MenuAction>}{inspectorNote&&<><MenuAction onClick={()=>{close();toggleInspector();}}>Writing</MenuAction><MenuAction onClick={()=>{close();toggleNoteHighlights();}}>Note highlights</MenuAction></>}{desktopCommands.filter(c=>['palette','settings','library','back','forward','split','closePane','help'].includes(c.id)).map(c=><MenuAction key={c.id} disabled={!c.enabled} hint={binding(c.id,preferences)} onClick={()=>{close();c.run();}}>{c.label}</MenuAction>)}{snapshot&&<MenuAction onClick={()=>{close();setInbox(null);}}>Review inbox</MenuAction>}<MenuAction onClick={()=>{close();closeNext(true);}}>Quit Vaultor Next</MenuAction></>}</LibraryPopover><LibraryPopover label="Appearance" trigger={<Moon size={16}/>} className="next-appearance-trigger">{close=><div className="next-appearance-options"><h2>Appearance</h2>{(['light','dark','oled'] as const).map(value=><button key={value} aria-pressed={(snapshot?.settings.theme??'light')===value} onClick={event=>{setAppearance(value,event.currentTarget);close();}}>{value==='oled'?'OLED black':value[0].toUpperCase()+value.slice(1)}</button>)}</div>}</LibraryPopover></DesktopToolbar>

      {(notice.startsWith('Protected')||notice.startsWith('Some previous'))&&<div role="status" className="next-search-feedback">{notice}<button onClick={()=>setNotice('')}>Dismiss</button></div>}{(surfaceError||saveFailure)&&<div role="alert" className="next-error"><span>{saveFailure==='unprotected'?'The latest edits aren’t protected yet. Keep Vaultor open and retry. If it still fails, copy your edits somewhere safe.':saveFailure==='protected'?'A save failed. The latest edits for that save are stored in a recovery draft.':surfaceError}{saveFailure&&surfaceError&&<small> {surfaceError}</small>}</span><button onClick={()=>void run(refresh)}>Retry saves</button>{panes.some(id=>session.status(id)==='conflict')&&<button onClick={()=>void run(()=>inspectDraft(panes.find(id=>session.status(id)==='conflict')!),false)}>Review versions</button>}</div>}
      <div className={`next-workspace ${panes.length?'has-editor':''} ${highlightsOpen?'has-highlights':''}`}>
        <div className="next-synced-workspace" ref={setSyncedEditor}/>
        {snapshot&&<HighlightsBrowser key={snapshot.path} active={highlightsOpen} revision={highlightIndexVersion+orgVersion}
          collections={snapshot.collections} aliases={snapshot.settings.highlightAliases} close={closeHighlights}
          jump={jumpToHighlight} canOpenBeside={panes.length>0&&panes.length<preferences.maxVisiblePanes}
          openNote={id=>void openNote(id,false,true,undefined,'note')}/>}
        {!panes.length&&['collections','tags','sources'].includes(screen)&&<WorkspaceBrowser sourceDrag={startResourceDrag} searchSource={searchLinkedSource} sourceFileMenu={attachedSourceActions} collectionDrag={startCollectionDrag} key={screen} memory={browserMemories.current[screen]} remember={rememberBrowser} kind={screen as 'collections'|'tags'|'sources'} collections={snapshot?.collections??[]} sources={sources} revision={orgVersion} chooseCollection={id=>selectCollection(id)} collectionMenu={collectionMenu} pinCollection={c=>metadata({op:'pinCollection',id:c.id,value:!c.pinned})} createCollection={()=>setForm({name:'',parentId:null})} chooseTag={tag=>browseOrganization('library',tag)} tagChanged={tagChanged} sourcesChanged={refreshSources} openDocument={openExternalPath} sourceMenu={sourceMenu}/>}
        {!panes.length&&screen==='pins'&&<PinnedBrowser arrange={arrangePin} workspace={snapshot?.path??''} revision={orgVersion} collections={snapshot?.collections??[]} openResource={openNote} openCollection={selectCollection} resourceMenu={resourceMenu} collectionMenu={collectionMenu} unpin={ids=>metadata({op:'pin',ids,value:false})} unpinCollection={id=>metadata({op:'pinCollection',id,value:false})}/>}
        {screen==='resources'&&<div hidden={panes.length>0} className="next-library-region">{showLoading&&<div className="sr-only" role="status">Searching saved notes…</div>}{queryError&&<div className="next-search-feedback next-error" role="alert">{queryError}<button onClick={()=>{selection.clear();changeCriteria({...criteria});}}>Refresh results</button></div>}<nav ref={listElement} data-list-focus tabIndex={page.items.length?-1:0} className={`next-library library-view library-transform vaultor-browser${activeCollection?' collection-transform':''}`} aria-label="Notes" aria-busy={busy||queryBusy} onFocusCapture={()=>setListOwnsFocus(true)} onBlurCapture={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))setListOwnsFocus(false);}} onKeyDown={listKeys} onContextMenu={e=>{if(!(e.target as Element).closest('.next-resource,input,button')){e.preventDefault();backgroundMenu(e);}}} onScroll={e=>{scrolls.current.set(scopeKey,e.currentTarget.scrollTop);if(scrolls.current.size>64)scrolls.current.delete(scrolls.current.keys().next().value!);}}><LibraryOrientation enabled active={!panes.length} onClearSelection={selection.clear} viewport={listElement} selectionActive={selection.state.ids.length>0} context={<>{activeCollection&&<CollectionBreadcrumb collection={{...activeCollection,count:activeCollection.count??0,ancestors:collectionAncestors}} onCollection={item=>selectCollection(item?.id??null)}/>}<div className="next-list-heading"><input ref={selectPage} data-select-resource="page" type="checkbox" aria-label="Select current resource page" checked={!!order.length&&selection.state.ids.length===order.length} disabled={busy||queryBusy||!order.length} onChange={()=>selection.state.ids.length===order.length?selection.clear():selection.all()}/><span>{selection.state.ids.length?selection.state.ids.length+' selected · this page only':'Select this page'}</span><small>Ctrl+A · page</small></div>{notice&&<span role="status">{notice}</span>}</>}><BrowseHeading title={activeCollection?.name??criteria.tagName??(criteria.view?.startsWith('source:')?'Linked source results':criteria.view==='trash'?'Trash':criteria.view==='pinned'?'Pinned':criteria.view==='recent'?'Recents':'Library')} actions={<>{(fixtureAvailable||syncSetupAvailable||cloudPreview)&&snapshot&&collection===null&&!criteria.tag&&(!criteria.view||criteria.view==='library')&&<button type="button" className="library-button" aria-label={fixtureAvailable?"Open Synced Library fixture":"Open Synced Library"} onClick={()=>{
          if(fixtureBlocking.current)return;
          if(cloudPreview)setCloudWorkspace(snapshot.path);else setFixtureWorkspace(snapshot.path);
        }}><FlaskConical size={16}/><span className="library-action-label">{fixtureAvailable?"Sync fixture":"Synced Library"}</span></button>}{criteria.view==='trash'&&<button className="library-button next-trash-destructive" title="Empty Trash" aria-label="Empty Trash…" onClick={()=>lifecycleChange(null,'purge')}><Trash2 size={16}/><span className="library-action-label">Empty Trash…</span></button>}<div className="next-selection-actions" data-active={selection.state.ids.length>0} inert={!selection.state.ids.length}><div><button disabled={busy} aria-label={`Organize ${selection.state.ids.length} selected resources`} onClick={e=>resourceMenu(selection.state.ids[0],e)}><MoreHorizontal size={16}/>{selection.state.ids.length}</button><button onClick={selection.clear} aria-label="Clear resource selection"><X size={16}/><span>Clear</span></button></div></div>{activeCollection&&<button className="library-button" aria-label="Manage current collection" onClick={e=>collectionMenu(activeCollection,e)}><MoreHorizontal size={17}/></button>}<LibraryPopover label="Library actions" trigger={<><MoreHorizontal size={17}/><span className="library-action-label">More</span></>} menu>{close=><><button disabled={busy||!snapshot} onClick={()=>{close();createNote();}}>New note</button><button onClick={()=>{close();showTransfer({op:'files'});}}>Import files…</button><button disabled={busy} onClick={()=>{close();void run(()=>refresh());}}>Refresh</button></>}</LibraryPopover></>}/><div className="library-filters"><SearchBar value={criteria} change={changeCriteria} input={searchInput} focused={setSearchFocused} down={()=>{if(!queryBusy)focusRow();}} refresh={()=>{selection.clear();changeCriteria({...criteria});}} pending={showLoading}/></div><div className="library-summary"><span>{page.total} resources</span><span>{criteria.content?'Saved content':'Titles only'}</span><BrowsePagination compact page={trail.length-1} totalPages={Math.max(trail.length+(page.next?1:0),Math.ceil(page.total/100))} loading={busy||queryBusy} onPage={number=>changePage(number>=trail.length)}/></div></LibraryOrientation><div className="browse-rows" role="grid" aria-label="Resource page" aria-multiselectable="true" aria-rowcount={page.items.length}>{page.items.map(item=><ResourceRow drag={startResourceDrag} key={item.id} item={item} trashed={criteria.view==='trash'} detail={pageDetails.get(item.id)} pin={toggleResourcePin} selected={selection.state.ids.includes(item.id)} opened={panes.includes(item.id)} focused={selection.state.focus===item.id} activate={activate} pick={rowPick} focus={selection.focus} open={rowOpen} menu={resourceMenu}/>)}</div>{!page.items.length&&!queryBusy&&!queryError&&<p>{criteria.view==='trash'?'Trash is empty. Resources remain recoverable here until permanently deleted.':isFiltered(criteria)?"No matching resources. Try fewer words or another filter.":"Create a note to start writing."}{!isFiltered(criteria)&&<button onClick={()=>createNote()}>New note</button>}</p>}</nav></div>}
        <div className="next-panes" data-active-pane={activePane} data-count={panes.length} style={Object.fromEntries(sizes.map((weight,i)=>['--pane-weight-'+i,weight])) as CSSProperties}><WorkspacePaneLayout paneIds={paneViews.map(p=>p.key)} focusedId={paneViews[activePane]?.key??null} weights={sizes} animationMode={preferences.motion==='smooth'?'smooth':'snappy'} transparency={preferences.opacity}>{panes.map((id,index)=>{const linked=external.get(id);if(linked)return <LinkedPane liveRevision={linkedChange} active={index===activePane} sessionId={journeys.panes[index].paneId} animationMode={preferences.motion==='smooth'?'smooth':'snappy'} reading={{visitId:journeys.panes[index].history[journeys.panes[index].cursor].visitId,position:navigation.position(journeys.panes[index].history[journeys.panes[index].cursor].visitId),direction:journeys.panes[index].transition,onPosition:position=>recordPosition(journeys.panes[index].paneId,journeys.panes[index].history[journeys.panes[index].cursor].visitId,position)}} key={`${paneViews[index].key}:${id}`} doc={linked} index={index} documents={documents} status={external.status(id)} error={external.error(id)} busy={busy||!!linkedReview} organize={event=>resourceMenu(id,event)} openRelated={next=>openNote(next)} reload={()=>reloadLinked(id)} locked={external.locked(id)||!sources.some(source=>source.id===linked.sourceId&&source.available!==false)} changed={capture=>external.edit(id,capture)} save={()=>saveLinked(id)} review={()=>reviewLinked(id)} close={()=>closePane(index)} beside={()=>openNote(id,true)} follow={(href,beside)=>{if(/^https?:/i.test(href))void run(async()=>{await linkedCommand({op:'web',url:href});},false);else openLinked({op:'follow',id:linked.documentId,href},beside??false);}} focusWhenReady={journeys.focusPaneId?journeys.focusPaneId===journeys.panes[index]?.paneId:focusNote===id&&index===activePane} focusHandled={()=>{navigation.focusHandled(journeys.panes[index].paneId);setFocusNote(null);}} leaveFocus={()=>focusLinked(linked.sourceId,linked.path)}/>;const note=session.get(id);if(!note)return null;return <section key={`${paneViews[index].key}:${id}`} className="next-pane workspace-note-pane" data-session-pane={journeys.panes[index].paneId} data-note-id={id} aria-label={`Editor pane ${index+1}`}><JourneyViewport visitId={journeys.panes[index].history[journeys.panes[index].cursor].visitId} initialPosition={navigation.position(journeys.panes[index].history[journeys.panes[index].cursor].visitId)} onPosition={position=>recordPosition(journeys.panes[index].paneId,journeys.panes[index].history[journeys.panes[index].cursor].visitId,position)} direction={journeys.panes[index].transition} animationMode={preferences.motion==='smooth'?'smooth':'snappy'}><NoteOrientation tagCount={resourceDetails.get(id)?.tags.length??0} identity={<div className="next-note-bar" data-save-status={session.status(id)}><NoteTitle active={index===activePane} label={`Note title ${index+1}`} value={note.title} readOnly={note.kind==='file'} disabled={busy||!!review||!!organizing||!!linkedReview} change={title=>{session.edit(id,{title});if(!isFiltered(criteria))setPage(p=>({...p,items:p.items.map(item=>item.id===id?{...item,title}:item)}));}}/><div className="next-note-actions">{snapshot&&<ReviewButton resource={note} workspace={snapshot.path} source={nextReviewSource} onOpen={()=>setInbox({id,title:note.title})}/>}<button className="browse-icon-button" aria-label="Export resource" title="Export this resource" onClick={()=>showTransfer({op:'export',ids:[id]})}><DownloadCloud size={16}/></button><button className="browse-icon-button" aria-pressed={resourceDetails.get(id)?.pinned??false} title={resourceDetails.get(id)?.pinned?"Unpin note":"Pin note"} aria-label={resourceDetails.get(id)?.pinned?"Unpin note":"Pin note"} onClick={()=>metadata({op:'pin',ids:[id],value:!resourceDetails.get(id)?.pinned})}><Pin size={14} fill={resourceDetails.get(id)?.pinned?'currentColor':'none'}/></button><button className="browse-icon-button" aria-haspopup="menu" aria-label="Organize note" onClick={event=>resourceMenu(id,event)}><MoreHorizontal size={16}/></button><SaveIndicator status={session.status(id)==='saved'?'saved':['failed','conflict'].includes(session.status(id))?'failed':'saving'} statusLabel={session.status(id)==='draft protected'?'Draft protected · saving…':session.status(id)==='conflict'?'Saved version changed · review required':undefined} onRetry={()=>retryManagedSave(id)}/><button className="browse-icon-button" aria-label="Close pane" title="Close pane; keep the session in Open Notes" onClick={()=>closePane(index)}><X size={16}/></button></div></div>}><div className="next-note-organization"><div className="resource-collections"><span>Collections</span>{resourceDetails.get(id)?.collections.map(c=><button className="collection-chip" key={c.id} onClick={()=>selectCollection(c.id)}>{c.name}</button>)}<button className="collection-chip" aria-label="Add note to collection" onClick={()=>organize([id],'add')}><FolderPlus size={13}/>Add to collection</button></div><div className="next-note-tags">{resourceDetails.get(id)?.tags.slice(0,4).map(t=><span className="flex items-center rounded-full border px-3 py-1 text-[11px] font-semibold tracking-[0.01em]" key={t.id} style={getTagPillStyle(t.color,preferences.theme==='oled'?'oled':preferences.theme==='dark'||preferences.theme==='system'&&window.matchMedia?.('(prefers-color-scheme: dark)').matches?'dark':'light')}><button className="text-inherit" onClick={()=>browseOrganization('library',t)} title={`Show resources tagged ${t.name}`}>{t.name}</button><button className="ml-1.5 text-inherit opacity-60 hover:opacity-100" aria-label={`Remove tag ${t.name} from note`} disabled={busy} onClick={event=>metadata({op:'tagging',ids:[id],tag:t.id,add:false},event.currentTarget.closest('.next-note-tags')?.querySelector<HTMLElement>('[aria-label="Assign note tags"]'))}><X size={10}/></button></span>)}{(resourceDetails.get(id)?.tags.length??0)>4&&<button className="collection-chip" aria-label="Show all note tags" onClick={()=>setTagging([id])}>+{(resourceDetails.get(id)?.tags.length??0)-4}</button>}<button className="collection-chip" aria-label="Assign note tags" onClick={()=>setTagging([id])}><Tags size={14}/>Add Tag</button></div></div></NoteOrientation><>{note.kind==='file'?<FileView id={id} workspace={snapshot?.path}/>:<NextEditor highlightTarget={highlightJump?.paneId===journeys.panes[index]?.paneId&&highlightJump.target.resourceId===id?highlightJump.target:undefined} highlightHandled={selected=>{setHighlightJump(undefined);if(!selected)setError('Highlight location could not be confirmed.');}} writingInspectorHost={writingInspector&&index===activePane?inspectorHost:null}
          openWritingInspector={inspectorNote&&index===activePane?openInspector:undefined}
          liveToggleDisabled={savingPreferences}
          toggleLiveWriting={()=>{if(!savingPreferences)savePreferences({...preferences,writingAssistant:{...preferences.writingAssistant,
            mode:liveWritingEnabled(preferences.writingAssistant)?'off':'essential'}});}}
          dockedFormatting={dockedFormatting} writingPreferences={preferences.writingAssistant} colorPreferences={preferences} rememberColor={rememberEditorColor} highlightAliases={snapshot?.settings.highlightAliases} workspace={snapshot?.path} active={index===activePane} initialSelection={navigation.position(journeys.panes[index].history[journeys.panes[index].cursor].visitId).selection} positionChanged={selection=>recordPosition(journeys.panes[index].paneId,journeys.panes[index].history[journeys.panes[index].cursor].visitId,{selection})} retrySave={()=>retryManagedSave(id)} openWeb={href=>void run(async()=>{await linkedCommand({op:'web',url:href});},false)} saveStatus={session.status(id)==='saved'?'saved':['failed','conflict'].includes(session.status(id))?'failed':'saving'} openResource={(next,beside)=>openNote(next,beside,false,index)} note={note} pane={index} documents={documents} locked={busy||!!review||!!organizing||!!linkedReview} focusWhenReady={journeys.focusPaneId?journeys.focusPaneId===journeys.panes[index]?.paneId:focusNote===id&&index===activePane} focusHandled={()=>{navigation.focusHandled(journeys.panes[index].paneId);setFocusNote(null);}} leaveFocus={returnToLibrary} changed={capture=>session.edit(id,{capture})}/>}</></JourneyViewport></section>;})}</WorkspacePaneLayout><WorkspacePaneDividers ids={sizingIds} weights={sizes} change={weights=>setPaneSizes(Object.fromEntries(sizingIds.map((id,i)=>[id,weights[i]])))}/></div>
        {inspectorOpen&&inspectorNote&&<WorkspaceInspector title={writingInspector?'Writing':'Note highlights'} context={inspectorNote.title||'Untitled note'}
          panes={panes.length} setHost={setInspectorHost} close={closeInspector}>
          {noteHighlightsInspector&&snapshot&&<HighlightsBrowser key={snapshot.path+':'+inspectorNote.id}
            collections={[]} aliases={snapshot.settings.highlightAliases} resourceId={inspectorNote.id}
            revision={inspectorNote.revision} jump={(item,beside,isCurrent)=>jumpToHighlight(item,beside,isCurrent,inspectorNote.id)}
            openNote={id=>void openNote(id,false,true,undefined,'note')}/>}
        </WorkspaceInspector>}
      </div>
    </main></div>{!activeCloudWorkspace && fixtureAvailable && fixtureWorkspace && fixtureWorkspace===snapshot?.path && <SyncedLibraryFixture
      key={fixtureWorkspace} workspace={fixtureWorkspace} close={()=>setFixtureWorkspace(undefined)} onBlockingChange={setFixtureBlocking}/>}
      {!activeCloudWorkspace && !fixtureAvailable && syncSetupAvailable && snapshot && syncedSidebar && syncedEditor && <SyncedLibraryFixture
        production key={snapshot.path} workspace={snapshot.path} close={()=>setFixtureWorkspace(undefined)} onBlockingChange={setFixtureBlocking}
        integrated={{setupOpen:fixtureWorkspace===snapshot.path,sidebar:syncedSidebar,editor:syncedEditor,openSetup:()=>setFixtureWorkspace(snapshot.path)}}/>}
      {activeCloudWorkspace && snapshot && syncedSidebar && syncedEditor && <SyncedLibraryEntry
        key={activeCloudWorkspace} workspace={activeCloudWorkspace} cloudPreview fixtureTransport={cloudFixture} githubAvailable={fixtureAvailable||syncSetupAvailable}
        mounts={{sidebar:syncedSidebar,editor:syncedEditor}} production={!fixtureAvailable}
        close={()=>setCloudWorkspace(undefined)} onBlockingChange={setFixtureBlocking}
        openGitHub={()=>{setCloudWorkspace(undefined);setFixtureWorkspace(snapshot.path);}}/>}
      {settingsOpen&&<DesktopSettingsDialog dockedFormatting={dockedFormatting} setDockedFormatting={toggleDockedFormatting}
          highlightAliases={snapshot?.settings.highlightAliases} saveHighlightAliases={async(value)=>{
            if(!snapshot)throw Error('Open a workspace to edit highlight names.');
            const path=snapshot.path;
            let saved=false;
            let failure:unknown;
            await run(async()=>{
              await command({kind:'setting',key:'highlightAliases',value});
              setSnapshot(state=>state?.path===path?{...state,settings:{...state.settings,highlightAliases:value}}:state);
              saved=true;
            },false,error=>{failure=error;});
            if(!saved)throw Error(String(failure));
          }} onInstallUpdate={version=>run(async()=>{await persistSession();await preferencesQueue.current;await invoke('install_next_update',{version});},true,error=>{throw error;})} onHelp={()=>{setHelpTopic('settings-and-keyboard-commands');setHelp(true);}} saving={savingPreferences} value={preferences} save={savePreferences} path={snapshot?.path??''} error={preferencesError} close={()=>setSettingsOpen(false)}/>} {help&&<NextHelp topic={helpTopic} preferences={preferences} close={settingsOpen?()=>setHelp(false):toggleHelp}/>} {form&&createPortal(<AppModal open title={form.id?'Manage collection':'Create collection'} onClose={()=>{if(!operating.current)setForm(null);}}><form className="next-collection-form" onSubmit={e=>{e.preventDefault();if(operating.current)return;setForm({...form,error:undefined});void run(async()=>{
        const id=form.id;
        try{
          if(id)await command({kind:'updateCollection',id,name:form.name,parentId:form.parentId});
          else await command({kind:'createCollection',name:form.name,parentId:form.parentId});
        }catch(e){setForm({...form,error:String(e)});return;}
        setForm(null);await refresh(!id);requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>(`[data-collection-open="${id}"]`)?.focus());
      });}}><input aria-label="Collection name" autoFocus readOnly={busy} value={form.name} onChange={e=>setForm({...form,name:e.target.value,error:undefined})}/><select aria-label="Parent collection" disabled={busy} value={form.parentId??''} onChange={e=>setForm({...form,parentId:e.target.value||null,error:undefined})}><option value="">Top level</option>{snapshot?.collections.filter(c=>c.id!==form.id).map(c=><option key={c.id} value={c.id}>{paths.get(c.id)}</option>)}</select>{form.error&&<p role="alert" className="next-error">{form.error}</p>}<div><button disabled={busy}>{form.id?'Save collection':'Create'}</button><button type="button" disabled={busy} onClick={()=>{if(!operating.current)setForm(null);}}>Cancel</button></div></form></AppModal>,document.body)}{referenceResource&&<ResourceReferences revision={linkedChange} resource={referenceResource} provider={getReferences} onOpenResource={openReference} onClose={()=>setReferenceResource(undefined)}/>} {palette&&<CommandPalette commands={desktopCommands} preferences={preferences} close={()=>setPalette(false)} openScope={item=>item.kind==='collection'?selectCollection(item.id):browseOrganization('library',{id:item.id,name:item.title})} openResource={id=>openNote(id,preferencesRef.current.openBeside,true)}/>} {renaming&&<RenameResource note={renaming} close={()=>{setRenaming(null);requestAnimationFrame(()=>{if(document.activeElement===document.body)focusRow(renaming.id);});}} committed={()=>{session.forget(renaming.id);void refresh();}}/>}{tagging&&<TagPicker ids={tagging} close={()=>setTagging(undefined)} changed={()=>{setOrgVersion(v=>v+1);void refresh();}}/>}{lifecycle&&<LifecycleReview {...lifecycle} close={()=>setLifecycle(undefined)}/>} {linkedReview&&<LinkedReview {...linkedReview} busy={busy} error={error} close={()=>{setLinkedReview(undefined);}} restore={()=>{acceptLinked(linkedReview.doc,linkedReview.beside);setLinkedReview(undefined);}} discard={discardLinked} resolve={resolveLinked}/>} {organizing&&<OrganizeDialog request={organizing} collections={snapshot?.collections??[]} busy={busy} error={error} close={()=>{setOrganizing(null);requestAnimationFrame(()=>focusRow(selection.state.focus??organizing.ids[0]));}} apply={membership}/>} {filePreview&&<FilePreview key={filePreview.id} {...filePreview} workspace={snapshot?.path} opacity={preferences.opacity} placement={preferences.previewMode} close={closePreview} reviewAction={snapshot&&!filePreview.source&&<ReviewButton resource={filePreview} workspace={snapshot.path} source={nextReviewSource} onOpen={()=>setInbox(filePreview)}/>}/>}{archivedSourceWorkspace&&archivedSourceWorkspace===snapshot?.path&&createPortal(<ArchivedSources workspace={archivedSourceWorkspace} close={()=>setArchivedSourceWorkspace(undefined)} changed={refreshSources}/>,document.body)}{dragExport&&dragExport.workspace===snapshot?.path&&createPortal(<ExplorerDrag {...dragExport} close={()=>setDragExport(undefined)}/>,document.body)}{inbox!==undefined&&snapshot&&createPortal(<ReviewInbox key={snapshot.path+":"+(inbox?.id??"all")} resource={inbox} workspace={snapshot.path} source={nextReviewSource} onClose={()=>setInbox(undefined)} onOpen={openReviewTarget}/>,document.body)}{review&&<RecoveryReview {...review} busy={busy} close={()=>setReview(undefined)} resolve={resolve}/>} {menu&&menu.scope===selectionScope&&<ContextMenu request={menu} dismiss={()=>setMenu(null)}/>}</div>;
}
