// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {getSchema} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {afterEach,expect,it,vi} from 'vitest';
import {EscapeManagerProvider} from '../lib/escape/EscapeManagerProvider';
import {ManagedHighlight} from './editorColors';
import HighlightsBrowser,{highlightSelection,matchesHighlight,resolveHighlight,type HighlightRow,type HighlightTarget} from './HighlightsBrowser';

const request=vi.hoisted(()=>vi.fn());
afterEach(()=>{cleanup();request.mockReset();});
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
 fireEvent.click(await screen.findByRole('button',{name:'blue'}));
 fireEvent.change(screen.getByRole('searchbox',{name:'Search highlights'}),{target:{value:'selected'}});
 const list=await screen.findByRole('list',{name:'Highlight results in Notebook'});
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


it('finds the exact second occurrence of identical text in one paragraph and refuses moved spans',()=>{
 const schema=getSchema([StarterKit,ManagedHighlight]);
 const mark={type:'highlight',attrs:{id:row.highlightId,color:'blue'}};
 const doc=schema.nodeFromJSON({type:'doc',content:[{type:'paragraph',content:[
  {type:'text',text:'😀 '},{type:'text',text:'selected text',marks:[mark]},
  {type:'text',text:' / '},{type:'text',text:'selected text',marks:[mark]},
 ]}]});
 const second={...target,nodePath:'0/3',occurrenceId:'7:1',occurrenceIdx:1,utf16Span:{start:19,end:32}};
 expect(highlightSelection(doc,second)).toEqual({from:20,to:33});
 expect(highlightSelection(doc,{...second,nodePath:'0/1'})).toBeNull();
 expect(highlightSelection(doc,{...second,utf16Span:{start:20,end:33}})).toBeNull();
 expect(matchesHighlight(row,{...target,matchedText:'some other text'})).toBe(false);
});

it('keeps page, filters, scroll and row focus while the workspace view is hidden',async()=>{
 const next={offset:50};
 const pageTwo={...row,highlightId:'next-result',resourceTitle:'Second page note'};
 request.mockImplementation(async ({request:input})=>input.op==='facets'?{colors:[{color:'blue'}]}:
  {items:input.cursor?[pageTwo]:[row],total:51,indexComplete:true,next:input.cursor?null:next});
 const jump=vi.fn(async()=>undefined);
 const tree=(active:boolean)=><EscapeManagerProvider><HighlightsBrowser active={active} collections={[]} openNote={()=>{}}
    close={()=>{}} jump={jump}/></EscapeManagerProvider>;
 const {rerender}=render(tree(true));
 const search=screen.getByRole('searchbox');
 expect(document.activeElement).toBe(search);
 fireEvent.change(search,{target:{value:'selected'}});
 fireEvent.click(await screen.findByRole('button',{name:'blue'}));
 fireEvent.click(await screen.findByRole('button',{name:'Next results'}));
 const target=await screen.findByRole('button',{name:/Second page note/});
 const region=screen.getByRole('region',{name:'Workspace Highlights'});
 region.scrollTop=150;
 fireEvent.scroll(region);
 fireEvent.click(target);
 await waitFor(()=>expect(jump).toHaveBeenCalledWith(pageTwo,false,expect.any(Function)));
 const count=request.mock.calls.length;
 rerender(tree(false));
 expect(screen.queryByRole('region',{name:'Workspace Highlights'})).toBeNull();
 expect(request).toHaveBeenCalledTimes(count);
 rerender(tree(true));
 expect(document.activeElement).toBe(target);
 expect(region.scrollTop).toBe(150);
 expect(screen.getByRole('searchbox')).toHaveProperty('value','selected');
 expect(screen.getByRole('button',{name:'blue'}).getAttribute('aria-pressed')).toBe('true');
 fireEvent.click(screen.getByRole('button',{name:'Previous results'}));
 await screen.findByRole('button',{name:/Notebook/});
});

it('scopes note inspector list and facets, and leaves exact jumps on the same contract',async()=>{
 const jump=vi.fn();
 request.mockImplementation(async ({request:input})=>input.op==='facets'?{colors:[{color:'blue'}]}:
  {items:[row],total:1,indexComplete:true,next:null});
 render(<EscapeManagerProvider><HighlightsBrowser resourceId={row.resourceId} collections={[]} aliases={{blue:'Evidence'}}
  openNote={()=>{}} jump={jump}/></EscapeManagerProvider>);
 expect(screen.queryByRole('combobox',{name:/collection/})).toBeNull();
 const result=await screen.findByRole('button',{name:/selected text/});
 const mark=result.querySelector('mark');
 expect(mark?.textContent).toBe('selected text');
 expect(mark?.style.backgroundColor).toBe('rgb(191, 219, 254)');
 fireEvent.click(result);
 expect(jump).toHaveBeenCalledWith(row,false,expect.any(Function));
 expect(request).toHaveBeenCalledWith({kind:'highlights',request:expect.objectContaining({op:'list',resource_id:row.resourceId,limit:50,order:'documentOrder'})});
 expect(request).toHaveBeenCalledWith({kind:'highlights',request:expect.objectContaining({op:'facets',resource_id:row.resourceId})});
});

it('retires an in-flight occurrence when its workspace view is dismissed',async()=>{
 request.mockImplementation(async ({request:input})=>input.op==='facets'?{colors:[]}:
  {items:[row],total:1,indexComplete:true,next:null});
 let current:undefined|(()=>boolean);
 let finish:undefined|(()=>void);
 const jump=vi.fn((_item:HighlightRow,_beside:boolean,isCurrent:()=>boolean)=>{
  current=isCurrent;
  return new Promise<void>(resolve=>{finish=resolve;});
 });
 const tree=(active:boolean)=><EscapeManagerProvider><HighlightsBrowser active={active} collections={[]}
  openNote={()=>{}} jump={jump}/></EscapeManagerProvider>;
 const {rerender}=render(tree(true));
 fireEvent.click(await screen.findByRole('button',{name:/Notebook/}));
 expect(current?.()).toBe(true);
 rerender(tree(false));
 expect(current?.()).toBe(false);
 rerender(tree(true));
 expect(current?.()).toBe(false);
 await act(async()=>finish?.());
});
