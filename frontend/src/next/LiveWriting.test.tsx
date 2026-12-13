// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {Editor} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {afterEach,beforeAll,expect,it,vi} from 'vitest';
import {EscapeManagerProvider} from '../lib/escape/EscapeManagerProvider';
import {LiveWritingDecorations,LiveWritingFindings,useLiveWriting} from './LiveWriting';
import type {WritingPreferences} from './writing';

const invoke=vi.hoisted(()=>vi.fn());
vi.mock('@tauri-apps/api/core',()=>({invoke}));
afterEach(()=>{cleanup();});
beforeAll(()=>Object.defineProperties(Range.prototype,{
 getClientRects:{configurable:true,value:()=>[]},getBoundingClientRect:{configurable:true,value:()=>new DOMRect(0,0,1,16)},
}));

function setup(){
 const element=document.body.appendChild(document.createElement('div'));
 const editor=new Editor({element,extensions:[StarterKit,LiveWritingDecorations],
   content:'<p>Protected sibling</p><p>teh answer</p>'});
 function View({mode}:{mode?:WritingPreferences['mode']}){
  const results=useLiveWriting(editor,{id:'note',revision:2},true,mode?preferences[mode]:undefined);
  return <EscapeManagerProvider><LiveWritingFindings editor={editor} noteId="note" {...results}/></EscapeManagerProvider>;
 }
 const preferences={off:{mode:'off'},reviewOnly:{mode:'reviewOnly'},essential:{mode:'essential'},
   spellingOnly:{mode:'spellingOnly'},enhanced:{mode:'enhanced'}} as const;
 const mounted=render(<View/>);
 const changeMode=(mode:WritingPreferences['mode'])=>mounted.rerender(<View mode={mode}/>);
 act(()=>{editor.view.focus();editor.commands.setTextSelection(editor.state.doc.content.size-1);});
 const type=()=>act(()=>{editor.commands.insertContent('x');});
 return {editor,changeMode,type,close:()=>{mounted.unmount();editor.destroy();element.remove();}};
}

function reply(request:{check_epoch:number;document_revision:number}){
 return {noteId:'note',documentRevision:request.document_revision,checkEpoch:request.check_epoch,lints:[{
  id:'a',kind:'Typo',rule:'The',message:'Spelling',blockPath:'0',nodePath:'0/0',problemText:'teh',
  segments:[{nodePath:'0/0',utf16Span:{start:0,end:3},text:'teh'}],
  contextHash:'fixture-context',suggestions:[{kind:'replace',text:'the'}],
 }]};
}

it('debounces one bounded paragraph, decorates without editing, and applies with one Undo',async()=>{
 invoke.mockClear();
 invoke.mockImplementation(async (_command,{request})=>request.op==='check'?reply(request):null);
 const {editor,changeMode,type,close}=setup();
 try{
  changeMode('essential');
  expect(invoke).not.toHaveBeenCalled();
  type();type();type();
  expect(invoke).not.toHaveBeenCalled();
  const original=editor.getJSON();
  await screen.findByRole('button',{name:'Writing · 1 finding in this paragraph'});
  expect(invoke.mock.calls.filter(([,args])=>args.request.op==='check')).toHaveLength(1);
  expect(invoke.mock.calls[0][1].request).toMatchObject({mode:'essential',block_paths:['0']});
  expect(JSON.stringify(invoke.mock.calls[0][1].request.content)).not.toContain('Protected sibling');
  expect(editor.view.dom.querySelectorAll('.next-writing-spelling')).toHaveLength(1);
  expect(editor.getJSON()).toEqual(original);
  act(()=>editor.commands.setTextSelection(editor.state.doc.firstChild!.nodeSize+2));
  fireEvent.keyDown(editor.view.dom,{key:'Enter',altKey:true});
  expect(await screen.findByRole('dialog',{name:'Writing suggestions'})).toBeTruthy();
  fireEvent.keyDown(window,{key:'Escape'});
  expect(screen.queryByRole('dialog',{name:'Writing suggestions'})).toBeNull();
  const mark=editor.view.dom.querySelector<HTMLElement>('[data-writing-hit="0"]')!;
  fireEvent.click(mark);
  fireEvent.click(await screen.findByRole('button',{name:'Replace teh with the'}));
  expect(editor.getText()).toBe('Protected sibling\n\nthe answerxxx');
  act(()=>{editor.commands.undo();});
  expect(editor.getJSON()).toEqual(original);
  changeMode('off');
  await vi.waitFor(()=>expect(invoke).toHaveBeenLastCalledWith('writing',{request:{op:'shutdown'}}));
  expect(editor.view.dom.querySelector('.next-writing-spelling')).toBeNull();
 }finally{close();}
});

it('cancels stale findings during composition and leaves Review only idle',async()=>{
 invoke.mockClear();
 let finish:(()=>void)|undefined;
 invoke.mockImplementation((_command,{request})=>request.op!=='check'?Promise.resolve(null):
   new Promise(resolve=>{finish=()=>resolve(reply(request));}));
 const {editor,changeMode,type,close}=setup();
 try{
  changeMode('reviewOnly');type();
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,380));});
  expect(invoke).not.toHaveBeenCalled();
  changeMode('essential');type();
  await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
  fireEvent.compositionStart(editor.view.dom);
  type();
  await act(async()=>{finish?.();await new Promise(resolve=>setTimeout(resolve,380));});
  expect(invoke.mock.calls.filter(([,args])=>args.request.op==='check')).toHaveLength(1);
  expect(editor.view.dom.querySelector('.next-writing-spelling')).toBeNull();
  fireEvent.compositionEnd(editor.view.dom);
  await vi.waitFor(()=>expect(invoke.mock.calls.filter(([,args])=>args.request.op==='check')).toHaveLength(2));
  await act(async()=>finish?.());
  expect(await screen.findByRole('button',{name:'Writing · 1 finding in this paragraph'})).toBeTruthy();
  changeMode('off');
  await vi.waitFor(()=>expect(invoke).toHaveBeenLastCalledWith('writing',{request:{op:'shutdown'}}));
 }finally{close();}
});


it('suppresses an existing underline during composition without replacing its text node',async()=>{
 invoke.mockClear();
 invoke.mockImplementation(async (_command,{request})=>request.op==='check'?reply(request):null);
 const {editor,changeMode,type,close}=setup();
 try{
  changeMode('essential');
  type();
  await screen.findByRole('button',{name:'Writing · 1 finding in this paragraph'});
  const dom=editor.view.dom;
  const underline=dom.querySelector('.next-writing-spelling')!;
  const decoratedText=underline.firstChild;
  act(()=>fireEvent.compositionStart(dom));
  expect(dom.hasAttribute('data-writing-composing')).toBe(true);
  expect(underline.firstChild).toBe(decoratedText);
  expect(dom.contains(underline)).toBe(true);
  expect(screen.queryByRole('button',{name:'Writing · 1 finding in this paragraph'})).toBeNull();
  await act(async()=>fireEvent.compositionEnd(dom));
  expect(dom.hasAttribute('data-writing-composing')).toBe(false);
  expect(dom.querySelector('.next-writing-spelling')).toBeNull();
  expect(invoke.mock.calls.filter(([,args])=>args.request.op==='check')).toHaveLength(1);
 }finally{close();}
});

it('shows overlapping findings and retires the open correction when composition starts',async()=>{
 invoke.mockClear();
 invoke.mockImplementation(async (_command,{request})=>{
  if(request.op!=='check')return null;
  const result=reply(request);
  return {...result,lints:[...result.lints,{
   ...result.lints[0],id:'overlap',kind:'Grammar',message:'Second finding on the same text',suggestions:[],
  }]};
 });
 const {editor,changeMode,type,close}=setup();
 try{
  changeMode('essential');
  type();
  await screen.findByRole('button',{name:'Writing · 2 findings in this paragraph'});
  const mark=editor.view.dom.querySelector<HTMLElement>('[data-writing-hit]')!;
  const original=editor.getJSON();
  fireEvent.click(mark);
  expect(await screen.findByText(/Second finding on the same text/)).toBeTruthy();
  const correction=screen.getByRole('button',{name:'Replace teh with the'});
  fireEvent.compositionStart(editor.view.dom);
  expect(screen.queryByRole('dialog',{name:'Writing suggestions'})).toBeNull();
  fireEvent.click(correction);
  expect(editor.getJSON()).toEqual(original);
 }finally{close();}
});

it.each([
 ['Ignore “teh” in this note',{op:'ignoreLint',resource_id:'note',context_hash:'fixture-context'}],
 ['Add “teh” to personal dictionary',{op:'dictionaryAdd',scope:'personal',word:'teh'}],
 ['Add “teh” to workspace dictionary',{op:'dictionaryAdd',scope:'workspace',word:'teh'}],
])('supports %s inline and rechecks without changing the note',async(label,expected)=>{
 invoke.mockClear();
 let changed=false;
 invoke.mockImplementation(async (_command,{request})=>{
  if(request.op==='check'){
   const result=reply(request);
   return changed?{...result,lints:[]}:result;
  }
  if(request.op===expected.op)changed=true;
  return {};
 });
 const {editor,changeMode,type,close}=setup();
 try{
  changeMode('essential');type();
  fireEvent.click(await screen.findByRole('button',{name:/Writing · 1 finding/}));
  const content=editor.state.doc;
  fireEvent.click(await screen.findByRole('button',{name:label}));
  await vi.waitFor(()=>expect(invoke).toHaveBeenCalledWith('writing',{request:expected}));
  await vi.waitFor(()=>expect(invoke.mock.calls.filter(([,args])=>args.request.op==='check')).toHaveLength(2));
  expect(screen.queryByRole('dialog',{name:'Writing suggestions'})).toBeNull();
  expect(editor.state.doc).toBe(content);
  expect(editor.view.dom.querySelector('[data-writing-hit]')).toBeNull();
 }finally{close();}
});

it('dismisses the anchored correction on focus leaving without sending focus back to the editor',async()=>{
 invoke.mockClear();
 invoke.mockImplementation(async (_command,{request})=>request.op==='check'?reply(request):{});
 const {changeMode,type,close}=setup();
 const outside=document.body.appendChild(document.createElement('button'));
 try{
  changeMode('essential');type();
  fireEvent.click(await screen.findByRole('button',{name:/Writing · 1 finding/}));
  expect(await screen.findByRole('dialog',{name:'Writing suggestions'})).toBeTruthy();
  act(()=>outside.focus());
  expect(screen.queryByRole('dialog',{name:'Writing suggestions'})).toBeNull();
  expect(document.activeElement).toBe(outside);
 }finally{outside.remove();close();}
});
