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
  if(request.chunkOffset===0)return {noteId:request.noteId,documentRevision:request.documentRevision,
   checkEpoch:request.checkEpoch,hasMore:true,truncated:false,lints:[{id:'lint',problemText:'sentnce',message:'Check spelling'}]};
  return new Promise(resolve=>{complete=resolve;});
 });
 const mounted=render(<EscapeManagerProvider><WritingReview editor={editor} noteId="fixture" revision={3} close={()=>{}}/></EscapeManagerProvider>);
 try{
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('combobox',{name:'Dictionary dialect'}),{target:{value:'british'}});
  fireEvent.click(screen.getByRole('button',{name:'Check note'}));
  await screen.findByText('Check spelling');
  expect(invoke).toHaveBeenCalledWith('writing',{request:expect.objectContaining({op:'check',mode:'reviewOnly',dialect:'british',documentRevision:3,chunkOffset:0,chunkLimit:50})});
  fireEvent.click(screen.getByRole('button',{name:'Check next section'}));
  const request=invoke.mock.calls.at(-1)?.[1].request;
  expect(request.chunkOffset).toBe(50);
  act(()=>{editor.commands.insertContentAt(1,'New text ');});
  await act(async()=>complete?.({noteId:'fixture',documentRevision:3,checkEpoch:request.checkEpoch,
   hasMore:false,truncated:false,lints:[{id:'stale',problemText:'old',message:'Stale finding'}]}));
  expect(screen.queryByText('Stale finding')).toBeNull();
  expect(screen.getByText('The note changed. Run the review again.')).toBeTruthy();
  expect(editor.getText()).toContain('New text');
 }finally{
  mounted.unmount();editor.destroy();
 }
 expect(invoke).toHaveBeenLastCalledWith('writing',{request:{op:'shutdown'}});
});
