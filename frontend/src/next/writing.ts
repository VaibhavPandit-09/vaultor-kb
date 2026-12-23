import {invoke} from '@tauri-apps/api/core';
import type {JSONContent} from '@tiptap/core';

export const writingDialects={
  american:'American English',british:'British English',australian:'Australian English',
  canadian:'Canadian English',indian:'Indian English',
} as const;
export const liveWritingModes={spellingOnly:'Spelling only',essential:'Essential',enhanced:'Enhanced'} as const;
export type LiveWritingMode=keyof typeof liveWritingModes;
export type WritingPreferences={
  mode?:'off'|LiveWritingMode|'reviewOnly';
  dialect?:WritingDialect;checkTables?:boolean;checkHeadings?:boolean;
  showExplanations?:boolean;disabledRules?:string[];
};
export const liveWritingEnabled=(preferences?:WritingPreferences)=>Object.hasOwn(liveWritingModes,preferences?.mode??'off');

export type WritingDialect=keyof typeof writingDialects;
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
let writingQueue=Promise.resolve();
const workerIdleMs=15_000;
let idleTimer:ReturnType<typeof setTimeout>|undefined;
let workerUsed=false;

// One native worker serves live and manual checks. Queue shutdown behind a
// running bounded check and check freshness before starting queued work.
function withWritingWorker<T>(run:()=>Promise<T>){
  const operation=writingQueue.then(run);
  writingQueue=operation.then(()=>{},()=>{});
  return operation;
}

export async function checkWritingPage(input:{
  noteId:string;documentRevision:number;content:JSONContent;dialect:WritingDialect;
  chunkOffset:number;chunkLimit:number;blockPaths?:string[];mode?:LiveWritingMode;
  checkTables?:boolean;checkHeadings?:boolean;disabledRules?:string[];
},isCurrent:()=>boolean){
  return withWritingWorker(async()=>{
    if(!isCurrent())return null;
    clearTimeout(idleTimer);
    workerUsed=true;
    const checkEpoch=++epoch;
    try{
      const result=await invoke<CheckResult>('writing',{request:{
        op:'check',mode:input.mode??'reviewOnly',note_id:input.noteId,document_revision:input.documentRevision,
        check_epoch:checkEpoch,content:input.content,dialect:input.dialect,
        chunk_offset:input.chunkOffset,chunk_limit:input.chunkLimit,
        check_tables:input.checkTables??true,check_headings:input.checkHeadings??true,
        disabled_rules:input.disabledRules??[],
        ...(input.blockPaths&&{block_paths:input.blockPaths}),
      }});
      return isCurrent()&&result.noteId===input.noteId&&result.documentRevision===input.documentRevision&&
        result.checkEpoch===checkEpoch?result:null;
    }finally{
      idleTimer=setTimeout(()=>void stopWriting().catch(()=>{}),workerIdleMs);
    }
  });
}

export function stopWriting(){
  return withWritingWorker(async()=>{
    clearTimeout(idleTimer);
    if(!workerUsed)return;
    await invoke('writing',{request:{op:'shutdown'}});
    workerUsed=false;
  });
}

export type DictionaryScope='workspace'|'personal';

export async function listWritingWords(scope:DictionaryScope){
  const result=await invoke<{words:string[]}>('writing',{request:{op:'dictionaryList',scope}});
  return result.words;
}

export async function changeWritingWord(scope:DictionaryScope,word:string,op:'dictionaryAdd'|'dictionaryRemove'){
  await invoke('writing',{request:{op,scope,word}});
}

export async function ignoreWritingFinding(noteId:string,contextHash:string){
  await invoke('writing',{request:{op:'ignoreLint',resource_id:noteId,context_hash:contextHash}});
}

export async function clearWritingIgnores(noteId:string){
  await invoke('writing',{request:{op:'clearIgnored',resource_id:noteId}});
}
