import {useEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import AppModal from '../components/modals/AppModal';
import {org} from './client';
export type Tag={id:string;name:string;color:string;count:number};
type TagPage={items:Tag[];next:string|null;exact?:boolean;query?:string};
type BrowserScope={query:string;revision:number};
type BrowserRequest={scope:BrowserScope;after:string|null};
type BrowserResult={request:BrowserRequest;page:TagPage;error?:never}|
 {request:BrowserRequest;error:string;page?:never};

export function TagBrowser({choose,changed,revision,queryValue,compact=false,showHeading=true}:{showHeading?:boolean;compact?:boolean;queryValue?:string;choose:(t:Tag)=>void;changed:(tag?:Tag)=>void;revision:number}){
 const [localQuery,setQuery]=useState('');
 const [cursor,setCursor]=useState<BrowserRequest>();
 const [result,setResult]=useState<BrowserResult>();
 const [edit,setEdit]=useState<Tag|null|undefined>();
 const query=(queryValue??localQuery).trim();
 const scope=useMemo<BrowserScope>(()=>({query,revision}),[query,revision]);
 const after=cursor?.scope===scope?cursor.after:null;
 const request=useMemo<BrowserRequest>(()=>({scope,after}),[scope,after]);
 const current=result?.request===request?result:undefined;
 const page=current?.page;

 useEffect(()=>{
  let stale=false;
  const timer=setTimeout(()=>{
   void org<TagPage>({op:'tags',query:request.scope.query,after:request.after})
    .then(page=>{if(!stale)setResult({request,page});})
    .catch(error=>{if(!stale)setResult({request,error:String(error)});});
  },100);
  return()=>{stale=true;clearTimeout(timer);};
 },[request]);

 return <>
  {showHeading&&<div className="next-section"><span>Tags</span><button type="button" onClick={()=>setEdit(null)}>New tag</button></div>}
  {queryValue===undefined&&<input className="next-tag-search" aria-label="Find tags" placeholder="Find tags…" value={localQuery}
   onChange={event=>setQuery(event.target.value)}/>}
  {page?.items.slice(0,compact?6:100).map(t=><div className="next-tag-row navigator-tag-row" data-tag-drop={t.id} key={t.id}
   onContextMenu={event=>{event.preventDefault();setEdit(t);}}
   onKeyDown={event=>{if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10')){event.preventDefault();setEdit(t);}}}>
   <button type="button" className="navigator-tag-name" data-browser-row aria-label={`Show resources tagged ${t.name}`}
    title={`${t.count} active resources`} onClick={()=>choose(t)}>
    <i className="tag-color-dot" style={{background:t.color}}/>{t.name}
   </button>
   <span className="navigator-tag-count" aria-label={`${t.count} resources`}>{t.count}</span>
   <button type="button" className="browse-icon-button" aria-label={`Manage tag ${t.name}`} onClick={()=>setEdit(t)}>…</button>
  </div>)}
  {!current&&<p className="next-linked-hint" role="status">Loading tags…</p>}
  {page&&!page.items.length&&<p className="next-linked-hint" role="status">No matching tags. Create one to organize resources.</p>}
  <div className="next-tag-pages">
   {after&&<button type="button" onClick={()=>setCursor(undefined)}>First</button>}
   {!compact&&page?.next&&<button type="button" onClick={()=>setCursor({scope,after:page.next})}>Next tags</button>}
  </div>
  {current?.error&&<p role="alert">{current.error}</p>}
  {edit!==undefined&&<TagForm tag={edit} close={()=>setEdit(undefined)} changed={changed}/>}
 </>;
}
function Modal({title,children,close}:{title:string;children:React.ReactNode;close:()=>void}){return createPortal(<AppModal open title={title} onClose={close}>{children}</AppModal>,document.body);}
export function TagForm({tag,close,changed}:{tag:Tag|null;close:()=>void;changed:(tag?:Tag)=>void}){const [name,setName]=useState(tag?.name??''),[color,setColor]=useState(tag?.color??'#5887ee'),[error,setError]=useState(''),[busy,setBusy]=useState(false),[deleting,setDeleting]=useState(false);const submit=async(remove=false)=>{if(busy)return;setBusy(true);try{const result=await org<{id:string}|null>(remove?{op:'deleteTag',id:tag!.id}:{op:'tag',id:tag?.id??null,name,color});changed({id:result?.id??tag!.id,name:remove?'':name.trim(),color,count:tag?.count??0});close();}catch(e){setError(String(e));}finally{setBusy(false);}};return <Modal title={tag?'Manage tag':'Create tag'} close={()=>{if(!busy)close();}}><form className="next-org-form" onSubmit={e=>{e.preventDefault();void submit(deleting);}}><label>Name<input autoFocus aria-label="Tag name" value={name} maxLength={240} readOnly={busy} onChange={e=>setName(e.target.value)}/></label><label>Color<input aria-label="Tag color" type="color" value={color} disabled={busy} onChange={e=>setColor(e.target.value)}/></label>{tag&&<label><input type="checkbox" checked={deleting} onChange={e=>setDeleting(e.target.checked)}/>Delete this tag and its assignments; keep resources</label>}{error&&<p role="alert">{error}</p>}<div className="next-recovery-actions"><button type="button" disabled={busy} onClick={close}>Cancel</button><button disabled={busy||!name.trim()}>{deleting?'Delete tag':'Save tag'}</button></div></form></Modal>;}
type TagAssignments={id:string;tags:string[]}[];
type PickerScope={search:string;after:string|null;idsKey:string};
type PickerResult={scope:PickerScope;revision:number;page:TagPage;assigned:TagAssignments;error?:never}|
 {scope:PickerScope;revision:number;error:string;page?:never;assigned?:never};

export function TagPicker({ids,close,changed}:{ids:string[];close:()=>void;changed:()=>void}){
 const [query,setQuery]=useState(''),[after,setAfter]=useState<string|null>(null);
 const [result,setResult]=useState<PickerResult>(),[revision,setRevision]=useState(0);
 const [busy,setBusy]=useState(false),[actionError,setActionError]=useState('');
 const inFlight=useRef(false);
 const search=query.trim();
 const idsKey=JSON.stringify(ids);
 const scope=useMemo<PickerScope>(()=>({search,after,idsKey}),[search,after,idsKey]);
 const current=result?.scope===scope?result:undefined;
 const ready=current?.revision===revision&&!!current.page;
 const pending=!current||current.revision!==revision;
 const page=current?.page;
 const assigned=current?.assigned??[];

 useEffect(()=>{
  let stale=false;
  const timer=setTimeout(()=>{
   void Promise.all([org<TagPage>({op:'tags',query:scope.search,after:scope.after}),org<TagAssignments>({op:'assigned',ids:JSON.parse(scope.idsKey)})])
    .then(([p,a])=>{if(!stale)setResult({scope,revision,page:p,assigned:a});})
    .catch(error=>{if(!stale)setResult({scope,revision,error:String(error)});});
  },100);
  return()=>{stale=true;clearTimeout(timer);};
 },[scope,revision]);

 const write=async(action:()=>Promise<void>)=>{
  if(inFlight.current||!ready)return;
  inFlight.current=true;
  setBusy(true);setActionError('');
  try{
   await action();
   setRevision(value=>value+1);
   changed();
  }catch(error){setActionError(String(error));}
  finally{inFlight.current=false;setBusy(false);}
 };
 const create=()=>write(async()=>{
  const created=await org<{id:string}>({op:'tag',id:null,name:search,color:'#5887ee'});
  await org({op:'tagging',ids,tag:created.id,add:true});
 });

 return <Modal title={`Tags · ${ids.length} resources`} close={()=>{if(!inFlight.current)close();}}>
  <div className="next-tag-picker" aria-busy={busy||pending} data-query={page?search:undefined}>
   <input autoFocus type="search" aria-label="Search existing tags" placeholder="Search existing tags…" value={query}
    onChange={event=>{setQuery(event.target.value);setAfter(null);setActionError('');}}
    onKeyDown={event=>{
     if(event.key!=='ArrowDown')return;
     const first=event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('[data-tag-option]');
     if(first){event.preventDefault();first.focus();}
    }}/>
   <div className="next-tag-options" onKeyDown={event=>{
    if(!['ArrowUp','ArrowDown'].includes(event.key))return;
    const options=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-tag-option]')];
    const index=options.indexOf(document.activeElement as HTMLButtonElement);
    if(index<0)return;
    event.preventDefault();
    options[(index+(event.key==='ArrowDown'?1:-1)+options.length)%options.length]?.focus();
   }}>
    {page?.items.map(t=>{
     const count=assigned.filter(a=>a.tags.includes(t.id)).length;
     const allAssigned=count===ids.length;
     return <button type="button" data-tag-option key={t.id} aria-disabled={busy||!ready} aria-pressed={allAssigned}
      onClick={()=>void write(async()=>{await org({op:'tagging',ids,tag:t.id,add:!allAssigned});})}>
      <span className="next-tag-chip"><i style={{background:t.color}}/>{t.name}</span>
      <small>{allAssigned?'Assigned':count?`${count}/${ids.length} · add to all`:'Add'}</small>
     </button>;
    })}
   </div>
   {pending&&<p role="status">Loading tags…</p>}
   {ready&&!page?.items.length&&<p role="status">No matching existing tags.</p>}
   {after&&<button type="button" disabled={busy} onClick={()=>setAfter(null)}>First tags</button>}
   {page?.next&&<button type="button" disabled={busy||!ready} onClick={()=>setAfter(page.next)}>Next tags</button>}
   {ready&&page?.exact===false&&search&&<button type="button" disabled={busy} onClick={()=>void create()}>Create “{search}” and assign</button>}
   {(actionError||current?.error)&&<p role="alert">{actionError||current?.error}</p>}
   <div className="next-recovery-actions"><button type="button" disabled={busy} onClick={close}>Done</button></div>
  </div>
 </Modal>;
}
export function LifecycleReview({title,description,close,apply}:{title:string;description:string;close:()=>void;apply:()=>Promise<void>}){const [busy,setBusy]=useState(false),[error,setError]=useState('');return <Modal title={title} close={()=>{if(!busy)close();}}><p>{description}</p>{error&&<p role="alert">{error}</p>}<div className="next-recovery-actions"><button disabled={busy} onClick={close}>Cancel</button><button disabled={busy} onClick={()=>{setBusy(true);void apply().then(close).catch(e=>setError(String(e))).finally(()=>setBusy(false));}}>{busy?'Working…':'Confirm'}</button></div></Modal>;}
