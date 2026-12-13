import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Extension,type Editor,type JSONContent} from '@tiptap/core';
import type {Node as ProseMirrorNode} from '@tiptap/pm/model';
import {Plugin,PluginKey,type Transaction} from '@tiptap/pm/state';
import {Decoration,DecorationSet} from '@tiptap/pm/view';
import {createPortal} from 'react-dom';
import {ESCAPE_PRIORITIES,focusWithoutScroll,useEscapeLayer} from '../lib/escape/escape';
import {useAnchoredPortalPosition} from '../lib/useAnchoredPortalPosition';
import {changeWritingWord,checkWritingPage,ignoreWritingFinding,liveWritingModes,stopWriting,type WritingLint,type WritingPreferences} from './writing';
import {applyWritingSuggestion,writingFindingRange} from './writingSelection';

const liveKey=new PluginKey<DecorationSet>('liveWriting');
const pauseMs=350;
const releaseMs=15_000;
const maxParagraphUnits=4096;
const maxInlineNodes=256;

export const LiveWritingDecorations=Extension.create({
  name:'liveWritingDecorations',
  addProseMirrorPlugins(){
    return [new Plugin({
      key:liveKey,
      state:{
        init:()=>DecorationSet.empty,
        apply:(transaction:Transaction,current:DecorationSet)=>
          transaction.docChanged?DecorationSet.empty:transaction.getMeta(liveKey)??current,
      },
      props:{decorations:state=>liveKey.getState(state)},
    })];
  },
});

function paragraphAtSelection(editor:Editor){
  const {$head}=editor.state.selection;
  if($head.parent.type.name!=='paragraph')return null;
  return {$head,node:$head.parent,path:Array.from({length:$head.depth},(_,depth)=>$head.index(depth)).join('/')};
}

function boundedParagraph(editor:Editor){
  const paragraph=paragraphAtSelection(editor);
  if(!paragraph)return null;
  const {$head,node,path}=paragraph;
  if(node.content.size>maxParagraphUnits||node.childCount>maxInlineNodes||$head.depth>16||!node.textContent.trim())
    return null;

  // Retain the ancestor types for list/table policy and omit sibling prose and
  // attributes. Inline child indexes are kept so UTF-16 segments can map back.
  const content:JSONContent[]=[];
  node.forEach(child=>{
    const type=child.type.name;
    const marks=child.marks.filter(mark=>mark.type.name==='code'||mark.type.name==='link')
      .map(mark=>({type:mark.type.name}));
    content.push({type,...(child.isText&&{text:child.text}),...(marks.length>0&&{marks})});
  });
  let fragment:JSONContent={type:'paragraph',content};
  for(let depth=$head.depth-1;depth>=0;depth--){
    fragment={type:$head.node(depth).type.name,content:[fragment]};
  }
  return {fragment,path,localPath:Array($head.depth).fill('0').join('/')};
}

function decorationClass(kind:string){
  if(/spell|typo/i.test(kind))return 'next-writing-spelling';
  if(/style|readab|wordiness|redundancy/i.test(kind))return 'next-writing-style';
  return 'next-writing-grammar';
}

type LiveResult={document:ProseMirrorNode;lints:WritingLint[]};

export function useLiveWriting(editor:Editor|null, note:{id:string;revision:number}, enabled:boolean, preferences?:WritingPreferences){
  const [result,setResult]=useState<LiveResult>();
  const [unavailable,setUnavailable]=useState(false);
  const [checking,setChecking]=useState(false);
  const refresh=useRef<()=>void>(()=>{});
  const revision=useRef(note.revision);
  revision.current=note.revision;

  useEffect(()=>{
    const mode=preferences?.mode;
    if(!editor||!enabled||!mode||mode==='off'||mode==='reviewOnly'||!Object.hasOwn(liveWritingModes,mode))return;
    let live=true,composing=false,changedDuringComposition=false,waiting=false,ready=false,started=false;
    let generation=0;
    let contextPath:string|undefined;
    let timer:ReturnType<typeof setTimeout>|undefined;
    let idle:ReturnType<typeof setTimeout>|undefined;
    const dom=editor.view.dom;
    const nativeSpellcheck=dom.getAttribute('spellcheck');
    dom.setAttribute('spellcheck','false');

    const stop=()=>{
      clearTimeout(idle);
      if(started){
        started=false;
        void stopWriting().catch(()=>{});
      }
    };
    const clearDecorations=()=>{
      if(editor.isDestroyed||liveKey.getState(editor.state)===DecorationSet.empty)return;
      editor.view.dispatch(editor.state.tr.setMeta(liveKey,DecorationSet.empty).setMeta('addToHistory',false));
    };
    const invalidate=()=>{
      generation++;
      ready=false;
      clearTimeout(timer);
      setResult(undefined);
      setUnavailable(false);
      setChecking(false);
      contextPath=undefined;
    };
    const run=async()=>{
      if(!live||!ready||waiting||composing||editor.isDestroyed||editor.view.composing||!editor.isFocused)return;
      ready=false;
      const paragraph=boundedParagraph(editor);
      if(!paragraph)return;
      contextPath=paragraph.path;
      const current=generation;
      const document=editor.state.doc;
      const isCurrent=()=>live&&generation===current&&!composing&&!editor.isDestroyed&&
        !editor.view.composing&&editor.state.doc===document&&paragraphAtSelection(editor)?.path===paragraph.path;
      waiting=true;
      setChecking(true);
      started=true;
      clearTimeout(idle);
      try{
        const reply=await checkWritingPage({noteId:note.id,documentRevision:revision.current,content:paragraph.fragment,
          dialect:preferences?.dialect??'american',mode,blockPaths:[paragraph.localPath],chunkOffset:0,chunkLimit:1,
          checkTables:preferences?.checkTables,checkHeadings:preferences?.checkHeadings,disabledRules:preferences?.disabledRules},isCurrent);
        if(!reply||!isCurrent())return;
        const lints:WritingLint[]=[];
        const decorations:Decoration[]=[];
        for(const lint of reply.lints){
          if(lint.blockPath!==paragraph.localPath||!lint.nodePath.startsWith(paragraph.localPath+'/')||
            !lint.segments?.length||!lint.segments.every(segment=>segment.nodePath.startsWith(paragraph.localPath+'/')))continue;
          const map=(path:string)=>paragraph.path+path.slice(paragraph.localPath.length);
          const finding={...lint,blockPath:paragraph.path,nodePath:map(lint.nodePath),
            segments:lint.segments.map(segment=>({...segment,nodePath:map(segment.nodePath)}))};
          const range=writingFindingRange(document,finding);
          if(!range)continue;
          lints.push(finding);
          decorations.push(Decoration.inline(range.from,range.to,{class:decorationClass(lint.kind),'data-writing-hit':String(lints.length-1)}));
        }
        if(decorations.length){
          editor.view.dispatch(editor.state.tr.setMeta(liveKey,DecorationSet.create(document,decorations)).setMeta('addToHistory',false));
          setResult({document,lints});
        }
      }catch{
        if(isCurrent())setUnavailable(true);
      }finally{
        waiting=false;
        if(live){
          setChecking(false);
          idle=setTimeout(stop,releaseMs);
          if(ready)void run();
        }
      }
    };
    const schedule=()=>{
      const path=paragraphAtSelection(editor)?.path;
      clearTimeout(timer);
      timer=setTimeout(()=>{
        if(paragraphAtSelection(editor)?.path!==path)return;
        ready=true;void run();
      },pauseMs);
    };
    const onTransaction=({transaction}:{transaction:Transaction})=>{
      if(transaction.docChanged){
        invalidate();
        if(composing||editor.view.composing)changedDuringComposition=true;
        else schedule();
      }else if(transaction.selectionSet&&contextPath&&paragraphAtSelection(editor)?.path!==contextPath){
        invalidate();
        clearDecorations();
      }
    };
    const onCompositionStart=()=>{
      composing=true;
      changedDuringComposition=false;
      invalidate();
      // ProseMirror may retain a decorated text node while the IME owns it.
      // Hide the stale underline without replacing that node during composition.
      dom.setAttribute('data-writing-composing','');
    };
    const onCompositionEnd=()=>{
      composing=false;
      queueMicrotask(()=>{
        if(!live||composing||editor.isDestroyed||editor.view.composing)return;
        clearDecorations();
        dom.removeAttribute('data-writing-composing');
        if(changedDuringComposition)schedule();
      });
    };
    refresh.current=()=>{
      invalidate();
      if(!composing&&!editor.view.composing){clearDecorations();schedule();}
    };
    editor.on('transaction',onTransaction);
    dom.addEventListener('compositionstart',onCompositionStart);
    dom.addEventListener('compositionend',onCompositionEnd);
    return()=>{
      live=false;
      refresh.current=()=>{};
      invalidate();
      editor.off('transaction',onTransaction);
      dom.removeEventListener('compositionstart',onCompositionStart);
      dom.removeEventListener('compositionend',onCompositionEnd);
      dom.removeAttribute('data-writing-composing');
      if(nativeSpellcheck===null)dom.removeAttribute('spellcheck');
      else dom.setAttribute('spellcheck',nativeSpellcheck);
      clearDecorations();
      stop();
    };
  },[editor,enabled,note.id,preferences]);

  return {result,unavailable,checking,refreshLive:()=>refresh.current()};
}

export function LiveWritingFindings({editor,result,unavailable,checking=false,liveEnabled=false,paused=false,showExplanations=true,onToggleLive,toggleDisabled=false,noteId,refreshLive}:{
  editor:Editor;result?:LiveResult;unavailable:boolean;checking?:boolean;liveEnabled?:boolean;paused?:boolean;showExplanations?:boolean;
  onToggleLive?:()=>void;toggleDisabled?:boolean;noteId?:string;refreshLive?:()=>void;
}){
  const [opened,setOpened]=useState<{result:LiveResult;indexes:number[]}>();
  const [failure,setFailure]=useState('');
  const [saving,setSaving]=useState(false);
  const [notice,setNotice]=useState('');
  useEffect(()=>{if(notice){const timer=setTimeout(()=>setNotice(''),2800);return()=>clearTimeout(timer);}},[notice]);
  const pending=useRef(false);
  const visible=useRef<LiveResult|undefined>(undefined);
  const anchor=useRef<HTMLElement|null>(null);
  const panel=useRef<HTMLDivElement>(null);
  const button=useRef<HTMLButtonElement>(null);
  const current=opened&&opened.result===result?opened:undefined;
  useLayoutEffect(()=>{visible.current=current?.result;return()=>{visible.current=undefined;};},[current]);
  const {position}=useAnchoredPortalPosition(Boolean(current),anchor,{width:300});
  const open=(target:HTMLElement,indexes:number[])=>{
    if(!result||editor.isDestroyed||editor.view.composing||
      editor.view.dom.hasAttribute('data-writing-composing')||editor.state.doc!==result.document)return;
    anchor.current=target;
    setFailure('');
    setOpened({result,indexes});
  };
  const close=(restore=false)=>{
    setOpened(undefined);
    if(restore){
      const target=anchor.current===button.current?button.current:editor.isDestroyed?null:editor.view.dom;
      focusWithoutScroll(target);
    }
  };
  const remember=async(lint:WritingLint,scope?:'personal'|'workspace')=>{
    if(!current||!noteId||pending.current||editor.isDestroyed||!editor.isEditable||
      editor.view.composing||editor.view.dom.hasAttribute('data-writing-composing')||editor.state.doc!==current.result.document||!writingFindingRange(current.result.document,lint))return;
    const snapshot=current.result;
    pending.current=true;setSaving(true);setFailure('');
    try{
      if(scope)await changeWritingWord(scope,lint.problemText,'dictionaryAdd');
      else await ignoreWritingFinding(noteId,lint.contextHash);
      if(visible.current===snapshot&&!editor.isDestroyed&&!editor.view.composing&&
        !editor.view.dom.hasAttribute('data-writing-composing')&&editor.state.doc===snapshot.document){
        close(true);
        focusWithoutScroll(editor.view.dom);
        refreshLive?.();
        setNotice(scope?'Word added to '+scope+' dictionary.':'Finding ignored in this note.');
      }
    }catch(error){
      if(visible.current===snapshot)setFailure(String(error));
    }finally{
      pending.current=false;setSaving(false);
    }
  };
  useEscapeLayer({active:Boolean(current),priority:ESCAPE_PRIORITIES.popover,close:()=>close(true),restoreFocusOnEscape:false});
  useLayoutEffect(()=>{
    if(position&&current&&panel.current&&!panel.current.contains(document.activeElement))
      panel.current.querySelector<HTMLElement>('button')?.focus({preventScroll:true});
  },[Boolean(position),current]);
  useEffect(()=>{
    if(!result||editor.isDestroyed)return;
    const dom=editor.view.dom;
    const hit=(target:Element|null)=>target?.closest<HTMLElement>('[data-writing-hit]');
    const openDocumentMatches=()=>editor.state.doc===result.document&&!editor.view.composing&&!dom.hasAttribute('data-writing-composing');
    const matchesAt=(point:number)=>result.lints.flatMap((lint,index)=>{
      const range=writingFindingRange(result.document,lint);
      return range&&range.from<=point&&point<range.to?[index]:[];
    });
    const click=(event:MouseEvent)=>{
      if(event.button!==0||event.ctrlKey||event.altKey||event.shiftKey||event.metaKey||
        !dom.ownerDocument.getSelection()?.isCollapsed)return;
      const mark=hit(event.target instanceof Element?event.target:null);
      if(!mark||!dom.contains(mark))return;
      const finding=result.lints[Number(mark.dataset.writingHit)];
      const range=finding&&writingFindingRange(result.document,finding);
      if(!range||!openDocumentMatches())return;
      const position=event.detail?editor.view.posAtCoords({left:event.clientX,top:event.clientY})?.pos:undefined;
      const point=Math.max(range.from,Math.min(range.to-1,position??range.from));
      const indexes=matchesAt(point);
      if(indexes.length)open(mark,indexes);
    };
    const keyboard=(event:KeyboardEvent)=>{
      if(event.defaultPrevented||event.isComposing||event.getModifierState?.('AltGraph')||
        !event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||event.key!=='Enter')return;
      if(!openDocumentMatches())return;
      const indexes=matchesAt(editor.state.selection.head);
      const mark=indexes.length?dom.querySelector<HTMLElement>(`[data-writing-hit="${indexes[0]}"]`):null;
      if(!mark)return;
      event.preventDefault();
      open(mark,indexes);
    };
    dom.addEventListener('click',click);
    dom.addEventListener('keydown',keyboard);
    return()=>{dom.removeEventListener('click',click);dom.removeEventListener('keydown',keyboard);};
  },[editor,result]);
  useEffect(()=>{
    if(!current)return;
    const dismiss=(event:Event)=>{
      if(event.target instanceof Node&&!panel.current?.contains(event.target)&&!anchor.current?.contains(event.target))close();
    };
    const scroll=(event:Event)=>{
      if(event.target instanceof Node&&panel.current?.contains(event.target))return;
      close();
    };
    document.addEventListener('pointerdown',dismiss);
    document.addEventListener('focusin',dismiss);
    window.addEventListener('scroll',scroll,true);
    return()=>{document.removeEventListener('pointerdown',dismiss);document.removeEventListener('focusin',dismiss);window.removeEventListener('scroll',scroll,true);};
  },[current]);
  return <>
    <div className="next-writing-status">
      {onToggleLive&&<button type="button" className="library-button" aria-label="Live writing feedback"
        aria-pressed={liveEnabled} aria-disabled={toggleDisabled} onClick={onToggleLive}>Live {liveEnabled?'On':'Off'}</button>}
      {notice&&<span role="status">{notice}</span>}
      {result?<button type="button" ref={button} className="library-button" aria-expanded={Boolean(current)}
        aria-haspopup="dialog" aria-keyshortcuts="Alt+Enter" onClick={()=>current?close(true):button.current&&open(button.current,result.lints.map((_,index)=>index))}>
        Writing · {result.lints.length} {result.lints.length===1?'finding':'findings'} in this paragraph
      </button>:<span role="status">{unavailable?'Live check unavailable':paused&&liveEnabled?'Live paused during review':checking?'Checking paragraph…':''}</span>}
    </div>
    {current&&position&&createPortal(<div ref={panel} className="library-popover next-writing-correction"
      role="dialog" aria-label="Writing suggestions" style={{position:'fixed',zIndex:85,
        left:position.left,top:position.top,width:position.width,maxHeight:position.maxHeight,
        transform:position.placement==='top'?'translateY(-100%)':undefined}}>
      <button type="button" className="browse-icon-button" onClick={()=>close(true)}>Close suggestions</button>
      {failure&&<p role="status">{failure}</p>}
      <ol>{current.indexes.map(index=>current.result.lints[index]).map((lint,index)=><li key={lint.id+':'+index}>
        <p><strong>{lint.kind} · {lint.problemText}</strong>{showExplanations&&` — ${lint.message}`}</p>
        {lint.suggestions.map((suggestion,index)=><button key={index} type="button" className="library-button"
          disabled={saving} onClick={()=>{
            if(!applyWritingSuggestion(editor,current.result.document,lint,suggestion)){setFailure('This suggestion no longer matches the note.');return;}
            close();
            focusWithoutScroll(editor.view.dom);
          }}>{suggestion.kind==='remove'?'Remove '+lint.problemText:
            suggestion.kind==='insertAfter'?'Insert '+suggestion.text+' after '+lint.problemText:
            'Replace '+lint.problemText+' with '+suggestion.text}</button>)}
        {noteId&&lint.contextHash&&<button type="button" className="library-button" disabled={saving}
          onClick={()=>void remember(lint)}>Ignore “{lint.problemText}” in this note</button>}
        {noteId&&/spell|typo/i.test(lint.kind)&&lint.problemText.length>0&&Array.from(lint.problemText).length<=128&&
          !/[\s\p{Cc}]/u.test(lint.problemText)&&(['personal','workspace'] as const).map(scope=>
            <button type="button" className="library-button" key={scope} disabled={saving}
              onClick={()=>void remember(lint,scope)}>Add “{lint.problemText}” to {scope} dictionary</button>)}
      </li>)}</ol>
    </div>,document.body)}
  </>;
}
