// @vitest-environment jsdom
import {act,fireEvent,render,screen} from '@testing-library/react';
import {Editor} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {expect,it,vi} from 'vitest';
import {EscapeManagerProvider} from '../lib/escape/EscapeManagerProvider';
import WritingReview from './WritingReview';
import {WritingReviewEmphasis} from './writingSelection';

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
 const mounted=render(<EscapeManagerProvider><WritingReview editor={editor} noteId="fixture" revision={3}/></EscapeManagerProvider>);
 try{
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('combobox',{name:'Dictionary dialect'}),{target:{value:'british'}});
  fireEvent.click(screen.getByRole('button',{name:'Check note'}));
  await screen.findByText('Check spelling');
  expect(invoke).toHaveBeenCalledWith('writing',{request:expect.objectContaining({op:'check',mode:'reviewOnly',dialect:'british',document_revision:3,chunk_offset:0,chunk_limit:50})});
  fireEvent.click(screen.getByRole('button',{name:'Check next section'}));
  await vi.waitFor(()=>expect(complete).toBeTypeOf('function'));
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
 await vi.waitFor(()=>expect(invoke).toHaveBeenLastCalledWith('writing',{request:{op:'shutdown'}}));
});

it('checks only the active paragraph, applies an exact UTF-16 suggestion once and supports undo',async()=>{
 invoke.mockClear();
 const editor=new Editor({extensions:[StarterKit,WritingReviewEmphasis],content:'<p>Keep this paragraph.</p><p>😀 A sentnce.</p>'});
 const at=editor.state.doc.firstChild!.nodeSize;
 editor.commands.setTextSelection(at+6);
 invoke.mockImplementation(async (_command,{request})=>{
  if(request.op==='shutdown')return {};
  expect(request.block_paths).toEqual(['1']);
  if(JSON.stringify(request.content).includes('A sentence.'))return {
   noteId:request.note_id,documentRevision:request.document_revision,checkEpoch:request.check_epoch,
   hasMore:false,truncated:false,lints:[],
  };
  return {noteId:request.note_id,documentRevision:request.document_revision,checkEpoch:request.check_epoch,
   hasMore:false,truncated:false,lints:[{
    id:'typo',rule:'Spelling',kind:'spelling',message:'Check spelling',blockPath:'1',nodePath:'1/0',
    utf16Span:{start:5,end:12},segments:[{nodePath:'1/0',utf16Span:{start:5,end:12},text:'sentnce'}],
    problemText:'sentnce',contextHash:'fixture',suggestions:[{kind:'replace',text:'sentence'}],
   }]};
 });
 const mounted=render(<EscapeManagerProvider><WritingReview editor={editor} noteId="fixture" revision={3}/></EscapeManagerProvider>);
 try{
  fireEvent.click(screen.getByRole('button',{name:'Check current paragraph'}));
  const replace=await screen.findByRole('button',{name:'Replace “sentnce” with “sentence”'});
  const target=screen.getByRole('button',{name:'sentnce'});
  const before=editor.state.doc,selection=editor.state.selection;
  target.focus();fireEvent.click(target);
  expect(editor.view.dom.querySelector('.next-writing-review-focus')?.textContent).toBe('sentnce');
  expect(document.activeElement).toBe(target);
  expect(editor.state.doc).toBe(before);
  expect(editor.state.selection.eq(selection)).toBe(true);
  expect(editor.can().undo()).toBe(false);
  fireEvent.click(replace);
  expect(editor.view.dom.querySelector('.next-writing-review-focus')).toBeNull();
  expect(editor.getText()).toBe('Keep this paragraph.\n\n😀 A sentence.');
  expect(await screen.findByText(/Undo in the editor/)).toBeTruthy();
  expect(await screen.findByText('No findings in this section')).toBeTruthy();
  expect(invoke.mock.calls.filter(([,args])=>args.request.op==='check')).toHaveLength(2);
  act(()=>{editor.commands.undo();});
  expect(editor.getText()).toBe('Keep this paragraph.\n\n😀 A sentnce.');
 }finally{mounted.unmount();editor.destroy();}
});

it('drops a result that arrives during composition even if text has not changed yet',async()=>{
 invoke.mockClear();
 const editor=new Editor({extensions:[StarterKit],content:'<p>Draft text.</p>'});
 let complete:((value:unknown)=>void)|undefined;
 invoke.mockImplementation(async (_command,{request})=>request.op==='shutdown'?{}:new Promise(resolve=>{complete=resolve;}));
 const mounted=render(<EscapeManagerProvider><WritingReview editor={editor} noteId="fixture" revision={3}/></EscapeManagerProvider>);
 try{
  fireEvent.click(screen.getByRole('button',{name:'Check current paragraph'}));
  await vi.waitFor(()=>expect(complete).toBeTypeOf('function'));
  const request=invoke.mock.calls.at(-1)?.[1].request;
  fireEvent.compositionStart(editor.view.dom);
  await act(async()=>complete?.({noteId:'fixture',documentRevision:3,checkEpoch:request.check_epoch,hasMore:false,truncated:false,
   lints:[{id:'stale-composition',problemText:'old',message:'Do not show this'}]}));
  expect(screen.queryByText('Do not show this')).toBeNull();
  expect(editor.getText()).toBe('Draft text.');
 }finally{mounted.unmount();editor.destroy();}
});

it('uses the saved review preferences and persists note-scoped ignores without editing the document',async()=>{
 invoke.mockClear();
 const editor=new Editor({extensions:[StarterKit],content:'<p>A sentnce.</p>'});
 invoke.mockImplementation(async (_command,{request})=>{
  if(request.op!=='check')return {};
  return {noteId:request.note_id,documentRevision:request.document_revision,checkEpoch:request.check_epoch,
   hasMore:false,truncated:false,lints:[{
    id:'typo',problemText:'sentnce',contextHash:'saved-context',message:'Check spelling',suggestions:[],
   }]};
 });
 const mounted=render(<EscapeManagerProvider><WritingReview editor={editor} noteId="fixture" revision={3}
  preferences={{mode:'reviewOnly',dialect:'indian',checkTables:false,checkHeadings:false}}/></EscapeManagerProvider>);
 try{
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Check note'}));
  fireEvent.click(await screen.findByRole('button',{name:'Ignore “sentnce” in this note'}));
  expect(await screen.findByText('Finding ignored in this note.')).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith('writing',{request:expect.objectContaining({op:'check',dialect:'indian',check_tables:false,check_headings:false})});
  expect(invoke).toHaveBeenCalledWith('writing',{request:{op:'ignoreLint',resource_id:'fixture',context_hash:'saved-context'}});
  expect(screen.queryByText('Check spelling')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Clear ignored findings for this note'}));
  expect(await screen.findByText('Ignored findings cleared. Run the review again.')).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith('writing',{request:{op:'clearIgnored',resource_id:'fixture'}});
  expect(editor.getText()).toBe('A sentnce.');
 }finally{
  mounted.unmount();
  editor.destroy();
 }
});

it('releases the idle worker with the inspector open and restarts it for the next section',async()=>{
 vi.useFakeTimers();
 invoke.mockClear();
 const editor=new Editor({extensions:[StarterKit],content:'<p>A disposable sentnce.</p>'});
 let finishFirst:()=>void=()=>{throw new Error('The first review did not start');};
 invoke.mockImplementation(async (_command,{request})=>{
  if(request.op==='shutdown')return {};
  const result={noteId:request.note_id,documentRevision:request.document_revision,checkEpoch:request.check_epoch,
   hasMore:request.chunk_offset===0,truncated:false,lints:[]};
  if(request.chunk_offset===0)return new Promise(resolve=>{finishFirst=()=>resolve(result);});
  return result;
 });
 const mounted=render(<EscapeManagerProvider><WritingReview editor={editor} noteId="fixture" revision={3}/></EscapeManagerProvider>);
 const ops=()=>invoke.mock.calls.map(([,args])=>args.request.op);
 try{
  expect(ops()).toEqual([]);
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Check note'}));});
  await act(async()=>{await vi.advanceTimersByTimeAsync(15_000);});
  expect(ops()).toEqual(['check']);
  await act(async()=>finishFirst());
  expect(screen.getByText('No findings in this section')).toBeTruthy();
  await act(async()=>{await vi.advanceTimersByTimeAsync(14_999);});
  expect(ops()).toEqual(['check']);
  await act(async()=>{await vi.advanceTimersByTimeAsync(1);});
  expect(ops()).toEqual(['check','shutdown']);
  expect(screen.getByText('No findings in this section')).toBeTruthy();
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Check next section'}));});
  expect(ops()).toEqual(['check','shutdown','check']);
  expect(invoke.mock.calls.at(-1)?.[1].request.chunk_offset).toBe(50);
  mounted.unmount();
  await act(async()=>{await vi.advanceTimersByTimeAsync(15_000);});
  expect(ops()).toEqual(['check','shutdown','check','shutdown']);
 }finally{
  mounted.unmount();
  editor.destroy();
  await act(async()=>{});
  vi.useRealTimers();
 }
});
