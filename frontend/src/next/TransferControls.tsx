import {createPortal} from 'react-dom';
import {useEffect,useRef,useState} from 'react';
import {open,save} from '@tauri-apps/plugin-dialog';
import {ChevronDown,Download,MoreHorizontal} from 'lucide-react';
import LibraryPopover from '../components/LibraryPopover';
import AppModal from '../components/modals/AppModal';
import {transfer,showTransfer,type TransferAction,formatBytes,useTasks} from './transfers';
import type {Collection} from './client';
import {collectionPaths} from './collections';
import WorkspaceZipRequests from './WorkspaceZipRequests';
type Preview={token:string;files:number;directories:number;bytes:number;duplicates:number;issues:string[];items:{index:number;name:string;bytes:number;duplicate:boolean;canConvert:boolean}[]};
type Archive={manifestHash:string;resources:number;collections:number;files:number;bytes:number;partial:boolean;legacyVersion?:number;linkedDescriptors:number;reviews?:number};
type Review={action:TransferAction;destinationName?:string;preview?:Preview;archive?:Archive;source?:string};
export default function TransferControls({collection,collections,barrier,switchWorkspace,committed}:{collection:string|null;collections:Collection[];barrier:(action:()=>Promise<void>,onFailure?:(error:unknown)=>void)=>Promise<void>;switchWorkspace:(path:string,create?:boolean)=>Promise<void>;committed:()=>void}){
 const reviewActive=useRef(false);
 const [dropNeedsRetry,setDropNeedsRetry]=useState(false);
 const editorImports=useRef(new Map<string,NonNullable<TransferAction['editorImport']>>());
 const [decisions,setDecisions]=useState<Record<number,string>>({});
 const [review,setReview]=useState<Review>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[separate,setSeparate]=useState(false),[format,setFormat]=useState('markdown'),[name,setName]=useState('Vaultor export');const tasks=useTasks(),previous=useRef<Map<string,string>|null>(null);const callbacks=useRef({barrier,switchWorkspace,committed,collection,collections});useEffect(()=>{callbacks.current={barrier,switchWorkspace,committed,collection,collections};});
 useEffect(()=>{if(previous.current&&tasks.some(t=>['file-import','resource-purge','workspace-merge','resource-duplicate'].includes(t.kind)&&t.finished&&!previous.current?.get(t.id)?.match(/completed|failed|cancelled|interrupted/)))callbacks.current.committed();previous.current=new Map(tasks.map(t=>[t.id,t.state]));},[tasks]);
 useEffect(()=>{
  for(const [id,complete] of editorImports.current){
   const task=tasks.find(item=>item.id===id);
   if(!task||!['completed','failed','cancelled','interrupted'].includes(task.state))continue;
   editorImports.current.delete(id);
   const resourceId=task.state==='completed'?task.result?.resourceId:undefined;
   complete(typeof resourceId==='string'?resourceId:undefined,typeof resourceId==='string'?undefined:task.error??'No new file was imported. Existing copies can be linked from the picker.');
  }
 });
 useEffect(()=>{
  const listener=async(event:Event)=>{
   const action=(event as CustomEvent<TransferAction>).detail;
   if(reviewActive.current){
    if(action.paths?.length)setDropNeedsRetry(true);
    action.editorImport?.(undefined,'Finish or cancel the current transfer review before importing another file.');
    return;
   }
   reviewActive.current=true;
   setDropNeedsRetry(false);
   const {barrier,collection,collections}=callbacks.current;
   const importing=action.op==='files'||action.op==='folder';
   const destinationName=importing?(collection?collectionPaths(collections).get(collection)??'the selected collection':'Library'):undefined;
   let openedReview=false;
   try{
    await barrier(async()=>{
     openedReview=true;
     setError('');setSeparate(false);setDecisions({});setFormat(action.format??'markdown');setBusy(true);
     setReview({action,destinationName});
     try{
      if(action.op==='open'){
       await callbacks.current.switchWorkspace(action.path!);
       setReview(undefined);reviewActive.current=false;
      }else if(importing){
       const paths=action.paths??await open({multiple:!action.editorImport,directory:action.op==='folder',title:action.op==='folder'?'Import a managed folder copy':'Import managed file copies'});
       if(!paths){action.editorImport?.();setReview(undefined);reviewActive.current=false;return;}
       const preview=await transfer<Preview>({op:'preview',paths:Array.isArray(paths)?paths:[paths],folder:action.op==='folder',collection});
       setReview({action,preview,destinationName});
      }else if(action.op==='restore'||action.op==='merge'){
       const source=await open({multiple:false,filters:[{name:'Vaultor workspace archive',extensions:['vaultor','zip']}],title:action.op==='merge'?'Choose archive to merge':'Restore workspace as new'});
       if(!source||Array.isArray(source)){setReview(undefined);reviewActive.current=false;return;}
       const archive=await transfer<Archive>({op:'inspectArchive',source});
       setName('Restored workspace');setReview({action,archive,source});
      }else setName(action.op==='new'?'New workspace':'Vaultor export');
     }catch(e){setError(String(e));}finally{setBusy(false);}
    });
   }finally{
    if(!openedReview){reviewActive.current=false;action.editorImport?.();}
   }
  };
  window.addEventListener('vaultor-next-transfer',listener);
  return()=>window.removeEventListener('vaultor-next-transfer',listener);
 },[]);
 const execute=()=>{
  if(!review)return;
  const {action}=review;
  setBusy(true);setError('');
  if(action.op==='open'){
   void callbacks.current.barrier(async()=>{
    await callbacks.current.switchWorkspace(action.path!);
    setReview(undefined);reviewActive.current=false;
   },failure=>setError(String(failure))).finally(()=>setBusy(false));
   return;
  }
  void(async()=>{try{if(action.op==='files'||action.op==='folder'){const task=await transfer<{id:string}>({op:Object.keys(decisions).length?'importReviewed':'import',token:review.preview!.token,separate,...(Object.keys(decisions).length?{decisions}:{})});if(action.editorImport)editorImports.current.set(task.id,action.editorImport);}else if(action.op==='merge'){await transfer({op:'merge',source:review.source,manifestHash:review.archive!.manifestHash});}else if(action.op==='archive'||action.op==='archiveSelection'){const destination=await save({title:'Export committed workspace',defaultPath:'Workspace.vaultor',filters:[{name:'Vaultor Next workspace',extensions:['vaultor']}]});if(!destination)return;await transfer(action.op==='archive'?{op:'archive',destination}:{op:'archiveSelection',destination,ids:action.ids??[],collection:action.collection??null});}else{if(!name.trim()||/[<>:"/\\|?*]/.test(name)||name==='.'||name==='..')throw Error('Choose a simple folder name.');const parent=await open({directory:true,multiple:false,title:'Choose parent folder; output uses a new folder'});if(!parent||Array.isArray(parent))return;const destination=`${parent.replace(/[\\/]$/,'')}\\${name.trim()}`;if(action.op==='new'){
   await callbacks.current.barrier(async()=>{
    await callbacks.current.switchWorkspace(destination,true);
    setReview(undefined);reviewActive.current=false;
   },error=>setError(String(error)));
   return;
  }else if(action.op==='restore'){await transfer({op:'restore',source:review.source,destination,manifestHash:review.archive!.manifestHash});}else await transfer({op:'export',ids:action.ids,destination,format});}setReview(undefined);reviewActive.current=false;}catch(e){setError(String(e));}finally{setBusy(false);}})();};
 const close=()=>{review?.action.editorImport?.();if(review?.preview)void transfer({op:'dismissPreview',token:review.preview.token});setReview(undefined);reviewActive.current=false;};
 const action=review?.action.op;
 const linkedOriginal=review?.action.format==='original'&&review.action.ids?.every(id=>id.startsWith('linked:'));
 return <><LibraryPopover label="Import and transfers" align="start" trigger={<><Download size={16}/><span>Import</span><ChevronDown size={13} aria-hidden="true"/></>} menu>{close=><>{([['files','Import files…'],['folder','Import folder…'],['archive','Export workspace…'],['restore','Restore archive as new…'],['merge','Merge archive into current workspace…'],['new','Create local workspace…']]as const).map(([op,label])=><button key={op} onClick={()=>{close();showTransfer({op});}}>{label}</button>)}</>}</LibraryPopover>{review&&createPortal(<AppModal open title={action==='files'||action==='folder'?'Review managed import':action==='archive'?'Export workspace':action==='archiveSelection'?'Export selected archive':action==='merge'?'Merge archive into current workspace':action==='restore'?'Restore as new workspace':action==='new'?'Create local workspace':action==='open'?'Open restored workspace':linkedOriginal?'Export linked Markdown':'Export resources'} description={action==='open'?'Open the restored workspace from Activity.':action==='files'||action==='folder'?`Managed copies into ${review.destinationName}. Source files stay untouched. Each successful file commits separately.`:action==='archive'||action==='archiveSelection'?'Include committed managed data and inactive linked reference details. Resolve affected protected drafts first.':linkedOriginal?'Copy the current external Markdown bytes. Protected editor drafts remain available from Recovery.':action==='merge'?'Add archive resources and collections with new identities. Destination contents and protected drafts stay in place.':'Outputs publish to a new path and never replace existing files or workspaces.'} onClose={()=>{if(!busy)close();}} footer={<div className="next-recovery-actions"><button disabled={busy} onClick={close}>Cancel</button><button disabled={busy||((action==='files'||action==='folder')&&!review.preview)||((action==='restore'||action==='merge')&&!review.archive)} onClick={execute}>{busy?'Preparing…':action==='new'?'Create workspace':action==='open'?'Retry open':'Continue'}</button></div>}>
 {busy&&<p role="status">Preparing review…</p>}{dropNeedsRetry&&<p role="status">Finish or cancel this review, then drop the new files or folders again.</p>}{review.preview&&<><p>{review.preview.files} files · {review.preview.directories} folders · {formatBytes(review.preview.bytes)}</p><label><input type="checkbox" checked={separate} onChange={e=>setSeparate(e.target.checked)}/> Create separate copies ({review.preview.duplicates} unchanged sources already imported)</label><p>Markdown and text up to 256 KiB can become editable notes. Review can also keep original files or skip entries.</p><div className="next-import-review">{review.preview.items.map(item=><div key={item.index}><span className="next-import-file"><span>{item.name}</span><small>{item.duplicate?'Existing copy · ':''}{formatBytes(item.bytes)}</small></span><span className="next-import-choice"><select aria-label={'Import choice for '+item.name} value={decisions[item.index]??''} onChange={event=>{const value=event.target.value;setDecisions(previous=>{const next={...previous};if(value)next[item.index]=value;else delete next[item.index];return next;});}}><option value="">{item.canConvert?'Convert to note (default)':'Keep original (default)'}</option>{item.canConvert&&<option value="original">Keep original</option>}<option value="skip">Skip file</option></select><ChevronDown size={14} aria-hidden/></span></div>)}{review.preview.files>100&&<p>First 100 entries are shown. Remaining entries use the default choice.</p>}</div>{review.preview.issues.length>0&&<details open><summary>{review.preview.issues.length} discovery issues (first100)</summary>{review.preview.issues.map((issue,i)=><p key={i}>{issue}</p>)}</details>}</>}
 {review.archive&&<p>{review.archive.legacyVersion ? `Electron ZIP v${review.archive.legacyVersion} · ` : null}{review.archive.resources} resources · {review.archive.collections} collections · {review.archive.files} original files · {formatBytes(review.archive.bytes)}. {review.archive.partial?'Selected archive.':'Whole workspace archive.'} Integrity verified. {review.archive.linkedDescriptors??0} inactive linked references · {review.archive.reviews??0} Reviews.</p>}{(action==='restore'||action==='export'||action==='new')&&<label>New folder name<input aria-label="New output folder name" className="organization-input" value={name} onChange={e=>setName(e.target.value)}/></label>}{action==='export'&&!review.action.format&&<label>Format<select aria-label="Resource export format" value={format} onChange={e=>setFormat(e.target.value)}><option value="markdown">Markdown (supported structures)</option><option value="text">Plain text</option><option value="pdf">PDF (text layout)</option><option value="docx">Word (.docx)</option><option value="markdownZip">Markdown with assets (.zip)</option><option value="graph">Relationship data (.json)</option><option value="original">Imported original bytes</option></select><p>Relationship data includes edges from the selected resources. Markdown with assets copies referenced managed files and reports missing targets in Activity.</p></label>}{error&&<p role="alert" className="next-error">{error}</p>}
 </AppModal>,document.body)}</>;
}

export function WorkspaceActions({onArchived}:{onArchived?:()=>void}){
 const [incoming,setIncoming]=useState(false);
 return <><LibraryPopover label="Workspace transfers" trigger={<MoreHorizontal size={16}/>} menu>{close=><>{([['new','Create local workspace…'],['archive','Export current workspace…'],['restore','Restore archive as new…'],['merge','Merge archive into current workspace…']]as const).map(([op,label])=><button key={op} onClick={()=>{close();showTransfer({op});}}>{label}</button>)}<button onClick={()=>{close();setIncoming(true);}}>Incoming workspace backups…</button>{onArchived&&<button onClick={()=>{close();onArchived();}}>Locate archived linked references…</button>}</>}</LibraryPopover>{incoming&&createPortal(<WorkspaceZipRequests close={()=>setIncoming(false)}/>,document.body)}</>;
}
