import {useEffect,useRef,useState} from 'react';
import type {Node as ProseMirrorNode} from '@tiptap/pm/model';
import {activeWritingParagraph,applyWritingSuggestion} from './writingSelection';
import type {Editor} from '@tiptap/core';
import {createPortal} from 'react-dom';
import AppModal from '../components/modals/AppModal';
import {checkWritingPage,stopWriting,type WritingDialect,type WritingLint} from './writing';

const pageSize=50;
export default function WritingReview({editor,noteId,revision,close}:{
  editor:Editor;noteId:string;revision:number;close:()=>void;
}){
  const [dialect,setDialect]=useState<WritingDialect>('american');
  const [findings,setFindings]=useState<WritingLint[]>();
  const [more,setMore]=useState(false);
  const reviewed=useRef<ProseMirrorNode|undefined>(undefined);
  const [truncated,setTruncated]=useState(false);
  const [offset,setOffset]=useState(0);
  const [pending,setPending]=useState(false);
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
    if(editor.isDestroyed||editor.view.composing)return;
    const document=editor.state.doc;
    const current=++request.current;
    const isCurrent=()=>active.current&&current===request.current&&!editor.isDestroyed&&!editor.view.composing&&editor.state.doc===document;
    started.current=true;reviewed.current=undefined;setPending(true);setFeedback('');setFindings(undefined);
    try{
      const result=await checkWritingPage({noteId,documentRevision:revision,content:editor.getJSON(),dialect,
        chunkOffset,chunkLimit:pageSize,...(blockPath===undefined?{}:{blockPaths:[blockPath]})},isCurrent);
      if(!isCurrent())return;
      if(!result){setFeedback('The review response no longer matches this note. Try again.');return;}
      reviewed.current=document;setFindings(result.lints);setMore(blockPath===undefined&&result.hasMore);setTruncated(result.truncated);setOffset(chunkOffset);
    }catch(error){if(isCurrent())setFeedback(String(error));}
    finally{if(isCurrent())setPending(false);}
  };

  const paragraph=activeWritingParagraph(editor);
  const apply=(lint:WritingLint,suggestion:WritingLint['suggestions'][number])=>{
    if(!reviewed.current||!applyWritingSuggestion(editor,reviewed.current,lint,suggestion)){
      setFeedback('This suggestion could not be applied safely. Check the note again or edit it directly.');
    }else setFeedback('Suggestion applied. Undo in the editor to revert it.');
  };
  return createPortal(<AppModal open title="Review writing" description="Run an on-demand check of this managed note." onClose={close}>
    <label>Dictionary dialect <select aria-label="Dictionary dialect" disabled={pending} value={dialect} onChange={event=>{
      setDialect(event.target.value as WritingDialect);setFindings(undefined);setMore(false);setOffset(0);setFeedback('');
    }}>
      <option value="american">American English</option><option value="british">British English</option>
      <option value="australian">Australian English</option><option value="canadian">Canadian English</option>
      <option value="indian">Indian English</option>
    </select></label>
    <button type="button" className="library-button" disabled={pending} onClick={()=>void review(0)}>Check note</button>
    <button type="button" className="library-button" disabled={pending||paragraph===null} onClick={()=>{
      const path=activeWritingParagraph(editor);if(path!==null)void review(0,path);
    }}>Check current paragraph</button>
    {pending&&<p role="status">Checking writing…</p>}
    {feedback&&<p role="status">{feedback}</p>}
    {findings&&<><p role="status">{findings.length?findings.length+' findings in this section':'No findings in this section'}{truncated?' · results limited':''}</p>
      <ol>{findings.map((lint,index)=><li key={lint.id+':'+index}><strong>{lint.problemText}</strong> {lint.message}{(lint.suggestions??[]).map((suggestion,i)=><button type="button" className="library-button" key={i}
        onClick={()=>apply(lint,suggestion)}>{suggestion.kind==='remove'?'Remove “'+lint.problemText+'”':
          suggestion.kind==='insertAfter'?'Insert “'+suggestion.text+'” after “'+lint.problemText+'”':'Replace “'+lint.problemText+'” with “'+suggestion.text+'”'}</button>)}</li>)}</ol>
      {more&&<button type="button" className="library-button" onClick={()=>void review(offset+pageSize)}>Check next section</button>}
    </>}
  </AppModal>,document.body);
}
