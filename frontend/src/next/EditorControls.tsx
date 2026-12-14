import {MenuAction} from '../components/MenuAction';
import {useCallback,useContext,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal,flushSync} from 'react-dom';
import type {Editor} from '@tiptap/core';
import {TextSelection,type EditorState,type Transaction} from '@tiptap/pm/state';
import EditorImagePicker,{type ImagePickerRequest} from './EditorImagePicker';
import {Bold,Italic,Underline,Strikethrough,Link,Undo,Redo,MoreHorizontal,ChevronDown} from 'lucide-react';
import {EditorColors,beginManagedHighlight,canColorSelection,type ColorKind,type ColorPreferences} from './editorColors';
import LibraryPopover from '../components/LibraryPopover';
import type {TableOutput} from '../components/editor/TableDataPanel';
import {prepareEditorFile,prepareMarkdownPaste,insertEditorReview,type EditorFileReview} from './editorImport';
import TableControls from '../components/editor/TableControls';
import SlashMenu,{getFilteredSlashItems} from '../components/editor/SlashMenu';
import {slashCommandPluginKey,type SlashCommandState} from '../components/editor/SlashCommandExtension';
import {resourceLinkPluginKey,type ResourceLinkState,activateResourceLinkSuggestion} from '../components/editor/ResourceLinkDefinition';
import ResourceLinkMenu from '../components/editor/ResourceLinkMenu';
import {registerResourceLinkNavigator} from '../lib/resourceLinkNavigation';
import {useEscapeLayer,ESCAPE_PRIORITIES,PopoverPriorityContext} from '../lib/escape/escape';
import {command,type Note} from './client';
import {findResources,media,native} from './media';
import {captureImportTarget} from '../lib/importTarget';
import {invoke} from '@tauri-apps/api/core';
import {showTransfer} from './transfers';
import AppModal from '../components/modals/AppModal';
import type {RefObject} from 'react';
import ContextMenu,{type ContextAction,type ContextRequest} from './ContextMenu';
import {applyConversion,conversionActions,planConversion,selectedTableText,planTableConversion,
  planTextTransform,textTransforms,type Conversion,type ConversionPlan,type TextTransform} from './editorConversion';
import TableConversionPreview from './TableConversionPreview';
import type {parseTableText} from './editorFileContent';

type EditorAction=Conversion|TextTransform|'textToTable';
const conversions=[...conversionActions,{kind:'textToTable',label:'Text to table…'} as const];
const isTextTransform=(kind:EditorAction):kind is TextTransform=>textTransforms.some(action=>action.kind===kind);
const actionPlan=(state:EditorState,kind:EditorAction)=>kind==='textToTable'?null:
 isTextTransform(kind)?planTextTransform(state,kind):planConversion(state,kind);
const canApply=(state:EditorState,kind:EditorAction)=>kind==='textToTable'?Boolean(selectedTableText(state)):Boolean(actionPlan(state,kind));
function ConversionItems({editor,choose,actions}:{editor:Editor;choose:(kind:EditorAction)=>void;actions:readonly {kind:EditorAction;label:string}[]}){
 return actions.map(({kind,label})=><MenuAction key={kind} disabled={!canApply(editor.state,kind)}
   onClick={()=>choose(kind)}>{label}</MenuAction>);
}
const noop=()=>{};
const tableOutput:TableOutput={copy:text=>native('clipboardWrite',null,text),saveCsv:async(text,scope)=>await invoke<boolean>('save_table_csv',{text,visible:scope==='visible'})?'saved':'cancelled'};
const service={upload:true,search:findResources,create:async(title:string)=>{const note=await command<Note>({kind:'createNote',title,collection:null});return {id:note.id,title:note.title,type:'note' as const,virtual:false};}};
export default function EditorControls({active,editor,container,noteId,openResource,saveStatus,retrySave,managed=true,docked=false,disabled=false,colorPreferences,rememberColor,highlightAliases,reviewWriting}:{active:boolean;reviewWriting?:()=>void;colorPreferences?:ColorPreferences;rememberColor?:(kind:ColorKind,color:string)=>void;highlightAliases?:Record<string,string>;managed?:boolean;docked?:boolean;disabled?:boolean;retrySave?:()=>void;saveStatus:'saved'|'saving'|'failed';editor:Editor;container:RefObject<HTMLDivElement|null>;noteId:string;openResource?:(id:string,beside?:boolean)=>void}){
 const [slash,setSlash]=useState<SlashCommandState|null>(null),[resource,setResource]=useState<ResourceLinkState|null>(null),[selected,setSelected]=useState(0),[position,setPosition]=useState({left:0,top:0}),[selectionToolbar,setFormat]=useState(false),[error,setError]=useState(''),[backlinks,setBacklinks]=useState<{id:string;title:string}[]>([]);const selectedRef=useRef(0),count=useRef(0);
 const [fileReview,setFileReview]=useState<EditorFileReview>(),[readingFile,setReadingFile]=useState(false),[inserting,setInserting]=useState(false);
 useEffect(()=>()=>{fileReview?.target.dispose();},[fileReview]);
 const importFile=(format:'table'|'markdown')=>(editor:Editor,range:{from:number;to:number})=>{
   if(readingFile||fileReview)return;
   setError('');setReadingFile(true);
   void prepareEditorFile(editor,range,format).then(review=>{
     if(review&&editor.isDestroyed)review.target.dispose();
     else if(review)setFileReview(review);
   }).catch(error=>{if(!editor.isDestroyed)setError(String(error));}).finally(()=>setReadingFile(false));
 };
 useEffect(()=>{
   if(!managed)return;
   const pasted=(event:Event)=>{
     if(fileReview||readingFile||!editor.isEditable)return;
     const anchor=captureImportTarget(editor,editor.state.selection);
     setReadingFile(true);setError('');
     void prepareMarkdownPaste(anchor,(event as CustomEvent<string>).detail).then(review=>{
       if(editor.isDestroyed)review.target.dispose();else setFileReview(review);
     }).catch(error=>{if(!editor.isDestroyed)setError(String(error));}).finally(()=>setReadingFile(false));
   };
   editor.view.dom.addEventListener('vaultor:markdown-paste',pasted);
   return()=>editor.view.dom.removeEventListener('vaultor:markdown-paste',pasted);
 },[editor,managed,fileReview,readingFile]);
 const closeFileReview=()=>{if(!inserting){setFileReview(undefined);editor.commands.focus();}};
 const insertReviewedFile=(plain=false)=>{
   if(!fileReview||inserting)return;
   setInserting(true);
   void insertEditorReview(fileReview,plain).catch(error=>{if(!editor.isDestroyed)setError(String(error));}).finally(()=>{
     if(!editor.isDestroyed){setInserting(false);setFileReview(undefined);editor.commands.focus();}
   });
 };
 const uploadMd=importFile('markdown'),uploadCsv=importFile('table');
 const beginHighlight=(editor:Editor,range:{from:number;to:number})=>beginManagedHighlight(editor,range,colorPreferences??{});
 const [imageUsage,setImageUsage]=useState<{id:string;title:string}[]>();
 useEffect(()=>{
   const listener=(event:Event)=>setImageUsage((event as CustomEvent<{id:string;title:string}[]>).detail);
   editor.view.dom.addEventListener('vaultor:image-usage',listener);
   return()=>editor.view.dom.removeEventListener('vaultor:image-usage',listener);
 },[editor]);
 const importResource=(editor:Editor,range:{from:number;to:number})=>{
   const anchor=captureImportTarget(editor,range);
   showTransfer({op:'files',editorImport:(id,failure)=>{
     if(!id){anchor.dispose();if(failure&&!editor.isDestroyed)setError(failure);return;}
     void media<{id:string;title:string;kind:string}[]>({op:'summaries',ids:[id]}).then(rows=>{
       const resource=rows[0];
       if(!resource)throw new Error('The imported resource is unavailable');
       anchor.insert([{type:'resourceLink',attrs:{resourceId:id,label:resource.title,type:resource.kind??'file'}}]);
       editor.commands.focus();
     }).catch(error=>{if(!editor.isDestroyed)setError(String(error));}).finally(anchor.dispose);
   }});
 };
 const slot=useRef<HTMLDivElement>(null);
 const popupPriority=useContext(PopoverPriorityContext);
 const [toolbarHost,setToolbarHost]=useState<HTMLElement|null>(null);
 // The existing note header owns the disclosure; only the controls move, never the editor.
 // eslint-disable-next-line react-hooks/set-state-in-effect -- synchronize an optional mounted header portal target.
 useLayoutEffect(()=>{const bar=slot.current?.closest('.next-document,.journey-viewport')?.querySelector<HTMLElement>('.next-note-bar');setToolbarHost(bar?.querySelector<HTMLElement>('.next-note-actions')??bar??null);},[container]);
 const format=selectionToolbar&&!docked;
 const dismissedSelection=useRef('');
 useEscapeLayer({active:format,priority:ESCAPE_PRIORITIES.popover-1,close:()=>{dismissedSelection.current=editor.state.selection.from+':'+editor.state.selection.to;setFormat(false);editor.view.focus();},restoreFocusOnEscape:false});
 const [formatOffset,setFormatOffset]=useState({x:0,y:0});
 const lastQuery=useRef('');
 const [,setFormatting]=useState('');
 const selectedChanges=useRef(0);
 const updateCount=useCallback((n:number)=>{count.current=n;},[]);
 const close=()=>{editor.view.dispatch(editor.state.tr.setMeta(slashCommandPluginKey,{active:false,range:null,query:'',navigateDirection:null}).setMeta(resourceLinkPluginKey,{active:false,range:null,query:''}));setSlash(null);setResource(null);editor.view.focus();};
 useEscapeLayer({active:!!slash||!!resource,priority:350,close,restoreFocusOnEscape:false});
 useEffect(()=>{const update=({transaction}: {transaction: Transaction})=>{const s=slashCommandPluginKey.getState(editor.state)as SlashCommandState,r=resourceLinkPluginKey.getState(editor.state)as ResourceLinkState;const active=s?.active||r?.active;const key=(s?.active?'slash:'+s.query:r?.active?'link:'+r.query:'');if(lastQuery.current!==key){lastQuery.current=key;selectedRef.current=0;setSelected(0);}
 if(s?.navigateDirection){selectedRef.current=(selectedRef.current+(s.navigateDirection==='down'?1:-1)+Math.max(count.current,1))%Math.max(count.current,1);setSelected(selectedRef.current);editor.view.dispatch(editor.state.tr.setMeta(slashCommandPluginKey,{navigateDirection:null}));return;}
 setSlash(old=>s?.active?s:old?null:old);setResource(old=>r?.active?r:old?null:old);if(!active){const selectionKey=editor.state.selection.from+':'+editor.state.selection.to;if(dismissedSelection.current&&dismissedSelection.current!==selectionKey)dismissedSelection.current='';const toolbar=slot.current?.querySelector('.next-editor-tools');
 const blurTarget:unknown=transaction.getMeta('blur')?.event?.relatedTarget;
 const focusInTools=toolbar?.contains(document.activeElement)||(blurTarget instanceof Node&&toolbar?.contains(blurTarget));
 const selected=editor.state.selection instanceof TextSelection&&!editor.state.selection.empty&&!editor.isActive('codeBlock')&&(editor.view.hasFocus()||focusInTools||Boolean(toolbar?.querySelector('[aria-expanded=true]')));setFormat(selected&&dismissedSelection.current!==editor.state.selection.from+':'+editor.state.selection.to);const appearance=['bold','italic','underline','strike','code'].map(mark=>editor.isActive(mark));
 const selection=editor.state.selection;
 const heading=editor.getAttributes('heading').level??0;
 const colors=[editor.getAttributes('highlight').color,editor.getAttributes('textStyle').color];
 if(!selection.empty&&transaction.docChanged)selectedChanges.current++;
 setFormatting(JSON.stringify([appearance,heading,colors,Boolean(canColorSelection(editor)),editor.can().undo(),editor.can().redo(),
   selection.empty?'':selection.from+':'+selection.to,selectedChanges.current]));return;}if(s?.active)count.current=getFilteredSlashItems(s.query,noop,noop).length;const c=editor.view.coordsAtPos(editor.state.selection.from);setPosition({left:Math.max(8,Math.min(innerWidth-300,c.left)),top:Math.max(8,Math.min(innerHeight-340,c.bottom+6))});};
 editor.on('transaction',update);return()=>{editor.off('transaction',update);};},[editor]);
 useEffect(()=>managed?registerResourceLinkNavigator(editor.view,direction=>{selectedRef.current=(selectedRef.current+(direction==='down'?1:-1)+Math.max(count.current,1))%Math.max(count.current,1);setSelected(selectedRef.current);}):undefined,[editor,managed]);
 useEffect(()=>{if(!managed)return;const map=window.__slashCommandExecutors??new Map<object,()=>void>();window.__slashCommandExecutors=map;map.set(editor.view,()=>{const current=slashCommandPluginKey.getState(editor.state)as SlashCommandState;const item=getFilteredSlashItems(current.query,uploadMd,uploadCsv,beginHighlight)[selectedRef.current];if(item&&current.range){const range={...current.range};if(!item.keepOpen)flushSync(close);item.action(editor,range);}});window.__executeSlashCommand=view=>{if(view)map.get(view as object)?.();};return()=>{map.delete(editor.view);if(!map.size){delete window.__executeSlashCommand;delete window.__slashCommandExecutors;}};});
 const [imagePicker,setImagePicker]=useState<ImagePickerRequest>();
 useEffect(()=>()=>{imagePicker?.target.dispose();},[imagePicker]);
 useEffect(()=>{
   if(!managed)return;
   const listener=(event:Event)=>{
     if(!editor.isEditable)return;
     const detail=(event as CustomEvent<{position?:number;replaceId?:string;files?:File[]}>).detail;
     const position=detail?.position;
     const replace=position!==undefined?editor.state.doc.nodeAt(position):null;
     if(detail?.replaceId&&(position===undefined||replace?.type.name!=='image'||replace.attrs.resourceId!==detail.replaceId)){
       setError('The selected image changed. Select it again.');return;
     }
     const range=position===undefined?editor.state.selection:{from:position,to:position};
     setImagePicker({target:captureImportTarget(editor,range),replace:replace??undefined,files:detail?.files});
   };
   editor.view.dom.addEventListener('vaultor:image-picker',listener);
   return()=>editor.view.dom.removeEventListener('vaultor:image-picker',listener);
 },[editor,managed]);
 useLayoutEffect(()=>{if(!format)return;let frame=0;const place=()=>{frame=0;const anchor=slot.current,panel=anchor?.querySelector<HTMLElement>('.next-editor-tools'),viewport=anchor?.closest('.journey-viewport');if(!anchor||!panel||!viewport||editor.isDestroyed)return;const a=anchor.getBoundingClientRect(),v=viewport.getBoundingClientRect(),c=editor.view.coordsAtPos(editor.state.selection.from),scale=anchor.clientWidth?a.width/anchor.clientWidth:1,width=panel.offsetWidth*scale,height=panel.offsetHeight*scale;const left=Math.max(v.left+8,Math.min(v.right-width-8,c.left)),minTop=Math.max(8,v.top+8),maxTop=Math.min(innerHeight-8,v.bottom-8)-height;let top=c.top-height-8;if(top<minTop)top=c.bottom+8;top=Math.max(minTop,Math.min(maxTop,top));const x=(left-a.left)/(scale||1),y=(top-a.top)/(scale||1);setFormatOffset(old=>old.x===x&&old.y===y?old:{x,y});};const schedule=()=>{if(!frame)frame=requestAnimationFrame(place);};place();document.addEventListener('scroll',schedule,true);window.addEventListener('resize',schedule);const observer=new ResizeObserver(schedule);if(slot.current?.firstElementChild)observer.observe(slot.current.firstElementChild);return()=>{cancelAnimationFrame(frame);observer.disconnect();document.removeEventListener('scroll',schedule,true);window.removeEventListener('resize',schedule);};},[format,editor]);
 const unavailable=disabled||!editor.isEditable;
 const editable=()=>!disabled&&editor.isEditable&&!editor.view.composing;
 const [conversionMenu,setConversionMenu]=useState<ContextRequest>();
 const [conversionWarning,setConversionWarning]=useState<{message:string;apply:()=>void}>();
 const [tablePreview,setTablePreview]=useState<{source:string;state:EditorState}>();
 const conversionEditable=managed&&active&&!unavailable;
 const canUseSnapshot=useCallback((expected:EditorState)=>{
   if(!conversionEditable||editor.isDestroyed||!editor.isEditable||editor.view.composing)return false;
   if(editor.state.doc!==expected.doc||!editor.state.selection.eq(expected.selection)){
     setError('The selection changed. Select the text again to convert it.');return false;
   }
   return true;
 },[editor,conversionEditable]);
 const applyPlan=useCallback((expected:EditorState,plan:ConversionPlan)=>{
   if(canUseSnapshot(expected)&&applyConversion(editor,plan))setError('');
 },[editor,canUseSnapshot]);
 const convert=useCallback((kind:EditorAction,expected=editor.state)=>{
   if(!canUseSnapshot(expected))return;
   if(kind==='textToTable'){
     const source=selectedTableText(expected);
     if(source){setTablePreview({source,state:expected});return;}
   }
   const plan=actionPlan(expected,kind);
   if(!plan){setError('This selection does not support that conversion.');return;}
   const apply=()=>applyPlan(expected,plan);
   if(plan.warning)setConversionWarning({message:plan.warning,apply});
   else apply();
 },[editor,canUseSnapshot,applyPlan]);
 const closeConversionMenu=useCallback(()=>setConversionMenu(undefined),[]);
 const closeConversionWarning=()=>{
   flushSync(()=>setConversionWarning(undefined));
   if(!editor.isDestroyed)editor.view.focus();
 };
 const closeTablePreview=()=>{
   flushSync(()=>setTablePreview(undefined));
   if(!editor.isDestroyed)editor.view.focus();
 };
 const acceptTablePreview=(preview:ReturnType<typeof parseTableText>,header:boolean)=>{
   const expected=tablePreview?.state;
   closeTablePreview();
   if(!expected||!canUseSnapshot(expected))return;
   const plan=planTableConversion(expected,preview.rows,preview.width,header);
   if(plan)applyPlan(expected,plan);
   else setError('This selection cannot be replaced by a table.');
 };
 useEffect(()=>{
   if(!conversionEditable)return;
   const owner=editor.view.dom;
   const open=(event:MouseEvent|KeyboardEvent)=>{
     if(event.defaultPrevented||editor.view.composing||event instanceof MouseEvent&&event.shiftKey)return;
     const keyboard=event instanceof KeyboardEvent;
     if(keyboard&&(event.isComposing||!(event.key==='ContextMenu'||(event.key==='F10'&&event.shiftKey))))return;
     const state=editor.state;
     const selected=state.selection instanceof TextSelection&&!state.selection.empty;
     if(!selected&&!canApply(state,'tableToTsv'))return;
     if(!keyboard&&(event.clientX||event.clientY)){
       const position=editor.view.posAtCoords({left:event.clientX,top:event.clientY})?.pos;
       if(position===undefined||(selected&&(position<state.selection.from||position>state.selection.to))||
         (!selected&&state.doc.resolve(position).index(0)!==state.selection.$from.index(0)))return;
     }
     const actions:ContextAction[]=conversions.map(({kind,label})=>({
       label,disabled:!canApply(state,kind),run:()=>convert(kind,state),
     }));
     if(selected)actions.push(...textTransforms.map(({kind,label},index)=>({
       label:'Transform text · '+label,separator:index===0,disabled:!canApply(state,kind),run:()=>convert(kind,state),
     })));
     if(actions.every(action=>action.disabled))return;
     event.preventDefault();event.stopPropagation();
     const rect=keyboard?editor.view.coordsAtPos(state.selection.head):null;
     for(const [label,command] of [['Copy','copy'],['Cut','cut'],['Paste','paste']] as const){
       actions.push({label,separator:command==='copy',run:()=>{
         if(editor.isDestroyed||!editor.isEditable||editor.view.composing)return;
         if(editor.state.doc!==state.doc||!editor.state.selection.eq(state.selection)){
           setError('The selection changed. Select the text again.');return;
         }
         editor.view.focus();
         try{if(document.execCommand?.(command))return;}catch{/* Use the ordinary editor shortcut if the WebView blocks the command. */}
         setError(`Use Ctrl+${command==='copy'?'C':command==='cut'?'X':'V'} in the editor to ${command}.`);
       }});
     }
     setConversionMenu({x:rect?.left??(keyboard?0:event.clientX),y:rect?.bottom??(keyboard?0:event.clientY),
       source:owner,scope:noteId,label:'Convert to',showLabel:true,actions});
   };
   owner.addEventListener('contextmenu',open);
   owner.addEventListener('keydown',open);
   return()=>{owner.removeEventListener('contextmenu',open);owner.removeEventListener('keydown',open);};
 },[editor,noteId,convert,conversionEditable]);
 const controls=(dismiss?:()=>void)=>{
  const execute=(fn:()=>void)=>{
   if(!editable())return;
   dismiss?.();
   fn();
   editor.view.focus();
  };
  const heading=editor.getAttributes('heading').level as number|undefined;
  const blockLabel=heading?'Heading '+heading:'Paragraph';
  const blockActions=[['Paragraph',()=>editor.commands.setParagraph()],
    ...([1,2,3,4,5,6] as const).map(level=>['Heading '+level,()=>editor.commands.setHeading({level})] as const)] as const;
  const convertOrInsert=(kind:Conversion,insert:()=>boolean)=>{
   if(!managed||editor.state.selection.empty||(kind==='blockquote'||kind==='codeBlock')&&editor.isActive(kind))insert();
   else if(kind!=='blockquote'&&kind!=='codeBlock'&&editor.isActive(kind)&&!planConversion(editor.state,kind))convert('paragraphs');
   else convert(kind);
  };
  const moreActions=[
   ['Bullet list',()=>convertOrInsert('bulletList',()=>editor.commands.toggleBulletList())],
   ['Numbered list',()=>convertOrInsert('orderedList',()=>editor.commands.toggleOrderedList())],
   ['Task list',()=>convertOrInsert('taskList',()=>editor.commands.toggleTaskList())],
   ['Quote',()=>convertOrInsert('blockquote',()=>editor.commands.toggleBlockquote())],
   ['Divider',()=>editor.commands.setHorizontalRule()],
   ['Table',()=>editor.commands.insertTable({rows:3,cols:3,withHeaderRow:true})],
   ['Code block',()=>convertOrInsert('codeBlock',()=>editor.commands.toggleCodeBlock())],
   ['Clear formatting',()=>managed&&!editor.state.selection.empty?convert('formatting'):editor.commands.unsetAllMarks()],
   ['Remove web link',()=>editor.commands.unsetLink()],
  ] as const;
  const marks=[
   [Bold,'Bold','bold','Ctrl+B'],[Italic,'Italic','italic','Ctrl+I'],
   [Underline,'Underline','underline','Ctrl+U'],[Strikethrough,'Strike','strike','Ctrl+Shift+X'],
  ] as const;
  return <div style={format?{transform:`translate3d(${formatOffset.x}px,${formatOffset.y}px,0)`}:undefined}
    className="next-editor-tools" role="toolbar" aria-label="Note formatting" data-selection={format}
    onMouseDown={event=>{if(!(event.target as Element).closest('input,select,textarea'))event.preventDefault();}}>
   <span className="next-format-group">
    <button type="button" title="Undo" aria-label="Undo" disabled={unavailable||!editor.can().undo()}
      onClick={()=>execute(()=>editor.commands.undo())}><Undo size={14}/></button>
    <button type="button" title="Redo" aria-label="Redo" disabled={unavailable||!editor.can().redo()}
      onClick={()=>execute(()=>editor.commands.redo())}><Redo size={14}/></button>
   </span>
   <LibraryPopover label={'Paragraph style: '+blockLabel} trigger={<><span>{blockLabel}</span><ChevronDown size={13}/></>}
     disabled={unavailable} menu align="start">
    {close=><>{blockActions.map(([label,action])=>
      <button type="button" key={label} role="menuitemradio" aria-checked={label===blockLabel}
        onClick={()=>{close();execute(action);}}>{label}</button>)}</>}
   </LibraryPopover>
   <span className="next-format-group">
    {marks.filter(([,label])=>managed||label!=='Underline').map(([Icon,label,mark,shortcut])=>
     <button type="button" key={mark} title={label+' · '+shortcut} aria-label={label} aria-pressed={editor.isActive(mark)}
       disabled={unavailable} onClick={()=>execute(()=>editor.commands.toggleMark(mark))}><Icon size={14}/></button>)}
   </span>
   {managed&&<EditorColors editor={editor} preferences={colorPreferences} remember={rememberColor} aliases={highlightAliases} disabled={unavailable}/>}
   {managed&&<button type="button" aria-label="Insert resource link" title="Resource link · [["
      disabled={unavailable} onClick={()=>execute(()=>{
        editor.commands.insertContent('[[');
        const from=editor.state.selection.from;
        activateResourceLinkSuggestion(editor.view,{from:from-2,to:from});
      })}><Link size={14}/></button>}
   {managed&&<LibraryPopover label="Convert to" trigger={<><span>Convert to</span><ChevronDown size={13}/></>}
     disabled={!conversionEditable||!(editor.state.selection instanceof TextSelection)||editor.state.selection.empty} menu align="start">
    {close=><ConversionItems editor={editor} actions={conversions} choose={kind=>{close();dismiss?.();convert(kind);}}/>}
   </LibraryPopover>}
   {managed&&<LibraryPopover label="Transform text" trigger={<><span>Transform text</span><ChevronDown size={13}/></>}
     disabled={!conversionEditable||!(editor.state.selection instanceof TextSelection)||editor.state.selection.empty} menu align="start">
    {close=><ConversionItems editor={editor} actions={textTransforms} choose={kind=>{close();dismiss?.();convert(kind);}}/>}
   </LibraryPopover>}
   <LibraryPopover label="More formatting actions" trigger={<><MoreHorizontal size={14}/><span>More</span></>}
     disabled={unavailable} menu>
    {close=><>{moreActions.map(([label,action])=><MenuAction key={label} onClick={()=>{close();execute(action);}}>{label}</MenuAction>)}
     <MenuAction onClick={()=>{close();execute(()=>editor.commands.toggleMark('code'));}}>Inline code</MenuAction>
     {managed&&<MenuAction onClick={()=>{close();execute(()=>editor.view.dom.dispatchEvent(new Event('vaultor:image-picker')));}}>Insert image</MenuAction>}
     {reviewWriting&&docked&&<MenuAction onClick={()=>{close();dismiss?.();reviewWriting();}}>Review writing</MenuAction>}
     <form onSubmit={event=>{
      event.preventDefault();
      const href=String(new FormData(event.currentTarget).get('url'));
      if(!/^https?:\/\//i.test(href)&&!href.startsWith('#')){setError('Use https/http or a local heading anchor');return;}
      close();execute(()=>editor.chain().extendMarkRange('link').setLink({href}).run());
     }}><input name="url" aria-label="Web link URL" placeholder="https://…" defaultValue={editor.getAttributes('link').href??''}/>
      <button type="submit">Set web link</button></form>
    </>}
   </LibraryPopover>
   {reviewWriting&&!docked&&<button type="button" onClick={()=>{dismiss?.();reviewWriting();}}>Review writing</button>}
   {managed&&<LibraryPopover label="Backlinks" trigger={<span>Links</span>}>{()=> <div>
    <button type="button" onClick={()=>void media<typeof backlinks>({op:'backlinks',id:noteId}).then(setBacklinks).catch(e=>setError(String(e)))}>Refresh backlinks</button>
    {backlinks.map(r=><button type="button" key={r.id} onClick={()=>openResource?.(r.id)}>{r.title}</button>)}
   </div>}</LibraryPopover>}
  </div>;
 };
 const disclosure=<LibraryPopover disabled={unavailable} label="Note formatting" trigger={<><Bold size={15}/><span>Format</span><ChevronDown size={12}/></>} >
    {dismiss=><PopoverPriorityContext value={popupPriority+1}>{controls(dismiss)}</PopoverPriorityContext>}
 </LibraryPopover>;
 return <><div ref={slot} className="next-editor-toolbar-slot" data-docked={docked}>
  {docked||format?controls():toolbarHost?createPortal(disclosure,toolbarHost):disclosure}
 </div>
 {conversionEditable&&conversionMenu&&<ContextMenu request={conversionMenu} dismiss={closeConversionMenu}/>}
 {conversionEditable&&conversionWarning&&createPortal(<AppModal open title="Confirm conversion" onClose={closeConversionWarning}
   footer={<><button type="button" onClick={closeConversionWarning}>Cancel</button>
     <button type="button" onClick={()=>{const {apply}=conversionWarning;closeConversionWarning();apply();}}>Convert</button></>}>
   <p>{conversionWarning.message} You can undo this conversion in the editor.</p>
 </AppModal>,document.body)}
 {conversionEditable&&tablePreview&&createPortal(<TableConversionPreview source={tablePreview.source} close={closeTablePreview} accept={acceptTablePreview}/>,document.body)}
 {readingFile&&<p role="status">Reading editor file…</p>}
 {fileReview&&createPortal(<AppModal open title={fileReview.format==='table'?'Insert table':fileReview.pasted?'Review Markdown paste':'Insert Markdown'} onClose={closeFileReview} footer={<><button disabled={inserting} onClick={closeFileReview}>Cancel</button>{fileReview.pasted&&<button disabled={inserting} onClick={()=>insertReviewedFile(true)}>Paste as text</button>}<button disabled={inserting||!!fileReview.warning} onClick={()=>insertReviewedFile()}>Insert</button></>}>
   <p>{fileReview.format==='table'?fileReview.content[0].content?.length+' rows · '+fileReview.content[0].content?.[0].content?.length+' columns. The first row becomes headers.':fileReview.content.length+' editable blocks will be inserted.'}</p>
   {fileReview.warning&&<p role="alert">{fileReview.warning}</p>}
   {fileReview.pasted?<pre className="next-paste-sample">{fileReview.pasted.slice(0,4000)}</pre>:<p>{fileReview.source?'A managed copy of the file will be linked to this table. The selected file stays intact.':'The selected file stays intact.'}</p>}
 </AppModal>,document.body)}
 {imageUsage&&<AppModal open title="Image used in" onClose={()=>setImageUsage(undefined)}>{imageUsage.length?imageUsage.map(note=><button className="library-button" key={note.id} onClick={()=>{setImageUsage(undefined);openResource?.(note.id);}}>{note.title}</button>):<p>No saved notes use this image yet.</p>}</AppModal>}
 {imagePicker&&<EditorImagePicker editor={editor} request={imagePicker} close={()=>{setImagePicker(undefined);editor.commands.focus();}}/>}
 {managed&&<TableControls onConvertToTsv={()=>convert('tableToTsv')} onRetrySave={retrySave} saveStatus={saveStatus} editor={editor} active={active&&editor.isEditable} containerRef={container} output={tableOutput} openSource={openResource}/>}
 {(slash?.range||resource?.range)&&createPortal(<div className="next-editor-suggestion" style={{position:'fixed',left:position.left,top:position.top,zIndex:4000}}>{slash?.range?<SlashMenu editor={editor} range={slash.range} query={slash.query} selectedIndex={selected} onClose={close} onHighlight={beginHighlight} onUploadMd={uploadMd} onUploadCsv={uploadCsv}/>:resource?.range?<ResourceLinkMenu editor={editor} range={resource.range} query={resource.query} selectedIndex={selected} service={service} onClose={close} onUpdateFiltered={updateCount} onRequestFileUpload={importResource}/>:null}</div>,document.body)}{error&&<p role="alert">{error}</p>}</>;
}
