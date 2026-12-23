// @vitest-environment jsdom
import {act, fireEvent, render, waitFor, within} from '@testing-library/react';
import {expect,it,vi} from 'vitest';
import type {Editor} from '@tiptap/core';
import {EscapeManagerProvider} from '../lib/escape/EscapeManagerProvider';
import {SharedNoteDocuments} from '../lib/sharedNoteDocuments';
import SyncedLibraryFixture from './SyncedLibraryFixture';

vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });

const {invoke} = vi.hoisted(() => ({invoke:vi.fn()}));
vi.mock('@tauri-apps/api/core', async original=>({...await original<object>(),invoke}));

it('opens a nested cached file in the workspace editor and separates saving from syncing',async()=>{
  const sidebar=document.createElement('aside'), workspace=document.createElement('main');
  document.body.append(sidebar,workspace);
  let linkedEditor:Editor|undefined;
  const prepare = SharedNoteDocuments.prototype.prepare;
  const spy = vi.spyOn(SharedNoteDocuments.prototype,'prepare').mockImplementation(function(this:SharedNoteDocuments,editor,scope){
    linkedEditor=editor;
    prepare.call(this,editor,scope);
  });
  const path='Journal/Nested/plan.md';
  const content={type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Read offline'}]}]};
  const data={branch:'main',folder:'Journal',paths:[path],selectedRepository:{name:'My library',public:false},
    authorization:{status:'reconnectRequired',connectionHandle:null,authorization:null}};
  const makeNote=(local:string)=>({path,session:'receipt',editable:true,markdown:'Read offline',content,local,conflict:null});
  invoke.mockImplementation((_command,{request})=>Promise.resolve({...data,note:
    request.op==='openNote' ? makeNote('cached') : request.op==='saveDocument' ? makeNote('queued') : null}));
  const openSetup=vi.fn();
  const mounted=render(<EscapeManagerProvider><SyncedLibraryFixture workspace="fixture" production
    close={()=>{}} onBlockingChange={()=>{}} integrated={{setupOpen:false,sidebar,editor:workspace,openSetup}}/>
  </EscapeManagerProvider>);
  try {
    fireEvent.click(await within(sidebar).findByText(/My library/));
    fireEvent.click(within(sidebar).getByRole('button',{name:'Open folder Nested'}));
    fireEvent.click(within(sidebar).getByRole('button',{name:'plan.md'}));
    expect(await within(workspace).findByRole('region',{name:'Synced note'})).toBeTruthy();
    expect(within(workspace).getByRole('textbox',{name:'Synced note title'}).getAttribute('readonly')).not.toBeNull();
    expect(document.querySelector('[role=dialog]')).toBeNull();
    await waitFor(()=>expect(linkedEditor?.isInitialized).toBe(true));
    expect((await within(workspace).findByRole('button',{name:'Note formatting'})).closest('.next-note-bar')).not.toBeNull();
    act(()=>{linkedEditor!.commands.insertContentAt(1,'Edit ');});
    fireEvent.click(within(workspace).getByRole('button',{name:'Save locally'}));
    await within(workspace).findByText(/Changes waiting to sync/);
    expect(invoke.mock.calls.map(([,args])=>args.request.op)).toEqual(['status','openNote','saveDocument']);
    expect(invoke.mock.calls.at(-1)![1].request).toMatchObject({session:'receipt',content:{type:'doc'}});
    expect((within(workspace).getByRole('button',{name:'Sync now'}) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(workspace).getByRole('button',{name:'Close synced note'}));
    const row = within(sidebar).getByRole('button',{name:'plan.md'});
    await waitFor(()=>expect(document.activeElement).toBe(row));
    expect(row.getAttribute('aria-current')).toBe('true');
    fireEvent.click(within(sidebar).getByRole('button',{name:'Reconnect account'}));
    await waitFor(()=>expect(invoke.mock.calls.at(-1)?.[1].request).toEqual({op:'connect'}));
    expect(openSetup).toHaveBeenCalledOnce();
    expect(invoke.mock.calls.map(([,args])=>args.request.op)).toEqual(['status','openNote','saveDocument','closeNote','connect']);

  } finally { mounted.unmount();spy.mockRestore();sidebar.remove();workspace.remove(); }
});
