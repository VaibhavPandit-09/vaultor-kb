import {Extension} from '@tiptap/core';
import {Plugin,PluginKey} from '@tiptap/pm/state';
import {Decoration,DecorationSet} from '@tiptap/pm/view';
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

function verifiedWritingRanges(snapshot:ProseMirrorNode,lint:WritingLint){
  if(!lint.segments?.length)return null;
  const ranges:{from:number;to:number;marks:readonly Mark[]}[]=[];
  let actual='';
  for(const segment of lint.segments){
    if(!segment.nodePath.startsWith(lint.blockPath+'/'))return null;
    const found=textAtPath(snapshot,segment.nodePath);
    const {start,end}=segment.utf16Span;
    if(!found||!Number.isInteger(start)||!Number.isInteger(end)||start<0||start>=end||end>found.text.length||
      splitsSurrogate(found.text,start)||splitsSurrogate(found.text,end)||
      found.marks.some(mark=>mark.type.name==='code'||mark.type.name==='link'))return null;
    const text=found.text.slice(start,end);
    const from=found.position+start,to=found.position+end;
    if(text!==segment.text||(ranges.length&&ranges[ranges.length-1].to!==from))return null;
    ranges.push({from,to,marks:found.marks});
    actual+=text;
  }
  if(actual!==lint.problemText)return null;
  return ranges;
}

export function writingFindingRange(snapshot:ProseMirrorNode,lint:WritingLint){
  const ranges=verifiedWritingRanges(snapshot,lint);
  return ranges&&{from:ranges[0].from,to:ranges[ranges.length-1].to};
}

const emphasisKey=new PluginKey<DecorationSet>('writingReviewEmphasis');

export const WritingReviewEmphasis=Extension.create({
  name:'writingReviewEmphasis',
  addProseMirrorPlugins(){
    return [new Plugin({
      key:emphasisKey,
      state:{
        init:()=>DecorationSet.empty,
        apply:(transaction,current)=>transaction.docChanged?DecorationSet.empty:
          transaction.getMeta(emphasisKey)??current,
      },
      props:{decorations:state=>emphasisKey.getState(state)},
    })];
  },
});

/** Review navigation decorates the verified text without moving the caret or entering history. */
export function emphasizeWritingRange(editor:Editor,range?:{from:number;to:number}){
  if(editor.isDestroyed||editor.view.composing)return;
  const {state,view}=editor;
  if(!range&&emphasisKey.getState(state)===DecorationSet.empty)return;
  const decorations=range?DecorationSet.create(state.doc,[
    Decoration.inline(range.from,range.to,{class:'next-writing-review-focus'}),
  ]):DecorationSet.empty;
  view.dispatch(state.tr.setMeta(emphasisKey,decorations).setMeta('addToHistory',false));
  if(range)view.dom.querySelector('.next-writing-review-focus')?.scrollIntoView?.({block:'nearest'});
}

export function applyWritingSuggestion(editor:Editor,snapshot:ProseMirrorNode,lint:WritingLint,
  suggestion:WritingLint['suggestions'][number]){
  if(editor.isDestroyed||!editor.isEditable||editor.view.composing||editor.state.doc!==snapshot)return false;
  const ranges=verifiedWritingRanges(snapshot,lint);
  if(!ranges)return false;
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
