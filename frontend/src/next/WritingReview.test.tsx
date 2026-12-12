// @vitest-environment jsdom
import {act,fireEvent,render,screen} from '@testing-library/react';
import {Editor} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {expect,it,vi} from 'vitest';
import {EscapeManagerProvider} from '../lib/escape/EscapeManagerProvider';
import WritingReview from './WritingReview';

const invoke=vi.hoisted(()=>vi.fn());
vi.mock('@tauri-apps/api/core',()=>({invoke}));

it('checks on demand, pages through findings, discards an edited snapshot and stops the worker',async()=>{
 const editor=new Editor({extensions:[StarterKit],content:'<p>A disposable sentnce.</p>'});
 let complete:((reply:unknown)=>void)|undefined;
 invoke.mockImplementation(async (_command,{request})=>{
  if(request.op==='shutdown')return {};
  if(request.chunk_offset===0)return {noteId:request.note_id,documentRevision:request.document_revision,
   checkEpoch:request.check_epoch,hasMore:true,truncated:false,lints:[{id:'lint',problemText:'sentnce',message:'Check spelling'}]};
  return new Promise(resolve=>{complete=resolve;});
 });
 const mounted=render(<EscapeManagerProvider><WritingReview editor={editor} noteId="fixture" revision={3} close={()=>{}}/></EscapeManagerProvider>);
 try{
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('combobox',{name:'Dictionary dialect'}),{target:{value:'british'}});
  fireEvent.click(screen.getByRole('button',{name:'Check note'}));
  await screen.findByText('Check spelling');
  expect(invoke).toHaveBeenCalledWith('writing',{request:expect.objectContaining({op:'check',mode:'reviewOnly',dialect:'british',document_revision:3,chunk_offset:0,chunk_limit:50})});
  fireEvent.click(screen.getByRole('button',{name:'Check next section'}));
  const request=invoke.mock.calls.at(-1)?.[1].request;
  expect(request.chunk_offset).toBe(50);
  act(()=>{editor.commands.insertContentAt(1,'New text ');});
  await act(async()=>complete?.({noteId:'fixture',documentRevision:3,checkEpoch:request.check_epoch,
   hasMore:false,truncated:false,lints:[{id:'stale',problemText:'old',message:'Stale finding'}]}));
  expect(screen.queryByText('Stale finding')).toBeNull();
  expect(screen.getByText('The note changed. Run the review again.')).toBeTruthy();
  expect(editor.getText()).toContain('New text');
 }finally{
  mounted.unmount();editor.destroy();
 }
 expect(invoke).toHaveBeenLastCalledWith('writing',{request:{op:'shutdown'}});
});

it('checks only the active paragraph, applies an exact UTF-16 suggestion once and supports undo',async()=>{
 invoke.mockClear();
 const editor=new Editor({extensions:[StarterKit],content:'<p>Keep this paragraph.</p><p>😀 A sentnce.</p>'});
 const at=editor.state.doc.firstChild!.nodeSize;
 editor.commands.setTextSelection(at+6);
 invoke.mockImplementation(async (_command,{request})=>{
  if(request.op==='shutdown')return {};
  expect(request.block_paths).toEqual(['1']);
  return {noteId:request.note_id,documentRevision:request.document_revision,checkEpoch:request.check_epoch,
   hasMore:false,truncated:false,lints:[{
    id:'typo',rule:'Spelling',kind:'spelling',message:'Check spelling',blockPath:'1',nodePath:'1/0',
    utf16Span:{start:5,end:12},segments:[{nodePath:'1/0',utf16Span:{start:5,end:12},text:'sentnce'}],
    problemText:'sentnce',contextHash:'fixture',suggestions:[{kind:'replace',text:'sentence'}],
   }]};
 });
 const mounted=render(<EscapeManagerProvider><WritingReview editor={editor} noteId="fixture" revision={3} close={()=>{}}/></EscapeManagerProvider>);
 try{
  fireEvent.click(screen.getByRole('button',{name:'Check current paragraph'}));
  fireEvent.click(await screen.findByRole('button',{name:'Replace “sentnce” with “sentence”'}));
  expect(editor.getText()).toBe('Keep this paragraph.\n\n😀 A sentence.');
  expect(await screen.findByText(/Undo in the editor/)).toBeTruthy();
  act(()=>{editor.commands.undo();});
  expect(editor.getText()).toBe('Keep this paragraph.\n\n😀 A sentnce.');
 }finally{mounted.unmount();editor.destroy();}
});

it('drops a result that arrives during composition even if text has not changed yet',async()=>{
 invoke.mockClear();
 const editor=new Editor({extensions:[StarterKit],content:'<p>Draft text.</p>'});
 let complete:((value:unknown)=>void)|undefined;
 invoke.mockImplementation(async (_command,{request})=>request.op==='shutdown'?{}:new Promise(resolve=>{complete=resolve;}));
 const mounted=render(<EscapeManagerProvider><WritingReview editor={editor} noteId="fixture" revision={3} close={()=>{}}/></EscapeManagerProvider>);
 try{
  fireEvent.click(screen.getByRole('button',{name:'Check current paragraph'}));
  const request=invoke.mock.calls.at(-1)?.[1].request;
  fireEvent.compositionStart(editor.view.dom);
  await act(async()=>complete?.({noteId:'fixture',documentRevision:3,checkEpoch:request.check_epoch,hasMore:false,truncated:false,
   lints:[{id:'stale-composition',problemText:'old',message:'Do not show this'}]}));
  expect(screen.queryByText('Do not show this')).toBeNull();
  expect(editor.getText()).toBe('Draft text.');
 }finally{mounted.unmount();editor.destroy();}
});
