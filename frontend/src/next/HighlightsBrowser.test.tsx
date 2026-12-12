// @vitest-environment jsdom
import {act,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {getSchema} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {expect,it,vi} from 'vitest';
import {EscapeManagerProvider} from '../lib/escape/EscapeManagerProvider';
import {ManagedHighlight} from './editorColors';
import HighlightsBrowser,{highlightSelection,matchesHighlight,resolveHighlight,type HighlightRow,type HighlightTarget} from './HighlightsBrowser';

const request=vi.hoisted(()=>vi.fn());
vi.mock('./client',()=>({command:request}));
const row:HighlightRow={
 resourceId:'managed-note',resourceTitle:'Notebook',highlightId:'stable-hl',committedRevision:7,occurrenceIdx:0,occurrenceId:'7:0',color:'blue',
 excerpt:'😀 selected text after',excerptHighlight:{start:3,end:16},blockPath:'0',nodePath:'0/1',
 utf16Span:{start:3,end:16},isLegacy:false,
};
const target:HighlightTarget={status:'resolved',resourceId:row.resourceId,highlightId:row.highlightId,
 committedRevision:7,occurrenceIdx:0,occurrenceId:'7:0',blockPath:'0',nodePath:'0/1',utf16Span:row.utf16Span,matchedText:'selected text'};

it('uses stable identity and exact UTF-16 positions after emoji across formatting runs',()=>{
 const schema=getSchema([StarterKit,ManagedHighlight]);
 const highlight={type:'highlight',attrs:{id:row.highlightId,color:'blue'}};
 const doc=schema.nodeFromJSON({type:'doc',content:[{type:'paragraph',content:[
  {type:'text',text:'😀 '},{type:'text',text:'selected ',marks:[highlight]},
  {type:'text',text:'text',marks:[highlight,{type:'bold'}]},{type:'text',text:' after'},
 ]}]});
 expect(highlightSelection(doc,target)).toEqual({from:4,to:17});
 expect(highlightSelection(doc,{...target,matchedText:'selected test'})).toBeNull();
 expect(highlightSelection(doc,{...target,nodePath:'0/0'})).toBeNull();
 expect(matchesHighlight(row,target)).toBe(true);
 expect(matchesHighlight(row,{...target,status:'stale_revision',committedRevision:8})).toBe(false);
 expect(matchesHighlight(row,{...target,status:'unsaved_draft'})).toBe(false);
 expect(matchesHighlight(row,{...target,blockPath:'1'})).toBe(false);
 expect(matchesHighlight({...row,isLegacy:true},target)).toBe(false);
});

it('searches and filters committed results, ignoring an earlier response, with explicit fallback',async()=>{
 let releaseOld:((value:unknown)=>void)|undefined;
 request.mockImplementation(async ({request:input})=>{
  if(input.op==='facets')return {colors:[{color:'blue'}]};
  if(input.op==='resolveTarget')return {...target,status:'stale_revision'};
  if(!input.query&&!input.colors.length)return new Promise(resolve=>{releaseOld=resolve;});
  return {items:[row],total:1,indexComplete:true,next:null};
 });
 const openNote=vi.fn(),close=vi.fn();
 render(<EscapeManagerProvider><HighlightsBrowser collections={[{id:'project',name:'Project',parentId:null}]} close={close}
  openNote={openNote} jump={async item=>{const reply=await resolveHighlight(item);return matchesHighlight(item,reply)?undefined:{message:'Saved highlight changed',canOpen:true};}}/></EscapeManagerProvider>);
 await waitFor(()=>expect(releaseOld).toBeTypeOf('function'));
 await screen.findByRole('option',{name:'blue'});
 fireEvent.change(screen.getByRole('combobox',{name:'Filter highlights by color'}),{target:{value:'blue'}});
 fireEvent.change(screen.getByRole('searchbox',{name:'Search highlights'}),{target:{value:'selected'}});
 const list=await screen.findByRole('list',{name:'Highlight results'});
 const result=within(list).getByRole('button',{name:/Notebook/});
 await act(async()=>releaseOld?.({items:[],total:0,indexComplete:true,next:null}));
 expect(result.isConnected).toBe(true);
 expect(request).toHaveBeenCalledWith({kind:'highlights',request:expect.objectContaining({op:'list',query:'selected',colors:['blue']})});
 fireEvent.click(result);
 expect(await screen.findByText('Saved highlight changed')).toBeTruthy();
 expect(openNote).not.toHaveBeenCalled();
 expect(request).toHaveBeenCalledWith({kind:'highlights',request:{
  op:'resolveTarget',resource_id:row.resourceId,highlight_id:row.highlightId,expected_revision:7,occurrence_id:'7:0',occurrence_idx:0,
 }});
 fireEvent.click(screen.getByRole('button',{name:'Open note without jumping'}));
 expect(openNote).toHaveBeenCalledWith(row.resourceId);
});

it('round-trips the second occurrence and refuses stale, missing, trashed, or dirty targets',async()=>{
 const first={...row};
 const second={...row,occurrenceId:'7:1',occurrenceIdx:1,blockPath:'1',nodePath:'1/1',
  utf16Span:{start:3,end:14},excerpt:'🚀 second text',excerptHighlight:{start:3,end:14}};
 const differentMark={...first,highlightId:'another-mark'};
 const secondTarget:HighlightTarget={...target,occurrenceId:'7:1',occurrenceIdx:1,blockPath:'1',
  nodePath:'1/1',utf16Span:second.utf16Span,matchedText:'second text'};
 request.mockImplementation(async ({request:input})=>{
  if(input.op==='facets')return {colors:[{color:'blue'}]};
  if(input.op==='resolveTarget')return secondTarget;
  return {items:[first,second,differentMark],total:3,indexComplete:true,next:null};
 });
 const selection=vi.fn();
 render(<EscapeManagerProvider><HighlightsBrowser collections={[]} close={()=>{}} openNote={()=>{}}
  jump={async item=>{const reply=await resolveHighlight(item);if(matchesHighlight(item,reply))selection(reply);}}/></EscapeManagerProvider>);
 const result=await screen.findByRole('button',{name:/second text/});
 fireEvent.click(result);
 await waitFor(()=>expect(selection).toHaveBeenCalledWith(secondTarget));
 expect(request).toHaveBeenCalledWith({kind:'highlights',request:{
  op:'resolveTarget',resource_id:row.resourceId,highlight_id:row.highlightId,expected_revision:7,
  occurrence_idx:1,occurrence_id:'7:1',
 }});
 const schema=getSchema([StarterKit,ManagedHighlight]);
 const mark={type:'highlight',attrs:{id:row.highlightId,color:'blue'}};
 const doc=schema.nodeFromJSON({type:'doc',content:[
  {type:'paragraph',content:[{type:'text',text:'😀 '},{type:'text',text:'selected text',marks:[mark]}]},
  {type:'paragraph',content:[{type:'text',text:'🚀 '},{type:'text',text:'second text',marks:[mark]}]},
 ]});
 expect(matchesHighlight(first,target)).toBe(true);
 expect(matchesHighlight(second,target)).toBe(false);
 expect(matchesHighlight(differentMark,target)).toBe(false);
 expect(highlightSelection(doc,target)).toEqual({from:4,to:17});
 expect(highlightSelection(doc,secondTarget)).toEqual({from:22,to:33});
 for(const status of ['stale_revision','highlight_missing','trashed','unsaved_draft','missing_resource'] as const){
  expect(matchesHighlight(second,{...secondTarget,status})).toBe(false);
  expect(highlightSelection(doc,{...secondTarget,status})).toBeNull();
 }
});
