import {invoke} from '@tauri-apps/api/core';
import type {JSONContent} from '@tiptap/core';

export type WritingDialect='american'|'british'|'australian'|'canadian'|'indian';
export type WritingLint={
  id:string;rule:string;kind:string;message:string;blockPath:string;nodePath:string;
  utf16Span:{start:number;end:number};
  segments:{nodePath:string;utf16Span:{start:number;end:number};text:string}[];
  problemText:string;contextHash:string;suggestions:{kind:'replace'|'remove'|'insertAfter';text:string}[];
};
type CheckResult={
  noteId:string;documentRevision:number;checkEpoch:number;truncated:boolean;hasMore:boolean;lints:WritingLint[];
};
let epoch=0;

export async function checkWritingPage(input:{
  noteId:string;documentRevision:number;content:JSONContent;dialect:WritingDialect;
  chunkOffset:number;chunkLimit:number;blockPaths?:string[];
},isCurrent:()=>boolean){
  const checkEpoch=++epoch;
  const result=await invoke<CheckResult>('writing',{request:{
    op:'check',mode:'reviewOnly',note_id:input.noteId,document_revision:input.documentRevision,
    check_epoch:checkEpoch,content:input.content,dialect:input.dialect,
    chunk_offset:input.chunkOffset,chunk_limit:input.chunkLimit,
    ...(input.blockPaths&&{block_paths:input.blockPaths}),
  }});
  return isCurrent()&&result.noteId===input.noteId&&result.documentRevision===input.documentRevision&&
    result.checkEpoch===checkEpoch?result:null;
}

export async function stopWriting(){
  await invoke('writing',{request:{op:'shutdown'}});
}
