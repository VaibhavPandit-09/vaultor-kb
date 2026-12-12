import {useEffect,useState} from 'react';
import type {Node as ProseMirrorNode} from '@tiptap/pm/model';
import AppModal from '../components/modals/AppModal';
import {command,type Collection} from './client';

type Span={start:number;end:number};
export type HighlightRow={
  highlightId:string;resourceId:string;resourceTitle:string;committedRevision:number;color:string;
  occurrenceId:string;occurrenceIdx:number;blockPath:string;nodePath:string;utf16Span:Span;excerpt:string;excerptHighlight:Span;isLegacy:boolean;
};
type Cursor=Record<string,unknown>;
type HighlightPage={items:HighlightRow[];next:Cursor|null;total:number;indexComplete:boolean};
export type HighlightTarget={
  status:'resolved'|'stale_revision'|'unsaved_draft'|'highlight_missing'|'trashed'|'missing_resource';
  resourceId:string;highlightId:string;committedRevision:number;blockPath:string|null;nodePath:string|null;
  occurrenceId:string|null;occurrenceIdx:number|null;utf16Span:Span|null;matchedText?:string;
};

export const resolveHighlight=(item:HighlightRow)=>command<HighlightTarget>({
  kind:'highlights',request:{op:'resolveTarget',resource_id:item.resourceId,
    highlight_id:item.highlightId,expected_revision:item.committedRevision,
    occurrence_id:item.occurrenceId,occurrence_idx:item.occurrenceIdx},
});

export function matchesHighlight(row:HighlightRow,target:HighlightTarget){
  return !row.isLegacy && Number.isSafeInteger(row.occurrenceIdx) && row.occurrenceIdx>=0 &&
    row.occurrenceId===`${row.committedRevision}:${row.occurrenceIdx}` &&
    target.occurrenceId===row.occurrenceId && target.occurrenceIdx===row.occurrenceIdx && target.status==='resolved' && target.resourceId===row.resourceId &&
    target.highlightId===row.highlightId && target.committedRevision===row.committedRevision &&
    target.blockPath===row.blockPath && target.nodePath===row.nodePath &&
    target.utf16Span?.start===row.utf16Span.start && target.utf16Span?.end===row.utf16Span.end;
}

/** Resolve the approved location against the actual editor document, using its stable mark identity. */
export function highlightSelection(doc:ProseMirrorNode,target:HighlightTarget){
  const path=target.blockPath;
  if(target.status!=='resolved'||!path||!/^\d+(\/\d+)*$/.test(path)||!target.matchedText||!target.utf16Span)return null;
  let block=doc,position=0;
  for(const index of path.split('/').map(Number)){
    if(index>=block.childCount)return null;
    for(let i=0;i<index;i++)position+=block.child(i).nodeSize;
    block=block.child(index);
    position++;
  }
  if(!block.isTextblock)return null;
  let range:{from:number;to:number}|undefined;
  let text='';
  let start=-1;
  for(let index=0,offset=0,utf16=0;index<block.childCount;index++){
    const node=block.child(index);
    const mark=node.isText&&node.marks.find(mark=>mark.type.name==='highlight'&&
      (mark.attrs.id??mark.attrs.highlightId)===target.highlightId);
    if(mark){
      const from=position+offset;
      if(!range){
        if(target.nodePath!==path+'/'+index)return null;
        start=utf16;
        range={from,to:from+node.nodeSize};
      }else{
        if(range.to!==from)return null;
        range.to+=node.nodeSize;
      }
      text+=node.text??'';
    }
    utf16+=node.isText?(node.text?.length??0):node.type.name==='hardBreak'?1:0;
    offset+=node.nodeSize;
  }
  return range&&text===target.matchedText&&start===target.utf16Span.start&&start+text.length===target.utf16Span.end?range:null;
}

type JumpResult={message:string;canOpen?:boolean};
export default function HighlightsBrowser({collections,aliases,close,jump,openNote}:{
  collections:Collection[];aliases?:Record<string,string>;close:()=>void;
  jump:(item:HighlightRow)=>Promise<JumpResult|void>;openNote:(id:string)=>void;
}){
  const [query,setQuery]=useState('');
  const [collection,setCollection]=useState('');
  const [color,setColor]=useState('');
  const [cursor,setCursor]=useState<Cursor|null>(null);
  const [page,setPage]=useState<HighlightPage>();
  const [colors,setColors]=useState<string[]>([]);
  const [error,setError]=useState('');
  const [failure,setFailure]=useState<{item:HighlightRow;result:JumpResult}>();
  const [opening,setOpening]=useState(false);
  const [retry,setRetry]=useState(0);

  useEffect(()=>{
    let current=true;
    void command<{colors:{color:string}[]}>({kind:'highlights',request:{op:'facets',collection:collection||null}})
      .then(result=>{if(current)setColors(result.colors.map(item=>item.color));}).catch(()=>{if(current)setColors([]);});
    return()=>{current=false;};
  },[collection,retry]);
  useEffect(()=>{
    let current=true;
    const timer=setTimeout(()=>{
      void command<HighlightPage>({kind:'highlights',request:{op:'list',query:query.trim(),collection:collection||null,
        colors:color?[color]:[],cursor,limit:50}})
        .then(result=>{if(current)setPage(result);})
        .catch(reason=>{if(current)setError(String(reason));});
    },query?180:0);
    return()=>{current=false;clearTimeout(timer);};
  },[collection,color,cursor,query,retry]);

  const reset=()=>{setCursor(null);setPage(undefined);setError('');setFailure(undefined);};
  const select=async(item:HighlightRow)=>{
    setOpening(true);setFailure(undefined);
    try{
      const result=await jump(item);
      if(result)setFailure({item,result});
    }catch(reason){setFailure({item,result:{message:String(reason)}});}
    finally{setOpening(false);}
  };

  return <AppModal open title="Highlights" onClose={()=>{if(!opening)close();}} widthClassName="max-w-2xl">
    <div className="next-highlight-filters">
      <input type="search" autoFocus aria-label="Search highlights" placeholder="Search highlighted text" maxLength={256}
        value={query} disabled={opening} onChange={event=>{reset();setQuery(event.target.value);}}/>
      <select aria-label="Filter highlights by collection" value={collection} disabled={opening}
        onChange={event=>{reset();setCollection(event.target.value);setColor('');setColors([]);}}>
        <option value="">All collections</option>
        {collections.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <select aria-label="Filter highlights by color" value={color} disabled={opening}
        onChange={event=>{reset();setColor(event.target.value);}}>
        <option value="">All colors</option>
        {[...new Set([...colors,...(color?[color]:[])])].map(value=><option key={value} value={value}>{aliases?.[value]??value}</option>)}
      </select>
    </div>
    {error?<div role="alert">{error} <button onClick={()=>{reset();setRetry(value=>value+1);}}>Refresh highlights</button></div>:
      <p role="status">{opening?'Resolving highlight…':page?(`${page.total} highlights${page.indexComplete?'':' · index incomplete'}`):'Loading highlights…'}</p>}
    {failure&&<div role="status">{failure.result.message} {failure.result.canOpen&&<button onClick={()=>openNote(failure.item.resourceId)}>Open note without jumping</button>}</div>}
    {page&&<ul className="next-highlight-results" aria-label="Highlight results">{page.items.map(item=><li key={JSON.stringify([item.resourceId,item.highlightId,item.committedRevision,item.occurrenceId,item.nodePath])}>
      <button disabled={opening} onClick={()=>void select(item)}>
        <strong>{item.resourceTitle}</strong><small>{aliases?.[item.color]??item.color}</small>
        <span>{item.excerpt.slice(0,item.excerptHighlight.start)}<mark>{item.excerpt.slice(item.excerptHighlight.start,item.excerptHighlight.end)}</mark>{item.excerpt.slice(item.excerptHighlight.end)}</span>
      </button>
    </li>)}</ul>}
    {page?.next&&<button disabled={opening} onClick={()=>{setCursor(page.next);setPage(undefined);setFailure(undefined);}}>Next results</button>}
    {cursor&&<button disabled={opening} onClick={reset}>First results</button>}
  </AppModal>;
}
