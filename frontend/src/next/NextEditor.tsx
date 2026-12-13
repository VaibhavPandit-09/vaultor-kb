import {LiveWritingDecorations,LiveWritingFindings,useLiveWriting} from './LiveWriting';
import {liveWritingEnabled,type WritingPreferences} from './writing';
import WritingReview from './WritingReview';
import {createPortal} from 'react-dom';
import {markdownClipboard} from './markdownClipboard';
import {registerEditorDrop} from '../lib/editorDrop';
import ResourceLinkChip from '../components/editor/ResourceLinkChip';
import {resourceKind} from '../lib/resourceKinds';
import {openResourceLink,registerResourceLinkNavigation} from '../lib/resourceLinkNavigation';
import { useEffect, useLayoutEffect, useRef, useState, useMemo } from 'react';
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor,type NodeViewProps } from '@tiptap/react';
import {Extension,type Editor,type JSONContent} from '@tiptap/core';
import {Plugin} from '@tiptap/pm/state';
import Link from '@tiptap/extension-link';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { createLowlight, common } from 'lowlight';
import { Table } from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Highlight from '@tiptap/extension-highlight';
import {highlightSelection,type HighlightTarget} from './HighlightsBrowser';
import {ManagedHighlight,ManagedTextColor,type ColorPreferences,type ColorKind} from './editorColors';
import CodeBlockView from '../components/editor/CodeBlockView';
import { SymbolSystemExtension } from '../components/editor/SymbolSystemExtension';
import { SharedHistory, SharedNoteDocuments, isSharedTransaction } from '../lib/sharedNoteDocuments';
import { useEscapeLayer, ESCAPE_PRIORITIES } from '../lib/escape/escape';
import EditorControls from './EditorControls';
import {WritingReviewEmphasis} from './writingSelection';
import {NextImage} from './MediaView';
import {native,pasteLinks} from './media';
import {WorkspaceTable} from '../components/editor/WorkspaceTable';
import {TableWorkspace,handleTablePaste} from '../components/editor/TableWorkspace';
import {SlashCommandExtension} from '../components/editor/SlashCommandExtension';
import {ResourceLinkExtension} from '../components/editor/ResourceLinkDefinition';
import type { Note } from './client';
const SourceLink=Link.extend({addAttributes(){return {...this.parent?.(),title:{default:null}};}}).configure({openOnClick:false});
const readonlyGate=(locked:{current:boolean})=>Extension.create({name:'nextReadonlyGate',addProseMirrorPlugins(){return [new Plugin({filterTransaction:transaction=>!transaction.docChanged||!locked.current||isSharedTransaction(transaction)})];}});
function NextResourceLinkView({node,editor}:NodeViewProps){const kind=resourceKind(node.attrs.type??'note');return <NodeViewWrapper as="span" className="resource-link-node" contentEditable={false}><ResourceLinkChip label={node.attrs.label} description={kind.label} icon={kind.icon} action={kind.action+' · Ctrl/Cmd-click for another pane'} onOpen={beside=>openResourceLink(editor,node.attrs.resourceId,beside)}/></NodeViewWrapper>;}
const writeCodeClipboard=(text:string)=>native('clipboardWrite',null,text);
function NextCodeBlockView(props:NodeViewProps){return <CodeBlockView {...props} writeClipboard={writeCodeClipboard}/>;}
const lowlight = createLowlight(common);
export default function NextEditor({ active=true,note, workspace, documents, changed, locked, pane, focusWhenReady, focusHandled, leaveFocus, followLink, openResource, openWeb, saveStatus="saved", retrySave, initialSelection,positionChanged,colorPreferences,rememberColor,highlightAliases,dockedFormatting=false,highlightTarget,highlightHandled,writingPreferences,writingInspectorHost,openWritingInspector,toggleLiveWriting,liveToggleDisabled }: {writingInspectorHost?:HTMLElement|null;openWritingInspector?:()=>void;toggleLiveWriting?:()=>void;liveToggleDisabled?:boolean;writingPreferences?:WritingPreferences;highlightTarget?:HighlightTarget;highlightHandled?:(selected:boolean)=>void;colorPreferences?:ColorPreferences;rememberColor?:(kind:ColorKind,color:string)=>void;highlightAliases?:Record<string,string>;dockedFormatting?:boolean; workspace?:string;active?:boolean;initialSelection?:{from:number;to:number};positionChanged?:(selection:{from:number;to:number})=>void;note: Note; documents: SharedNoteDocuments; changed: (capture: () => JSONContent) => void; locked: boolean; pane: number; focusWhenReady?:boolean; focusHandled?:()=>void; leaveFocus?:()=>void; followLink?:(href:string,beside?:boolean)=>void; openResource?:(id:string,beside?:boolean)=>void; openWeb?:(href:string)=>void; retrySave?:()=>void;saveStatus?:'saved'|'saving'|'failed' }) {
  const container=useRef<HTMLDivElement>(null);
  const reviewContext=JSON.stringify([workspace,note.id]);
  const allowWriting=!followLink;
  const liveEnabled=allowWriting&&liveWritingEnabled(writingPreferences);
  const [operationError,setOperationError]=useState('');
  const managed=!followLink;
  const lockedRef=useRef(locked);useLayoutEffect(()=>{lockedRef.current=locked;},[locked]);
  const positionCallback=useRef(positionChanged);useLayoutEffect(()=>{positionCallback.current=positionChanged;},[positionChanged]);
  const callback = useRef(changed);
  useLayoutEffect(() => { callback.current = changed; }, [changed]);
  const invalid = useRef(false);
  const [contentError, setContentError] = useState(false);
  const [focused, setFocused] = useState(false);
  // Extensions belong to this view, not to toolbar or Save-status renders.
  const extensions=useMemo(()=>[readonlyGate(lockedRef),SourceLink,StarterKit.configure({ codeBlock: false, undoRedo: false, heading: { levels: [1, 2, 3, 4, 5, 6] }, link: false }),
      CodeBlockLowlight.extend({ addNodeView: () => ReactNodeViewRenderer(NextCodeBlockView) }).configure({ lowlight }),
      Placeholder.configure({ placeholder: 'Start writing… Markdown shortcuts work here.' }),
      ...(managed?[WorkspaceTable.configure({resizable:true}),TableWorkspace,SlashCommandExtension,NextImage,ResourceLinkExtension.extend({addNodeView(){return ReactNodeViewRenderer(NextResourceLinkView);}})]:[Table.configure({resizable:true})]), TableRow, TableCell, TableHeader, TaskList, TaskItem.configure({ nested: true }), ...(managed?[ManagedHighlight,ManagedTextColor,LiveWritingDecorations,WritingReviewEmphasis]:[Highlight]), SharedHistory, SymbolSystemExtension],[managed]);
  const editor:Editor|null = useEditor({
    enableContentCheck: true,
    onContentError: ({ editor }) => { invalid.current = true; setContentError(true); editor.setEditable(false, false); },
    onBeforeCreate: ({ editor }) => documents.prepare(editor,managed?'next-managed':'next-linked'),
    extensions,
    shouldRerenderOnTransaction:false,
    content: note.content,
    editorProps: {
      attributes: { class: 'tiptap outline-none min-h-[50vh]', 'aria-label': `Note body ${pane + 1}` },
      handleDrop: (_view, event) => Boolean(event.dataTransfer?.files.length),
      handlePaste: (view,event) => {if(!view.editable)return true;if(!managed)return Boolean(event.clipboardData?.files.length);const files=Array.from(event.clipboardData?.files??[]);if(files.length){event.preventDefault();if(files.every(file=>file.type.startsWith('image/')))view.dom.dispatchEvent(new CustomEvent('vaultor:image-picker',{detail:{files}}));else setOperationError('Use Import files for managed attachments');return true;}
        // Match ProseMirror's literal clipboard path before interpreting rich receipts or tabular text.
        if(view.state.selection.$from.parent.type.spec.code)return false;
        if(pasteLinks(editor!,event,workspace)||handleTablePaste(view,event))return true;
        const markdown=event.clipboardData&&markdownClipboard(event.clipboardData);
        if(!markdown)return false;
        event.preventDefault();view.dom.dispatchEvent(new CustomEvent('vaultor:markdown-paste',{detail:markdown}));return true;},
    },
    onUpdate: ({ editor, transaction }) => { if (transaction.docChanged && !invalid.current && !isSharedTransaction(transaction)) callback.current(() => editor.getJSON()); },
    onSelectionUpdate:({editor})=>positionCallback.current?.({from:editor.state.selection.from,to:editor.state.selection.to}),
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
  }, [note.id,workspace]);
  const reviewing=allowWriting&&active&&!contentError&&Boolean(writingInspectorHost);
  const liveWriting=useLiveWriting(editor,note,liveEnabled&&active&&!locked&&!contentError&&!reviewing,writingPreferences);
  useEffect(()=>{const handler=(event:Event)=>setOperationError(String((event as CustomEvent).detail));if(!editor)return;editor.view.dom.addEventListener('vaultor-next-editor-error',handler);return()=>editor.view.dom.removeEventListener('vaultor-next-editor-error',handler);},[editor]);
  useEffect(()=>{if(!editor||!managed)return;return registerResourceLinkNavigation(editor,(id,beside)=>openResource?.(id,beside));},[editor,managed,openResource]);
  useEffect(()=>{if(editor)return registerEditorDrop({editor,managed});},[editor,managed]);
  useEffect(() => { if (!editor) return; return documents.attach(note.id, editor); }, [editor, documents, note.id]);
  useEffect(()=>{if(!editor||!initialSelection)return;const max=editor.state.doc.content.size;editor.commands.setTextSelection({from:Math.max(0,Math.min(max,initialSelection.from)),to:Math.max(0,Math.min(max,initialSelection.to))});
  // Restore once per mounted editor; later selection updates belong to the user.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[editor]);
  const highlightCallback=useRef(highlightHandled);
  useLayoutEffect(()=>{highlightCallback.current=highlightHandled;},[highlightHandled]);
  useEffect(()=>{
    if(!editor||!highlightTarget||locked||!active)return;
    const frame=requestAnimationFrame(()=>{
      const range=managed&&saveStatus==='saved'&&note.revision===highlightTarget.committedRevision&&!editor.isDestroyed
        ?highlightSelection(editor.state.doc,highlightTarget):null;
      if(range){editor.commands.setTextSelection(range);editor.view.focus();editor.commands.scrollIntoView();}
      highlightCallback.current?.(Boolean(range));
    });
    return()=>cancelAnimationFrame(frame);
  },[editor,highlightTarget,locked,active,managed,note.revision,saveStatus]);
  useEffect(() => { editor?.setEditable(!locked && !invalid.current, false); }, [editor, locked]);
  useEffect(()=>{if(editor&&!locked&&focusWhenReady){editor.commands.focus(undefined,{scrollIntoView:false});focusHandled?.();}},[editor,locked,focusWhenReady,focusHandled]);
  useEscapeLayer({ id: `next-editor-${pane}`, active: focused, priority: ESCAPE_PRIORITIES.editorFocus, restoreFocusOnEscape: false, close: () => {editor?.commands.blur();leaveFocus?.();} });
  const navigate=(href:string,beside?:boolean)=>{if(!href.startsWith('#')){if(followLink)followLink(href,beside);else openWeb?.(href);return;}let anchor=href.slice(1);try{anchor=decodeURIComponent(anchor);}catch{/* Keep a malformed fragment literal. */}const slug=(value:string)=>value.toLowerCase().trim().replace(/[^\p{Letter}\p{Number}\s-]/gu,'').replace(/\s+/g,'-');const heading=[...(editor?.view.dom.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')??[])].find(node=>node.id===anchor||slug(node.textContent??'')===anchor);heading?.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});};
  return <div ref={container} className="editor-workspace" onClickCapture={event=>{const resource=(event.target as Element).closest<HTMLElement>('[data-resource-id]');if(managed&&resource&&(event.ctrlKey||!editor?.isEditable)){event.preventDefault();openResource?.(resource.dataset.resourceId!,event.shiftKey);return;}const link=(event.target as Element).closest<HTMLAnchorElement>('a[href]');if(link&&(followLink||event.ctrlKey||!editor?.isEditable)){event.preventDefault();event.stopPropagation();navigate(link.getAttribute('href')!,event.shiftKey);}}} onKeyDown={event=>{const resource=(event.target as Element).closest<HTMLElement>('[data-resource-id]');if(managed&&resource&&event.key==='Enter'){event.preventDefault();openResource?.(resource.dataset.resourceId!,event.shiftKey);return;}if((followLink||event.ctrlKey)&&event.key==='Enter'){const href=editor?.getAttributes('link').href;if(typeof href==='string'){event.preventDefault();navigate(href,event.shiftKey);}}}}>{contentError && <p role="alert">Unsupported note content. Editing is disabled; original JSON is retained.</p>}{editor&&<EditorControls reviewWriting={allowWriting&&!contentError&&openWritingInspector?()=>{if(!locked&&!editor.view.composing)openWritingInspector();}:undefined} docked={managed&&dockedFormatting} disabled={locked||contentError} colorPreferences={colorPreferences} rememberColor={rememberColor} highlightAliases={highlightAliases} active={active&&!locked&&!contentError} managed={managed} retrySave={retrySave} saveStatus={saveStatus} editor={editor} container={container} noteId={note.id} openResource={openResource}/>} {reviewing&&editor&&writingInspectorHost&&createPortal(<WritingReview key={reviewContext} editor={editor} noteId={note.id} revision={note.revision} preferences={writingPreferences} locked={locked}/>,writingInspectorHost)} {allowWriting&&active&&editor&&<LiveWritingFindings editor={editor} noteId={note.id} liveEnabled={liveEnabled} paused={reviewing} onToggleLive={toggleLiveWriting} toggleDisabled={liveToggleDisabled} {...liveWriting} showExplanations={writingPreferences?.showExplanations}/>} {operationError&&<p role="alert">{operationError}</p>}<EditorContent editor={editor} className="table-editor-canvas" /></div>;
}
