import type {Editor} from '@tiptap/core';
import {Mark,type Node as ProseMirrorNode} from '@tiptap/pm/model';
import {closeHistory} from '@tiptap/pm/history';
import type {WritingLint} from './writing';

export function activeWritingParagraph(editor:Editor):string|null {
  const {$head}=editor.state.selection;
  if($head.parent.type.name!=='paragraph')return null;
  return Array.from({length:$head.depth},(_,depth)=>$head.index(depth)).join('/');
}

function textAtPath(doc:ProseMirrorNode,path:string){
  if(!/^\d+(\/\d+)*$/.test(path))return null;
  let node=doc,position=-1;
  for(const index of path.split('/').map(Number)){
    if(!Number.isSafeInteger(index)||index>=node.childCount)return null;
    position++;
    for(let i=0;i<index;i++)position+=node.child(i).nodeSize;
    node=node.child(index);
  }
  return node.isText&&node.text?{text:node.text,position,marks:node.marks}:null;
}

const splitsSurrogate=(text:string,index:number)=>index>0&&index<text.length&&
  /[\uD800-\uDBFF]/.test(text[index-1])&&/[\uDC00-\uDFFF]/.test(text[index]);

export function applyWritingSuggestion(editor:Editor,snapshot:ProseMirrorNode,lint:WritingLint,
  suggestion:WritingLint['suggestions'][number]){
  if(editor.isDestroyed||!editor.isEditable||editor.view.composing||editor.state.doc!==snapshot||
    !lint.segments?.length)return false;
  const ranges:{from:number;to:number;marks:readonly Mark[]}[]=[];
  let actual='';
  for(const segment of lint.segments){
    if(!segment.nodePath.startsWith(lint.blockPath+'/'))return false;
    const found=textAtPath(snapshot,segment.nodePath);
    const {start,end}=segment.utf16Span;
    if(!found||!Number.isInteger(start)||!Number.isInteger(end)||start<0||start>=end||end>found.text.length||
      splitsSurrogate(found.text,start)||splitsSurrogate(found.text,end)||
      found.marks.some(mark=>mark.type.name==='code'||mark.type.name==='link'))return false;
    const text=found.text.slice(start,end);
    const from=found.position+start,to=found.position+end;
    if(text!==segment.text||(ranges.length&&ranges[ranges.length-1].to!==from))return false;
    ranges.push({from,to,marks:found.marks});
    actual+=text;
  }
  if(actual!==lint.problemText)return false;
  const first=ranges[0],last=ranges[ranges.length-1];
  const transaction=closeHistory(editor.state.tr);
  if(suggestion.kind==='remove')transaction.delete(first.from,last.to);
  else{
    if(!suggestion.text||/[\r\n\u0000]/.test(suggestion.text))return false;
    if(suggestion.kind==='replace'){
      if(!ranges.every(range=>Mark.sameSet(first.marks,range.marks)))return false;
      transaction.replaceWith(first.from,last.to,snapshot.type.schema.text(suggestion.text,first.marks));
    }else if(suggestion.kind==='insertAfter'){
      transaction.insert(last.to,snapshot.type.schema.text(suggestion.text,last.marks));
    }else return false;
  }
  if(!transaction.docChanged)return false;
  editor.view.dispatch(transaction);
  return editor.state.doc!==snapshot;
}
