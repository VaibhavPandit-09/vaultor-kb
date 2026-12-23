// @vitest-environment jsdom
import { act,fireEvent,render,screen,waitFor,within,cleanup } from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {EscapeManagerProvider} from '../lib/escape/EscapeManagerProvider';
import NextApp from './NextApp';
import type {Draft, SearchOptions} from './client';
import type {WorkspaceSession} from './desktopState';
const nativeInvoke=vi.hoisted(()=>vi.fn(async(command:string,args?:{action?:string;request?:{op?:string}}):Promise<unknown>=>{
 if(command==='transfer')return [];
 if(command==='native_resource'&&args?.action==='clipboardReadResource')return 'test-receipt';
 return '';
}));
const fixtureRuntime=vi.hoisted(()=>({enabled:false}));
vi.mock('@tauri-apps/api/core',()=>({invoke:nativeInvoke,isTauri:()=>fixtureRuntime.enabled}));
const hostEvents=vi.hoisted(()=>({changed:undefined as ((event:{payload:string})=>void)|undefined}));
vi.mock('@tauri-apps/api/event',()=>({listen:async(name:string,callback:(event:{payload:string})=>void)=>{
 if(name==='next-host-workspace-changed')hostEvents.changed=callback;
 return ()=>{if(hostEvents.changed===callback)hostEvents.changed=undefined;};
}}));
const invoke=vi.hoisted(()=>vi.fn());
vi.mock('./client',()=>({command:invoke,org:(request:Record<string,unknown>)=>invoke({kind:'organization',request})}));
vi.mock('@tauri-apps/api/window',()=>({getCurrentWindow:()=>({onCloseRequested:async()=>()=>{},onDragDropEvent:async()=>()=>{},onResized:async()=>()=>{},isMaximized:async()=>false,show:async()=>{},destroy:vi.fn()})}));
vi.mock('@tauri-apps/plugin-dialog',()=>({open:vi.fn()}));
vi.mock('./NextEditor',async()=>{const {useEffect,useRef}=await import('react');return {default:function MockEditor({openResource,focusWhenReady,focusHandled,locked,changed,dockedFormatting}:{changed?:(capture:()=>{type:string;content:{type:string}[]})=>void;openResource?:(id:string,beside?:boolean)=>void;focusWhenReady?:boolean;focusHandled?:()=>void;locked?:boolean;dockedFormatting?:boolean}){const ref=useRef<HTMLDivElement>(null);useEffect(()=>{if(focusWhenReady&&!locked){ref.current?.focus();focusHandled?.();}},[focusWhenReady,focusHandled,locked]);return <div ref={ref} data-locked={!!locked} data-docked={!!dockedFormatting} onInput={()=>changed?.(()=>({type:'doc',content:[{type:'paragraph'}]}))} contentEditable suppressContentEditableWarning role="textbox" aria-label="Editor body">Editor text<button contentEditable={false} onClick={()=>openResource?.('2')}>Follow note 2</button><button contentEditable={false} onClick={()=>openResource?.('2',true)}>Open note 2 beside</button></div>;}};});
vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(1200);
vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
const rows=(start:number)=>Array.from({length:3},(_,i)=>({id:String(start+i),title:'Note '+(start+i),revision:1,updatedAt:''}));
function setup(search?:(r:{kind:string;options?:SearchOptions;cursor?:unknown})=>Promise<unknown>,storedSession?:unknown,settings?:{openBeside?:boolean;motion?:'reduced';writingAssistant?:{mode:'reviewOnly'}},tags:{id:string;name:string;color:string}[]=[]){
 invoke.mockReset();invoke.mockImplementation(async(r:{kind:string;cursor?:unknown;id?:string;options?:SearchOptions;request?:{op:string;id:string;ids:string[];mode:string}})=>{
  if(r.kind==='preferences')return settings??{};
  if(r.kind==='reviews')return {items:[],page:0,size:50,totalItems:0,totalPages:0,counts:{open:0,resolved:0,dismissed:0},generation:'fixture-generation'};
  if(r.kind==='media'&&r.request?.op==='presentation')return r.request.ids.map(id=>({id,pinned:false,tags,collections:[]}));
  if(r.kind==='media'&&r.request?.op==='copy')return {receipt:'test-receipt',text:'vaultor://resource/'+r.request.ids.join('\nvaultor://resource/')};
  if(r.kind==='media'&&r.request?.op==='open')return {draft:r.request.id==='protected',note:{id:r.request.id,title:'Note '+r.request.id,revision:1,content:{type:'doc',content:[{type:'paragraph'}]}}};
  if(r.kind==='organization'&&r.request?.op==='pins')return {items:[],next:null,total:0};
  if(r.kind==='organization'&&r.request?.op==='tags')return {items:[],next:null};
  if(r.kind==='linked'||r.kind==='organization')return [];
  if(r.kind==='search'&&r.options?.view==='pinned')return {items:[],next:null,total:0};
  if(r.kind==='search')return search?.(r)??{items:[],next:null,total:0};
  if(r.kind==='snapshot')return {path:'fixture',settings:{theme:'light',session:storedSession},collections:[{id:'destination',name:'Research',parentId:null}]};
  if(r.kind==='drafts')return [];
  if(r.kind==='list')return {items:rows(r.cursor?4:1),total:6,next:r.cursor?null:{before:3,anchor:6,scope:null}};
  if(r.kind==='read')return {id:r.id,title:'Note '+r.id,revision:1,content:{type:'doc',content:[{type:'paragraph'}]}};
  if(r.kind==='bulkMembership')return {requested:2,added:2,removed:0,unchanged:0};
  return {};
 });
 return render(<EscapeManagerProvider><NextApp/></EscapeManagerProvider>);
}
afterEach(cleanup);
async function openSyncedSidebar() {
 const sidebar=within(document.querySelector<HTMLElement>('.next-synced-sidebar')!);
 const summary=await waitFor(()=>{
  const control=document.querySelector<HTMLElement>('.next-synced-location>summary');
  expect(control).not.toBeNull();
  return control!;
 });
 if(!(summary.parentElement as HTMLDetailsElement).open)fireEvent.click(summary);
 return sidebar;
}

it('restores the normal Synced Library after switching away from a gated cloud library', async () => {
 fixtureRuntime.enabled=true;
 const fallback=nativeInvoke.getMockImplementation()!;
 nativeInvoke.mockImplementation(async(name,args)=>{
  if(name==='synced_library_setup_available'||name==='cloud_provider_fixture_available')return true;
  if(name==='synced_library_fixture_available'||name==='onedrive_native_available')return false;
  if(name==='synced_library_setup')return {branch:'main',paths:['Journal/plan.md'],authorization:{status:'disconnected'}};
  if(name==='cloud_provider_fixture')return {online:true,opened:true,location:'Disposable cloud',paths:['Drafts/file.md'],folders:['Drafts']};
  return fallback(name,args);
 });
 try {
  setup();
  await openSyncedSidebar();
  fireEvent.click(await screen.findByRole('button',{name:'Set up synced storage'}));
  fireEvent.click(await screen.findByRole('radio',{name:'OneDrive'}));
  fireEvent.click(screen.getByRole('button',{name:'Continue'}));
  await screen.findByText('Disposable cloud');
  const apply=invoke.getMockImplementation()!;
  let switched=false;
  invoke.mockImplementation(async r=>{
   if(r.kind==='open')switched=true;
   if(switched&&(r.kind==='open'||r.kind==='snapshot'))return {path:'new-fixture',settings:{theme:'light'},collections:[]};
   return apply(r);
  });
  const dialog=await import('@tauri-apps/plugin-dialog');
  vi.mocked(dialog.open).mockResolvedValueOnce('new-fixture');
  fireEvent.click(screen.getByRole('button',{name:'Open workspace'}));
  await waitFor(()=>expect(screen.getByRole('button',{name:'Open workspace'}).getAttribute('title')).toBe('new-fixture'));
  const sidebar=await openSyncedSidebar();
  expect(await sidebar.findByRole('button',{name:'Open folder Journal'})).toBeTruthy();
  expect(screen.queryByText('Disposable cloud')).toBeNull();
 } finally {
  nativeInvoke.mockImplementation(fallback);
  fixtureRuntime.enabled=false;
 }
});

it('offers only registered native storage from the Library with fixtures disabled', async () => {
 fixtureRuntime.enabled=true;
 const fallback=nativeInvoke.getMockImplementation()!;
 nativeInvoke.mockImplementation(async(name,args)=>{
  if(name==='onedrive_native_available')return true;
  if(name.endsWith('_available'))return false;
  if(name==='onedrive_native_library'&&args?.request?.op==='status')return {location:'Personal OneDrive app folder'};
  return fallback(name,args);
 });
 try {
  setup();
  fireEvent.click(await screen.findByRole('button',{name:'Set up synced storage'}));
  fireEvent.click(await screen.findByRole('radio',{name:'OneDrive'}));
  expect(screen.queryByRole('radio',{name:'Google Drive'})).toBeNull();
  expect(screen.queryByRole('radio',{name:'GitHub'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Continue'}));
  await screen.findByText('Personal OneDrive app folder');
  expect(nativeInvoke.mock.calls.some(([name])=>name==='cloud_provider_fixture')).toBe(false);
 } finally {
  nativeInvoke.mockImplementation(fallback);
  fixtureRuntime.enabled=false;
 }
});

it('recovers a Synced Library draft and resolves it without implicitly syncing', async () => {
 fixtureRuntime.enabled=true;
 const fallback=nativeInvoke.getMockImplementation()!;
 let note: {session:string;path:string;markdown:string;local:string;conflict:string|null;cachedMarkdown:string|null;conflictReview:string|null;content:{type:string;content:{type:string;content:{type:string;text:string}[]}[]}}|null=null;
 let connected=false;
 nativeInvoke.mockImplementation(async(name,args)=>{
  if(name==='synced_library_setup_available')return true;
  if(name==='synced_library_fixture_available')return false;
  if(name!=='synced_library_setup')return fallback(name,args);
  const request=args?.request as {op:string};
  if(request.op==='openNote')note={session:'editor',path:'Journal/plan.md',markdown:'# Saved draft',local:'queued',conflict:null,cachedMarkdown:null,conflictReview:null,content:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Saved draft'}]}]}};
  if(request.op==='connect')connected=true;
  if(request.op==='saveDocument'&&note)note={...note,markdown:'# Updated offline'};
  if(request.op==='pullBranch'&&note)note={...note,conflict:'changed',cachedMarkdown:'# Remote',conflictReview:'seen'};
  if(request.op==='resolve'&&note)note={...note,conflict:null,cachedMarkdown:null,conflictReview:null};
  return {branch:'review',paths:['Journal/plan.md'],note,authorization:{
   status:connected?'connected':'disconnected',connectionHandle:connected?'grant':null,authorization:null
  }};
 });
 try {
  setup();
  const sidebar=await openSyncedSidebar();
  fireEvent.click(await sidebar.findByRole('button',{name:'Open folder Journal'}));
  fireEvent.click(sidebar.getByRole('button',{name:'plan.md'}));
  const pane=within(await screen.findByRole('region',{name:'Synced note'}));
  const editor=await pane.findByRole('textbox',{name:'Editor body'});
  fireEvent.input(editor);
  fireEvent.keyDown(editor,{key:'s',ctrlKey:true});
  await pane.findByText(/Changes waiting to sync/);
  expect(nativeInvoke).toHaveBeenCalledWith('synced_library_setup',expect.objectContaining({
   request:expect.objectContaining({op:'saveDocument',session:'editor'}),
  }));
  fireEvent.click(sidebar.getByRole('button',{name:'Reconnect account'}));
  const dialog=within(await screen.findByRole('dialog',{name:'Synced Library'}));
  await waitFor(()=>expect(nativeInvoke).toHaveBeenCalledWith('synced_library_setup',expect.objectContaining({
   request:expect.objectContaining({op:'connect'}),
  })));
  await waitFor(()=>expect((dialog.getByRole('button',{name:'Close modal'}) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(dialog.getByRole('button',{name:'Close modal'}));
  fireEvent.click(sidebar.getByRole('button',{name:'Refresh files'}));
  await screen.findByText(/online file changed/);
  fireEvent.click(screen.getByText('Review conflicting changes'));
  expect(screen.queryByRole('dialog',{name:'Synced Library'})).toBeNull();
  expect(screen.getByText('# Remote')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Keep my edit…'}));
  fireEvent.click(screen.getByRole('button',{name:'Confirm keep local'}));
  await waitFor(()=>expect((screen.getByRole('button',{name:'Sync now'}) as HTMLButtonElement).disabled).toBe(false));
  expect(nativeInvoke.mock.calls.some(([,args])=>args?.request?.op==='sync')).toBe(false);
 } finally {
  nativeInvoke.mockImplementation(fallback);
  fixtureRuntime.enabled=false;
 }
});

it('selects a GitHub folder from Library and finds locally cached notes offline', async () => {
 fixtureRuntime.enabled=true;
 const fallback=nativeInvoke.getMockImplementation()!;
 let folder:string|null=null;
 let connected=true;
 const notePath='Journal/plan.md';
 const sibling='Journal-sibling/other.md';
 let cached=[notePath,sibling];
 nativeInvoke.mockImplementation(async(name,args)=>{
  if(name==='synced_library_setup_available')return true;
  if(name==='synced_library_fixture_available')return false;
  if(name!=='synced_library_setup')return fallback(name,args);
  const request=args?.request as {op:string;path?:string;query?:string};
  if(request.op==='selectFolder'){folder=request.path??null;cached=[];}
  if(request.op==='pullBranch')cached=folder==='Journal'?[notePath]:[notePath,sibling];
  if(request.op==='disconnect')connected=false;
  return {branch:'review',folder,paths:cached,
   matches:request.op==='search'&&request.query==='offline'?[notePath]:null,
   note:request.op==='openNote'?{session:'folder-note',path:notePath,markdown:'# Offline draft',local:'queued',conflict:null}:null,
   authorization:{status:connected?'connected':'disconnected',connectionHandle:connected?'grant':null,authorization:null}};
 });
 try {
  setup();
  let sidebar=await openSyncedSidebar();
  await sidebar.findByRole('button',{name:'Open folder Journal-sibling'});
  fireEvent.click(await screen.findByRole('button',{name:'Set up Synced Library'}));
  const dialog=within(screen.getByRole('dialog',{name:'Synced Library'}));
  fireEvent.click(dialog.getByRole('button',{name:'Connection settings'}));
  fireEvent.change(dialog.getByRole('textbox',{name:'Folder to sync'}),{target:{value:'Journal'}});
  fireEvent.click(dialog.getByRole('button',{name:'Use folder'}));
  await dialog.findByText('Folder: Journal');
  expect(nativeInvoke).toHaveBeenCalledWith('synced_library_setup',{
   workspace:'fixture',connectionHandle:'grant',request:{op:'selectFolder',path:'Journal'},
  });
  fireEvent.click(dialog.getByRole('button',{name:'Close modal'}));
  sidebar=await openSyncedSidebar();
  fireEvent.click(sidebar.getByRole('button',{name:'Refresh files'}));
  await sidebar.findByRole('button',{name:'plan.md'});
  expect(sidebar.queryByRole('button',{name:'Open folder Journal-sibling'})).toBeNull();
  fireEvent.click(sidebar.getByRole('button',{name:'Connection settings'}));
  const reconnect=within(screen.getByRole('dialog',{name:'Synced Library'}));
  fireEvent.click(reconnect.getByRole('button',{name:'Disconnect'}));
  await reconnect.findByText(/Disconnected. Your local files/);
  fireEvent.click(reconnect.getByRole('button',{name:'Close modal'}));
  fireEvent.change(sidebar.getByRole('searchbox',{name:'Search files offline'}),{target:{value:'offline'}});
  fireEvent.click(sidebar.getByRole('button',{name:'Search'}));
  await sidebar.findByRole('button',{name:notePath});
  expect(nativeInvoke).toHaveBeenCalledWith('synced_library_setup',{
   workspace:'fixture',connectionHandle:null,request:{op:'search',query:'offline'},
  });
  fireEvent.click(sidebar.getByRole('button',{name:notePath}));
  expect(await screen.findByRole('heading',{name:'Offline draft'})).toBeTruthy();
  expect(nativeInvoke.mock.calls.some(([,args])=>args?.request?.op==='sync')).toBe(false);
 } finally {
  nativeInvoke.mockImplementation(fallback);
  fixtureRuntime.enabled=false;
 }
});

it('guides first-run Synced Library sign-in, selected access and folder browsing without publishing queued edits', async () => {
 fixtureRuntime.enabled=true;
 const fallback=nativeInvoke.getMockImplementation()!;
 const installUrl='https://github.com/apps/vaultor-disposable/installations/new';
 const selected={name:'sample/private-files',public:false};
 let auth='disconnected';
 let attempts=0;
 let approved=false;
 let granted=false;
 let chosen=false;
 let prepared=false;
 let branch:string|null=null;
 let paths:string[]=[];
 nativeInvoke.mockImplementation(async(name,args)=>{
  if(name==='synced_library_setup_available')return true;
  if(name==='synced_library_fixture_available')return false;
  if(name!=='synced_library_setup')return fallback(name,args);
  const request=args?.request as {op:string;choice?:string;branch?:string;path?:string;repository?:string};
  if(request.op==='connect'){auth='awaitingApproval';attempts++;}
  if(request.op==='cancelAuthorization')auth='cancelled';
  if(request.op==='pollAuthorization'&&approved)auth='connected';
  if(request.op==='selectRepository'){
   expect(request.choice).toBe('verified-choice');
   expect(args).toMatchObject({connectionHandle:'grant'});
   chosen=true;
  }
  if(request.op==='prepareEmptyLibrary'){
   expect(request.repository).toBe(selected.name);
   expect(args).toMatchObject({connectionHandle:'grant'});
   expect(prepared).toBe(false);
   prepared=true;
  }
  if(request.op==='selectBranch')branch=request.branch!;
  if(request.op==='pullBranch')paths=['Welcome.md'];
  return {repositoryPicker:true,installationUrl:installUrl,selectedRepository:chosen?selected:null,branch,paths,
   catalog:['listBranches','prepareEmptyLibrary'].includes(request.op)?{account:'sample',repository:selected.name,visibility:'PRIVATE',defaultBranch:prepared?'main':null,branches:prepared?['main']:[]}:null,
   repositories:request.op==='listRepositories'?(granted?[{choice:'verified-choice',label:selected}]:[]):null,
   note:request.op==='openNote'?{session:'note',path:request.path,markdown:'# First file',local:'cached',conflict:null}:null,
   authorization:{status:auth,connectionHandle:auth==='connected'?'grant':null,authorization:auth==='awaitingApproval'?
    {id:'attempt-'+attempts,userCode:'SYNTHETIC',verificationUri:'https://github.com/login/device',pollAfterMs:150,expiresInMs:9000}:null}};
 });
 try {
  setup();
  fireEvent.click(await screen.findByRole('button',{name:'Set up Synced Library'}));
  const dialog=within(screen.getByRole('dialog',{name:'Synced Library'}));
  fireEvent.click(await dialog.findByRole('button',{name:'Connect GitHub'}));
  fireEvent.click(await dialog.findByRole('button',{name:'Copy code & open GitHub'}));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith({kind:'linked',request:{op:'web',url:'https://github.com/login/device'}}));
  await dialog.findByText(/Code copied/);
  fireEvent.click(dialog.getByRole('button',{name:'Cancel authorization'}));
  await dialog.findByText('Authorization cancelled.');
  fireEvent.click(dialog.getByRole('button',{name:'Connect GitHub'}));
  await dialog.findByRole('button',{name:'Copy code & open GitHub'});
  approved=true;
  const consent = await dialog.findByRole('button',{name:'Choose a repository on GitHub'});
  expect(dialog.queryByRole('button',{name:'Disconnect'})).toBeNull();
  fireEvent.click(dialog.getByText('Need a new repository?'));
  fireEvent.click(dialog.getByRole('button',{name:'Create a private repository on GitHub'}));
  expect(invoke).toHaveBeenCalledWith({kind:'linked',request:{op:'web',url:'https://github.com/new?visibility=private'}});
  fireEvent.click(consent);
  expect(invoke).toHaveBeenCalledWith({kind:'linked',request:{op:'web',url:installUrl}});
  fireEvent.focus(window);
  await dialog.findByRole('button',{name:'Check access again'});
  expect(dialog.queryByRole('radio')).toBeNull();
  fireEvent.click(await dialog.findByRole('button',{name:'Choose a repository on GitHub'}));
  granted=true;
  fireEvent.focus(window);
  fireEvent.click(await dialog.findByRole('radio',{name:/sample\/private-files/}));
  fireEvent.click(dialog.getByRole('button',{name:'Use repository'}));
  const prepare = await dialog.findByRole('button',{name:'Prepare library'});
  expect(prepared).toBe(false);
  fireEvent.click(prepare);
  await dialog.findByText('sample/private-files · main · All folders');
  expect(dialog.queryByRole('button',{name:'Prepare library'})).toBeNull();
  expect(dialog.queryByRole('button',{name:'Create private library'})).toBeNull();
  expect(dialog.queryByText('Change sync location')).toBeNull();
  fireEvent.click(await dialog.findByRole('button',{name:'Open library'}));
  await waitFor(()=>expect(screen.getByRole('button',{name:'Close modal'})).toBeTruthy());
  const sidebar=await openSyncedSidebar();
  await sidebar.findByRole('button',{name:'Welcome.md'});
  fireEvent.click(dialog.getByRole('button',{name:'Close modal'}));
  fireEvent.click(sidebar.getByRole('button',{name:'Welcome.md'}));
  await screen.findByRole('heading',{name:'First file'});
  expect(nativeInvoke.mock.calls.some(([,args])=>args?.request?.op==='sync')).toBe(false);
 } finally {
  nativeInvoke.mockImplementation(fallback);
  fixtureRuntime.enabled=false;
 }
});

it('uses opaque eligible repository choices from Library and keeps public visibility after access loss', async () => {
 fixtureRuntime.enabled=true;
 const fallback=nativeInvoke.getMockImplementation()!;
 const repositories=[
  {choice:'private-choice',label:{name:'org/private-notes',public:false}},
  {choice:'public-choice',label:{name:'org/public-notes',public:true}},
 ];
 let selected:typeof repositories[number]['label']|null=null;
 let revoked=false;
 nativeInvoke.mockImplementation(async(name,args)=>{
  if(name==='synced_library_setup_available')return true;
  if(name==='synced_library_fixture_available')return false;
  if(name!=='synced_library_setup')return fallback(name,args);
  const request=args?.request as {op:string;choice?:string};
  if(request.op==='selectRepository')selected=repositories.find(repo=>repo.choice===request.choice)?.label??null;
  if(request.op==='listBranches'){
   revoked=true;
   throw new Error('GitHub authorization expired or changed.');
  }
  return {repositoryPicker:true,selectedRepository:selected, repositories:request.op==='listRepositories'?repositories:null,
   branch:null,paths:[],note:null,
   authorization:{status:revoked?'revoked':'connected',connectionHandle:revoked?null:'grant',authorization:null}};
 });
 try {
  setup();
  fireEvent.click(await screen.findByRole('button',{name:'Set up Synced Library'}));
  const dialog=within(screen.getByRole('dialog',{name:'Synced Library'}));
  await dialog.findByRole('radio',{name:/org\/private-notes/});
  fireEvent.click(dialog.getByRole('radio',{name:/org\/public-notes/}));
  fireEvent.click(dialog.getByRole('button',{name:'Use repository'}));
  await dialog.findByText(/Synced edits in this repository will be public/);
  expect(nativeInvoke).toHaveBeenCalledWith('synced_library_setup',{
   workspace:'fixture',connectionHandle:'grant',request:{op:'selectRepository',choice:'public-choice'},
  });
  await dialog.findByText(/GitHub authorization expired or changed/);
  expect(dialog.getByText(/Synced edits in this repository will be public/)).toBeTruthy();
  expect(nativeInvoke.mock.calls.some(([,args])=>args?.request?.op==='sync')).toBe(false);
 } finally {
  nativeInvoke.mockImplementation(fallback);
  fixtureRuntime.enabled=false;
 }
});

it('connects a sample repo from Library, saves offline, and reviews a conflict after reconnecting',async()=>{
 fixtureRuntime.enabled=true;
 const fallback=nativeInvoke.getMockImplementation()!;
 let note:{session:string;sample:string;markdown:string;local:string;conflict:string|null;cachedMarkdown:string|null;attempt:string}|null=null;
 const instructions={id:'attempt',verificationUri:'https://github.com/login/device',userCode:'DEMO-CODE',pollAfterMs:0,expiresInMs:60000};
 let attempts=0;
 let auth:{status:string;connectionHandle:string|null;authorization:typeof instructions|null}={status:'disconnected',connectionHandle:null,authorization:null};
 let approved=false;
 let view:{repository:string|null;branch:string|null;connection:string}={repository:null,branch:null,connection:'disconnected'};
 nativeInvoke.mockImplementation(async(name,args)=>{
  if(name==='synced_library_fixture_available')return true;
  if(name==='synced_library_fixture'){
   const request=args?.request as {op:string;condition?:string};
   if(request.op==='connect'){
    view={...view,repository:'notesSandbox'};
    auth={status:'awaitingApproval',connectionHandle:null,authorization:{...instructions,id:'attempt-'+(++attempts)}};
    approved=false;
   }
   if(request.op==='approveDevice')approved=true;
   if(request.op==='cancelAuthorization')auth={status:'cancelled',connectionHandle:null,authorization:null};
   if(request.op==='pollAuthorization'&&approved){
    view={...view,connection:'connected'};
    auth={status:'connected',connectionHandle:'opaque-handle',authorization:null};
   }
   if(request.op==='selectBranch')view={...view,branch:'main'};
   if(request.op==='open')note={session:'case',sample:'plan',markdown:'# sample',local:'cached',conflict:null,cachedMarkdown:null,attempt:'none'};
   if(request.op==='scenario'&&request.condition==='offline')view={...view,connection:'offline'};
   if(request.op==='scenario'&&request.condition==='revoke')view={...view,connection:'revoked'};
   if(request.op==='disconnect'){
    view={...view,connection:'disconnected'};
    auth={status:'disconnected',connectionHandle:null,authorization:null};
   }
   if(request.op==='save'&&note)note={...note,markdown:'# kept locally',local:'queued'};
   if(request.op==='pull')throw 'Could not verify a complete repository snapshot. Your cached notes and saved local edits are still available. Try Pull again before syncing.';
   if(request.op==='sync'&&note)note={...note,conflict:'changed',cachedMarkdown:'# competing edit'};
   const catalog=request.op==='listBranches' ? {account:'disposable-user',repository:'disposable-user/notes-sandbox',defaultBranch:'main',branches:['main','review']} : null;
   return {...view,note,catalog,authorization:auth};
  }
  return fallback(name,args);
 });
 try {
  setup();
  const opener=await screen.findByRole('button',{name:'Open Synced Library fixture'});
  opener.focus();
  fireEvent.click(opener);
  const dialog=screen.getByRole('dialog',{name:'Synced Library fixture'});
  await within(dialog).findByText(/Mock repository disconnected/);
  fireEvent.click(within(dialog).getByRole('button',{name:'Connect mock repository'}));
  await within(dialog).findByText('DEMO-CODE');
  fireEvent.click(within(dialog).getByRole('button',{name:'Cancel authorization'}));
  await within(dialog).findByText('Authorization cancelled.');
  fireEvent.click(within(dialog).getByRole('button',{name:'Reconnect mock repository'}));
  fireEvent.click(await within(dialog).findByRole('button',{name:'Approve simulated device'}));
  await within(dialog).findByText('Mock repository connected.');
  fireEvent.click(within(dialog).getByRole('button',{name:'Load locations'}));
  expect(await within(dialog).findByText(/disposable-user\/notes-sandbox/)).toBeTruthy();
  expect(within(dialog).getByRole('option',{name:'main (default)'})).toBeTruthy();
  expect(within(dialog).getByRole('option',{name:'review'})).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText('Location'),{target:{value:'main'}});
  fireEvent.change(await within(dialog).findByLabelText('Sample note'),{target:{value:'plan'}});
  const body=await within(dialog).findByRole('textbox',{name:'Markdown'});
  fireEvent.click(within(dialog).getByText('Simulation controls'));
  fireEvent.click(within(dialog).getByRole('button',{name:'Simulate offline'}));
  await within(dialog).findByText(/Offline simulation/);
  fireEvent.change(body,{target:{value:'# kept locally'}});
  expect(within(dialog).queryByLabelText('Branch')).toBeNull();
  expect((within(dialog).getByLabelText('Sample note') as HTMLSelectElement).disabled).toBe(true);
  fireEvent.click(within(dialog).getByRole('button',{name:'Close modal'}));
  expect(within(dialog).getByRole('alert').textContent).toContain('Save locally');
  fireEvent.click(within(dialog).getByRole('button',{name:'Save locally'}));
  await within(dialog).findByText('Saved locally. Changes waiting to sync.');
  expect(nativeInvoke).toHaveBeenCalledWith('synced_library_fixture',{workspace:'fixture',connectionHandle:'opaque-handle',request:{op:'save',session:'case',markdown:'# kept locally'}});
  fireEvent.click(within(dialog).getByRole('button',{name:'Disconnect'}));
  await within(dialog).findByText(/Mock repository disconnected/);
  expect((body as HTMLTextAreaElement).value).toBe('# kept locally');
  fireEvent.click(within(dialog).getByRole('button',{name:'Reconnect mock repository'}));
  fireEvent.click(await within(dialog).findByRole('button',{name:'Approve simulated device'}));
  await within(dialog).findByText('Mock repository connected.');
  fireEvent.click(within(dialog).getByRole('button',{name:'Pull fixture'}));
  expect((await within(dialog).findByRole('alert')).textContent).toContain('Could not verify a complete repository snapshot');
  expect(within(dialog).getByText('Saved locally. Changes waiting to sync.')).toBeTruthy();
  expect((body as HTMLTextAreaElement).value).toBe('# kept locally');
  fireEvent.click(within(dialog).getByRole('button',{name:'Sync fixture'}));
  await within(dialog).findByText(/online file changed/);
  fireEvent.click(within(dialog).getByText('Review conflicting changes'));
  expect(within(dialog).getByText('# competing edit')).toBeTruthy();
  expect((body as HTMLTextAreaElement).value).toBe('# kept locally');
  const simulation=within(dialog).getByText('Simulation controls');
  if (!simulation.parentElement?.hasAttribute('open')) fireEvent.click(simulation);
  fireEvent.click(within(dialog).getByRole('button',{name:'Simulate revoked access'}));
  await within(dialog).findByText(/Mock access revoked/);
  expect((within(dialog).getByRole('button',{name:'Sync fixture'}) as HTMLButtonElement).disabled).toBe(true);
  expect((body as HTMLTextAreaElement).value).toBe('# kept locally');
  fireEvent.keyDown(window,{key:'Escape'});
  await waitFor(()=>expect(screen.queryByRole('dialog',{name:'Synced Library fixture'})).toBeNull());
  await waitFor(()=>expect(document.activeElement).toBe(opener));
 }finally{
  fixtureRuntime.enabled=false;
  nativeInvoke.mockImplementation(fallback);
 }
});
it('does not intercept Save while composing or using AltGraph',async()=>{
 setup();await screen.findByRole('button',{name:'Note 1'});
 for(const init of [{isComposing:true},{keyCode:229}])expect(fireEvent.keyDown(window,{key:'s',ctrlKey:true,...init})).toBe(true);
 const altGraph=new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true,cancelable:true});Object.defineProperty(altGraph,'getModifierState',{value:(key:string)=>key==='AltGraph'});window.dispatchEvent(altGraph);expect(altGraph.defaultPrevented).toBe(false);
 expect(fireEvent.keyDown(window,{key:'s',ctrlKey:true})).toBe(false);
});
it('restores the initial Library destination when navigating Back from a browser',async()=>{
 const browse={screen:'collections',collection:null,criteria:{query:'',content:false,order:'created'}};setup(undefined,{version:1,documents:[],activePane:0,ratio:50,browse,sidebar:true,companion:'shortcuts',history:{entries:[{kind:'library'},{kind:'browse',browse}],index:1}});await screen.findByRole('heading',{name:'Collections',level:1});fireEvent.click(screen.getByRole('button',{name:'Back'}));await screen.findByRole('heading',{name:'Library',level:1});expect(document.querySelector('[data-browser=collections]')).toBeNull();
});
it('shows a rejected collection name in the dialog and lets the user correct it',async()=>{
 setup();
 const original=invoke.getMockImplementation()!;
 invoke.mockImplementation(async r=>{
  if(r.kind==='createCollection'&&r.name==='Research')throw Error('Collection name already exists');
  if(r.kind==='createCollection')return {id:'new-collection',name:r.name};
  return original(r);
 });
 fireEvent.click(await screen.findByRole('tab',{name:'Collections'}));
 fireEvent.click(await screen.findByRole('button',{name:'New collection'}));
 const dialog=screen.getByRole('dialog',{name:'Create collection'});
 const name=within(dialog).getByRole('textbox',{name:'Collection name'}) as HTMLInputElement;
 fireEvent.change(name,{target:{value:'Research'}});
 fireEvent.click(within(dialog).getByRole('button',{name:'Create'}));
 expect((await within(dialog).findByRole('alert')).textContent).toContain('Collection name already exists');
 expect(name.value).toBe('Research');
 fireEvent.change(name,{target:{value:'Research notes'}});
 expect(within(dialog).queryByRole('alert')).toBeNull();
 fireEvent.click(within(dialog).getByRole('button',{name:'Create'}));
 await waitFor(()=>expect(screen.queryByRole('dialog',{name:'Create collection'})).toBeNull());
 expect(invoke.mock.calls.filter(([r])=>r.kind==='createCollection').map(([r])=>r.name)).toEqual(['Research','Research notes']);
});
it('keeps the current note when a physical modifier key precedes a shortcut',async()=>{
 setup();fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));const editor=await screen.findByRole('textbox',{name:'Editor body'});
 for(const key of ['Control','Alt','Shift','Meta']){await act(async()=>{fireEvent.keyDown(window,{key,ctrlKey:key==='Control',altKey:key==='Alt',shiftKey:key==='Shift',metaKey:key==='Meta'});});expect(screen.getByRole('textbox',{name:'Editor body'})).toBe(editor);expect(document.querySelector('[data-browser=collections]')).toBeNull();}
});
it('keeps the library and note navigation usable when recent activity storage fails',async()=>{
 setup();
 const original=invoke.getMockImplementation()!;
 invoke.mockImplementation(async r=>{
  if(r.kind==='organization'&&['recents','recent'].includes(r.request?.op))throw Error('Recent activity unavailable');
  return original(r);
 });
 fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));
 const editor=await screen.findByRole('textbox',{name:'Editor body'});
 expect(editor.getAttribute('data-locked')).toBe('false');
 fireEvent.click(screen.getByRole('button',{name:'Return to Library'}));
 expect(await screen.findByRole('button',{name:'Note 1'})).toBeTruthy();
});
it('unlocks the editor without waiting for a recent activity write',async()=>{
 setup();
 const original=invoke.getMockImplementation()!;
 let release:()=>void=()=>{};
 invoke.mockImplementation(async r=>{
  if(r.kind==='organization'&&r.request?.op==='recent')return new Promise(resolve=>{release=()=>resolve([]);});
  return original(r);
 });
 fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));
 await waitFor(()=>expect(screen.getByRole('textbox',{name:'Editor body'}).getAttribute('data-locked')).toBe('false'));
 await act(async()=>release());
});
it('warns when recent edits are not protected and clears the warning after a successful retry',async()=>{
 setup();
 const original=invoke.getMockImplementation()!;
 let failure:'draft'|'commitDraft'|null='draft';
 invoke.mockImplementation(async r=>{
  if(r.kind===failure)throw Error('Disk full');
  if(r.kind==='commitDraft')return {revision:2};
  return original(r);
 });
 fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));
 await screen.findByRole('textbox',{name:'Editor body'});
 fireEvent.click(screen.getByRole('button',{name:'Note title 1'}));
 const title=screen.getByRole('textbox',{name:'Note title 1'});
 fireEvent.change(title,{target:{value:'Important unsaved title'}});
 fireEvent.keyDown(title,{key:'Enter'});
 expect(await screen.findByText(/The latest edits aren’t protected yet/)).toBeTruthy();
 expect(screen.queryByText(/stored in a recovery draft/)).toBeNull();
 failure='commitDraft';
 fireEvent.click(screen.getByRole('button',{name:'Retry saves'}));
 expect(await screen.findByText(/stored in a recovery draft/)).toBeTruthy();
 expect(screen.getByText(/Disk full/)).toBeTruthy();
 failure=null;
 fireEvent.click(screen.getByRole('button',{name:'Retry saves'}));
 await waitFor(()=>expect(screen.queryByRole('alert')).toBeNull());
 expect(screen.getByRole('button',{name:'Note title 1'})).toHaveProperty('value','Important unsaved title');
});
it('saves a linked draft from either control while an unrelated managed commit is refused',async()=>{
 const browse={screen:'resources',collection:null,criteria:{query:'',content:false,order:'created'}};
 setup(undefined,{version:1,documents:[{id:'1'},{id:'linked:plan',source:'source',path:'Plan.md'}],activePane:1,ratio:50,browse,sidebar:true,companion:'sessions'});
 const original=invoke.getMockImplementation()!;
 const doc={id:'linked:plan',documentId:'plan',sourceId:'source',path:'Plan.md',identity:'file',revision:'initial',title:'Plan.md',base:'Plan',content:{type:'doc',content:[{type:'paragraph'}]},editable:true,reason:null,frontmatter:'',draft:null,current:null};
 invoke.mockImplementation(async r=>{
  if(r.kind==='commitDraft')throw Error('Managed note commit refused');
  if(r.kind==='linked'){
   if(r.request.op==='sources')return [{id:'source',path:'fixture-source',available:true}];
   if(r.request.op==='openId'||r.request.op==='check')return doc;
   if(r.request.op==='save')return {...doc,revision:'saved-'+r.request.sequence};
  }
  return original(r);
 });
 const linked=await screen.findByRole('region',{name:'Linked editor pane 2'});
 const body=within(linked).getByRole('textbox',{name:'Editor body'});
 fireEvent.click(screen.getByRole('button',{name:'Note title 1'}));
 const title=screen.getByRole('textbox',{name:'Note title 1'});
 fireEvent.change(title,{target:{value:'Protected managed title'}});
 fireEvent.keyDown(title,{key:'Enter'});
 // Establish the managed failure explicitly before exercising the linked Save controls.
 fireEvent.keyDown(within(screen.getByRole('region',{name:'Editor pane 1'})).getByRole('textbox',{name:'Editor body'}),{key:'s',ctrlKey:true});
 await screen.findByText(/stored in a recovery draft/);
 const managedAttempts=invoke.mock.calls.filter(([r])=>r.kind==='commitDraft').length;
 const saves=()=>invoke.mock.calls.filter(([r])=>r.kind==='linked'&&r.request.op==='save');
 const captures=()=>invoke.mock.calls.filter(([r])=>r.kind==='linked'&&r.request.op==='protect');
 body.focus();
 fireEvent.input(body);
 fireEvent.keyDown(body,{key:'s',ctrlKey:true,isComposing:true});
 expect(saves()).toHaveLength(0);
 fireEvent.keyDown(body,{key:'s',ctrlKey:true});
 await waitFor(()=>expect(saves()).toHaveLength(1));
 await waitFor(()=>expect(within(linked).getByText('source unchanged')).toBeTruthy());
 expect(saves()[0][0].request).toEqual({op:'save',id:'plan',token:captures()[0][0].request.token,sequence:1});
 const save=within(linked).getByRole('button',{name:'Save linked Markdown'});
 await waitFor(()=>expect(save).toHaveProperty('disabled',false));
 fireEvent.input(within(linked).getByRole('textbox',{name:'Editor body'}));
 fireEvent.click(save);
 await waitFor(()=>expect(saves()).toHaveLength(2));
 expect(saves()[1][0].request).toEqual({op:'save',id:'plan',token:captures()[1][0].request.token,sequence:2});
 expect(invoke.mock.calls.filter(([r])=>r.kind==='commitDraft')).toHaveLength(managedAttempts);
 expect(screen.getByRole('button',{name:'Note title 1'})).toHaveProperty('value','Protected managed title');
 expect(screen.getByText(/stored in a recovery draft/)).toBeTruthy();
});

it('resolves one note without requiring a second conflicted note to commit first',async()=>{
 const browse={screen:'resources',collection:null,criteria:{query:'',content:false,order:'created'}};
 setup(undefined,{version:1,documents:[{id:'1'},{id:'2'}],activePane:1,ratio:50,browse,sidebar:true,companion:'sessions'});
 const original=invoke.getMockImplementation()!;
 const drafts=new Map<string,Draft>(),discards:string[]=[],commitAttempts:string[]=[];
 invoke.mockImplementation(async r=>{
  if(r.kind==='draft'){drafts.set(r.id,r);return {sequence:r.sequence};}
  if(r.kind==='drafts')return [...drafts.values()];
  if(r.kind==='readDraft')return drafts.get(r.id);
  if(r.kind==='read')return {...await original(r),revision:2};
  if(r.kind==='commitDraft'){commitAttempts.push(r.id);throw Error('Note revision conflict');}
  if(r.kind==='discardDraft'){
   const draft=drafts.get(r.id)!;
   expect(r.token).toBe(draft.token);expect(r.sequence).toBe(draft.sequence);
   discards.push(r.id);drafts.delete(r.id);return {};
  }
  return original(r);
 });
 await waitFor(()=>expect(document.querySelector('.next-shell')?.getAttribute('data-session-ready')).toBe('true'));
 // Scope role queries after startup so shell-wide accessibility scans do not compete with pane-entry frames.
 const paneArea=screen.getByRole('separator',{name:'Resize panes 1 and 2'}).closest<HTMLElement>('.next-panes')!;
 await within(paneArea).findByRole('button',{name:'Note title 2'});
 for(const n of [1,2]){
  const label='Note title '+n;
  fireEvent.click(within(paneArea).getByRole('button',{name:label}));
  const title=within(paneArea).getByRole('textbox',{name:label});
  fireEvent.change(title,{target:{value:'Local change '+n}});
  fireEvent.keyDown(title,{key:'Enter'});
 }
 await waitFor(()=>expect(new Set(commitAttempts)).toEqual(new Set(['1','2'])),{timeout:3000});
 await screen.findByRole('dialog',{name:'Saved version changed'});
 fireEvent.click(screen.getByRole('button',{name:'Discard draft and use saved'}));
 await waitFor(()=>expect(discards).toHaveLength(1));
 const remaining=discards[0]==='1'?'2':'1';
 expect(drafts.get(remaining)?.title).toBe('Local change '+remaining);
 expect(commitAttempts).toHaveLength(2);
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
 fireEvent.click(screen.getByRole('button',{name:'Review versions'}));
 expect(await screen.findByRole('dialog',{name:'Saved version changed'})).toBeTruthy();
});
it('reports a refused recovery action inside its comparison without retrying on newer evidence',async()=>{
 setup();
 const original=invoke.getMockImplementation()!;
 let durable:Draft|undefined,discardAttempts=0;
 invoke.mockImplementation(async r=>{
  if(r.kind==='draft'){durable=r;return {sequence:r.sequence};}
  if(r.kind==='drafts')return durable?[durable]:[];
  if(r.kind==='readDraft')return durable;
  if(r.kind==='read')return {...await original(r),revision:2};
  if(r.kind==='commitDraft')throw Error('Note revision conflict');
  if(r.kind==='discardDraft'){
   discardAttempts++;
   expect(r.sequence).toBe(durable!.sequence-1);
   expect(r.token).toBe(durable!.token);
   throw Error('A newer protected draft already exists');
  }
  return original(r);
 });
 fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));
 const editor=await screen.findByRole('textbox',{name:'Editor body'});
 fireEvent.click(screen.getByRole('button',{name:'Note title 1'}));
 const title=screen.getByRole('textbox',{name:'Note title 1'});
 fireEvent.change(title,{target:{value:'Reviewed edit'}});
 fireEvent.keyDown(title,{key:'Enter'});
 const dialog=await screen.findByRole('dialog',{name:'Saved version changed'}, {timeout:3000});
 durable={...durable!,sequence:durable!.sequence+1,title:'Newer protected edit'};
 fireEvent.click(within(dialog).getByRole('button',{name:'Discard draft and use saved'}));
 const alert=await within(dialog).findByRole('alert');
 expect(alert.textContent).toContain('A newer protected draft already exists');
 expect(within(dialog).getByText('Reviewed edit')).toBeTruthy();
 expect(within(dialog).queryByText('Newer protected edit')).toBeNull();
 expect(discardAttempts).toBe(1);
 expect(durable.title).toBe('Newer protected edit');
 fireEvent.click(within(dialog).getByRole('button',{name:'Close modal'}));
 expect(screen.getByRole('textbox',{name:'Editor body'})).toBe(editor);
 expect(screen.getByRole('button',{name:'Note title 1'})).toHaveProperty('value','Reviewed edit');
 fireEvent.click(screen.getByRole('button',{name:'Review versions'}));
 const reopened=await screen.findByRole('dialog',{name:'Saved version changed'});
 expect(within(reopened).getByText('Newer protected edit')).toBeTruthy();
 expect(discardAttempts).toBe(1);
});
it('reopens a conflicted note comparison from its save indicator',async()=>{
 setup();
 const original=invoke.getMockImplementation()!;
 let draft:Draft|undefined,commitAttempts=0;
 invoke.mockImplementation(async r=>{
  if(r.kind==='draft'){draft=r;return {sequence:r.sequence};}
  if(r.kind==='drafts')return draft?[draft]:[];
  if(r.kind==='readDraft')return draft;
  if(r.kind==='read')return {...await original(r),revision:2};
  if(r.kind==='commitDraft'){commitAttempts++;throw Error('Note revision conflict');}
  return original(r);
 });
 fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));
 await screen.findByRole('textbox',{name:'Editor body'});
 fireEvent.click(screen.getByRole('button',{name:'Note title 1'}));
 const title=screen.getByRole('textbox',{name:'Note title 1'});
 fireEvent.change(title,{target:{value:'Protected edit'}});
 fireEvent.keyDown(title,{key:'Enter'});
 const first=await screen.findByRole('dialog',{name:'Saved version changed'},{timeout:3000});
 fireEvent.click(within(first).getByRole('button',{name:'Close modal'}));
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
 fireEvent.click(screen.getByRole('button',{name:'Saved version changed · review required'}));
 const reopened=await screen.findByRole('dialog',{name:'Saved version changed'});
 expect(within(reopened).getByText('Protected edit')).toBeTruthy();
 expect(commitAttempts).toBe(1);
});
it('opens Settings over the existing note without remounting its editor or changing history',async()=>{
 setup();fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));const editor=await screen.findByRole('textbox',{name:'Editor body'});
 const trigger=screen.getByRole('button',{name:'Settings'});trigger.focus();const back=screen.getByRole('button',{name:'Journey back'}).getAttribute('disabled');fireEvent.click(trigger);
 expect(await screen.findByRole('dialog',{name:'Settings'})).toBeTruthy();expect(screen.getByRole('textbox',{name:'Editor body'})).toBe(editor);expect(screen.getByRole('button',{name:'Journey back'}).getAttribute('disabled')).toBe(back);
 fireEvent.click(screen.getByRole('button',{name:'Close settings'}));await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());expect(screen.getByRole('textbox',{name:'Editor body'})).toBe(editor);await waitFor(()=>expect(document.activeElement).toBe(trigger));
});
it('returns focus through the command palette when Settings closes',async()=>{
 setup();await screen.findByRole('button',{name:'Note 1'});const trigger=screen.getByRole('button',{name:'Commands'});trigger.focus();fireEvent.click(trigger);const input=await screen.findByRole('combobox',{name:'Search commands'});fireEvent.change(input,{target:{value:'Settings'}});fireEvent.keyDown(input,{key:'Enter'});await screen.findByRole('dialog',{name:'Settings'});fireEvent.click(screen.getByRole('button',{name:'Close settings'}));await waitFor(()=>expect(document.activeElement).toBe(trigger));
});
it('uses modifier/checkbox selection, preserves groups for context menus and restores focus before clearing',async()=>{
 setup();const a=await screen.findByRole('button',{name:'Note 1'}),b=screen.getByRole('button',{name:'Note 2'});
 fireEvent.click(a,{ctrlKey:true});fireEvent.click(b,{ctrlKey:true});expect(screen.getByText('2 selected · this page only')).toBeTruthy();
 fireEvent.contextMenu(b,{clientX:1100,clientY:800});await screen.findByRole('menu');expect(screen.getByText('Add 2 notes to collection…')).toBeTruthy();
 fireEvent.keyDown(document,{key:'Escape'});await waitFor(()=>expect(screen.queryByRole('menu')).toBeNull());expect(document.activeElement).toBe(b);
 fireEvent.keyDown(document,{key:'Escape'});await waitFor(()=>expect(screen.queryByText('2 selected · this page only')).toBeNull());
 fireEvent.click(screen.getByRole('checkbox',{name:'Select Note 1'}));expect(screen.getByText('1 selected · this page only')).toBeTruthy();
});
it('keeps Rename eligibility and focus consistent in filtered mixed results',async()=>{
 setup(async()=>({items:[...rows(1).slice(0,1),{...rows(4)[0],id:'linked:4',title:'Linked plan'}],total:2,next:null}));
 await screen.findByRole('button',{name:'Note 1'});
 fireEvent.change(screen.getByRole('searchbox',{name:'Search items'}),{target:{value:'plan'}});
 const linked=await screen.findByRole('checkbox',{name:'Select Linked plan'});
 const managed=screen.getByRole('checkbox',{name:'Select Note 1'});
 fireEvent.click(managed);
 fireEvent.click(linked);
 managed.focus();
 fireEvent.keyDown(managed,{key:'F10',shiftKey:true});
 expect(within(await screen.findByRole('menu')).queryByText('Rename…')).toBeNull();
 fireEvent.keyDown(document,{key:'Escape'});
 expect(fireEvent.keyDown(managed,{key:'F2'})).toBe(true);
 expect(screen.getByText('2 selected · this page only')).toBeTruthy();
 expect(document.activeElement).toBe(managed);
 fireEvent.click(managed);
 linked.focus();
 fireEvent.contextMenu(linked);
 expect(within(await screen.findByRole('menu')).queryByText('Rename…')).toBeNull();
 fireEvent.keyDown(document,{key:'Escape'});
 expect(fireEvent.keyDown(linked,{key:'F2'})).toBe(true);
 expect(document.activeElement).toBe(linked);
 expect(invoke.mock.calls.filter(([r])=>r.kind==='read')).toEqual([]);
 managed.focus();
 expect(fireEvent.keyDown(managed,{key:'F2'})).toBe(false);
 await screen.findByRole('dialog',{name:'Rename resource'});
 fireEvent.keyDown(document,{key:'Escape'});
 await act(async()=>{await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));});
 expect(document.activeElement).toBe(managed);
 expect(screen.getByText('1 selected · this page only')).toBeTruthy();
 expect((managed as HTMLInputElement).checked).toBe(true);
 expect((linked as HTMLInputElement).checked).toBe(false);
 expect(invoke.mock.calls.filter(([r])=>r.kind==='media'&&r.request?.op==='rename')).toEqual([]);
});
it('returns focus to the control that opened Library resource actions',async()=>{
 setup();await screen.findByRole('button',{name:'Note 1'});
 const actions=screen.getByRole('button',{name:'Actions for Note 1'});
 const checkbox=screen.getByRole('checkbox',{name:'Select Note 1'});
 for(const trigger of [actions,checkbox]){
  trigger.focus();
  if(trigger===actions)fireEvent.click(trigger);
  else fireEvent.keyDown(trigger,{key:'F10',shiftKey:true});
  const menu=await screen.findByRole('menu');
  expect(menu.contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(document,{key:'Escape'});
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(trigger);
 }
});
it('restores the focused Library checkbox after right-click and Escape',async()=>{
 setup();
 const checkbox=await screen.findByRole('checkbox',{name:'Select Note 1'});
 checkbox.focus();
 fireEvent.contextMenu(checkbox,{clientX:100,clientY:100});
 expect((await screen.findByRole('menu')).contains(document.activeElement)).toBe(true);
 fireEvent.keyDown(document,{key:'Escape'});
 expect(screen.queryByRole('menu')).toBeNull();
 expect(document.activeElement).toBe(checkbox);
});
it('returns keyboard focus to the Library row when scrolling dismisses its menu',async()=>{
 setup();const row=await screen.findByRole('button',{name:'Note 1'});
 row.focus();fireEvent.keyDown(row,{key:'F10',shiftKey:true});
 const menu=await screen.findByRole('menu');
 expect(menu.contains(document.activeElement)).toBe(true);
 fireEvent.scroll(menu);expect(screen.getByRole('menu')).toBe(menu);
 fireEvent.scroll(row.closest('[data-list-focus]')!);
 expect(screen.queryByRole('menu')).toBeNull();
 expect(document.activeElement===row).toBe(true);
});
it('owns list shortcuts only, clears on pagination and opens the keyboard-focused resource',async()=>{
 setup();const a=await screen.findByRole('button',{name:'Note 1'});a.focus();fireEvent.keyDown(a,{key:'ArrowDown'});
 await waitFor(()=>expect(document.activeElement).toBe(screen.getByRole('button',{name:'Note 2'})));
 fireEvent.keyDown(document.activeElement!,{key:' ',code:'Space'});expect(screen.getByText('1 selected · this page only')).toBeTruthy();
 fireEvent.keyDown(document.activeElement!,{key:'a',ctrlKey:true});expect(screen.getByText('3 selected · this page only')).toBeTruthy();
 fireEvent.keyDown(document.activeElement!,{key:'Enter'});await screen.findByRole('textbox',{name:'Editor body'});
 const editor=screen.getByRole('textbox',{name:'Editor body'});editor.focus();fireEvent.keyDown(editor,{key:'a',ctrlKey:true});expect(screen.queryByRole('searchbox',{name:'Search items'})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'Return to Library'}));await screen.findByRole('button',{name:'Clear resource selection'});fireEvent.click(screen.getByRole('button',{name:'Clear resource selection'}));
 fireEvent.click(screen.getByRole('button',{name:'Next'}));await screen.findByRole('button',{name:'Note 4'});expect(screen.queryByText(/selected · this page only/)).toBeNull();
});
it('shares bulk destinations through the context menu and keeps text shortcuts inside its dialog',async()=>{
 setup();const a=await screen.findByRole('button',{name:'Note 1'});fireEvent.click(a,{ctrlKey:true});fireEvent.click(screen.getByRole('button',{name:'Note 2'}),{ctrlKey:true});
 fireEvent.keyDown(a,{key:'F10',shiftKey:true});await screen.findByRole('menu');fireEvent.click(screen.getByRole('menuitem',{name:'Add 2 notes to collection…'}));
 const search=await screen.findByRole('searchbox',{name:'Find destination collection'});fireEvent.keyDown(search,{key:'a',ctrlKey:true});expect(screen.getByText('2 selected · this page only')).toBeTruthy();
 fireEvent.change(search,{target:{value:'Research'}});fireEvent.click(screen.getByRole('option',{name:'Research'}));fireEvent.click(screen.getByRole('button',{name:'Add to collection'}));
 await waitFor(()=>expect(invoke).toHaveBeenCalledWith({kind:'bulkMembership',ids:['1','2'],add:'destination',remove:null}));await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());expect(screen.queryByText('2 selected · this page only')).toBeNull();
});

it('offers source membership actions only for split notes actually in the Library collection',async()=>{
 const browse={screen:'resources',collection:'destination',criteria:{query:'',content:false,order:'created'}};
 setup(undefined,{version:1,documents:[{id:'1'},{id:'2'}],activePane:1,ratio:50,browse,sidebar:true,companion:'sessions'});
 const original=invoke.getMockImplementation()!;
 const members=new Set(['1']);
 invoke.mockImplementation(async r=>{
  if(r.kind==='list'&&r.collection==='destination'){
   const items=rows(1).filter(note=>members.has(note.id));
   return {items,total:items.length,next:null};
  }
  if(r.kind==='media'&&r.request?.op==='presentation'){
   return r.request.ids.map((id:string)=>({id,pinned:false,tags:[],collections:members.has(id)?[{id:'destination',name:'Research'}]:[]}));
  }
  if(r.kind==='bulkMembership'){
   for(const id of r.ids){
    if(r.remove==='destination')members.delete(id);
    if(r.add==='destination')members.add(id);
   }
   return {requested:r.ids.length,added:Number(!!r.add),removed:Number(!!r.remove),unchanged:0};
  }
  return original(r);
 });
 const menuFor=async(id:string)=>{
  const pane=document.querySelector<HTMLElement>('[data-note-id="'+id+'"]')!;
  fireEvent.click(within(pane).getByRole('button',{name:'Organize note'}));
  return within(await screen.findByRole('menu'));
 };
 await waitFor(()=>expect(document.querySelector('[data-note-id="2"]')).toBeTruthy());
 let menu=await menuFor('2');
 for(const name of ['Cut memberships','Move to collection…','Remove from this collection…']){
  expect(menu.queryByRole('menuitem',{name})).toBeNull();
 }
 fireEvent.click(menu.getByRole('menuitem',{name:'Add note to collection…'}));
 const add=within(await screen.findByRole('dialog',{name:'Add to collection'}));
 expect(add.queryByText('From Research')).toBeNull();
 fireEvent.click(add.getByRole('option',{name:'Research'}));
 fireEvent.click(add.getByRole('button',{name:'Add to collection'}));
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
 const pane2=document.querySelector<HTMLElement>('[data-note-id="2"]')!;
 await within(pane2).findByText('Research');
 menu=await menuFor('2');
 fireEvent.click(menu.getByRole('menuitem',{name:'Remove from this collection…'}));
 const remove=within(await screen.findByRole('dialog',{name:'Remove from this collection'}));
 expect(remove.getByText('From Research')).toBeTruthy();
 fireEvent.click(remove.getByRole('button',{name:'Remove from this collection'}));
 await waitFor(()=>expect(within(pane2).queryByText('Research')).toBeNull());
 menu=await menuFor('2');
 expect(menu.queryByRole('menuitem',{name:'Remove from this collection…'})).toBeNull();
 fireEvent.keyDown(document,{key:'Escape'});
 fireEvent.click(screen.getByRole('button',{name:'Return to Library'}));
 const row=await screen.findByRole('button',{name:'Note 1'});
 expect(screen.queryByRole('button',{name:'Note 2'})).toBeNull();
 fireEvent.keyDown(row,{key:'F10',shiftKey:true});
 expect(within(await screen.findByRole('menu')).getByRole('menuitem',{name:'Remove from this collection…'})).toBeTruthy();
 expect(invoke.mock.calls.filter(([r])=>r.kind==='bulkMembership').map(([r])=>r)).toEqual([
  {kind:'bulkMembership',ids:['2'],add:'destination',remove:null},
  {kind:'bulkMembership',ids:['2'],add:null,remove:'destination'},
 ]);
});
it('debounces search, ignores stale replies and keeps text/list shortcut ownership separate',async()=>{
 let release:(r:unknown)=>void=()=>{};
 setup(async r=>r.options?.query==='old'?new Promise(resolve=>{release=resolve;}):{items:[{id:'8',title:'Nebula',revision:1,updatedAt:''}],total:1,next:null});
 const search=await screen.findByRole('searchbox',{name:'Search items'});
 fireEvent.change(search,{target:{value:'old'}});await waitFor(()=>expect(invoke.mock.calls.some(([r])=>r.kind==='search'&&r.options.query==='old')).toBe(true));
 fireEvent.click(screen.getByRole('button',{name:'Note 1'}),{ctrlKey:true});expect(screen.queryByText('1 selected · this page only')).toBeNull();
 fireEvent.change(search,{target:{value:'neb'}});await screen.findByRole('button',{name:'Nebula'});
 release({items:[{id:'9',title:'Stale',revision:1,updatedAt:''}],total:1,next:null});await new Promise(resolve=>setTimeout(resolve,10));expect(screen.queryByRole('button',{name:'Stale'})).toBeNull();
 search.focus();fireEvent.keyDown(search,{key:'a',ctrlKey:true});expect(screen.queryByText('1 selected · this page only')).toBeNull();
 for(const composing of [{isComposing:true},{keyCode:229}]){
  expect(fireEvent.keyDown(search,{key:'ArrowDown',...composing})).toBe(true);
  expect(document.activeElement).toBe(search);
 }
 fireEvent.keyDown(search,{key:'ArrowDown'});const result=screen.getByRole('button',{name:'Nebula'});expect(document.activeElement).toBe(result);
 fireEvent.keyDown(result,{key:' '});expect(screen.getByText('1 selected · this page only')).toBeTruthy();fireEvent.keyDown(document,{key:'Escape'});expect((search as HTMLInputElement).value).toBe('neb');
 fireEvent.keyDown(document,{key:'Escape'});await screen.findByRole('button',{name:'Note 1'});expect((search as HTMLInputElement).value).toBe('');
});
it('opens results without losing query context, restores the prior browse page and reports query failures',async()=>{
 setup(async r=>{if(r.options?.query==='failure')throw Error('Search unavailable');return {items:[{id:'8',title:'Nebula',revision:1,updatedAt:''}],total:1,next:null};});
 await screen.findByRole('button',{name:'Note 1'});fireEvent.click(screen.getByRole('button',{name:'Next'}));await screen.findByRole('button',{name:'Note 4'});
 const search=screen.getByRole('searchbox',{name:'Search items'});fireEvent.change(search,{target:{value:'neb'}});fireEvent.click(await screen.findByRole('button',{name:'Nebula'}));await screen.findByRole('textbox',{name:'Editor body'});expect(screen.queryByRole('searchbox')).toBeNull();fireEvent.click(screen.getByRole('button',{name:'Return to Library'}));await screen.findByRole('searchbox',{name:'Search items'});expect((screen.getByRole('searchbox',{name:'Search items'}) as HTMLInputElement).value).toBe('neb');
 fireEvent.click(screen.getByRole('button',{name:'Clear search and filters'}));await screen.findByRole('button',{name:'Note 4'});expect(screen.getByText('Page 2 of 2')).toBeTruthy();
 fireEvent.change(screen.getByRole('searchbox',{name:'Search items'}),{target:{value:'failure'}});await screen.findByText('Error: Search unavailable');expect(screen.queryByRole('button',{name:'Note 4'})).toBeNull();expect(screen.queryByRole('textbox',{name:'Editor body'})).toBeNull();
});

it('clears search with Escape without leaving the current Recent view',async()=>{
 setup(async r=>r.options?.view==='recent'?{items:[{id:'12',title:r.options.query?'Filtered recent':'Recent note',revision:1,updatedAt:''}],total:1,next:null}:{items:[],total:0,next:null});
 await screen.findByRole('button',{name:'Note 1'});
 fireEvent.click(within(document.querySelector<HTMLElement>('.sidebar-primary')!).getByRole('button',{name:'Recent'}));
 await screen.findByRole('button',{name:'Recent note'});
 const search=screen.getByRole('searchbox',{name:'Search items'});
 search.focus();fireEvent.change(search,{target:{value:'filter'}});
 await screen.findByRole('button',{name:'Filtered recent'});
 fireEvent.keyDown(document,{key:'Escape'});
 await screen.findByRole('button',{name:'Recent note'});
 expect(search).toHaveProperty('value','');
 expect(screen.getByRole('heading',{name:'Recents',level:1})).toBeTruthy();
 fireEvent.keyDown(document,{key:'Escape'});
 expect(document.activeElement).toBe(screen.getByRole('button',{name:'Recent note'}));
});
it('offers a reset when saved-content matching is the only changed search option',async()=>{
 setup();await screen.findByRole('button',{name:'Note 1'});
 const options=screen.getByRole('button',{name:'Search options'});
 expect(options.querySelector('svg.lucide-chevron-down[aria-hidden=true]')).toBeTruthy();
 expect(options.getAttribute('aria-haspopup')).toBe('dialog');
 options.focus();
 fireEvent.click(options);
 expect(options.getAttribute('aria-expanded')).toBe('true');
 fireEvent.change(screen.getByRole('combobox',{name:'Search text'}),{target:{value:'content'}});
 fireEvent.keyDown(document,{key:'Escape'});
 await waitFor(()=>expect(document.activeElement).toBe(options));
 fireEvent.click(screen.getByRole('button',{name:'Clear search and filters'}));
 expect(screen.getByRole('searchbox',{name:'Search items'})).toHaveProperty('placeholder','Search titles…');
 expect(screen.queryByRole('button',{name:'Clear search and filters'})).toBeNull();
});
it('keeps workspace creation open for correction when the destination is refused',async()=>{
 setup();
 const original=invoke.getMockImplementation()!;
 const picker=vi.mocked((await import('@tauri-apps/plugin-dialog')).open);
 picker.mockResolvedValueOnce('C:\\fixture').mockResolvedValueOnce('C:\\fixture');
 const destination='C:\\fixture\\New workspace';
 let created=false;
 invoke.mockImplementation(async r=>{
  if(r.kind==='new'){
   if(r.path===destination)throw Error('Destination already exists');
   created=true;
   return {path:r.path,settings:{theme:'light'},collections:[]};
  }
  if(created&&r.kind==='snapshot')return {path:'C:\\fixture\\Separate workspace',settings:{theme:'light'},collections:[]};
  if(created&&r.kind==='list')return {items:rows(20),total:3,next:null};
  return original(r);
 });
 fireEvent.click(await screen.findByRole('button',{name:'Import and transfers'}));
 fireEvent.click(await screen.findByRole('menuitem',{name:'Create local workspace…'}));
 const dialog=await screen.findByRole('dialog',{name:'Create local workspace'});
 const name=within(dialog).getByRole('textbox',{name:'New output folder name'});
 const create=within(dialog).getByRole('button',{name:'Create workspace'});
 fireEvent.click(create);
 expect((await within(dialog).findByRole('alert')).textContent).toContain('Destination already exists');
 expect(name).toHaveProperty('value','New workspace');
 expect(invoke).toHaveBeenCalledWith({kind:'new',path:destination});
 expect(created).toBe(false);
 fireEvent.change(name,{target:{value:'Separate workspace'}});
 fireEvent.click(create);
 await waitFor(()=>expect(screen.queryByRole('dialog',{name:'Create local workspace'})).toBeNull());
 expect(await screen.findByRole('button',{name:'Note 20'})).toBeTruthy();
});
it('keeps unprotected edits in the old workspace and commits them before a successful switch',async()=>{
 setup();
 const original=invoke.getMockImplementation()!;
 const picker=vi.mocked((await import('@tauri-apps/plugin-dialog')).open);
 picker.mockClear();picker.mockResolvedValue('new-fixture');
 let refuseDraft=true,switched=false;
 const order:string[]=[];
 invoke.mockImplementation(async r=>{
  if(r.kind==='draft'){
   expect(switched).toBe(false);
   expect(r.title).toBe('Important edit in old workspace');
   order.push('draft');
   if(refuseDraft)throw Error('Disk full in old workspace');
   return {sequence:r.sequence};
  }
  if(r.kind==='commitDraft'){expect(switched).toBe(false);order.push('commit');return {revision:2};}
  if(r.kind==='session'&&r.path==='fixture')order.push('receipt');
  if(r.kind==='open'){order.push('open');switched=true;return {path:'new-fixture',settings:{theme:'light'},collections:[]};}
  if(switched&&r.kind==='snapshot')return {path:'new-fixture',settings:{theme:'light'},collections:[]};
  if(switched&&r.kind==='list')return {items:rows(20),total:3,next:null};
  return original(r);
 });
 fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));
 await screen.findByRole('textbox',{name:'Editor body'});
 fireEvent.click(screen.getByRole('button',{name:'Note title 1'}));
 const title=screen.getByRole('textbox',{name:'Note title 1'});
 fireEvent.change(title,{target:{value:'Important edit in old workspace'}});
 fireEvent.keyDown(title,{key:'Enter'});
 const workspace=screen.getByRole('button',{name:'Open workspace'});
 fireEvent.click(workspace);
 expect(await screen.findByText(/The latest edits aren’t protected yet/)).toBeTruthy();
 await waitFor(()=>expect(workspace).toHaveProperty('disabled',false));
 expect(order).not.toContain('open');
 expect(picker).not.toHaveBeenCalled();
 expect(screen.getByRole('button',{name:'Note title 1'})).toHaveProperty('value','Important edit in old workspace');
 order.length=0;refuseDraft=false;
 fireEvent.click(workspace);
 await screen.findByRole('button',{name:'Note 20'});
 expect(picker).toHaveBeenCalledTimes(1);
 expect(order).toEqual(['draft','commit','receipt','open']);
 expect(screen.queryByRole('textbox',{name:'Editor body'})).toBeNull();
});

it('resets search when changing workspaces without letting query epochs hide new workspace metadata',async()=>{
 setup(async()=>({items:[{id:'8',title:'Nebula',revision:1,updatedAt:''}],total:1,next:null}));
 const search=await screen.findByRole('searchbox',{name:'Search items'});fireEvent.change(search,{target:{value:'neb'}});await screen.findByRole('button',{name:'Nebula'});
 const original=invoke.getMockImplementation()!;let switched=false;
 invoke.mockImplementation(async r=>{if(r.kind==='open'){switched=true;return null;}if(switched&&r.kind==='snapshot')return {path:'new-fixture',settings:{theme:'light'},collections:[]};if(switched&&r.kind==='list')return {items:rows(20),total:3,next:null};return original(r);});
 const dialog=await import('@tauri-apps/plugin-dialog');vi.mocked(dialog.open).mockResolvedValue('new-fixture');
 fireEvent.click(screen.getByRole('button',{name:'Open workspace'}));await screen.findByRole('button',{name:'Note 20'});expect(screen.getAllByText('new-fixture').length).toBeGreaterThan(0);expect((search as HTMLInputElement).value).toBe('');
});

it('returns through history without retaining hidden editors and preserves the Library search',async()=>{
 setup();await screen.findByRole('button',{name:'Note 1'});fireEvent.click(screen.getByRole('button',{name:'Note 1'}));await screen.findByRole('textbox',{name:'Editor body'});expect(screen.queryByRole('searchbox',{name:'Search items'})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'Application menu'}));fireEvent.click(await screen.findByRole('menuitem',{name:'Workspace Back'}));await screen.findByRole('searchbox',{name:'Search items'});expect(screen.queryByRole('textbox',{name:'Editor body'})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'Forward'}));await screen.findByRole('textbox',{name:'Editor body'});fireEvent.click(screen.getByRole('button',{name:'Return to Library'}));await screen.findByRole('button',{name:'Note 1'});
});
it('shows Back eligibility for the active split and keeps workspace Back available for filtered Library history',async()=>{
 setup(async()=>({items:[{id:'8',title:'Nebula',revision:1,updatedAt:''}],total:1,next:null}));
 await screen.findByRole('button',{name:'Note 1'});
 const search=screen.getByRole('searchbox',{name:'Search items'});
 search.focus();
 fireEvent.change(search,{target:{value:'neb'}});
 const result=await screen.findByRole('button',{name:'Nebula'});
 fireEvent.keyDown(search,{key:'ArrowDown'});
 await waitFor(()=>expect(document.activeElement).toBe(result));
 fireEvent.keyDown(result,{key:'Enter'});
 const opened=await screen.findByRole('textbox',{name:'Editor body'});
 expect(fireEvent.keyDown(opened,{key:'ArrowLeft',code:'ArrowLeft',ctrlKey:true,altKey:true})).toBe(true);
 const menu=screen.getByRole('button',{name:'Application menu'});
 fireEvent.click(menu);
 expect(screen.getByRole('menuitem',{name:'Navigate Back'})).toHaveProperty('disabled',true);
 fireEvent.click(screen.getByRole('menuitem',{name:'Workspace Back'}));
 const restored=await screen.findByRole('searchbox',{name:'Search items'});
 expect(restored).toHaveProperty('value','neb');
 await waitFor(()=>expect(document.activeElement).toBe(screen.getByRole('button',{name:'Nebula'})));
 fireEvent.click(screen.getByRole('button',{name:'Forward'}));
 await screen.findByRole('textbox',{name:'Editor body'});
 fireEvent.click(screen.getByRole('button',{name:'Split active note'}));
 await waitFor(()=>expect(screen.getAllByRole('textbox',{name:'Editor body'})).toHaveLength(2));
 const second=screen.getAllByRole('textbox',{name:'Editor body'})[1];
 act(()=>second.focus());
 await waitFor(()=>expect(document.querySelector('.next-panes')?.getAttribute('data-active-pane')).toBe('1'));
 fireEvent.click(within(second).getByRole('button',{name:'Follow note 2'}));
 await waitFor(()=>expect(screen.getByRole('button',{name:'Note title 2'})).toHaveProperty('value','Note 2'));
 expect(screen.getByRole('button',{name:'Journey back'})).toHaveProperty('disabled',false);
 fireEvent.keyDown(window,{key:'ArrowLeft',code:'ArrowLeft',altKey:true});
 await waitFor(()=>expect(document.querySelector('.next-panes')?.getAttribute('data-active-pane')).toBe('0'));
 await waitFor(()=>expect(screen.getByRole('button',{name:'Journey back'})).toHaveProperty('disabled',true));
 fireEvent.click(menu);
 expect(screen.getByRole('menuitem',{name:'Navigate Back'})).toHaveProperty('disabled',true);
 fireEvent.keyDown(document,{key:'Escape'});
 fireEvent.keyDown(window,{key:'ArrowRight',code:'ArrowRight',altKey:true});
 await waitFor(()=>expect(document.querySelector('.next-panes')?.getAttribute('data-active-pane')).toBe('1'));
 await waitFor(()=>expect(screen.getByRole('button',{name:'Journey back'})).toHaveProperty('disabled',false));
 fireEvent.click(menu);
 expect(screen.getByRole('menuitem',{name:'Navigate Back'})).toHaveProperty('disabled',false);
 fireEvent.click(screen.getByRole('menuitem',{name:'Navigate Back'}));
 await waitFor(()=>expect(screen.getByRole('button',{name:'Note title 2'})).toHaveProperty('value','Note 8'));
 expect(screen.getByRole('button',{name:'Journey forward'})).toHaveProperty('disabled',false);
});
it('exposes OLED through the real persisted theme command and accessible companion categories',async()=>{
 setup();await screen.findByRole('button',{name:'Note 1'});fireEvent.click(screen.getByRole('button',{name:'Appearance'}));fireEvent.click(await screen.findByRole('button',{name:'OLED black'}));await waitFor(()=>expect(invoke).toHaveBeenCalledWith(expect.objectContaining({kind:'preferences',value:expect.objectContaining({theme:'oled'})})));fireEvent.click(screen.getByRole('tab',{name:'Collections'}));expect(screen.getByRole('button',{name:'Research'})).toBeTruthy();fireEvent.click(screen.getByRole('button',{name:'Toggle sidebar'}));expect(screen.getByRole('button',{name:'Toggle sidebar'}).getAttribute('aria-expanded')).toBe('false');
});

it('returns from Help to the active workspace and lets Library search dismiss Help',async()=>{setup();await screen.findByRole('button',{name:'Note 1'});fireEvent.click(screen.getByRole('button',{name:'Note 1'}));await screen.findByRole('textbox',{name:'Editor body'});fireEvent.click(screen.getByRole('button',{name:'Help Center'}));await screen.findByRole('button',{name:'Close modal'});expect(screen.getByRole('textbox',{name:'Editor body'})).toBeTruthy();fireEvent.click(screen.getByRole('button',{name:'Close modal'}));await screen.findByRole('textbox',{name:'Editor body'});fireEvent.click(screen.getByRole('button',{name:'Help Center'}));await screen.findByRole('button',{name:'Close modal'});fireEvent.click(screen.getByRole('button',{name:'Search Library'}));await screen.findByRole('searchbox',{name:'Search items'});expect(screen.queryByRole('button',{name:'Close modal'})).toBeNull();});

it('keeps the surviving managed editor mounted when its first sibling closes',async()=>{setup();await screen.findByRole('button',{name:'Note 1'});fireEvent.click(screen.getByRole('button',{name:'Note 1'}));await screen.findByRole('textbox',{name:'Editor body'});fireEvent.click(screen.getByRole('button',{name:'Split active note'}));await waitFor(()=>expect(screen.getAllByRole('textbox',{name:'Editor body'})).toHaveLength(2));const surviving=screen.getAllByRole('textbox',{name:'Editor body'})[1];fireEvent.click(screen.getAllByRole('button',{name:'Close pane'})[0]);await waitFor(()=>expect(screen.getAllByRole('textbox',{name:'Editor body'})).toHaveLength(1));expect(screen.getByRole('textbox',{name:'Editor body'})).toBe(surviving);});

it('leaves Cut and Paste unclaimed outside a collection while Copy still uses the selection',async()=>{
 setup();
 const note=await screen.findByRole('button',{name:'Note 1'});
 const checkbox=screen.getByRole('checkbox',{name:'Select Note 1'});
 fireEvent.click(checkbox);
 checkbox.focus();
 expect(fireEvent.keyDown(checkbox,{key:'x',ctrlKey:true})).toBe(true);
 expect(fireEvent.keyDown(checkbox,{key:'v',ctrlKey:true})).toBe(true);
 expect(document.activeElement).toBe(checkbox);
 expect((checkbox as HTMLInputElement).checked).toBe(true);
 expect(invoke.mock.calls.filter(([r])=>r.kind==='media'&&['copy','paste'].includes(r.request?.op))).toEqual([]);
 expect(fireEvent.keyDown(checkbox,{key:'c',ctrlKey:true})).toBe(false);
 await waitFor(()=>expect(invoke).toHaveBeenCalledWith({kind:'media',workspace:'fixture',request:{op:'copy',ids:['1'],mode:'copy',collection:null}}));
 expect(note.isConnected).toBe(true);
});

it('keeps Cut and Paste available inside a collection',async()=>{
 setup(undefined,{version:1,documents:[],activePane:0,ratio:50,browse:{screen:'resources',collection:'destination',criteria:{query:'',content:false,order:'created'}},sidebar:true,companion:'shortcuts'});
 const note=await screen.findByRole('button',{name:'Note 1'});
 expect(fireEvent.keyDown(note,{key:'v',ctrlKey:true})).toBe(false);
 await waitFor(()=>expect(invoke).toHaveBeenCalledWith({kind:'media',workspace:'fixture',request:{op:'paste',receipt:'test-receipt',collection:'destination'}}));
 expect(fireEvent.keyDown(note,{key:'x',ctrlKey:true})).toBe(false);
 await waitFor(()=>expect(invoke).toHaveBeenCalledWith({kind:'media',workspace:'fixture',request:{op:'copy',ids:['1'],mode:'cut',collection:'destination'}}));
});

it('uses native resource copying only while the Library owns clipboard shortcuts',async()=>{
 setup();const a=await screen.findByRole('button',{name:'Note 1'});fireEvent.click(a,{ctrlKey:true});fireEvent.click(screen.getByRole('button',{name:'Note 2'}),{ctrlKey:true});a.focus();fireEvent.keyDown(a,{key:'c',ctrlKey:true});await waitFor(()=>expect(invoke).toHaveBeenCalledWith({kind:'media',workspace:'fixture',request:{op:'copy',ids:['1','2'],mode:'copy',collection:null}}));await waitFor(()=>expect(nativeInvoke).toHaveBeenCalledWith('native_resource',expect.objectContaining({action:'clipboardWriteResource',receipt:'test-receipt'})));
 fireEvent.click(a);const editor=await screen.findByRole('textbox',{name:'Editor body'});const copies=invoke.mock.calls.filter(([r])=>r.kind==='media'&&r.request.op==='copy').length;fireEvent.keyDown(editor,{key:'c',ctrlKey:true});fireEvent.keyDown(editor,{key:'v',ctrlKey:true});expect(invoke.mock.calls.filter(([r])=>r.kind==='media'&&r.request.op==='copy')).toHaveLength(copies);
});

it('opens full primary browsers independently of chosen companions and exposes settings through shared commands',async()=>{setup();await screen.findByRole('button',{name:'Note 1'});const primary=document.querySelector('.sidebar-primary')!;fireEvent.click([...primary.querySelectorAll('button')].find(b=>b.textContent==='Collections')!);await screen.findByRole('heading',{name:'Collections',level:1});expect(document.querySelector('[data-browser=collections]')).toBeTruthy();fireEvent.click(screen.getByRole('tab',{name:'Open notes'}));expect(screen.getByLabelText('Automatic sidebar companion').getAttribute('aria-pressed')).toBe('false');expect(document.querySelector('[data-browser=collections]')).toBeTruthy();fireEvent.click([...primary.querySelectorAll('button')].find(b=>b.textContent==='Tags')!);await screen.findByRole('heading',{name:'Tags',level:1});fireEvent.click([...primary.querySelectorAll('button')].find(b=>b.textContent==='Linked sources')!);await screen.findByRole('heading',{name:'Linked Sources',level:1});fireEvent.keyDown(window,{key:',',ctrlKey:true});await screen.findByRole('dialog',{name:'Settings'});expect(document.querySelector('[data-browser=sources]')).toBeTruthy();fireEvent.click(screen.getByRole('button',{name:'Close settings'}));fireEvent.keyDown(window,{key:'k',ctrlKey:true});await screen.findByRole('dialog',{name:'Command palette'});fireEvent.change(screen.getByRole('combobox',{name:'Search commands'}),{target:{value:'Library'}});fireEvent.keyDown(screen.getByRole('combobox',{name:'Search commands'}),{key:'Enter'});await screen.findByRole('heading',{name:'Library',level:1});});
it('restores lightweight pane arrangements and persists identity without note bodies',async()=>{setup(undefined,{version:1,documents:[{id:'1'},{id:'1'}],activePane:1,ratio:62,browse:{screen:'resources',collection:null,criteria:{query:'',content:false,order:'created'}},sidebar:true,companion:'sessions'});await waitFor(()=>expect(screen.getAllByRole('textbox',{name:'Editor body'})).toHaveLength(2));expect(document.querySelector('.next-panes')?.getAttribute('data-active-pane')).toBe('1');expect(screen.getByRole('separator',{name:'Resize panes 1 and 2'}).getAttribute('aria-valuenow')).toBe('62');await waitFor(()=>expect(invoke).toHaveBeenCalledWith(expect.objectContaining({kind:'session',path:'fixture',value:expect.objectContaining({documents:[{id:'1'},{id:'1'}]})})));const receipt=invoke.mock.calls.find(([r])=>r.kind==='session')![0];expect(receipt.value.documents.every((d:Record<string,unknown>)=>!('content' in d))).toBe(true);});

it('keeps protected drafts out of automatic session restoration',async()=>{setup(undefined,{version:1,documents:[{id:'protected'}],activePane:0,ratio:50,browse:{screen:'resources',collection:null,criteria:{query:'',content:false,order:'created'}},sidebar:true,companion:'sessions'});await screen.findAllByText('Protected draft awaits Recovery review');expect(screen.queryByRole('textbox',{name:'Editor body'})).toBeNull();expect(invoke.mock.calls.some(([r])=>r.kind==='save'||r.kind==='discardDraft')).toBe(false);});

it('opening the current workspace preserves its live session instead of leaving restoration disabled',async()=>{setup();await screen.findByRole('button',{name:'Note 1'});fireEvent.click(screen.getByRole('button',{name:'Note 1'}));await screen.findByRole('textbox',{name:'Editor body'});const dialog=await import('@tauri-apps/plugin-dialog');vi.mocked(dialog.open).mockResolvedValueOnce('fixture');const original=invoke.getMockImplementation()!;invoke.mockImplementation(async r=>r.kind==='open'?{path:'fixture',collections:[],settings:{}}:original(r));fireEvent.click(screen.getByRole('button',{name:'Open workspace'}));await waitFor(()=>expect(invoke).toHaveBeenCalledWith({kind:'open',path:'fixture'}));await waitFor(()=>expect(document.querySelector('.next-sidebar-create')).toHaveProperty('disabled',false));expect(screen.getByRole('textbox',{name:'Editor body'})).toBeTruthy();expect(document.querySelector('.next-shell')?.getAttribute('data-session-ready')).toBe('true');});

it('applies the beside-opening preference to remembered sidebar notes',async()=>{setup(undefined,undefined,{openBeside:true});fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));await screen.findByRole('textbox',{name:'Editor body'});fireEvent.click(screen.getByRole('button',{name:'Return to Library'}));fireEvent.click(await screen.findByRole('button',{name:'Note 2'}));await screen.findByRole('textbox',{name:'Editor body'});await waitFor(()=>expect(document.querySelector('[data-open-session="1"] .sidebar-nav')).toBeTruthy());fireEvent.click(document.querySelector('[data-open-session="1"] .sidebar-nav')!);await waitFor(()=>expect(screen.getAllByRole('textbox',{name:'Editor body'})).toHaveLength(2));expect([...document.querySelectorAll('[data-note-id]')].map(e=>e.getAttribute('data-note-id'))).toEqual(['2','1']);});

it('retains one bounded Library page while unmounting editors on return',async()=>{setup();const row=await screen.findByRole('button',{name:'Note 1'});fireEvent.click(row);await screen.findByRole('textbox',{name:'Editor body'});expect(row.isConnected).toBe(true);expect(row.closest('[hidden]')).toBeTruthy();expect(screen.queryByRole('searchbox',{name:'Search items'})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'Return to Library'}));await waitFor(()=>expect(screen.queryByRole('textbox',{name:'Editor body'})).toBeNull());expect(screen.getByRole('button',{name:'Note 1'})).toBe(row);});

it('keeps per-session journeys while direct opens retain independent inactive sessions',async()=>{setup();fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));await screen.findByRole('textbox',{name:'Editor body'});fireEvent.click(screen.getByRole('button',{name:'Follow note 2'}));await waitFor(()=>expect(screen.getByRole('button',{name:'Note title 1'})).toHaveProperty('value','Note 2'));expect(document.querySelectorAll('[data-open-session]')).toHaveLength(1);fireEvent.click(screen.getByRole('button',{name:'Journey back'}));await waitFor(()=>expect(screen.getByRole('button',{name:'Note title 1'})).toHaveProperty('value','Note 1'));fireEvent.click(screen.getByRole('button',{name:'Journey forward'}));await waitFor(()=>expect(screen.getByRole('button',{name:'Note title 1'})).toHaveProperty('value','Note 2'));fireEvent.click(screen.getByRole('button',{name:'Return to Library'}));fireEvent.click(await screen.findByRole('button',{name:'Note 3'}));await screen.findByRole('textbox',{name:'Editor body'});expect(document.querySelectorAll('[data-open-session]')).toHaveLength(2);fireEvent.click(screen.getByRole('button',{name:'Manage open notes'}));fireEvent.click(await screen.findByRole('menuitem',{name:'Close all notes'}));await waitFor(()=>expect(screen.queryByRole('textbox',{name:'Editor body'})).toBeNull());expect(document.querySelectorAll('[data-open-session]')).toHaveLength(0);});
it('persists Quick Access group changes without replacing the full workspace browser',async()=>{setup();await screen.findByRole('button',{name:'Note 1'});fireEvent.click(screen.getByRole('button',{name:'Sidebar options'}));const pinned=await screen.findByRole('checkbox',{name:'Pinned'});fireEvent.click(pinned);await waitFor(()=>expect(invoke).toHaveBeenCalledWith(expect.objectContaining({kind:'preferences',value:expect.objectContaining({sidebarSections:expect.objectContaining({pinned:expect.objectContaining({visible:false})})})})));fireEvent.keyDown(document,{key:'Escape'});fireEvent.click(screen.getByRole('tab',{name:'Collections'}));fireEvent.click(screen.getByRole('button',{name:'Note 1'}));await screen.findByRole('textbox',{name:'Editor body'});expect(screen.getByRole('tab',{name:'Collections'}).getAttribute('aria-selected')).toBe('true');expect(screen.getByLabelText('Automatic sidebar companion').getAttribute('aria-pressed')).toBe('false');});

it('activates each explicit shared view by its own Open Notes session identity',async()=>{setup(undefined,{version:1,documents:[{id:'1'},{id:'1'}],activePane:1,ratio:50,browse:{screen:'resources',collection:null,criteria:{query:'',content:false,order:'created'}},sidebar:true,companion:'sessions'});await waitFor(()=>expect(screen.getAllByRole('textbox',{name:'Editor body'})).toHaveLength(2));const rows=[...document.querySelectorAll('[data-open-session] .sidebar-nav')];expect(rows).toHaveLength(2);fireEvent.click(rows[0]);await waitFor(()=>expect(document.querySelector('.next-panes')?.getAttribute('data-active-pane')).toBe('0'));fireEvent.click(rows[1]);await waitFor(()=>expect(document.querySelector('.next-panes')?.getAttribute('data-active-pane')).toBe('1'));});

it('keeps journey boundary shortcuts inside the active session rather than leaving for workspace history',async()=>{setup();fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));const editor=await screen.findByRole('textbox',{name:'Editor body'});await act(async()=>{fireEvent.keyDown(window,{key:'ArrowLeft',ctrlKey:true,altKey:true});});expect(screen.getByRole('textbox',{name:'Editor body'})).toBe(editor);expect(screen.getByRole('button',{name:'Journey back'})).toHaveProperty('disabled',true);fireEvent.click(screen.getByRole('button',{name:'Follow note 2'}));await waitFor(()=>expect(screen.getByRole('button',{name:'Note title 1'})).toHaveProperty('value','Note 2'));fireEvent.keyDown(window,{key:'ArrowLeft',ctrlKey:true,altKey:true});await waitFor(()=>expect(screen.getByRole('button',{name:'Note title 1'})).toHaveProperty('value','Note 1'));});

it('navigates to the next pane from a focused divider without resizing it',async()=>{
 setup();
 fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));
 await screen.findByRole('textbox',{name:'Editor body'});
 fireEvent.click(screen.getByRole('button',{name:'Split active note'}));
 await waitFor(()=>expect(screen.getAllByRole('textbox',{name:'Editor body'})).toHaveLength(2));
 const [first,second]=screen.getAllByRole('textbox',{name:'Editor body'});
 const divider=screen.getByRole('separator',{name:'Resize panes 1 and 2'});
 await act(async()=>first.focus());
 divider.focus();
 const position=divider.getAttribute('aria-valuenow');
 fireEvent.keyDown(divider,{key:'ArrowRight',code:'ArrowRight',altKey:true});
 expect(divider.getAttribute('aria-valuenow')).toBe(position);
 await waitFor(()=>expect(document.activeElement).toBe(second));
});
it('keyboard cycling focuses duplicate resource views by session identity',async()=>{
 setup();fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));await screen.findByRole('textbox',{name:'Editor body'});fireEvent.click(screen.getByRole('button',{name:'Split active note'}));await waitFor(()=>expect(screen.getAllByRole('textbox',{name:'Editor body'})).toHaveLength(2));const [first,second]=screen.getAllByRole('textbox',{name:'Editor body'});
 await act(async()=>first.focus());await act(async()=>fireEvent.keyDown(window,{key:'PageDown',code:'PageDown',ctrlKey:true,altKey:true}));await waitFor(()=>expect(document.activeElement).toBe(second));await act(async()=>fireEvent.keyDown(window,{key:'PageUp',code:'PageUp',ctrlKey:true,altKey:true}));await waitFor(()=>expect(document.activeElement).toBe(first));
});
it('leaves Library arrow navigation unclaimed while the IME is processing a key',async()=>{
 setup();
 const first=await screen.findByRole('button',{name:'Note 1'});
 first.focus();
 expect(fireEvent.keyDown(first,{key:'ArrowDown',keyCode:229})).toBe(true);
 expect(document.activeElement).toBe(first);
 fireEvent.keyDown(first,{key:'ArrowDown'});
 await waitFor(()=>expect(document.activeElement).toBe(screen.getByRole('button',{name:'Note 2'})));
});
it('leaves editor focus with the IME until a real open-note shortcut arrives',async()=>{
 setup();
 fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));
 await screen.findByRole('textbox',{name:'Editor body'});
 fireEvent.click(screen.getByRole('button',{name:'Split active note'}));
 await waitFor(()=>expect(screen.getAllByRole('textbox',{name:'Editor body'})).toHaveLength(2));
 const [first,second]=screen.getAllByRole('textbox',{name:'Editor body'});
 await act(async()=>first.focus());
 const shortcut={key:'PageDown',code:'PageDown',ctrlKey:true,altKey:true};
 for(const composing of [{isComposing:true},{keyCode:229}]){
   const unclaimed=fireEvent.keyDown(first,{...shortcut,...composing});
   expect(unclaimed).toBe(true);
   expect(document.activeElement).toBe(first);
 }
 expect(fireEvent.keyDown(first,shortcut)).toBe(false);
 await waitFor(()=>expect(document.activeElement).toBe(second));
});
it('Settings contextual Help preserves the modal and returns focus on Escape',async()=>{
 setup();await screen.findByRole('button',{name:'Note 1'});fireEvent.click(screen.getByRole('button',{name:'Settings'}));const settings=await screen.findByRole('dialog',{name:'Settings'}),trigger=screen.getByRole('button',{name:'Help with settings'});trigger.focus();fireEvent.click(trigger);await screen.findByRole('dialog',{name:'Help Center'});expect(screen.getByRole('dialog',{name:'Settings'})).toBe(settings);expect(screen.getAllByText('Settings and keyboard commands').length).toBeGreaterThan(0);fireEvent.keyDown(document,{key:'Escape'});await waitFor(()=>expect(screen.queryByRole('dialog',{name:'Help Center'})).toBeNull());expect(screen.getByRole('dialog',{name:'Settings'})).toBe(settings);await waitFor(()=>expect(document.activeElement).toBe(trigger));
});

it('bounds original styled note tags and removes only the chosen stable assignment',async()=>{
 const tags=Array.from({length:5},(_,i)=>({id:'tag-'+i,name:'Label '+i,color:'#5887ee'}));setup(undefined,undefined,undefined,tags);fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));
 const remove=await screen.findByRole('button',{name:'Remove tag Label 0 from note'});expect(screen.getAllByRole('button',{name:/Remove tag .* from note/})).toHaveLength(4);expect(screen.getByRole('button',{name:'Show all note tags'}).textContent).toBe('+1');expect(remove.parentElement?.style.backgroundImage).toContain('linear-gradient');
 fireEvent.click(remove);await waitFor(()=>expect(invoke).toHaveBeenCalledWith({kind:'organization',request:{op:'tagging',ids:['1'],tag:'tag-0',add:false}}));await waitFor(()=>expect(document.activeElement).toBe(screen.getByRole('button',{name:'Assign note tags'})));expect(invoke).not.toHaveBeenCalledWith(expect.objectContaining({kind:'organization',request:expect.objectContaining({op:'deleteTag'})}));
});

it('keeps a caption drag region while journeys are visible and restores menu keyboard focus',async()=>{
 setup();fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));await screen.findByRole('textbox',{name:'Editor body'});expect(document.querySelector('.next-title-drag[data-tauri-drag-region]')).toBeTruthy();
 const trigger=screen.getByRole('button',{name:'Application menu'});fireEvent.click(trigger);const menu=await screen.findByRole('menu',{name:'Application menu'});expect((screen.getByRole('menuitem',{name:'Navigate Forward'}) as HTMLButtonElement).disabled).toBe(true);await waitFor(()=>expect(menu.contains(document.activeElement)).toBe(true));fireEvent.keyDown(menu,{key:'End'});expect(document.activeElement).toBe(screen.getByRole('menuitem',{name:'Quit Vaultor Next'}));fireEvent.keyDown(menu,{key:'ArrowUp'});expect(document.activeElement).toBe(screen.getByRole('menuitem',{name:'Review inbox'}));fireEvent.keyDown(menu,{key:'ArrowUp'});expect(document.activeElement?.textContent).toContain('Help');fireEvent.keyDown(document,{key:'Escape'});await waitFor(()=>expect(document.activeElement).toBe(trigger));expect(screen.queryByRole('menu')).toBeNull();
});
it('resource pointer drops use a threshold, bulk membership and Escape cancellation',async()=>{
 const previous=window.PointerEvent;window.PointerEvent=MouseEvent as typeof PointerEvent;const capture=HTMLElement.prototype.setPointerCapture;HTMLElement.prototype.setPointerCapture=()=>{};const has=HTMLElement.prototype.hasPointerCapture;HTMLElement.prototype.hasPointerCapture=()=>false;const hit=document.elementFromPoint;try{
 setup();const row=await screen.findByRole('button',{name:'Note 1'});fireEvent.click(screen.getByRole('tab',{name:'Collections'}));const dest=document.querySelector<HTMLElement>('[data-collection-id="destination"]')!;document.elementFromPoint=()=>dest;
 fireEvent.pointerDown(row,{button:0,clientX:400,clientY:240});fireEvent.pointerMove(row,{buttons:1,clientX:402,clientY:240});expect(document.querySelector('.next-drag-status')).toBeNull();fireEvent.pointerMove(row,{buttons:1,clientX:430,clientY:240});expect(dest.dataset.drop).toBe('true');fireEvent.keyDown(document,{key:'Escape'});fireEvent.pointerUp(row);expect(invoke.mock.calls.some(([r])=>r.kind==='bulkMembership')).toBe(false);expect(dest.dataset.drop).toBeUndefined();
 fireEvent.pointerDown(row,{button:0,clientX:400,clientY:240});fireEvent.pointerMove(row,{buttons:1,clientX:430,clientY:240});fireEvent.pointerUp(row,{clientX:430,clientY:240});await waitFor(()=>expect(invoke).toHaveBeenCalledWith({kind:'bulkMembership',ids:['1'],add:'destination',remove:null}));
 }finally{window.PointerEvent=previous;HTMLElement.prototype.setPointerCapture=capture;HTMLElement.prototype.hasPointerCapture=has;document.elementFromPoint=hit;}
});

it('resolves a newly revealed pane target on pointer release instead of using a stale hover',async()=>{
 const previous=window.PointerEvent;window.PointerEvent=MouseEvent as typeof PointerEvent;const capture=HTMLElement.prototype.setPointerCapture;HTMLElement.prototype.setPointerCapture=()=>{};const has=HTMLElement.prototype.hasPointerCapture;HTMLElement.prototype.hasPointerCapture=()=>false;const hit=document.elementFromPoint;try{
 setup();const row=await screen.findByRole('button',{name:'Note 1'});
 await waitFor(()=>expect(row.closest('.next-shell')?.getAttribute('data-session-ready')).toBe('true'));
 document.elementFromPoint=()=>document.body;fireEvent.pointerDown(row,{button:0,clientX:400,clientY:240});fireEvent.pointerMove(row,{buttons:1,clientX:600,clientY:65});const target=await screen.findByText(/Open in pane 1 · available/);document.elementFromPoint=()=>target;fireEvent.pointerUp(row,{clientX:600,clientY:65});await screen.findByRole('textbox',{name:'Editor body'});expect(document.querySelector('[data-note-id="1"]')).toBeTruthy();expect(document.querySelector('.next-drop-destinations')).toBeNull();
 }finally{window.PointerEvent=previous;HTMLElement.prototype.setPointerCapture=capture;HTMLElement.prototype.hasPointerCapture=has;document.elementFromPoint=hit;}
});

it('drags a selected group from a row icon, refuses a pane and commits the captured group to collection',async()=>{
 const previous=window.PointerEvent,hit=document.elementFromPoint;window.PointerEvent=MouseEvent as typeof PointerEvent;
 try{setup();const row=await screen.findByRole('button',{name:'Note 1'});fireEvent.click(row,{ctrlKey:true});fireEvent.click(screen.getByRole('button',{name:'Note 2'}),{ctrlKey:true});fireEvent.click(screen.getByRole('tab',{name:'Collections'}));const destination=document.querySelector<HTMLElement>('[data-collection-id="destination"]')!,icon=row.closest('.next-resource')!.querySelector('.resource-thumbnail')!;
 document.elementFromPoint=()=>document.body;fireEvent.pointerDown(icon,{button:0,clientX:400,clientY:240});fireEvent.pointerMove(icon,{buttons:1,clientX:430,clientY:240});const pane=document.querySelector<HTMLElement>('[data-pane-drop="0"]')!;document.elementFromPoint=()=>pane;fireEvent.pointerMove(icon,{buttons:1,clientX:440,clientY:240});expect(pane.dataset.dropState).toBe('invalid');fireEvent.pointerUp(icon,{clientX:440,clientY:240});expect(invoke.mock.calls.some(([r])=>r.kind==='bulkMembership')).toBe(false);
 document.elementFromPoint=()=>destination;fireEvent.pointerDown(icon,{button:0,clientX:400,clientY:240});fireEvent.pointerMove(icon,{buttons:1,clientX:430,clientY:240});fireEvent.pointerUp(icon,{clientX:430,clientY:240});await waitFor(()=>expect(invoke).toHaveBeenCalledWith({kind:'bulkMembership',ids:['1','2'],add:'destination',remove:null}));
 }finally{window.PointerEvent=previous;document.elementFromPoint=hit;}
});

it('finds and splits notes, refuses a misleading title drop, and restores the arranged session',async()=>{
 const originalPointer=window.PointerEvent,originalHit=document.elementFromPoint;
 window.PointerEvent=MouseEvent as typeof PointerEvent;
 try {
   setup(async()=>({items:rows(1).slice(0,1),total:1,next:null}));
   const search=await screen.findByRole('searchbox',{name:'Search items'});
   fireEvent.change(search,{target:{value:'Note 1'}});
   await waitFor(()=>expect(invoke.mock.calls.some(([r])=>r.kind==='search'&&r.options.query==='Note 1')).toBe(true));
   const row=await screen.findByRole('button',{name:'Note 1'});
   row.focus();
   fireEvent.keyDown(row,{key:'Enter'});
   await screen.findByRole('textbox',{name:'Editor body'});
   fireEvent.click(screen.getByRole('button',{name:'Open note 2 beside'}));
   await waitFor(()=>expect(screen.getAllByRole('textbox',{name:'Editor body'})).toHaveLength(2));
   const [first,second]=screen.getAllByRole('textbox',{name:'Editor body'});
   const orderedSlots=()=>[...document.querySelectorAll<HTMLElement>('.workspace-pane-slot:not(.workspace-pane-ghost)')]
     .sort((a,b)=>Number(a.style.order)-Number(b.style.order));
   const order=()=>orderedSlots().map(slot=>slot.querySelector('[data-note-id]')?.getAttribute('data-note-id'));
   expect(order()).toEqual(['1','2']);
   const target=second.closest<HTMLElement>('[data-session-pane]')!;
   fireEvent.click(screen.getByRole('tab',{name:'Open notes'}));
   const title=document.querySelector<HTMLElement>('[data-open-session="1"] .sidebar-nav')!;
   expect(title).toBeTruthy();
   document.elementFromPoint=()=>target;
   pointerAt(title,'pointerdown',400);
   pointerAt(title,'pointermove',440);
   expect(target.dataset.dropState).toBe('invalid');
   pointerAt(title,'pointerup',440);
   expect(screen.getByRole('alert').textContent).toContain('Use its Arrange handle');
   expect(order()).toEqual(['1','2']);
   fireEvent.click(screen.getByRole('button',{name:'Dismiss drop message'}));

   const arrange=screen.getByRole('button',{name:'Arrange Note 1'});
   pointerAt(arrange,'pointerdown',400);
   pointerAt(arrange,'pointermove',440);
   expect(target.dataset.dropIntent).toBe('Swap note positions');
   pointerAt(arrange,'pointerup',440);
   await waitFor(()=>expect(order()).toEqual(['2','1']));
   expect(orderedSlots().map(slot=>within(slot).getByRole('textbox',{name:'Editor body'}))).toEqual([second,first]);
   await waitFor(()=>expect(document.activeElement).toBe(first));
   const arrangedReceipt=()=>invoke.mock.calls.map(([request])=>request)
     .filter(request=>request.kind==='session').map(request=>request.value as WorkspaceSession)
     .findLast(value=>value.activePane===1&&value.documents.map(item=>item.id).join(',')==='2,1');
   await waitFor(()=>expect(arrangedReceipt()).toBeDefined());
   const receipt=arrangedReceipt();
   cleanup();
   setup(async()=>({items:rows(1).slice(0,1),total:1,next:null}),receipt);
   await waitFor(()=>{
    expect(order()).toEqual(['2','1']);
    expect(document.querySelector('.next-panes')?.getAttribute('data-active-pane')).toBe('1');
   });
   fireEvent.click(screen.getByRole('button',{name:'Return to Library'}));
   const list=await screen.findByRole('navigation',{name:'Notes'});
   const restored=await within(list).findByRole('button',{name:'Note 1'});
   await waitFor(()=>expect(document.activeElement).toBe(restored));
   expect(screen.getByRole('searchbox',{name:'Search items'})).toHaveProperty('value','Note 1');
 } finally {
   window.PointerEvent=originalPointer;
   document.elementFromPoint=originalHit;
 }
});

function pointerAt(target:HTMLElement,type:string,x:number) {
 const event=new MouseEvent(type,{bubbles:true,button:0,buttons:type==='pointerup'?0:1,clientX:x,clientY:240});
 Object.defineProperty(event,'pointerId',{value:1});
 fireEvent(target,event);
}

it('opening a linked file preview keeps the mounted editor editable and restores its trigger',async()=>{
 setup();
 fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));
 const editor=await screen.findByRole('textbox',{name:'Editor body'});
 const previous=invoke.getMockImplementation()!;
 invoke.mockImplementation(async request=>{
   if(request.kind==='media'&&request.request.op==='summaries')return [{id:'2',title:'fixture.pdf',kind:'file'}];
   if(request.kind==='media'&&request.request.op==='info')return {name:'fixture.bin',bytes:12};
   return previous(request);
 });
 const locks:string[]=[];
 const observer=new MutationObserver(records=>records.forEach(record=>locks.push(record.oldValue??'')));
 observer.observe(editor,{attributes:true,attributeFilter:['data-locked'],attributeOldValue:true});
 const trigger=screen.getByRole('button',{name:'Follow note 2'});
 trigger.focus();fireEvent.click(trigger);
 await screen.findByRole('region',{name:'fixture.pdf'});
 expect(screen.getByRole('textbox',{name:'Editor body'})).toBe(editor);
 expect(editor.dataset.locked).toBe('false');
 expect(locks).not.toContain('true');
 fireEvent.click(screen.getByRole('button',{name:'Close file preview'}));
 await waitFor(()=>expect(document.activeElement).toBe(trigger));

 fireEvent.click(trigger);
 await screen.findByRole('region',{name:'fixture.pdf'});
 editor.focus();
 expect(document.activeElement).toBe(editor);
 fireEvent.keyDown(editor,{key:'Escape'});
 await waitFor(()=>expect(screen.queryByRole('region',{name:'fixture.pdf'})).toBeNull());
 await act(async()=>{await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));});
 expect(document.activeElement).toBe(editor);
 observer.disconnect();
});
it('searches active notes from Trash and finds a restored note again',async()=>{
 setup();
 const original=invoke.getMockImplementation()!;
 let trashed=true;
 invoke.mockImplementation(async r=>{
  if(r.kind==='organization'&&r.request?.op==='trash'){
   expect(r.request).toMatchObject({ids:['2'],restore:true});
   trashed=false;
   return [];
  }
  if(r.kind==='list'||r.kind==='search'){
   const inTrash=r.options?.view==='trash';
   const items=(inTrash?(trashed?[rows(1)[1]]:[]):rows(1).filter(row=>row.id!=='2'||!trashed))
    .filter(row=>row.title.toLowerCase().includes((r.options?.query??'').toLowerCase()));
   return {items,total:items.length,next:null};
  }
  return original(r);
 });
 fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));
 await screen.findByRole('textbox',{name:'Editor body'});
 const openTrash=()=>fireEvent.click(screen.getByRole('button',{name:'Trash'}));
 const workspaceSearch=()=>fireEvent.click(screen.getByRole('button',{name:/^Search workspace/}));
 openTrash();
 await screen.findByRole('heading',{name:'Trash',level:1});
 await screen.findByRole('button',{name:'Note 2'});
 workspaceSearch();
 const input=screen.getByRole('searchbox',{name:'Search items'});
 fireEvent.change(input,{target:{value:'Note'}});
 await screen.findByRole('button',{name:'Note 1'});
 expect(screen.queryByRole('button',{name:'Note 2'})).toBeNull();
 openTrash();
 const row=await screen.findByRole('button',{name:'Note 2'});
 row.focus();
 fireEvent.keyDown(row,{key:'ContextMenu'});
 fireEvent.click(await screen.findByRole('menuitem',{name:'Restore resources'}));
 const review=await screen.findByRole('dialog',{name:'Restore resources'});
 expect(trashed).toBe(true);
 fireEvent.click(within(review).getByRole('button',{name:'Confirm'}));
 await waitFor(()=>expect(screen.queryByRole('button',{name:'Note 2'})).toBeNull());
 await waitFor(()=>expect(document.activeElement?.matches('[data-list-focus]')).toBe(true));
 workspaceSearch();
 fireEvent.change(screen.getByRole('searchbox',{name:'Search items'}),{target:{value:'Note 2'}});
 fireEvent.click(await screen.findByRole('button',{name:'Note 2'}));
 await screen.findByRole('textbox',{name:'Editor body'});
});

it('returns keyboard focus to the Help launcher when dismissed from Library',async()=>{
 setup();
 await screen.findByRole('button',{name:'Note 1'});
 const launcher=screen.getByRole('button',{name:'Help Center'});
 launcher.focus();
 fireEvent.click(launcher);
 await screen.findByRole('dialog',{name:'Help Center'});
 fireEvent.keyDown(document,{key:'Escape'});
 await waitFor(()=>expect(screen.queryByRole('dialog',{name:'Help Center'})).toBeNull());
 await act(async()=>{await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));});
 expect(document.activeElement).toBe(launcher);
 fireEvent.click(launcher);
 fireEvent.click(await screen.findByRole('button',{name:'Close modal'}));
 await waitFor(()=>expect(screen.queryByRole('dialog',{name:'Help Center'})).toBeNull());
 await act(async()=>{await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));});
 expect(document.activeElement).toBe(launcher);
});

it('claims pane focus shortcuts only when a second editor is available',async()=>{
 setup();
 fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));
 const first=await screen.findByRole('textbox',{name:'Editor body'});
 first.focus();
 expect(fireEvent.keyDown(first,{key:'ArrowRight',altKey:true})).toBe(true);
 expect(document.activeElement).toBe(first);
 fireEvent.click(screen.getByRole('button',{name:'Split active note'}));
 await waitFor(()=>expect(screen.getAllByRole('textbox',{name:'Editor body'})).toHaveLength(2));
 const [left,right]=screen.getAllByRole('textbox',{name:'Editor body'});
 await waitFor(()=>expect(document.activeElement).toBe(right));
 expect(fireEvent.keyDown(right,{key:'ArrowLeft',altKey:true})).toBe(false);
 await waitFor(()=>expect(document.activeElement).toBe(left));
 expect(fireEvent.keyDown(left,{key:'ArrowRight',altKey:true})).toBe(false);
 await waitFor(()=>expect(document.activeElement).toBe(right));
});

it('keeps Delete and the Trash menu consistent for mixed Library selections',async()=>{
 setup(async()=>({items:[rows(1)[0],{...rows(4)[0],id:'linked:4',title:'Linked plan'}],total:2,next:null}));
 await screen.findByRole('button',{name:'Note 1'});
 fireEvent.change(screen.getByRole('searchbox',{name:'Search items'}),{target:{value:'plan'}});
 const linked=await screen.findByRole('checkbox',{name:'Select Linked plan'});
 const managed=screen.getByRole('checkbox',{name:'Select Note 1'});
 fireEvent.click(managed);
 fireEvent.click(linked);
 managed.focus();
 fireEvent.keyDown(managed,{key:'F10',shiftKey:true});
 expect(within(await screen.findByRole('menu')).queryByText('Move to Trash…')).toBeNull();
 fireEvent.keyDown(document,{key:'Escape'});
 expect(fireEvent.keyDown(managed,{key:'Delete'})).toBe(true);
 expect(screen.queryByRole('dialog',{name:'Move resources to Trash'})).toBeNull();
 expect(screen.getByText('2 selected · this page only')).toBeTruthy();
 expect(document.activeElement).toBe(managed);
 fireEvent.click(linked);
 expect(fireEvent.keyDown(managed,{key:'Delete'})).toBe(false);
 const review=await screen.findByRole('dialog',{name:'Move resources to Trash'});
 expect(within(review).getByText(/Move 1 managed resources/)).toBeTruthy();
 fireEvent.click(within(review).getByRole('button',{name:'Cancel'}));
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
 expect(invoke.mock.calls.some(([r])=>r.kind==='organization'&&r.request?.op==='trash')).toBe(false);
});

it('ignores a late linked recovery list from the workspace just closed',async()=>{
 const browse={screen:'resources',collection:null,criteria:{query:'',content:false,order:'created'}};
 setup(undefined,{version:1,documents:[{id:'linked:plan',source:'source',path:'Plan.md'}],activePane:0,ratio:50,browse,sidebar:true,companion:'sessions'});
 const original=invoke.getMockImplementation()!;
 const doc={id:'linked:plan',documentId:'plan',sourceId:'source',path:'Plan.md',identity:'file',revision:'initial',title:'Plan.md',base:'Plan',content:{type:'doc',content:[{type:'paragraph'}]},editable:true,reason:null,frontmatter:'',draft:null,current:null};
 const nextWorkspace={path:'other-fixture',settings:{theme:'light'},collections:[]};
 let openOther=false,protectedDraft=false;
 let finishOldRecovery:((value:unknown)=>void)|undefined;
 invoke.mockImplementation(async r=>{
  if(r.kind==='open'){expect(protectedDraft).toBe(true);openOther=true;return nextWorkspace;}
  if(openOther&&r.kind==='snapshot')return nextWorkspace;
  if(openOther&&r.kind==='list')return {items:rows(20),total:3,next:null};
  if(r.kind==='linked'){
   if(r.request.op==='sources')return openOther?[]:[{id:'source',path:'fixture-source',available:true}];
   if(r.request.op==='openId'||r.request.op==='check')return doc;
   if(r.request.op==='protect'){expect(openOther).toBe(false);protectedDraft=true;return {};}
   if(r.request.op==='drafts'&&protectedDraft&&!openOther)return new Promise(resolve=>{finishOldRecovery=resolve;});
  }
  return original(r);
 });
 vi.mocked((await import('@tauri-apps/plugin-dialog')).open).mockResolvedValue('other-fixture');
 const editor=await screen.findByRole('textbox',{name:'Editor body'});
 fireEvent.input(editor);
 fireEvent.click(screen.getByRole('button',{name:'Open workspace'}));
 await screen.findByRole('button',{name:'Note 20'});
 expect(finishOldRecovery).toBeTypeOf('function');
 expect(screen.queryByRole('button',{name:'Recovery (1)'})).toBeNull();
 await act(async()=>finishOldRecovery?.([{id:'plan',path:'Plan.md',sequence:1,status:null}]));
 expect(screen.queryByRole('button',{name:'Recovery (1)'})).toBeNull();
 expect(invoke.mock.calls.some(([r])=>r.kind==='linked'&&r.request.op==='save')).toBe(false);
});

it('targets the focused unselected row for Delete just as its context menu does',async()=>{
 setup();
 const first=await screen.findByRole('checkbox',{name:'Select Note 1'});
 const second=screen.getByRole('button',{name:'Note 2'});
 fireEvent.click(first);
 second.focus();
 expect(fireEvent.keyDown(second,{key:'Delete'})).toBe(false);
 const review=await screen.findByRole('dialog',{name:'Move resources to Trash'});
 expect(invoke.mock.calls.some(([r])=>r.kind==='organization'&&r.request?.op==='trash')).toBe(false);
 fireEvent.click(within(review).getByRole('button',{name:'Confirm'}));
 await waitFor(()=>expect(invoke).toHaveBeenCalledWith({kind:'organization',request:{op:'trash',ids:['2'],restore:false}}));
 expect(invoke.mock.calls.filter(([r])=>r.kind==='organization'&&r.request?.op==='trash').map(([r])=>r.request.ids)).toEqual([['2']]);

 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
 fireEvent.click(first);
 fireEvent.click(screen.getByRole('checkbox',{name:'Select Note 3'}));
 first.focus();
 expect(fireEvent.keyDown(first,{key:'Delete'})).toBe(false);
 const batch=await screen.findByRole('dialog',{name:'Move resources to Trash'});
 expect(within(batch).getByText(/Move 2 managed resources/)).toBeTruthy();
 fireEvent.click(within(batch).getByRole('button',{name:'Cancel'}));
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
 expect(invoke.mock.calls.filter(([r])=>r.kind==='organization'&&r.request?.op==='trash')).toHaveLength(1);
});

it('duplicates the focused row or its selected group with Ctrl+D',async()=>{
 setup();
 const first=await screen.findByRole('checkbox',{name:'Select Note 1'});
 const second=screen.getByRole('button',{name:'Note 2'});
 fireEvent.click(first);
 second.focus();
 const duplicates=()=>nativeInvoke.mock.calls.flatMap(([command,args])=>{
  if(command!=='transfer'||!args||!('request' in args))return [];
  const request=args.request as {op:string;ids:string[]};
  return request.op==='duplicate'?[request.ids]:[];
 });
 const before=duplicates().length;
 expect(fireEvent.keyDown(second,{key:'d',ctrlKey:true})).toBe(false);
 await waitFor(()=>expect(duplicates().slice(before)).toEqual([['2']]));
 fireEvent.click(screen.getByRole('checkbox',{name:'Select Note 3'}));
 first.focus();
 expect(fireEvent.keyDown(first,{key:'d',ctrlKey:true})).toBe(false);
 await waitFor(()=>expect(duplicates().slice(before)).toEqual([['2'],['1','3']]));
});

it('refuses drops back into the source collection without clearing selection',async()=>{
 const originalPointer=window.PointerEvent;
 const originalHit=document.elementFromPoint;
 window.PointerEvent=MouseEvent as typeof PointerEvent;
 try{
  const browse={screen:'resources',collection:'destination',criteria:{query:'',content:false,order:'created'}};
  setup(undefined,{version:1,documents:[],activePane:0,ratio:50,browse,sidebar:true,companion:'collections'});
  const original=invoke.getMockImplementation()!;
  invoke.mockImplementation(async r=>{
   if(r.kind==='snapshot'){
    const workspace=await original(r);
    return {...workspace,collections:[...workspace.collections,{id:'other',name:'Other collection',parentId:null}]};
   }
   return original(r);
  });
  const row=await screen.findByRole('button',{name:'Note 1'});
  await waitFor(()=>expect(row.closest('.next-shell')?.getAttribute('data-session-ready')).toBe('true'));
  await screen.findByRole('heading',{name:'Research',level:1});
  fireEvent.click(screen.getByRole('checkbox',{name:'Select Note 1'}));
  fireEvent.click(screen.getByRole('tab',{name:'Collections'}));
  const source=document.querySelector<HTMLElement>('[data-collection-id="destination"]')!;
  const other=document.querySelector<HTMLElement>('[data-collection-id="other"]')!;
  const start=()=>{
   document.elementFromPoint=()=>document.body;
   fireEvent.pointerDown(row,{button:0,clientX:400,clientY:240});
   fireEvent.pointerMove(row,{buttons:1,clientX:430,clientY:240});
  };
  for(const shiftKey of [false,true]){
   start();
   document.elementFromPoint=()=>source;
   fireEvent.pointerMove(row,{buttons:1,clientX:450,clientY:240,shiftKey});
   expect(source.dataset.dropState).toBe('invalid');
   fireEvent.pointerUp(row,{clientX:450,clientY:240,shiftKey});
   expect(screen.getByText('1 selected · this page only')).toBeTruthy();
  }
  expect(invoke.mock.calls.some(([r])=>r.kind==='bulkMembership')).toBe(false);
  start();
  document.elementFromPoint=()=>other;
  fireEvent.pointerMove(row,{buttons:1,clientX:450,clientY:240,shiftKey:true});
  expect(other.dataset.dropState).toBe('valid');
  fireEvent.pointerUp(row,{clientX:450,clientY:240,shiftKey:true});
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith({kind:'bulkMembership',ids:['1'],add:'other',remove:'destination'}));
 }finally{
  window.PointerEvent=originalPointer;
  document.elementFromPoint=originalHit;
 }
});

it('reuses the Library hover hit for target resolution on each pointer move',async()=>{
 const originalPointer=window.PointerEvent;
 const originalHit=document.elementFromPoint;
 window.PointerEvent=MouseEvent as typeof PointerEvent;
 try{
  setup();
  const row=await screen.findByRole('button',{name:'Note 1'});
  await waitFor(()=>expect(row.closest('.next-shell')?.getAttribute('data-session-ready')).toBe('true'));
  fireEvent.click(screen.getByRole('tab',{name:'Collections'}));
  const target=document.querySelector<HTMLElement>('[data-collection-id="destination"]')!;
  const hit=vi.fn(()=>target);
  document.elementFromPoint=hit;
  fireEvent.pointerDown(row,{button:0,clientX:400,clientY:240});
  fireEvent.pointerMove(row,{buttons:1,clientX:430,clientY:240});
  hit.mockClear();
  for(let sample=0;sample<24;sample++){
   fireEvent.pointerMove(row,{buttons:1,clientX:440+sample,clientY:240});
  }
  expect(hit).toHaveBeenCalledTimes(48);
  expect(target.dataset.dropState).toBe('valid');
  fireEvent.pointerUp(row,{clientX:463,clientY:240});
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith({kind:'bulkMembership',ids:['1'],add:'destination',remove:null}));
 }finally{
  window.PointerEvent=originalPointer;
  document.elementFromPoint=originalHit;
 }
});

it('offers Pin in the command palette when a linked Markdown pane is active',async()=>{
 const browse={screen:'resources',collection:null,criteria:{query:'',content:false,order:'created'}};
 setup(undefined,{version:1,documents:[{id:'1'},{id:'linked:plan',source:'source',path:'Plan.md'}],activePane:0,ratio:50,browse,sidebar:true,companion:'sessions'});
 const original=invoke.getMockImplementation()!;
 const doc={id:'linked:plan',documentId:'plan',sourceId:'source',path:'Plan.md',identity:'file',revision:'initial',title:'Plan.md',base:'Plan',content:{type:'doc',content:[{type:'paragraph'}]},editable:true,reason:null,frontmatter:'',draft:null,current:null};
 invoke.mockImplementation(async r=>{
  if(r.kind==='linked'&&r.request.op==='sources')return [{id:'source',path:'fixture-source',available:true}];
  if(r.kind==='linked'&&(r.request.op==='openId'||r.request.op==='check'))return doc;
  return original(r);
 });
 const linked=await screen.findByRole('region',{name:'Linked editor pane 2'});
 act(()=>within(linked).getByRole('textbox',{name:'Editor body'}).focus());
 const palette=async(query:string)=>{
  fireEvent.click(screen.getByRole('button',{name:'Commands'}));
  const input=await screen.findByRole('combobox',{name:'Search commands'});
  fireEvent.change(input,{target:{value:query}});
  return input;
 };
 let input=await palette('Pin current resources');
 fireEvent.keyDown(input,{key:'Enter'});
 const expectedPin=(id:string)=>({kind:'organization',request:{op:'pin',ids:[id],value:true}});
 await waitFor(()=>expect(invoke).toHaveBeenCalledWith(expectedPin('linked:plan')));
 await waitFor(()=>expect(screen.queryByRole('combobox',{name:'Search commands'})).toBeNull());
 const managed=screen.getByRole('region',{name:'Editor pane 1'});
 act(()=>within(managed).getByRole('textbox',{name:'Editor body'}).focus());
 input=await palette('Pin current resources');
 fireEvent.keyDown(input,{key:'Enter'});
 await waitFor(()=>expect(invoke).toHaveBeenCalledWith(expectedPin('1')));
});

it("finds What's New through Settings search without checking for an update",async()=>{
 setup();
 await screen.findByRole('button',{name:'Note 1'});
 const before=nativeInvoke.mock.calls.length;
 fireEvent.click(screen.getByRole('button',{name:'Settings'}));
 const settings=await screen.findByRole('dialog',{name:'Settings'});
 fireEvent.change(within(settings).getByRole('searchbox',{name:'Search settings'}),{target:{value:"What's New"}});
 fireEvent.click(within(settings).getByText("What's New"));
 expect(within(settings).getByRole('link',{name:'Earlier release notes on GitHub'})).toBeTruthy();
 expect(nativeInvoke.mock.calls.slice(before).map(([command])=>command)).not.toContain('check_next_update');
});

it('honors the advertised F2 command in the Library context menu',async()=>{
 setup();
 const row=await screen.findByRole('button',{name:'Note 1'});
 row.focus();
 fireEvent.keyDown(row,{key:'F10',shiftKey:true});
 const rename=within(await screen.findByRole('menu')).getByRole('menuitem',{name:'Rename…'});
 expect(rename.getAttribute('aria-keyshortcuts')).toBe('F2');
 fireEvent.keyDown(rename,{key:'F2',isComposing:true});
 expect(screen.queryByRole('dialog',{name:'Rename resource'})).toBeNull();
 fireEvent.keyDown(rename,{key:'F2'});
 await screen.findByRole('dialog',{name:'Rename resource'});
 expect(invoke).toHaveBeenCalledWith({kind:'read',id:'1'});
});

it('anchors Library and editor overflow to the button edge regardless of click position',async()=>{
 setup();
 const originalWidth=Object.getOwnPropertyDescriptor(HTMLElement.prototype,'offsetWidth')!.get!;
 const originalHeight=Object.getOwnPropertyDescriptor(HTMLElement.prototype,'offsetHeight')!.get!;
 const width=vi.spyOn(HTMLElement.prototype,'offsetWidth','get').mockImplementation(function(this:HTMLElement){
  return this.classList.contains('next-context-menu')?186:originalWidth.call(this);
 });
 const height=vi.spyOn(HTMLElement.prototype,'offsetHeight','get').mockImplementation(function(this:HTMLElement){
  return this.classList.contains('next-context-menu')?138:originalHeight.call(this);
 });
 const place=(button:HTMLElement)=>vi.spyOn(button,'getBoundingClientRect').mockReturnValue({
  x:400,y:40,left:400,right:440,top:40,bottom:60,width:40,height:20,toJSON(){return {};}
 });
 const clickOverflow=async(button:HTMLElement)=>{
  const rect=place(button);
  button.focus();
  fireEvent.click(button,{clientX:418,clientY:47});
  const menu=await screen.findByRole('menu');
  expect(menu.style.width).toBe('max-content');
  expect(menu.style.left).toBe('254px');
  expect(menu.style.top).toBe('64px');
  expect(menu.contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(document,{key:'Escape'});
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(button);
  rect.mockRestore();
 };
 try{
  await clickOverflow(await screen.findByRole('button',{name:'Actions for Note 1'}));
  fireEvent.click(screen.getByRole('button',{name:'Note 1'}));
  await screen.findByRole('textbox',{name:'Editor body'});
  await clickOverflow(screen.getByRole('button',{name:'Organize note'}));
 }finally{width.mockRestore();height.mockRestore();}
});

it('marks Library, editor and Settings overflow triggers as menus with reduced motion enabled',async()=>{
 setup(undefined,undefined,{motion:'reduced'});
 const library=await screen.findByRole('button',{name:'Actions for Note 1'});
 await waitFor(()=>expect(document.documentElement.dataset.animation).toBe('reduced'));
 expect(library.getAttribute('aria-haspopup')).toBe('menu');
 fireEvent.click(screen.getByRole('button',{name:'Note 1'}));
 await screen.findByRole('textbox',{name:'Editor body'});
 expect(screen.getByRole('button',{name:'Organize note'}).getAttribute('aria-haspopup')).toBe('menu');
 fireEvent.click(screen.getByRole('button',{name:'Settings'}));
 const settings=await screen.findByRole('dialog',{name:'Settings'});
 expect(within(settings).getByRole('button',{name:'Settings actions'}).getAttribute('aria-haspopup')).toBe('menu');
});

it('uses shared action rows in Settings overflow and preserves reset confirmation',async()=>{
 setup();
 await screen.findByRole('button',{name:'Note 1'});
 fireEvent.click(screen.getByRole('button',{name:'Settings'}));
 const settings=await screen.findByRole('dialog',{name:'Settings'});
 const trigger=within(settings).getByRole('button',{name:'Settings actions'});
 trigger.focus();
 fireEvent.click(trigger);
 const menu=await screen.findByRole('menu',{name:'Settings actions'});
 const reset=within(menu).getByRole('menuitem',{name:'Reset appearance'});
 expect(reset.classList.contains('menu-action')).toBe(true);
 await waitFor(()=>expect(document.activeElement).toBe(reset));
 fireEvent.keyDown(reset,{key:'Escape'});
 expect(screen.queryByRole('menu',{name:'Settings actions'})).toBeNull();
 expect(document.activeElement).toBe(trigger);
 fireEvent.click(trigger);
 fireEvent.click(await screen.findByRole('menuitem',{name:'Reset appearance'}));
 const confirm=await screen.findByRole('dialog',{name:'Reset appearance?'});
 fireEvent.click(within(confirm).getByRole('button',{name:'Cancel'}));
 await waitFor(()=>expect(screen.queryByRole('dialog',{name:'Reset appearance?'})).toBeNull());
 expect(screen.getByRole('dialog',{name:'Settings'})).toBe(settings);
});

it.each(['smooth','reduced'] as const)('dismisses the row menu when focus moves to search in %s motion',async motion=>{
 setup(undefined,undefined,motion==='reduced'?{motion}:undefined);
 const row=await screen.findByRole('button',{name:'Note 1'});
 await waitFor(()=>expect(document.documentElement.dataset.animation).toBe(motion));
 row.focus();
 fireEvent.keyDown(row,{key:'F10',shiftKey:true});
 const menu=await screen.findByRole('menu');
 expect(menu.contains(document.activeElement)).toBe(true);

 const search=screen.getByRole('searchbox',{name:'Search items'});
 act(()=>search.focus());
 expect(screen.queryByRole('menu')).toBeNull();
 expect(document.activeElement).toBe(search);
 fireEvent.keyDown(search,{key:'k',ctrlKey:true});
 await screen.findByRole('combobox',{name:'Search commands'});
});

it('does not reopen a closed file preview on a delayed replacement response',async()=>{
 setup();
 fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));
 const editor=await screen.findByRole('textbox',{name:'Editor body'});
 const original=invoke.getMockImplementation()!;
 let lookups=0;
 let finishDelayed:((value:unknown)=>void)|undefined;
 invoke.mockImplementation(async request=>{
  if(request.kind==='media'&&request.request.op==='summaries'){
   if(++lookups===2)return new Promise(resolve=>{finishDelayed=resolve;});
   return [{id:'2',title:'Fixture file',kind:'file'}];
  }
  if(request.kind==='media'&&request.request.op==='info')return {name:'fixture.bin',bytes:12};
  return original(request);
 });
 const trigger=screen.getByRole('button',{name:'Follow note 2'});
 fireEvent.click(trigger);
 await screen.findByRole('region',{name:'Fixture file'});
 fireEvent.click(trigger);
 expect(finishDelayed).toBeTypeOf('function');

 fireEvent.click(screen.getByRole('button',{name:'Close file preview'}));
 await waitFor(()=>expect(screen.queryByRole('region',{name:'Fixture file'})).toBeNull());
 await act(async()=>finishDelayed?.([{id:'2',title:'Delayed file',kind:'file'}]));
 expect(screen.queryByRole('region',{name:'Delayed file'})).toBeNull();
 expect(screen.getByRole('textbox',{name:'Editor body'})).toBe(editor);

 fireEvent.click(trigger);
 await screen.findByRole('region',{name:'Fixture file'});
 expect(lookups).toBe(3);
});

it('ignores a delayed hosted refresh after switching to another workspace',async()=>{
 setup();
 await screen.findByRole('button',{name:'Note 1'});
 await waitFor(()=>expect(hostEvents.changed).toBeTypeOf('function'));
 const original=invoke.getMockImplementation()!;
 const destination={path:'new-fixture',settings:{theme:'light'},collections:[]};
 let capture=false,switched=false;
 let newListStart=20;
 let releaseOldSnapshot:((value:unknown)=>void)|undefined;
 invoke.mockImplementation(async r=>{
  if(r.kind==='open'){switched=true;return destination;}
  if(r.kind==='snapshot'){
   if(switched)return destination;
   if(capture)return new Promise(resolve=>{releaseOldSnapshot=resolve;});
  }
  if(switched&&r.kind==='list')return {items:rows(newListStart),total:3,next:null};
  if(capture&&!switched&&r.kind==='drafts')return [{id:'1',title:'Old workspace draft'}];
  return original(r);
 });
 capture=true;
 act(()=>hostEvents.changed?.({payload:'fixture'}));
 expect(releaseOldSnapshot).toBeTypeOf('function');

 vi.mocked((await import('@tauri-apps/plugin-dialog')).open).mockResolvedValue('new-fixture');
 fireEvent.click(screen.getByRole('button',{name:'Open workspace'}));
 await screen.findByRole('button',{name:'Note 20'});
 expect(screen.queryByRole('button',{name:'Recovery (1)'})).toBeNull();
 const oldSnapshot=await original({kind:'snapshot'});
 await act(async()=>releaseOldSnapshot?.(oldSnapshot));
 expect(screen.queryByRole('button',{name:'Recovery (1)'})).toBeNull();
 expect(screen.getByRole('button',{name:'Note 20'})).toBeTruthy();
 expect(screen.getAllByText('new-fixture').length).toBeGreaterThan(0);
 newListStart=30;
 act(()=>hostEvents.changed?.({payload:'new-fixture'}));
 await screen.findByRole('button',{name:'Note 30'});
});


it('opens Highlights from the workspace toolbar and refuses a draft jump without saving',async()=>{
 setup();
 await screen.findByRole('button',{name:'Note 1'});
 const original=invoke.getMockImplementation()!;
 invoke.mockImplementation(async request=>{
  if(request.kind==='highlights'){
   if(request.request.op==='facets')return {colors:[{color:'blue'}]};
   if(request.request.op==='resolveTarget')return {status:'unsaved_draft',resourceId:'1',highlightId:'fixture'};
   return {items:[{resourceId:'1',resourceTitle:'Note 1',highlightId:'fixture',committedRevision:1,occurrenceIdx:0,occurrenceId:'1:0',color:'blue',
    blockPath:'0',nodePath:'0/0',utf16Span:{start:0,end:7},excerpt:'excerpt',excerptHighlight:{start:0,end:7},isLegacy:false}],
    total:1,next:null,indexComplete:true};
  }
  return original(request);
 });
 fireEvent.click(screen.getByRole('button',{name:'Highlights'}));
 const dialog=await screen.findByRole('region',{name:'Workspace Highlights'});
 fireEvent.click(await within(dialog).findByRole('button',{name:/Note 1/}));
 expect(await within(dialog).findByText(/protected draft/)).toBeTruthy();
 expect(screen.queryByRole('textbox',{name:'Editor body'})).toBeNull();
 expect(invoke.mock.calls.some(([request])=>request.kind==='commitDraft')).toBe(false);
});

it('keeps the editor mounted while browsing, follows active-note changes in the inspector, and clears browsing on workspace switch',async()=>{
 setup();
 const original=invoke.getMockImplementation()!;
 let path='fixture';
 invoke.mockImplementation(async r=>{
  if(r.kind==='open')return {path:path='second workspace',collections:[],settings:{}};
  if(r.kind==='snapshot')return {...await original(r),path};
  if(r.kind==='highlights')return r.request.op==='facets'?{colors:[]}:{items:[],total:0,indexComplete:true,next:null};
  return original(r);
 });
 fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));
 const editor=await screen.findByRole('textbox',{name:'Editor body'});
 fireEvent.click(screen.getByRole('button',{name:'Note highlights'}));
 const inspector=await screen.findByRole('complementary',{name:'Note highlights inspector'});
 await within(inspector).findByText('No saved highlights on this page.');
 expect(invoke).toHaveBeenCalledWith({kind:'highlights',request:expect.objectContaining({op:'list',resource_id:'1'})});
 fireEvent.click(screen.getByRole('button',{name:'Highlights'}));
 const workspace=screen.getByRole('region',{name:'Workspace Highlights'});
 fireEvent.change(within(workspace).getByRole('searchbox'),{target:{value:'workspace only'}});
 fireEvent.click(within(workspace).getByRole('button',{name:'Back to workspace'}));
 expect(screen.getByRole('textbox',{name:'Editor body'})).toBe(editor);
 fireEvent.click(within(editor).getByRole('button',{name:'Open note 2 beside'}));
 await waitFor(()=>expect(invoke).toHaveBeenCalledWith({kind:'highlights',request:expect.objectContaining({op:'list',resource_id:'2'})}));
 expect(screen.getByRole('complementary',{name:'Note highlights inspector'})).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Highlights'}));
 expect(within(screen.getByRole('region',{name:'Workspace Highlights'})).getByRole('searchbox')).toHaveProperty('value','workspace only');
 const dialog=await import('@tauri-apps/plugin-dialog');
 vi.mocked(dialog.open).mockResolvedValueOnce('second workspace');
 fireEvent.click(screen.getByRole('button',{name:'Open workspace'}));
 await waitFor(()=>expect(screen.queryByRole('region',{name:'Workspace Highlights'})).toBeNull());
 expect(screen.queryByRole('complementary',{name:'Note highlights inspector'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Highlights'}));
 expect(within(await screen.findByRole('region',{name:'Workspace Highlights'})).getByRole('searchbox')).toHaveProperty('value','');
});

it('keeps managed import choices tied to individual files when a long path wraps',async()=>{
 setup();
 const long='research/2026/a-very-long-unbroken-folder-name-with-no-convenient-wrap/field-notes.md';
 const call=nativeInvoke.getMockImplementation()!;
 nativeInvoke.mockImplementation(async (command,inputs)=>{
  if(command==='transfer'&&inputs?.request?.op==='preview')return {
   token:'review-token',files:2,directories:0,bytes:30,duplicates:0,issues:[],items:[
    {index:3,name:long,bytes:10,duplicate:false,canConvert:true},
    {index:8,name:'short.png',bytes:20,duplicate:false,canConvert:false},
   ],
  };
  if(command==='transfer'&&inputs?.request?.op==='importReviewed')return {id:'fixture-task'};
  return call(command);
 });
 try{
  const picker=vi.mocked((await import('@tauri-apps/plugin-dialog')).open);
  picker.mockResolvedValueOnce(['fixture.md','short.png']);
  fireEvent.click(await screen.findByRole('button',{name:'Import and transfers'}));
  fireEvent.click(await screen.findByRole('menuitem',{name:'Import files…'}));
  const dialog=await screen.findByRole('dialog',{name:'Review managed import'});
  const first=await within(dialog).findByRole('combobox',{name:'Import choice for '+long});
  const second=within(dialog).getByRole('combobox',{name:'Import choice for short.png'});
  expect(first.closest('.next-import-choice')).toBeTruthy();
  expect(first.closest('.next-import-review > div')?.querySelector('.next-import-file')?.textContent).toContain(long);
  first.focus();
  expect(document.activeElement).toBe(first);
  fireEvent.change(first,{target:{value:'original'}});
  fireEvent.change(second,{target:{value:'skip'}});
  fireEvent.click(within(dialog).getByRole('button',{name:'Continue'}));
  await waitFor(()=>expect(nativeInvoke).toHaveBeenCalledWith('transfer',{request:{
   op:'importReviewed',token:'review-token',separate:false,decisions:{'3':'original','8':'skip'},
  }}));
 }finally{nativeInvoke.mockImplementation(call);}
});

it('finds Writing Assistant in Settings and persists opt-in without starting a check',async()=>{
 setup();
 await screen.findByRole('button',{name:'Note 1'});
 fireEvent.click(screen.getByRole('button',{name:'Settings'}));
 const settings=await screen.findByRole('dialog',{name:'Settings'});
 fireEvent.change(within(settings).getByRole('searchbox',{name:'Search settings'}),{target:{value:'dictionary'}});
 const toggle=await within(settings).findByRole('switch',{name:'Live writing feedback'});
 expect(toggle.getAttribute('aria-checked')).toBe('false');
 fireEvent.click(toggle);
 await waitFor(()=>expect(invoke).toHaveBeenCalledWith(expect.objectContaining({
  kind:'preferences',value:expect.objectContaining({writingAssistant:{mode:'essential'}}),
 })));
 expect(nativeInvoke.mock.calls.some(([command,args])=>command==='writing'&&args?.request?.op==='check')).toBe(false);
});


it('opens the writing inspector from the toolbar and keyboard without remounting split editors',async()=>{
 setup();
 fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));
 const first=await screen.findByRole('textbox',{name:'Editor body'});
 expect(screen.queryByRole('complementary',{name:'Writing inspector'})).toBeNull();
 const toggle=screen.getByRole('button',{name:'Writing'});
 toggle.focus();
 fireEvent.click(toggle);
 const inspector=await screen.findByRole('complementary',{name:'Writing inspector'});
 expect(inspector.querySelector('header')?.textContent).toContain('Note 1');
 const resizer=within(inspector).getByRole('separator',{name:'Resize inspector'});
 fireEvent.keyDown(resizer,{key:'End'});
 expect(resizer.getAttribute('aria-valuenow')).toBe('448');
 fireEvent.keyDown(resizer,{key:'Home'});
 expect(resizer.getAttribute('aria-valuenow')).toBe('272');
 fireEvent.click(within(first).getByRole('button',{name:'Open note 2 beside'}));
 await waitFor(()=>expect(screen.getAllByRole('textbox',{name:'Editor body'})).toHaveLength(2));
 const editors=screen.getAllByRole('textbox',{name:'Editor body'});
 expect(editors[0]).toBe(first);
 await waitFor(()=>expect(inspector.querySelector('header')?.textContent).toContain('Note 2'));
 await act(async()=>within(inspector).getByRole('button',{name:'Close inspector'}).focus());
 fireEvent.keyDown(window,{key:'Escape'});
 await waitFor(()=>expect(screen.queryByRole('complementary',{name:'Writing inspector'})).toBeNull());
 await waitFor(()=>expect(document.activeElement).toBe(toggle));
 fireEvent.keyDown(window,{key:'r',ctrlKey:true,altKey:true});
 const reopened=await screen.findByRole('complementary',{name:'Writing inspector'});
 expect(within(reopened).getByRole('separator',{name:'Resize inspector'}).getAttribute('aria-valuenow')).toBe('272');
 expect(screen.getAllByRole('textbox',{name:'Editor body'})).toEqual(editors);
 expect(nativeInvoke.mock.calls.some(([command,args])=>command==='writing'&&args?.request?.op==='check')).toBe(false);
 localStorage.removeItem('vaultor-next.inspector-width');
});


it('keeps the formatting preference installation-local and renames a workspace highlight through its existing settings command',async()=>{
 localStorage.removeItem('vaultor-next.docked-formatting');
 setup();
 try{
  fireEvent.click(await screen.findByRole('button',{name:'Note 1'}));
  const editor=await screen.findByRole('textbox',{name:'Editor body'});
  fireEvent.click(screen.getByRole('button',{name:'Settings'}));
  const settings=await screen.findByRole('dialog',{name:'Settings'});
  fireEvent.change(within(settings).getByRole('searchbox',{name:'Search settings'}),{target:{value:'dock formatting'}});
  const toggle=await within(settings).findByRole('switch',{name:'Dock formatting toolbar'});
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(localStorage.getItem('vaultor-next.docked-formatting')).toBe('true');
  fireEvent.change(within(settings).getByRole('searchbox',{name:'Search settings'}),{target:{value:'highlight color names'}});
  fireEvent.change(within(settings).getByRole('combobox',{name:'Color'}),{target:{value:'blue'}});
  fireEvent.change(within(settings).getByRole('textbox',{name:'Name'}),{target:{value:'  Reference  '}});
  fireEvent.click(within(settings).getByRole('button',{name:'Save name'}));
  expect(await within(settings).findByText('Highlight name saved.')).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith({kind:'setting',key:'highlightAliases',value:{blue:'Reference'}});
  expect(invoke.mock.calls.some(([r])=>r.kind==='preferences'&&r.value?.dockedFormatting!==undefined)).toBe(false);
  fireEvent.click(within(settings).getByRole('button',{name:'Close settings'}));
  expect(screen.getByRole('textbox',{name:'Editor body'})).toBe(editor);
  expect(editor.getAttribute('data-docked')).toBe('true');
 }finally{localStorage.removeItem('vaultor-next.docked-formatting');}
});

it('reviews Library note drops with the same recoverable Trash action as the row menus', async () => {
 const previousPointer=window.PointerEvent, previousHit=document.elementFromPoint;
 window.PointerEvent=MouseEvent as typeof PointerEvent;
 try {
  const app=()=> <EscapeManagerProvider><NextApp/></EscapeManagerProvider>;
  const view=setup();
  const original=invoke.getMockImplementation()!;
  const note=rows(1)[0], linked={...rows(1)[1],id:'linked:2',kind:'linked',title:'Linked original'};
  const file={...rows(1)[2],kind:'file',title:'Managed file'};
  let trashed=false;
  invoke.mockImplementation(async r=>{
   if(r.kind==='organization'&&r.request?.op==='trash'){
    expect(r.request.ids).toEqual([note.id]);
    trashed=!r.request.restore;
    return [];
   }
   if(r.kind==='list'||r.kind==='search'){
    const items=r.options?.view==='trash'?(trashed?[note]:[]):(trashed?[linked,file]:[note,linked,file]);
    return {items,total:items.length,next:null};
   }
   return original(r);
  });
  const mutations=()=>invoke.mock.calls.filter(([r])=>r.kind==='organization'&&r.request?.op==='trash');
  const row=await screen.findByRole('button',{name:note.title});
  const trash=screen.getByRole('button',{name:'Trash'});
  await waitFor(()=>expect(row.closest('.next-shell')?.getAttribute('data-session-ready')).toBe('true'));
  for(const open of [
   ()=>fireEvent.click(screen.getByRole('button',{name:'Actions for Note 1'})),
   ()=>fireEvent.contextMenu(row),
   ()=>{row.focus();fireEvent.keyDown(row,{key:'F10',shiftKey:true});},
  ]){
   open();
   const action=await screen.findByRole('menuitem',{name:'Move to Trash…'});
   expect(action.classList.contains('menu-destructive')).toBe(true);
   expect(action.querySelector('.lucide-trash-2')).toBeTruthy();
   fireEvent.keyDown(document,{key:'Escape'});
  }
  const begin=(source:HTMLElement)=>{
   document.elementFromPoint=()=>trash;
   fireEvent.pointerDown(source,{button:0,clientX:400,clientY:240});
   fireEvent.pointerMove(source,{buttons:1,clientX:220,clientY:260});
  };
  const end=(source:HTMLElement)=>fireEvent.pointerUp(source,{clientX:220,clientY:260});
  const review=()=>screen.findByRole('dialog',{name:'Move resources to Trash'});
  const linkedCheckbox=await screen.findByRole('checkbox',{name:'Select Linked original'});
  const noteCheckbox=screen.getByRole<HTMLInputElement>('checkbox',{name:'Select Note 1'});
  if(!noteCheckbox.checked)fireEvent.click(noteCheckbox);
  fireEvent.click(linkedCheckbox);
  expect(screen.getByText('2 selected · this page only')).toBeTruthy();
  begin(row);expect(trash.dataset.dropState).toBe('invalid');end(row);
  expect(mutations()).toHaveLength(0);
  fireEvent.click(linkedCheckbox);
  const fileRow=screen.getByRole('button',{name:'Managed file'});
  begin(fileRow);expect(trash.dataset.dropState).toBe('invalid');end(fileRow);
  begin(row);expect(trash.dataset.dropState).toBe('valid');
  expect(screen.getByText('Move Note 1 to Trash · confirmation required',{selector:'[role=status]'})).toBeTruthy();
  fireEvent.keyDown(document,{key:'Escape'});end(row);
  expect(trash.dataset.dropState).toBeUndefined();
  expect(screen.queryByRole('dialog',{name:'Move resources to Trash'})).toBeNull();
  begin(row);end(row);
  fireEvent.click(within(await review()).getByRole('button',{name:'Cancel'}));
  expect(mutations()).toHaveLength(0);
  fireEvent.keyDown(row,{key:'Delete'});
  fireEvent.click(within(await review()).getByRole('button',{name:'Cancel'}));
  begin(row);end(row);
  fireEvent.click(within(await review()).getByRole('button',{name:'Confirm'}));
  await waitFor(()=>expect(screen.queryByRole('button',{name:note.title})).toBeNull());
  expect(mutations()).toHaveLength(1);
  view.unmount();
  render(app());
  fireEvent.click(await screen.findByRole('button',{name:'Trash'}));
  const restored=await screen.findByRole('button',{name:note.title});
  const emptyTrash=screen.getByRole('button',{name:'Empty Trash…'});
  expect(emptyTrash.classList.contains('next-trash-destructive')).toBe(true);
  expect(emptyTrash.querySelector('.lucide-trash-2')).toBeTruthy();
  fireEvent.click(emptyTrash);
  fireEvent.click(within(await screen.findByRole('dialog',{name:'Permanently delete resources'})).getByRole('button',{name:'Cancel'}));
  expect(mutations()).toHaveLength(1);
  restored.focus();
  fireEvent.keyDown(restored,{key:'F10',shiftKey:true});
  const permanent=await screen.findByRole('menuitem',{name:'Permanently delete…'});
  expect(permanent.classList.contains('menu-destructive')).toBe(true);
  expect(permanent.querySelector('.lucide-trash-2')).toBeTruthy();
  fireEvent.click(screen.getByRole('menuitem',{name:'Restore resources'}));
  fireEvent.click(within(await screen.findByRole('dialog',{name:'Restore resources'})).getByRole('button',{name:'Confirm'}));
  await waitFor(()=>expect(screen.queryByRole('button',{name:note.title})).toBeNull());
  fireEvent.click(screen.getByRole('button',{name:'Library'}));
  await screen.findByRole('button',{name:note.title});
  expect(mutations().map(([r])=>r.request.restore)).toEqual([false,true]);
  expect(invoke.mock.calls.some(([r])=>r.kind==='linked'&&r.request?.op==='save')).toBe(false);
 } finally {
  window.PointerEvent=previousPointer;
  document.elementFromPoint=previousHit;
 }
});


it('leaves keyboard activation to Library action buttons without opening the focused note',async()=>{
 setup();
 const row=await screen.findByRole('button',{name:'Note 1'});
 row.focus();
 const actions=screen.getByRole('button',{name:'Library actions'});
 actions.focus();
 expect(fireEvent.keyDown(actions,{key:'Enter'})).toBe(true);
 expect(fireEvent.keyDown(actions,{key:' '})).toBe(true);
 expect(screen.queryByRole('textbox',{name:'Editor body'})).toBeNull();
 fireEvent.click(actions);
 expect(await screen.findByRole('menu',{name:'Library actions'})).toBeTruthy();
 fireEvent.keyDown(document,{key:'Escape'});
 await waitFor(()=>expect(document.activeElement).toBe(actions));
});

it('shows a dropdown cue on the Library resource type filter and returns focus on Escape',async()=>{
 setup();await screen.findByRole('button',{name:'Note 1'});
 const filter=screen.getByRole('button',{name:'Filter resource type'});
 expect(filter.querySelector('svg.lucide-chevron-down[aria-hidden=true]')).toBeTruthy();
 filter.focus();fireEvent.click(filter);
 expect(filter.getAttribute('aria-expanded')).toBe('true');
 await waitFor(()=>expect(document.activeElement).toBe(screen.getByRole('textbox',{name:'Find a type'})));
 fireEvent.keyDown(document,{key:'Escape'});
 expect(filter.getAttribute('aria-expanded')).toBe('false');
 expect(document.activeElement).toBe(filter);
});

it('labels a managed file consistently in both Library row menus and restores their focus',async()=>{
 const file={...rows(1)[0],kind:'file',title:'Fixture PDF'};
 setup();
 const original=invoke.getMockImplementation()!;
 invoke.mockImplementation(async r=>r.kind==='list'||r.kind==='search'?{items:[file],total:1,next:null}:original(r));
 const row=await screen.findByRole('button',{name:'Fixture PDF'});
 const more=screen.getByRole('button',{name:'Actions for Fixture PDF'});
 let labels:string[]|undefined;
 for(const opener of [more,row]){
  opener.focus();
  if(opener===more)fireEvent.click(opener);
  else fireEvent.contextMenu(opener,{clientX:100,clientY:100});
  const menu=await screen.findByRole('menu');
  expect(within(menu).getByRole('menuitem',{name:'Open file'})).toBeTruthy();
  expect(within(menu).getByRole('menuitem',{name:'Open external copy'})).toBeTruthy();
  expect(within(menu).queryByRole('menuitem',{name:'Open note'})).toBeNull();
  const visible=within(menu).getAllByRole('menuitem').map(action=>action.textContent??'');
  if(labels)expect(visible).toEqual(labels);
  labels=visible;
  fireEvent.keyDown(document,{key:'Escape'});
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(opener);
 }
});
