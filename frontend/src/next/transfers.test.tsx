// @vitest-environment jsdom
import {render,screen,fireEvent,waitFor,cleanup,act} from '@testing-library/react';
import {afterEach,it,expect,vi} from 'vitest';
import {EscapeManagerProvider} from '../lib/escape/EscapeManagerProvider';
import TransferControls from './TransferControls';
import NextActivity from './NextActivity';
import {LinkedEditingSession} from './linked';
import type {LinkedDocument} from './linkedTypes';
import {showTransfer,type Task} from './transfers';
const mock=vi.hoisted(()=>({invoke:vi.fn(),open:vi.fn(),save:vi.fn(),event:undefined as undefined|((event:{payload:Task[]})=>void)}));
vi.mock('@tauri-apps/api/core',()=>({invoke:mock.invoke}));
vi.mock('@tauri-apps/api/event',()=>({listen:async(_name:string,fn:typeof mock.event)=>{mock.event=fn;return()=>{mock.event=undefined;};}}));
vi.mock('@tauri-apps/plugin-dialog',()=>({open:mock.open,save:mock.save}));
vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
afterEach(()=>{cleanup();vi.clearAllMocks();});
it('shows a dropdown indicator on Import without starting an import when opened',async()=>{
 mock.invoke.mockResolvedValue([]);
 render(<EscapeManagerProvider><TransferControls collection={null} collections={[]} barrier={async f=>f()} switchWorkspace={vi.fn()} committed={vi.fn()}/></EscapeManagerProvider>);
 const trigger=screen.getByRole('button',{name:'Import and transfers'});
 expect(trigger.querySelector('.lucide-chevron-down')?.getAttribute('aria-hidden')).toBe('true');
 expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
 fireEvent.click(trigger);
 await screen.findByRole('menu',{name:'Import and transfers'});
 expect(mock.open).not.toHaveBeenCalled();
});
it('reviews native selections and duplicate policy before starting a managed import',async()=>{
 mock.open.mockResolvedValue(['C:\\fixture\\note.txt']);mock.invoke.mockImplementation(async(_name:string,args:{request:{op:string}})=>args.request.op==='tasks'?[]:args.request.op==='preview'?{token:'review',files:1,directories:0,bytes:12,duplicates:1,issues:[],items:[{name:'note.txt',bytes:12,duplicate:true}]}:{id:'task'});
 const barrier=vi.fn(async(fn:()=>Promise<void>)=>fn());render(<EscapeManagerProvider><TransferControls collection={null} collections={[]} barrier={barrier} switchWorkspace={vi.fn()} committed={vi.fn()}/></EscapeManagerProvider>);
 act(()=>showTransfer({op:'files'}));await screen.findByText(/1 files/);expect(mock.open).toHaveBeenCalledWith(expect.objectContaining({multiple:true,directory:false}));expect(mock.invoke).not.toHaveBeenCalledWith('transfer',{request:expect.objectContaining({op:'import'})});
 fireEvent.click(screen.getByRole('checkbox'));fireEvent.click(screen.getByRole('button',{name:'Continue'}));await waitFor(()=>expect(mock.invoke).toHaveBeenCalledWith('transfer',{request:{op:'import',token:'review',separate:true}}));expect(barrier).toHaveBeenCalledTimes(1);
});
it('does not permit restore after a rejected archive preview',async()=>{
 mock.open.mockResolvedValue('C:\\fixture\\corrupt.vaultor');mock.invoke.mockImplementation(async(_name:string,args:{request:{op:string}})=>{if(args.request.op==='tasks')return [];throw Error('Archive manifest integrity mismatch');});
 render(<EscapeManagerProvider><TransferControls collection={null} collections={[]} barrier={async f=>f()} switchWorkspace={vi.fn()} committed={vi.fn()}/></EscapeManagerProvider>);act(()=>showTransfer({op:'restore'}));await screen.findByRole('alert');expect((screen.getByRole('button',{name:'Continue'})as HTMLButtonElement).disabled).toBe(true);expect(mock.save).not.toHaveBeenCalled();
});
it('updates Activity from events without rerendering its parent and exposes cancellation and errors',async()=>{
 mock.invoke.mockResolvedValue([]);let renders=0;function Parent(){renders++;return <NextActivity/>;}render(<EscapeManagerProvider><Parent/></EscapeManagerProvider>);await waitFor(()=>expect(mock.event).toBeTypeOf('function'));
 const task:Task={id:'one',title:'Import 100 files',kind:'file-import',workspace:'fixture',state:'running',phase:'Copying originals',done:5,total:100,bytes:2048,totalBytes:10240,started:1,finished:null,result:null,error:null,cancellable:true};act(()=>mock.event?.({payload:[task]}));fireEvent.click(screen.getByRole('button',{name:'Activity'}));await screen.findByText('Copying originals');expect((screen.getByRole('progressbar')as HTMLProgressElement).value).toBe(5);fireEvent.click(screen.getByRole('button',{name:'Cancel task'}));await waitFor(()=>expect(mock.invoke).toHaveBeenCalledWith('transfer',{request:{op:'cancel',id:'one'}}));act(()=>mock.event?.({payload:[{...task,state:'failed',phase:'failed',finished:3,cancellable:false,error:'Destination already exists'}]}));expect(screen.queryByRole('button',{name:'Cancel task'})).toBeNull();expect(screen.getByText('Destination already exists')).toBeTruthy();expect(renders).toBe(1);
});

it('submits explicit file decisions from the reviewed batch',async()=>{
 mock.open.mockResolvedValue(['C:\\fixture\\sample.md']);
 mock.invoke.mockImplementation(async(_name:string,args:{request:{op:string}})=>args.request.op==='tasks'?[]:args.request.op==='preview'?{token:'review',files:1,directories:0,bytes:12,duplicates:0,issues:[],items:[{index:0,name:'sample.md',bytes:12,duplicate:false,canConvert:true}]}:{id:'task'});
 render(<EscapeManagerProvider><TransferControls collection={null} collections={[]} barrier={async f=>f()} switchWorkspace={vi.fn()} committed={vi.fn()}/></EscapeManagerProvider>);
 act(()=>showTransfer({op:'files'}));
 fireEvent.change(await screen.findByRole('combobox',{name:'Import choice for sample.md'}),{target:{value:'original'}});
 fireEvent.click(screen.getByRole('button',{name:'Continue'}));
 await waitFor(()=>expect(mock.invoke).toHaveBeenCalledWith('transfer',{request:{op:'importReviewed',token:'review',separate:false,decisions:{0:'original'}}}));
});
it('merges the verified manifest only after confirmation',async()=>{
 mock.open.mockResolvedValue('C:\\fixture\\verified.vaultor');
 mock.invoke.mockImplementation(async(_name:string,args:{request:{op:string}})=>{
   if(args.request.op==='tasks')return [];
   if(args.request.op==='inspectArchive')return {manifestHash:'fixed-digest',resources:2,collections:1,files:1,bytes:12,partial:true,linkedDescriptors:1};
   return {id:'task'};
 });
 render(<EscapeManagerProvider><TransferControls collection={null} collections={[]} barrier={async f=>f()} switchWorkspace={vi.fn()} committed={vi.fn()}/></EscapeManagerProvider>);
 act(()=>showTransfer({op:'merge'}));
 await screen.findByText(/Selected archive/);
 expect(mock.invoke).not.toHaveBeenCalledWith('transfer',{request:expect.objectContaining({op:'merge'})});
 fireEvent.click(screen.getByRole('button',{name:'Continue'}));
 await waitFor(()=>expect(mock.invoke).toHaveBeenCalledWith('transfer',{request:{op:'merge',source:'C:\\fixture\\verified.vaultor',manifestHash:'fixed-digest'}}));
 expect(mock.open).toHaveBeenCalledTimes(1);
});

it('keeps the reviewed import tied to the collection that opened the picker',async()=>{
 let choose!:(paths:string[])=>void;
 mock.open.mockImplementation(()=>new Promise<string[]>(resolve=>{choose=resolve;}));
 mock.invoke.mockImplementation(async(_name:string,args:{request:{op:string}})=>args.request.op==='tasks'?[]:args.request.op==='preview'?{token:'first-review',files:1,directories:0,bytes:12,duplicates:0,issues:[],items:[]}:{id:'task'});
 const collections=[{id:'first',name:'First collection',parentId:null},{id:'second',name:'Second collection',parentId:null}];
 const barrier=async(fn:()=>Promise<void>)=>fn(),switchWorkspace=vi.fn(),committed=vi.fn();
 const controls=(collection:string)=><EscapeManagerProvider><TransferControls collection={collection} collections={collections} barrier={barrier} switchWorkspace={switchWorkspace} committed={committed}/></EscapeManagerProvider>;
 const view=render(controls('first'));
 act(()=>showTransfer({op:'files'}));
 await waitFor(()=>expect(mock.open).toHaveBeenCalledTimes(1));
 view.rerender(controls('second'));
 await act(async()=>choose(['C:\\fixture\\sample.md']));
 await screen.findByText(/1 files/);
 expect(mock.invoke).toHaveBeenCalledWith('transfer',{request:expect.objectContaining({op:'preview',collection:'first'})});
 expect(screen.getByText(/Managed copies into First collection/)).toBeTruthy();
 expect(screen.queryByText(/Managed copies into Second collection/)).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Continue'}));
 await waitFor(()=>expect(mock.invoke).toHaveBeenCalledWith('transfer',{request:{op:'import',token:'first-review',separate:false}}));
});

it('preserves file decisions when a second Explorer drop arrives during review',async()=>{
 const first=['C:\\fixture\\first.md'];
 const second=['C:\\fixture\\second.md'];
 mock.invoke.mockImplementation(async(_name:string,{request}:{request:{op:string;paths?:string[]}})=>{
   if(request.op==='tasks')return [];
   if(request.op==='preview'){
     const name=request.paths?.[0]===first[0]?'first.md':'second.md';
     return {token:name,files:1,directories:0,bytes:12,duplicates:0,issues:[],items:[{index:0,name,bytes:12,duplicate:false,canConvert:true}]};
   }
   return {id:'task'};
 });
 const barrier=vi.fn(async(action:()=>Promise<void>)=>action());
 render(<EscapeManagerProvider><TransferControls collection={null} collections={[]} barrier={barrier} switchWorkspace={vi.fn()} committed={vi.fn()}/></EscapeManagerProvider>);

 act(()=>showTransfer({op:'folder',paths:first}));
 fireEvent.change(await screen.findByRole('combobox',{name:'Import choice for first.md'}),{target:{value:'original'}});
 await act(async()=>showTransfer({op:'folder',paths:second}));

 expect(screen.getByRole('status').textContent).toMatch(/drop the new files or folders again/);
 expect((screen.getByRole('combobox',{name:'Import choice for first.md'}) as HTMLSelectElement).value).toBe('original');
 fireEvent.click(screen.getByRole('button',{name:'Continue'}));
 await waitFor(()=>expect(mock.invoke).toHaveBeenCalledWith('transfer',{request:{op:'importReviewed',token:'first.md',separate:false,decisions:{0:'original'}}}));
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());

 act(()=>showTransfer({op:'folder',paths:second}));
 await screen.findByRole('combobox',{name:'Import choice for second.md'});
 expect(barrier).toHaveBeenCalledTimes(2);
});

it('admits a new transfer after draft protection refuses the first request or the user cancels',async()=>{
 mock.invoke.mockImplementation(async(_name:string,{request}:{request:{op:string}})=>{
   if(request.op==='tasks')return [];
   if(request.op==='preview')return {token:'review',files:1,directories:0,bytes:12,duplicates:0,issues:[],items:[]};
 });
 const barrier=vi.fn(async(action:()=>Promise<void>)=>action()).mockResolvedValueOnce(undefined);
 const editorImport=vi.fn();
 render(<EscapeManagerProvider><TransferControls collection={null} collections={[]} barrier={barrier} switchWorkspace={vi.fn()} committed={vi.fn()}/></EscapeManagerProvider>);

 await act(async()=>showTransfer({op:'files',editorImport}));
 expect(editorImport).toHaveBeenCalledTimes(1);
 expect(screen.queryByRole('dialog')).toBeNull();
 expect(mock.open).not.toHaveBeenCalled();

 act(()=>showTransfer({op:'folder',paths:['fixture.md']}));
 await screen.findByText(/1 files/);
 fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
 expect(mock.invoke).toHaveBeenCalledWith('transfer',{request:{op:'dismissPreview',token:'review'}});
 act(()=>showTransfer({op:'archive'}));
 await screen.findByRole('dialog',{name:'Export workspace'});
 expect(barrier).toHaveBeenCalledTimes(3);
});


it('cancels restore-as-new without granting consent to discard a newer linked draft',async()=>{
 const body=(text:string)=>({type:'doc',content:[{type:'paragraph',content:[{type:'text',text}]}]});
 const linked:LinkedDocument={id:'linked:fixture',documentId:'fixture',sourceId:'source',path:'fixture.md',
  identity:'fixture-file',revision:'original',title:'fixture.md',base:'Original',content:body('Original'),
  editable:true,reason:null,frontmatter:'',draft:null,current:null};
 mock.open.mockResolvedValue('C:\\fixture\\verified.vaultor');
 mock.invoke.mockImplementation(async(name:string,{request})=>{
  if(name==='workspace'&&request.kind==='linked'&&request.request.op==='protect')return {sequence:request.request.sequence};
  if(name==='transfer'&&request.op==='tasks')return [];
  if(name==='transfer'&&request.op==='inspectArchive')return {manifestHash:'fixed',resources:1,collections:0,files:0,bytes:0,linkedDescriptors:1};
  throw Error('Unexpected command');
 });
 const session=new LinkedEditingSession(()=>{});
 session.adopt(linked);
 session.edit(linked.id,()=>body('Reviewed draft'));
 const review=await session.reviewSnapshot(linked.id);
 session.edit(linked.id,()=>body('Newer draft'));
 const switchWorkspace=vi.fn();
 render(<EscapeManagerProvider><TransferControls collection={null} collections={[]}
  barrier={async action=>{await session.protectAll();await action();}}
  switchWorkspace={switchWorkspace} committed={vi.fn()}/></EscapeManagerProvider>);
 act(()=>showTransfer({op:'restore'}));
 await screen.findByText(/Whole workspace archive.*1 inactive linked references/);
 fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
 expect(screen.queryByRole('dialog')).toBeNull();
 expect(switchWorkspace).not.toHaveBeenCalled();
 await expect(session.discard(linked.id,review.draft)).rejects.toThrow('reopen its review');
 expect((await session.reviewSnapshot(linked.id)).content).toEqual(body('Newer draft'));
 expect(mock.invoke.mock.calls.filter(([,args])=>args?.request?.kind==='linked').map(([,args])=>args.request.request.op))
  .toEqual(['protect','protect']);
 expect(mock.invoke).not.toHaveBeenCalledWith('transfer',{request:expect.objectContaining({op:'restore'})});
});

it('hands off a restored workspace from Activity, then returns to the original after a cancelled merge review',async()=>{
 const existing='C:\\fixture\\existing',restored='C:\\fixture\\Restored workspace',archive='C:\\fixture\\verified.vaultor';
 mock.open.mockResolvedValueOnce(archive).mockResolvedValueOnce('C:\\fixture')
  .mockResolvedValueOnce(archive).mockResolvedValueOnce('C:\\fixture').mockResolvedValueOnce(archive);
 mock.invoke.mockImplementation(async(name:string,{request})=>{
  if(name!=='transfer')throw Error('Unexpected workspace write');
  if(request.op==='tasks')return [];
  if(request.op==='inspectArchive')return {manifestHash:'reviewed-digest',resources:1,collections:1,files:1,bytes:12,linkedDescriptors:1};
  if(request.op==='restore')return {id:'restore-fixture'};
  throw Error('Unexpected transfer: '+request.op);
 });
 const switches:string[]=[];
 let workspace=existing;
 const switchWorkspace=vi.fn(async(path:string)=>{switches.push(path);workspace=path;});
 const barrier=vi.fn(async(action:()=>Promise<void>)=>action());
 render(<EscapeManagerProvider><TransferControls collection={null} collections={[]} barrier={barrier}
  switchWorkspace={switchWorkspace} committed={vi.fn()}/><NextActivity/></EscapeManagerProvider>);
 const restoreTo=async(name:string,destination:string)=>{
  act(()=>showTransfer({op:'restore'}));
  await screen.findByText(/1 inactive linked references/);
  fireEvent.change(screen.getByRole('textbox',{name:'New output folder name'}),{target:{value:name}});
  fireEvent.click(screen.getByRole('button',{name:'Continue'}));
  await waitFor(()=>expect(mock.invoke).toHaveBeenCalledWith('transfer',{request:{
   op:'restore',source:archive,destination,manifestHash:'reviewed-digest',
  }}));
  await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
 };
 await restoreTo('existing',existing);
 expect(workspace).toBe(existing);
 const task:Task={id:'restore-fixture',title:'Restore workspace',kind:'workspace-import',workspace:existing,state:'completed',
  phase:'Complete',done:1,total:1,bytes:12,totalBytes:12,started:1,finished:2,result:{path:restored},error:null,cancellable:false};
 act(()=>mock.event?.({payload:[{...task,state:'failed',phase:'Failed',
  result:null,error:'Restore requires a new, nonexistent workspace folder'}]}));
 const activity=screen.getByRole('button',{name:'Activity'});
 fireEvent.click(activity);
 expect(await screen.findByText('Restore requires a new, nonexistent workspace folder')).toBeTruthy();
 expect(screen.queryByRole('button',{name:'Open restored workspace'})).toBeNull();
 fireEvent.click(activity);
 await restoreTo('Restored workspace',restored);

 act(()=>mock.event?.({payload:[task]}));
 fireEvent.click(activity);
 fireEvent.click(await screen.findByRole('button',{name:'Open restored workspace'}));
 await waitFor(()=>expect(switches).toEqual([restored]));
 expect(activity.getAttribute('aria-expanded')).toBe('false');

 act(()=>showTransfer({op:'merge'}));
 await screen.findByText(/1 inactive linked references/);
 fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
 expect(workspace).toBe(restored);
 expect(mock.invoke).not.toHaveBeenCalledWith('transfer',{request:expect.objectContaining({op:'merge'})});
 act(()=>showTransfer({op:'open',path:existing}));
 await waitFor(()=>expect(switches).toEqual([restored,existing]));
 expect(workspace).toBe(existing);
 expect(barrier).toHaveBeenCalledTimes(5);
});

it('keeps a failed archive workspace handoff on the same open action when retried',async()=>{
 const restored='C:\\fixture\\restored';
 mock.invoke.mockImplementation(async(_name:string,{request})=>{
  if(request.op==='tasks')return [];
  throw Error('Unexpected transfer '+request.op);
 });
 const switchWorkspace=vi.fn(async(_path:string)=>{}).mockRejectedValueOnce(Error('Workspace could not be opened'));
 const barrier=vi.fn(async(action:()=>Promise<void>,onFailure?:(error:unknown)=>void)=>{
  try{await action();}catch(error){onFailure?.(error);}
 });
 render(<EscapeManagerProvider><TransferControls collection={null} collections={[]} barrier={barrier}
  switchWorkspace={switchWorkspace} committed={vi.fn()}/></EscapeManagerProvider>);
 act(()=>showTransfer({op:'open',path:restored}));
 expect((await screen.findByRole('alert')).textContent).toContain('Workspace could not be opened');
 expect(screen.getByRole('dialog',{name:'Open restored workspace'})).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Retry open'}));
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
 expect(switchWorkspace.mock.calls).toEqual([[restored],[restored]]);
 expect(barrier).toHaveBeenCalledTimes(2);
 expect(mock.open).not.toHaveBeenCalled();
 expect(mock.invoke.mock.calls.map(([,args])=>args.request.op)).toEqual(['tasks']);
});
