import {useEffect,useRef,useState} from 'react';
import type {Node as ProseMirrorNode} from '@tiptap/pm/model';
import {activeWritingParagraph,applyWritingSuggestion,emphasizeWritingRange,writingFindingRange} from './writingSelection';
import type {Editor} from '@tiptap/core';
import {
  checkWritingPage,clearWritingIgnores,ignoreWritingFinding,stopWriting,writingDialects,
  type WritingDialect,type WritingLint,type WritingPreferences,
} from './writing';

const pageSize=50;
const categories=['All','Spelling','Grammar','Style'] as const;
type Category=typeof categories[number];
const categoryOf=(kind:string):Exclude<Category,'All'>=>/spell|typo/i.test(kind)?'Spelling':
  /style|readab|wordiness|redundancy/i.test(kind)?'Style':'Grammar';
export default function WritingReview({editor,noteId,revision,preferences,locked=false}:{
  editor:Editor;noteId:string;revision:number;preferences?:WritingPreferences;locked?:boolean;
}){
  const [dialect,setDialect]=useState<WritingDialect>(preferences?.dialect??'american');
  const [findings,setFindings]=useState<WritingLint[]>();
  const [category,setCategory]=useState<Category>('All');
  const [selected,setSelected]=useState<number>();
  const emphasis=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const clearEmphasis=()=>{clearTimeout(emphasis.current);emphasizeWritingRange(editor);};
  const refresh=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const lastCheck=useRef<{offset:number;blockPath?:string}|undefined>(undefined);
  const latestRevision=useRef(revision);
  latestRevision.current=revision;
  const lock=useRef(locked);
  lock.current=locked;
  const [more,setMore]=useState(false);
  const reviewed=useRef<ProseMirrorNode|undefined>(undefined);
  const [truncated,setTruncated]=useState(false);
  const [offset,setOffset]=useState(0);
  const [pending,setPending]=useState(false);
  const [changingIgnore,setChangingIgnore]=useState(false);
  const [feedback,setFeedback]=useState('');
  const active=useRef(false);
  const started=useRef(false);
  const request=useRef(0);
  useEffect(()=>{
    active.current=true;
    return()=>{
      active.current=false;
      request.current++;
      clearTimeout(refresh.current);
      clearTimeout(emphasis.current);emphasizeWritingRange(editor);
      if(started.current)void stopWriting().catch(()=>{});
    };
  },[editor,noteId]);
  useEffect(()=>{
    const invalidate=({transaction}:{transaction:{docChanged:boolean}})=>{
      if(!transaction.docChanged)return;
      clearTimeout(refresh.current);
      clearTimeout(emphasis.current);
      request.current++;reviewed.current=undefined;
      setSelected(undefined);
      setFindings(undefined);setMore(false);setOffset(0);setPending(false);
      setFeedback('The note changed. Run the review again.');
    };
    const dom=editor.view.dom;
    const composition=()=>{
      dom.setAttribute('data-review-composing','');
      invalidate({transaction:{docChanged:true}});
    };
    const composed=()=>queueMicrotask(()=>{
      if(editor.isDestroyed||editor.view.composing)return;
      emphasizeWritingRange(editor);
      dom.removeAttribute('data-review-composing');
    });
    editor.on('transaction',invalidate);
    dom.addEventListener('compositionstart',composition);
    dom.addEventListener('compositionend',composed);
    return()=>{
      editor.off('transaction',invalidate);dom.removeEventListener('compositionstart',composition);
      dom.removeEventListener('compositionend',composed);
      if(editor.view.composing)dom.addEventListener('compositionend',composed,{once:true});
      else dom.removeAttribute('data-review-composing');
    };
  },[editor]);

  const review=async(chunkOffset:number,blockPath?:string)=>{
    if(lock.current||changingIgnore||editor.isDestroyed||editor.view.composing)return;
    clearTimeout(refresh.current);
    clearEmphasis();setSelected(undefined);
    lastCheck.current={offset:chunkOffset,blockPath};
    const document=editor.state.doc;
    const current=++request.current;
    const isCurrent=()=>active.current&&current===request.current&&!lock.current&&!editor.isDestroyed&&!editor.view.composing&&editor.state.doc===document;
    started.current=true;reviewed.current=undefined;setPending(true);setFeedback('');setFindings(undefined);
    try{
      const result=await checkWritingPage({noteId,documentRevision:latestRevision.current,content:editor.getJSON(),dialect,
        chunkOffset,chunkLimit:pageSize,checkTables:preferences?.checkTables,checkHeadings:preferences?.checkHeadings,
        disabledRules:preferences?.disabledRules,...(blockPath===undefined?{}:{blockPaths:[blockPath]})},isCurrent);
      if(!isCurrent())return;
      if(!result){setFeedback('The review response no longer matches this note. Try again.');return;}
      reviewed.current=document;setFindings(result.lints);setMore(blockPath===undefined&&result.hasMore);setTruncated(result.truncated);setOffset(chunkOffset);
    }catch(error){if(isCurrent())setFeedback(String(error));}
    finally{if(active.current&&current===request.current)setPending(false);}
  };

  const paragraph=activeWritingParagraph(editor);
  const visible=findings?.filter(lint=>category==='All'||categoryOf(lint.kind)===category)??[];
  const reveal=(lint:WritingLint,index:number)=>{
    if(!reviewed.current||editor.isDestroyed||editor.view.composing||editor.state.doc!==reviewed.current)return;
    const range=writingFindingRange(reviewed.current,lint);
    if(!range)return;
    clearTimeout(emphasis.current);
    editor.view.dom.removeAttribute('data-review-composing');
    emphasizeWritingRange(editor,range);
    emphasis.current=setTimeout(()=>emphasizeWritingRange(editor),3200);
    setSelected(index);
  };
  const navigate=(direction:number)=>{
    if(!visible.length)return;
    const index=selected===undefined?(direction>0?0:visible.length-1):(selected+direction+visible.length)%visible.length;
    reveal(visible[index],index);
  };
  const apply=(lint:WritingLint,suggestion:WritingLint['suggestions'][number])=>{
    if(locked||changingIgnore||!reviewed.current||!applyWritingSuggestion(editor,reviewed.current,lint,suggestion)){
      setFeedback('This suggestion could not be applied safely. Check the note again or edit it directly.');
    }else{
      setFeedback('Suggestion applied. Undo in the editor to revert it.');
      const scope=lastCheck.current;
      if(scope)refresh.current=setTimeout(()=>void review(scope.offset,scope.blockPath),350);
    }
  };
  const updateIgnores=async(lint?:WritingLint)=>{
    if(locked||pending||changingIgnore||editor.isDestroyed||editor.view.composing||
      (lint&&reviewed.current!==editor.state.doc))return;
    const current=request.current;
    clearEmphasis();setSelected(undefined);setChangingIgnore(true);setFeedback('');
    try {
      if(lint)await ignoreWritingFinding(noteId,lint.contextHash);
      else await clearWritingIgnores(noteId);
      if(!active.current||current!==request.current)return;
      if(lint)setFindings(items=>items?.filter(item=>item.contextHash!==lint.contextHash));
      else {
        reviewed.current=undefined;setFindings(undefined);setMore(false);setOffset(0);
      }
      setFeedback(lint?'Finding ignored in this note.':'Ignored findings cleared. Run the review again.');
    }catch(error){if(active.current&&current===request.current)setFeedback(String(error));}
    finally{if(active.current)setChangingIgnore(false);}
  };
  return <div className="next-inspector-review">
    <p>Run an on-demand check of this managed note.</p>
    <div className="next-inspector-review-actions">
    <label>Dictionary dialect <select aria-label="Dictionary dialect" disabled={locked||pending||changingIgnore} value={dialect} onChange={event=>{
      clearTimeout(refresh.current);clearEmphasis();
      request.current++;reviewed.current=undefined;setSelected(undefined);
      setDialect(event.target.value as WritingDialect);setFindings(undefined);setMore(false);setOffset(0);setFeedback('');
    }}>
      {Object.entries(writingDialects).map(([key,label])=><option key={key} value={key}>{label}</option>)}
    </select></label>
    <button type="button" className="library-button" disabled={locked||pending||changingIgnore} onClick={()=>void review(0)}>Check note</button>
    <button type="button" className="library-button" disabled={locked||pending||changingIgnore||paragraph===null} onClick={()=>{
      const path=activeWritingParagraph(editor);if(path!==null)void review(0,path);
    }}>Check current paragraph</button>
    <button type="button" className="library-button" disabled={locked||pending||changingIgnore}
      onClick={()=>void updateIgnores()}>Clear ignored findings for this note</button>
    </div>
    {pending&&<p role="status">Checking writing…</p>}
    {feedback&&<p role="status">{feedback}</p>}
    {findings&&<><p role="status">{visible.length?visible.length+' findings in this section':'No findings in this section'}{truncated?' · results limited':''}</p>
      <div className="next-inspector-review-actions">
        <label>Category <select aria-label="Finding category" value={category} onChange={event=>{setCategory(event.target.value as Category);setSelected(undefined);clearEmphasis();}}>
          {categories.map(value=><option key={value}>{value}</option>)}
        </select></label>
        <button type="button" className="library-button" disabled={!visible.length} onClick={()=>navigate(-1)}>Previous finding</button>
        <button type="button" className="library-button" disabled={!visible.length} onClick={()=>navigate(1)}>Next finding</button>
      </div>
      <ol>{visible.map((lint,index)=><li key={lint.id+':'+index} data-current={selected===index}>
        <button type="button" className="library-button" aria-current={selected===index} onClick={()=>reveal(lint,index)}>{lint.problemText}</button> {preferences?.showExplanations!==false&&lint.message}{(lint.suggestions??[]).map((suggestion,i)=><button type="button" className="library-button" key={i}
        disabled={locked||changingIgnore} onClick={()=>apply(lint,suggestion)}>{suggestion.kind==='remove'?'Remove “'+lint.problemText+'”':
          suggestion.kind==='insertAfter'?'Insert “'+suggestion.text+'” after “'+lint.problemText+'”':'Replace “'+lint.problemText+'” with “'+suggestion.text+'”'}</button>)}{lint.contextHash&&<button type="button" className="library-button"
          disabled={locked||changingIgnore} onClick={()=>void updateIgnores(lint)}>Ignore “{lint.problemText}” in this note</button>}</li>)}</ol>
      {more&&<button type="button" className="library-button" disabled={locked||changingIgnore} onClick={()=>void review(offset+pageSize)}>Check next section</button>}
    </>}
  </div>;
}
