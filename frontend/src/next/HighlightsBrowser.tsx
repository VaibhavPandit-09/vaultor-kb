import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {Node as ProseMirrorNode} from '@tiptap/pm/model';
import {colorValue} from './editorColors';
import {ESCAPE_PRIORITIES,useEscapeLayer} from '../lib/escape/escape';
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
  const excerpt=row.excerpt.slice(row.excerptHighlight.start,row.excerptHighlight.end);
  return Boolean(excerpt&&target.matchedText?.startsWith(excerpt)) && !row.isLegacy && Number.isSafeInteger(row.occurrenceIdx) && row.occurrenceIdx>=0 &&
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
  let previousMarked=false;
  for(let index=0,offset=0,utf16=0;index<block.childCount;index++){
    const node=block.child(index);
    const mark=node.isText&&node.marks.find(mark=>mark.type.name==='highlight'&&
      (mark.attrs.id??mark.attrs.highlightId)===target.highlightId);
    if(range&&(!mark||range.to!==position+offset))break;
    if(mark&&(range||target.nodePath===path+'/'+index)){
      const from=position+offset;
      if(!range){if(previousMarked)return null;start=utf16;range={from,to:from+node.nodeSize};}
      else range.to+=node.nodeSize;
      text+=node.text??'';
    }
    previousMarked=Boolean(mark);
    utf16+=node.isText?(node.text?.length??0):node.type.name==='hardBreak'?1:0;
    offset+=node.nodeSize;
  }
  return range&&text===target.matchedText&&start===target.utf16Span.start&&start+text.length===target.utf16Span.end?range:null;
}

export type HighlightJumpResult={message:string;canOpen?:boolean};
const rowKey=(item:HighlightRow)=>JSON.stringify([item.resourceId,item.highlightId,item.committedRevision,item.occurrenceId,item.nodePath]);

export default function HighlightsBrowser({collections,aliases,resourceId,active=true,revision=0,close,jump,openNote,canOpenBeside=false}:{
  collections:Collection[];aliases?:Record<string,string>;resourceId?:string;active?:boolean;revision?:number;
  close?:()=>void;jump:(item:HighlightRow,beside:boolean,isCurrent:()=>boolean)=>Promise<HighlightJumpResult|void>;
  openNote:(id:string)=>void;canOpenBeside?:boolean;
}){
  const [query,setQuery]=useState('');
  const [collection,setCollection]=useState('');
  const [color,setColor]=useState('');
  const [order,setOrder]=useState<'noteTitle'|'newest'>('noteTitle');
  const [trail,setTrail]=useState<(Cursor|null)[]>([null]);
  const [page,setPage]=useState<HighlightPage>();
  const [colors,setColors]=useState<string[]>([]);
  const [error,setError]=useState('');
  const [failure,setFailure]=useState<{item:HighlightRow;result:HighlightJumpResult}>();
  const [opening,setOpening]=useState(false);
  const [retry,setRetry]=useState(0);
  const [selected,setSelected]=useState<string>();
  const root=useRef<HTMLElement>(null);
  const search=useRef<HTMLInputElement>(null);
  const scroll=useRef(0);
  const wasActive=useRef(false);
  const [ownsFocus,setOwnsFocus]=useState(false);
  const cursor=trail.at(-1);
  const requestScope=useRef({resourceId,active});
  useLayoutEffect(()=>{
    requestScope.current={resourceId,active};
    return()=>{requestScope.current={resourceId,active:false};};
  },[resourceId,active]);

  useEscapeLayer({active:active&&ownsFocus&&Boolean(close)&&!opening,priority:ESCAPE_PRIORITIES.editorFocus,close:()=>close?.(),restoreFocusOnEscape:false});
  useLayoutEffect(()=>{
    if(active&&!wasActive.current&&!resourceId){
      const surface=root.current;
      const row=[...(surface?.querySelectorAll<HTMLButtonElement>('[data-highlight-row]')??[])]
        .find(item=>item.dataset.highlightRow===selected);
      (row??search.current)?.focus({preventScroll:true});
      if(surface)surface.scrollTop=scroll.current;
    }
    wasActive.current=active;
  },[active,resourceId,selected]);

  useEffect(()=>{
    if(!active)return;
    let current=true;
    void command<{colors:{color:string}[]}>({kind:'highlights',request:{op:'facets',collection:collection||null,resource_id:resourceId??null}})
      .then(result=>{if(current)setColors(result.colors.map(item=>item.color));}).catch(()=>{if(current)setColors([]);});
    return()=>{current=false;};
  },[active,collection,resourceId,retry,revision]);
  useEffect(()=>{
    if(!active)return;
    let current=true;
    const timer=setTimeout(()=>{
      void command<HighlightPage>({kind:'highlights',request:{op:'list',query:query.trim(),collection:collection||null,resource_id:resourceId??null,
        colors:color?[color]:[],order:resourceId?'documentOrder':order,cursor:cursor??null,limit:50}})
        .then(result=>{if(current){setPage(result);setError('');}})
        .catch(reason=>{if(current)setError(String(reason));});
    },query?180:0);
    return()=>{current=false;clearTimeout(timer);};
  },[active,collection,color,cursor,order,query,resourceId,retry,revision]);

  const reset=(next:(Cursor|null)[]=[null])=>{
    setTrail(next);setPage(undefined);setError('');setFailure(undefined);setSelected(undefined);
    scroll.current=0;if(root.current)root.current.scrollTop=0;
  };
  const refresh=()=>{reset();setRetry(value=>value+1);search.current?.focus();};
  const select=async(item:HighlightRow,beside=false)=>{
    if(opening)return;
    const scope=requestScope.current;
    setSelected(rowKey(item));setOpening(true);setFailure(undefined);
    try{
      const result=await jump(item,beside,()=>requestScope.current===scope&&scope.active);
      if(result&&requestScope.current===scope)setFailure({item,result});
    }catch(reason){if(requestScope.current===scope)setFailure({item,result:{message:String(reason)}});}
    finally{setOpening(false);}
  };
  const groups=new Map<string,{title?:string;items:HighlightRow[]}>();
  for(const item of page?.items??[]){
    const grouped=!resourceId&&order==='noteTitle';
    const key=grouped?item.resourceId:'';
    if(!groups.has(key))groups.set(key,{title:grouped?item.resourceTitle:undefined,items:[]});
    groups.get(key)!.items.push(item);
  }
  const colorStyle=(value:string)=>colorValue(value,'highlight')??undefined;

  return <section ref={root} id={resourceId?undefined:'next-workspace-highlights'}
    className={resourceId?'next-highlights-note':'next-highlights-workspace'}
    aria-label={resourceId?'Saved highlights in this note':'Workspace Highlights'} hidden={!active}
    onScroll={event=>{if(active)scroll.current=event.currentTarget.scrollTop;}}
    onFocusCapture={()=>setOwnsFocus(true)}
    onBlurCapture={event=>{if(!event.currentTarget.contains(event.relatedTarget))setOwnsFocus(false);}}>
    {!resourceId&&<header className="next-highlights-header"><h2>Highlights</h2><button onClick={close} disabled={opening}>Back to workspace</button></header>}
    <div className="next-highlight-filters">
      <input ref={search} type="search" aria-label="Search highlights" placeholder="Search highlighted text" maxLength={256}
        value={query} disabled={opening} onChange={event=>{reset();setQuery(event.target.value);}}/>
      {!resourceId&&<>
        <select aria-label="Filter highlights by collection" value={collection} disabled={opening}
          onChange={event=>{reset();setCollection(event.target.value);setColor('');setColors([]);}}>
          <option value="">All collections</option>
          {collections.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <select aria-label="Sort highlights" value={order} disabled={opening}
          onChange={event=>{reset();setOrder(event.target.value==='newest'?'newest':'noteTitle');}}>
          <option value="noteTitle">Group by note on this page</option>
          <option value="newest">Newest first</option>
        </select>
      </>}
    </div>
    <div className="next-highlight-colors" role="group" aria-label="Filter highlights by color">
      <button aria-pressed={!color} disabled={opening} onClick={()=>{if(color){reset();setColor('');}}}>All colors</button>
      {[...new Set([...colors,...(color?[color]:[])])].map(value=><button type="button" key={value} disabled={opening}
        aria-pressed={color===value} onClick={()=>{if(color!==value){reset();setColor(value);}}}>
        <i aria-hidden style={{backgroundColor:colorStyle(value)}}/>{aliases?.[value]??value}
      </button>)}
    </div>
    <div className="next-highlight-status">
      {error?<p role="alert">{error}</p>:<p role="status">{opening?'Resolving highlight…':page?
        (`${page.total} saved ${page.total===1?'highlight':'highlights'}${page.indexComplete?'':' · index incomplete'}`):'Loading saved highlights…'}</p>}
      <button disabled={opening} onClick={refresh}>Refresh highlights</button>
    </div>
    {failure&&<div role="status">{failure.result.message} {failure.result.canOpen&&<button onClick={()=>openNote(failure.item.resourceId)}>Open note without jumping</button>}</div>}
    {page&&!page.items.length&&<p>No saved highlights on this page.</p>}
    {page&&<div onKeyDown={event=>{
      if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key)||!(event.target instanceof HTMLElement)||!event.target.closest('[data-highlight-row]'))return;
      const rows=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-highlight-row]:not(:disabled)')];
      const index=rows.indexOf(document.activeElement as HTMLButtonElement);
      const next=event.key==='Home'?0:event.key==='End'?rows.length-1:
        Math.max(0,Math.min(rows.length-1,index+(event.key==='ArrowDown'?1:-1)));
      if(rows[next]){event.preventDefault();rows[next].focus();}
    }}>
      {[...groups].map(([id,group])=><div key={id} className="next-highlight-group">
        {group.title&&<h3>{group.title}</h3>}
        <ul className="next-highlight-results" aria-label={group.title?'Highlight results in '+group.title:'Highlight results'}>
          {group.items.map(item=>{
            const key=rowKey(item);
            return <li key={key}>
              <button type="button" className="next-highlight-result" data-highlight-row={key}
                aria-current={selected===key?'true':undefined} disabled={opening} onClick={()=>void select(item)}>
                {!group.title&&!resourceId&&<strong>{item.resourceTitle}</strong>}
                {!resourceId&&group.title&&<strong className="sr-only">{item.resourceTitle}</strong>}
                <small>{aliases?.[item.color]??item.color}</small>
                <span>{item.excerpt.slice(0,item.excerptHighlight.start)}<mark style={{backgroundColor:colorStyle(item.color)}}>
                  {item.excerpt.slice(item.excerptHighlight.start,item.excerptHighlight.end)}</mark>{item.excerpt.slice(item.excerptHighlight.end)}</span>
              </button>
              {canOpenBeside&&<button className="next-highlight-beside" type="button" disabled={opening} title="Open highlight beside"
                aria-label={'Open beside in '+item.resourceTitle+': '+item.excerpt} onClick={()=>void select(item,true)}>Open beside</button>}
            </li>;
          })}
        </ul>
      </div>)}
    </div>}
    {(cursor||page?.next)&&<div className="next-highlight-pagination" aria-label="Highlight pages">
      {cursor&&<><button disabled={opening} onClick={()=>{reset();search.current?.focus();}}>First results</button>
        <button disabled={opening} onClick={()=>{reset(trail.length>1?trail.slice(0,-1):[null]);search.current?.focus();}}>Previous results</button></>}
      {page?.next&&<button disabled={opening} onClick={()=>{reset([...trail.slice(-19),page.next]);search.current?.focus();}}>Next results</button>}
    </div>}
  </section>;
}
