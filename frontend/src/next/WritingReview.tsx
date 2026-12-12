import {useEffect,useRef,useState} from 'react';
import type {Node as ProseMirrorNode} from '@tiptap/pm/model';
import {activeWritingParagraph,applyWritingSuggestion} from './writingSelection';
import type {Editor} from '@tiptap/core';
import {
  checkWritingPage,clearWritingIgnores,ignoreWritingFinding,stopWriting,writingDialects,
  type WritingDialect,type WritingLint,type WritingPreferences,
} from './writing';

const pageSize=50;
export default function WritingReview({editor,noteId,revision,preferences,locked=false}:{
  editor:Editor;noteId:string;revision:number;preferences?:WritingPreferences;locked?:boolean;
}){
  const [dialect,setDialect]=useState<WritingDialect>(preferences?.dialect??'american');
  const [findings,setFindings]=useState<WritingLint[]>();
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
      if(started.current)void stopWriting().catch(()=>{});
    };
  },[editor,noteId,revision]);
  useEffect(()=>{
    const invalidate=({transaction}:{transaction:{docChanged:boolean}})=>{
      if(!transaction.docChanged)return;
      request.current++;reviewed.current=undefined;
      setFindings(undefined);setMore(false);setOffset(0);setPending(false);
      setFeedback('The note changed. Run the review again.');
    };
    const composition=()=>invalidate({transaction:{docChanged:true}});
    const dom=editor.view.dom;
    editor.on('transaction',invalidate);
    dom.addEventListener('compositionstart',composition);
    return()=>{editor.off('transaction',invalidate);dom.removeEventListener('compositionstart',composition);};
  },[editor]);

  const review=async(chunkOffset:number,blockPath?:string)=>{
    if(locked||changingIgnore||editor.isDestroyed||editor.view.composing)return;
    const document=editor.state.doc;
    const current=++request.current;
    const isCurrent=()=>active.current&&current===request.current&&!editor.isDestroyed&&!editor.view.composing&&editor.state.doc===document;
    started.current=true;reviewed.current=undefined;setPending(true);setFeedback('');setFindings(undefined);
    try{
      const result=await checkWritingPage({noteId,documentRevision:revision,content:editor.getJSON(),dialect,
        chunkOffset,chunkLimit:pageSize,checkTables:preferences?.checkTables,checkHeadings:preferences?.checkHeadings,
        disabledRules:preferences?.disabledRules,...(blockPath===undefined?{}:{blockPaths:[blockPath]})},isCurrent);
      if(!isCurrent())return;
      if(!result){setFeedback('The review response no longer matches this note. Try again.');return;}
      reviewed.current=document;setFindings(result.lints);setMore(blockPath===undefined&&result.hasMore);setTruncated(result.truncated);setOffset(chunkOffset);
    }catch(error){if(isCurrent())setFeedback(String(error));}
    finally{if(isCurrent())setPending(false);}
  };

  const paragraph=activeWritingParagraph(editor);
  const apply=(lint:WritingLint,suggestion:WritingLint['suggestions'][number])=>{
    if(locked||changingIgnore||!reviewed.current||!applyWritingSuggestion(editor,reviewed.current,lint,suggestion)){
      setFeedback('This suggestion could not be applied safely. Check the note again or edit it directly.');
    }else setFeedback('Suggestion applied. Undo in the editor to revert it.');
  };
  const updateIgnores=async(lint?:WritingLint)=>{
    if(locked||pending||changingIgnore||editor.isDestroyed||editor.view.composing||
      (lint&&reviewed.current!==editor.state.doc))return;
    const current=request.current;
    setChangingIgnore(true);setFeedback('');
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
    {findings&&<><p role="status">{findings.length?findings.length+' findings in this section':'No findings in this section'}{truncated?' · results limited':''}</p>
      <ol>{findings.map((lint,index)=><li key={lint.id+':'+index}><strong>{lint.problemText}</strong> {preferences?.showExplanations!==false&&lint.message}{(lint.suggestions??[]).map((suggestion,i)=><button type="button" className="library-button" key={i}
        disabled={locked||changingIgnore} onClick={()=>apply(lint,suggestion)}>{suggestion.kind==='remove'?'Remove “'+lint.problemText+'”':
          suggestion.kind==='insertAfter'?'Insert “'+suggestion.text+'” after “'+lint.problemText+'”':'Replace “'+lint.problemText+'” with “'+suggestion.text+'”'}</button>)}{lint.contextHash&&<button type="button" className="library-button"
          disabled={locked||changingIgnore} onClick={()=>void updateIgnores(lint)}>Ignore “{lint.problemText}” in this note</button>}</li>)}</ol>
      {more&&<button type="button" className="library-button" disabled={locked||changingIgnore} onClick={()=>void review(offset+pageSize)}>Check next section</button>}
    </>}
  </div>;
}
