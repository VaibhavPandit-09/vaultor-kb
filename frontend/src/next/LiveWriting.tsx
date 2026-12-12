import {useEffect,useRef,useState} from 'react';
import {Extension,type Editor,type JSONContent} from '@tiptap/core';
import type {Node as ProseMirrorNode} from '@tiptap/pm/model';
import {Plugin,PluginKey,type Transaction} from '@tiptap/pm/state';
import {Decoration,DecorationSet} from '@tiptap/pm/view';
import {createPortal} from 'react-dom';
import AppModal from '../components/modals/AppModal';
import {checkWritingPage,liveWritingModes,stopWriting,type WritingLint,type WritingPreferences} from './writing';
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
          decorations.push(Decoration.inline(range.from,range.to,{class:decorationClass(lint.kind)}));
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
          idle=setTimeout(stop,releaseMs);
          if(ready)void run();
        }
      }
    };
    const schedule=()=>{
      const path=paragraphAtSelection(editor)?.path;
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
    editor.on('transaction',onTransaction);
    dom.addEventListener('compositionstart',onCompositionStart);
    dom.addEventListener('compositionend',onCompositionEnd);
    return()=>{
      live=false;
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

  return {result,unavailable};
}

export function LiveWritingFindings({editor,result,unavailable,showExplanations=true}:{
  editor:Editor;result?:LiveResult;unavailable:boolean;showExplanations?:boolean;
}){
  const [opened,setOpened]=useState<LiveResult>();
  const [failure,setFailure]=useState(false);
  if(!result)return unavailable?<p role="status" className="next-writing-status">Live writing check unavailable. Keep editing or try Review writing.</p>:null;
  const close=()=>setOpened(undefined);
  return <>
    <button type="button" className="library-button next-writing-status" onClick={()=>{setFailure(false);setOpened(result);}}>
      Writing · {result.lints.length} {result.lints.length===1?'finding':'findings'} in this paragraph
    </button>
    {opened===result&&createPortal(<AppModal open title="Current paragraph findings" onClose={close}>
      {failure&&<p role="status">This suggestion no longer matches the note. Edit the text directly or run another check.</p>}
      <ol>{result.lints.map(lint=><li key={lint.id}>
        <p><strong>{lint.kind} · {lint.problemText}</strong>{showExplanations&&` — ${lint.message}`}</p>
        {lint.suggestions.map((suggestion,index)=><button key={index} type="button" className="library-button"
          onClick={()=>{
            if(!applyWritingSuggestion(editor,result.document,lint,suggestion)){setFailure(true);return;}
            close();
            requestAnimationFrame(()=>{if(!editor.isDestroyed&&editor.isEditable)editor.view.focus();});
          }}>{suggestion.kind==='remove'?'Remove '+lint.problemText:
            suggestion.kind==='insertAfter'?'Insert '+suggestion.text+' after '+lint.problemText:
            'Replace '+lint.problemText+' with '+suggestion.text}</button>)}
      </li>)}</ol>
    </AppModal>,document.body)}
  </>;
}
