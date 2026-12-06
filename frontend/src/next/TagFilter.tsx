import {useEffect,useState,type KeyboardEvent} from 'react';
import {org} from './client';
import type {Tag} from './Organization';

type TagPage = {items:Tag[];next:string|null};
type Request = {query:string;after:string|null};
type Result = {request:Request;page:TagPage;error?:never}|{request:Request;error:string;page?:never};

function moveOptionFocus(event:KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
  const items=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=option]')];
  const index=items.indexOf(event.target as HTMLButtonElement);
  if (index<0) return;
  event.preventDefault();
  const next=event.key==='Home'?0:event.key==='End'?items.length-1:index+(event.key==='ArrowDown'?1:-1);
  items[Math.max(0,Math.min(items.length-1,next))]?.focus();
}

/** A paged taxonomy query, independent of the currently loaded resource page. */
export default function TagFilter({value,name,selected,choose}:{value?:string|null;name?:string;selected?:string[];choose:(tag?:Tag)=>void}) {
  const [request,setRequest]=useState<Request>({query:'',after:null});
  const [result,setResult]=useState<Result>();
  const current=result?.request===request?result:undefined;
  const page=current?.page;

  useEffect(()=>{
    let stale=false;
    const timer=setTimeout(()=>{
      void org<TagPage>({op:'tags',...request}).then(next=>{
        if(!stale) setResult({request,page:next});
      }).catch(error=>{
        if(!stale) setResult({request,error:String(error)});
      });
    },100);
    return ()=>{stale=true;clearTimeout(timer);};
  },[request]);

  return <div className="next-tag-filter">
    <label>Tag<input type="search" aria-label="Find filter tags" placeholder="Search all tags…" value={request.query}
      onChange={event=>setRequest({query:event.target.value,after:null})}/></label>
    <div role="listbox" aria-label="Filter by tag" aria-multiselectable={!!selected} aria-busy={!current} onKeyDown={moveOptionFocus}>
      <button type="button" role="option" aria-selected={!(selected?.length??value)} onClick={()=>choose()}>All tags</button>
      {value&&!page?.items.some(tag=>tag.id===value)&&
        <button type="button" role="option" aria-selected onClick={()=>choose()}>{name??'Selected tag'} · clear</button>}
      {page?.items.map(tag=><button type="button" role="option" aria-selected={selected?.includes(tag.id)??tag.id===value}
        key={tag.id} onClick={()=>choose(tag)}><i className="tag-color-dot" style={{background:tag.color}}/>{tag.name}<small>{tag.count}</small></button>)}
    </div>
    {!current&&<p role="status">Loading tags…</p>}
    {page&&!page.items.length&&<p role="status">No matching tags.</p>}
    {request.after&&<button type="button" onClick={()=>setRequest({query:request.query,after:null})}>First tags</button>}
    {page?.next&&<button type="button" onClick={()=>setRequest({query:request.query,after:page.next})}>Next tags</button>}
    {current?.error&&<p role="alert">{current.error}</p>}
  </div>;
}
