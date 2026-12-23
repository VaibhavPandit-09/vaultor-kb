import type {Editor} from '@tiptap/core';
import {closeHistory} from '@tiptap/pm/history';
import {Fragment,type Node,type ResolvedPos} from '@tiptap/pm/model';
import {NodeSelection,Selection,TextSelection,type EditorState} from '@tiptap/pm/state';
import {TableMap} from '@tiptap/pm/tables';

import {delimited,tableRows} from '../components/editor/TableWorkspace';
import {tableRowsContent} from './editorFileContent';

const lists = ['orderedList','bulletList','taskList'] as const;
type ListKind = typeof lists[number];
export type Conversion = ListKind|'paragraphs'|'blockquote'|'split'|'join'|'codeBlock'|'tableToTsv'|`heading${1|2|3|4|5|6}`;
export const conversionActions: {kind:Conversion;label:string}[] = [
  {kind:'orderedList',label:'Numbered list'},
  {kind:'bulletList',label:'Bulleted list'},
  {kind:'taskList',label:'Checklist'},
  {kind:'paragraphs',label:'Paragraphs (whole blocks or items)'},
  {kind:'blockquote',label:'Quote (whole blocks)'},
  ...([1,2,3,4,5,6] as const).map(level=>({kind:`heading${level}` as const,label:`Heading ${level} (whole blocks)`})),
  {kind:'split',label:'Split explicit lines'},
  {kind:'join',label:'Join selected lines'},
  {kind:'codeBlock',label:'Code block'},
  {kind:'tableToTsv',label:'Table to TSV (whole table)'},
];

export type ConversionPlan = {
  from:number;to:number;nodes:Fragment;
  // Positions relative to the beginning of the replacement.
  selection:[number,number];
  warning?:string;
};
const size = (nodes:Node[]) => nodes.reduce((sum,node)=>sum+node.nodeSize,0);
const isList = (node:Node) => lists.some(name=>node.type.name===name);
const isListKind = (kind:Conversion):kind is ListKind => lists.some(name=>kind===name);
const isProse = (node:Node) => node.type.name==='paragraph'||node.type.name==='heading';

function section(parent:Node, start:number, first:number, last:number, middle:Node[], before:Node[]=[], after:Node[]=[], selection?:[number,number]):ConversionPlan|null {
  const replacement = Fragment.fromArray([...before,...middle,...after]);
  if(!middle.length||!parent.canReplace(first,last+1,replacement))return null;
  let from=start, to=start;
  parent.forEach((node,offset,index)=>{
    if(index===first)from=start+offset;
    if(index===last)to=start+offset+node.nodeSize;
  });
  if(parent.content.cut(from-start,to-start).eq(replacement))return null;
  return {from,to,nodes:replacement,selection:selection??[size(before),size(before)+size(middle)]};
}

function nearestSharedList($from:ResolvedPos,$to:ResolvedPos){
  for(let depth=Math.min($from.depth,$to.depth)-1;depth>0;depth--){
    if($from.node(depth)===$to.node(depth)&&$from.start(depth)===$to.start(depth)&&isList($from.node(depth)))return depth;
  }
  return 0;
}

function convertItems(state:EditorState, kind:ListKind|'paragraphs', depth:number):ConversionPlan|null {
  const {$from,$to,from,to}=state.selection;
  const list=$from.node(depth), container=$from.node(depth-1), index=$from.index(depth-1);
  const first=$from.index(depth),end=$to.index(depth);
  // A selection ending at the next item's first text position only touches its boundary.
  const trailingBoundary=first<end&&$to.depth===depth+2&&$to.index(depth+1)===0&&$to.parentOffset===0;
  const last=trailingBoundary?end-1:end;
  if(list.type.name===kind)return null;
  const items=list.content.content.slice(first,last+1);
  const wrap=(from:number,to:number)=>{
    if(from>=to)return [];
    const attrs=list.type.name==='orderedList'?{...list.attrs,start:Number(list.attrs.start)+from}:list.attrs;
    return [list.type.createChecked(attrs,list.content.content.slice(from,to))];
  };
  const before=wrap(0,first),after=wrap(last+1,list.childCount);
  const prose=kind==='paragraphs';
  const target=state.schema.nodes[kind],item=state.schema.nodes[kind==='taskList'?'taskItem':'listItem'];
  if(!prose&&(!target||!item||items.some(node=>!item.validContent(node.content))))return null;
  const middle=prose?items.flatMap(node=>[...node.content.content]):[
    target.createChecked(null,items.map(node=>item.createChecked(null,node.content))),
  ];
  // Preserve exact character selection when converting the item type. The
  // replacement item nodes keep the original nested blocks and node sizes.
  const itemStart=$from.start(depth)+size(list.content.content.slice(0,first));
  const selectionEnd=trailingBoundary?$to.before(depth+1):to;
  const selection:[number,number]|undefined=prose?undefined:[
    size(before)+1+from-itemStart,size(before)+1+selectionEnd-itemStart,
  ];
  const plan=section(container,$from.start(depth-1),index,index,middle,before,after,selection);
  if(plan&&items.some(node=>node.type.name==='taskItem'&&node.attrs.checked)){
    plan.warning='Checked states on the selected checklist items will be removed. Nested items keep their current type and state.';
  } else if(plan&&first===0&&list.type.name==='orderedList'&&list.attrs.start!==1){
    plan.warning='The custom starting number on the selected list will be changed or removed.';
  }
  return plan;
}

function explicitLines(content:Fragment):Fragment[] {
  const lines:Fragment[]=[];
  let start=0;
  const breakAt=(from:number,end:number)=>{
    lines.push(content.cut(start,from));
    start=end;
  };
  content.forEach((node,offset)=>{
    if(node.type.name==='hardBreak')breakAt(offset,offset+node.nodeSize);
    for(const newline of node.text?.matchAll(/\r\n|[\r\n]/g)??[]){
      const from=offset+newline.index;
      breakAt(from,from+newline[0].length);
    }
  });
  lines.push(content.cut(start));
  return lines;
}

// Prose transformations only cross sibling text blocks. A trailing endpoint
// at the beginning of the following block does not consume that block.
function selectedProse(state:EditorState,includeTrailingBoundary=false){
  const selection=state.selection;
  if(!(selection instanceof TextSelection)||selection.empty)return null;
  const {$from,$to}=selection;
  if(!$from.depth||$from.depth!==$to.depth)return null;
  const parentDepth=$from.depth-1;
  if($from.start(parentDepth)!==$to.start(parentDepth)||$from.node(parentDepth)!==$to.node(parentDepth))return null;
  const parent=$from.node(parentDepth),start=$from.start(parentDepth);
  const first=$from.index(parentDepth),end=$to.index(parentDepth);
  const last=!includeTrailingBoundary&&first!==end&&$to.parentOffset===0?end-1:end;
  const blocks=parent.content.content.slice(first,last+1);
  if(!blocks.every(isProse))return null;
  return {parent,start,first,last,blocks,
    fragments:blocks.map((block,index)=>block.content.cut(
      index===0?$from.parentOffset:0,index===blocks.length-1&&last===end?$to.parentOffset:block.content.size)),
    retainedBefore:blocks[0].content.cut(0,$from.parentOffset),
    retainedAfter:last===end?blocks[blocks.length-1].content.cut($to.parentOffset):Fragment.empty};
}
type ProseRange=NonNullable<ReturnType<typeof selectedProse>>;
function replaceProse(range:ProseRange,middle:Node[]){
  const {parent,start,first,last,blocks,retainedBefore,retainedAfter}=range;
  return section(parent,start,first,last,middle,
    retainedBefore.size?[blocks[0].copy(retainedBefore)]:[],
    retainedAfter.size?[blocks[blocks.length-1].copy(retainedAfter)]:[]);
}
function proseToParagraphs(state:EditorState,range:ProseRange):ConversionPlan|null {
  const {parent,start,first,last,blocks}=range;
  const paragraph=state.schema.nodes.paragraph;
  if(!paragraph||blocks.some(node=>!paragraph.validContent(node.content)))return null;
  const middle=blocks.map(node=>node.type===paragraph?node:paragraph.createChecked(node.attrs,node.content));
  const {$from,from,to}=state.selection;
  const selection:[number,number]=[from-$from.before(),Math.min(to-$from.before(),size(blocks)-1)];
  if(parent.type.name!=='blockquote')return section(parent,start,first,last,middle,[],[],selection);

  // Lift only the selected quote blocks and keep the untouched material quoted.
  const depth=$from.depth-1,container=$from.node(depth-1),index=$from.index(depth-1);
  const before=first===0?[]:[parent.copy(Fragment.fromArray(parent.content.content.slice(0,first)))];
  const after=last===parent.childCount-1?[]:[parent.copy(Fragment.fromArray(parent.content.content.slice(last+1)))];
  const offset=size(before);
  return section(container,$from.start(depth-1),index,index,middle,before,after,[offset+selection[0],offset+selection[1]]);
}
function proseText(fragments:Fragment[]){
  if(fragments.some(fragment=>fragment.content.some(node=>!node.isText&&node.type.name!=='hardBreak')))return null;
  return fragments.map(fragment=>fragment.textBetween(0,fragment.size,'', '\n')).join('\n');
}
export function selectedTableText(state:EditorState) {
  const range=selectedProse(state);
  if(!range||range.parent!==state.doc||!state.schema.nodes.table)return null;
  const text=proseText(range.fragments);
  return text?.trim()?text:null;
}
export function planTableConversion(state:EditorState,rows:string[][],width:number,header:boolean):ConversionPlan|null {
  const range=selectedProse(state);
  if(!range||!selectedTableText(state))return null;
  const table=state.schema.nodeFromJSON(tableRowsContent(rows,width,header)[0]);
  table.check();
  return replaceProse(range,[table]);
}

function selectedTable(state:EditorState){
  const {selection,doc}=state;
  if(selection instanceof NodeSelection&&selection.node.type.name==='table')return selection.$from.depth===0?selection.$from.index():null;
  const {$from,$to}=selection;
  if(!$from.depth||!$to.depth||$from.index(0)!==$to.index(0))return null;
  const index=$from.index(0);
  return doc.maybeChild(index)?.type.name==='table'?index:null;
}
function planTableToTsv(state:EditorState):ConversionPlan|null {
  const index=selectedTable(state),paragraph=state.schema.nodes.paragraph;
  if(index===null||!paragraph)return null;
  const table=state.doc.child(index);
  // Nested objects and merged cells have no lossless rectangular text representation.
  if(TableMap.get(table).problems||table.content.content.some(row=>row.content.content.some(cell=>cell.attrs.colspan!==1||cell.attrs.rowspan!==1||
    cell.content.content.some(block=>!isProse(block)||proseText([block.content])===null))))return null;
  const text=delimited(tableRows(table),'\t');
  const plan=section(state.doc,0,index,index,[paragraph.createChecked(null,text?state.schema.text(text):undefined)]);
  if(plan)plan.warning='This replaces the whole table, including any filtered-out rows, with TSV text. Table formatting, header styling, cell marks and any table-source link will be removed. Source files stay unchanged.';
  return plan;
}

export function planConversion(state:EditorState,kind:Conversion):ConversionPlan|null {
  if(kind==='tableToTsv')return planTableToTsv(state);
  const selection=state.selection;
  if(!(selection instanceof TextSelection)||selection.empty)return null;
  const {$from,$to} = selection;
  const depth=nearestSharedList($from,$to);
  if(depth&&isListKind(kind))return convertItems(state,kind,depth);
  const range=selectedProse(state,kind==='join'||kind==='codeBlock');
  if(kind==='paragraphs'){
    if(depth&&range?.parent.type.name!=='blockquote')return convertItems(state,kind,depth);
    return range?proseToParagraphs(state,range):null;
  }
  if(!range)return null;
  const {parent,start,first,last,blocks,fragments,retainedBefore,retainedAfter}=range;
  if(kind==='codeBlock'){
    const code=state.schema.nodes.codeBlock,text=proseText(fragments);
    if(!code||!text)return null;
    const plan=replaceProse(range,[code.createChecked(null,state.schema.text(text))]);
    if(plan)plan.warning='Code keeps spaces, tabs and line breaks. Selected formatting, links and highlights will be removed.';
    return plan;
  }
  const paragraph=state.schema.nodes.paragraph;
  if(!paragraph)return null;

  if(kind.startsWith('heading')){
    const heading=state.schema.nodes.heading;
    if(!heading||blocks.some(node=>!heading.validContent(node.content)))return null;
    const from=selection.from-$from.before(), to=Math.min(selection.to-$from.before(),size(blocks)-1);
    return section(parent,start,first,last,blocks.map(node=>heading.createChecked({level:Number(kind.slice(-1))},node.content)),[],[],[from,to]);
  }
  if(kind==='blockquote'){
    const quote=state.schema.nodes.blockquote, content=Fragment.fromArray(blocks);
    if(!quote?.validContent(content)||parent.type.name==='blockquote')return null;
    return section(parent,start,first,last,[quote.createChecked(null,content)],[],[],
      [1+selection.from-$from.before(),1+Math.min(selection.to-$from.before(),size(blocks)-1)]);
  }

  const pieces=fragments.flatMap(explicitLines);
  if(kind==='join'){
    if(pieces.length<2||blocks.some(block=>!block.sameMarkup(blocks[0])))return null;
    const content=pieces.reduce((value,piece,index)=>{
      if(!index)return retainedBefore.append(piece);
      const line=index===pieces.length-1?piece.append(retainedAfter):piece;
      const gap=value.size&&line.size&&!/\s$/.test(value.lastChild?.text??'')&&!/^\s/.test(line.firstChild?.text??'');
      return value.append(gap?Fragment.from(state.schema.text(' ')):Fragment.empty).append(line);
    },Fragment.empty);
    if(!blocks[0].type.validContent(content))return null;
    return section(parent,start,first,last,[blocks[0].copy(content)],[],[],
      [1+retainedBefore.size,1+content.size-retainedAfter.size]);
  }
  if(kind==='split'){
    if(pieces.length<2||blocks.length!==1)return null;
    const lines=pieces.map((piece,index)=>index===0?retainedBefore.append(piece):
      index===pieces.length-1?piece.append(retainedAfter):piece);
    if(lines.some(line=>!blocks[0].type.validContent(line)))return null;
    const result=lines.map(line=>blocks[0].copy(line));
    return section(parent,start,first,last,result,[],[],
      [1+retainedBefore.size,size(result)-1-retainedAfter.size]);
  }
  if(!isListKind(kind))return null;
  const target=state.schema.nodes[kind],item=state.schema.nodes[kind==='taskList'?'taskItem':'listItem'];
  const nonEmpty=pieces.filter(line=>line.content.some(node=>!node.isText||Boolean(node.text?.trim())));
  if(!target||!item||!nonEmpty.length||nonEmpty.some(line=>!paragraph.validContent(line)))return null;
  const paragraphs=nonEmpty.map(line=>paragraph.createChecked(null,line));
  if(paragraphs.some(node=>!item.validContent(Fragment.from(node))))return null;
  const items=Fragment.fromArray(paragraphs.map(node=>item.createChecked(null,node)));
  if(!target.validContent(items))return null;
  return replaceProse(range,[target.createChecked(null,items)]);
}

export function applyConversion(editor:Editor,plan:ConversionPlan):boolean {
  if(!editor.isEditable||editor.view.composing)return false;
  const {state,view}=editor;
  const tr=state.tr.replaceWith(plan.from,plan.to,plan.nodes);
  const [start,end]=plan.selection.map(pos=>tr.doc.resolve(plan.from+pos));
  const first=Selection.findFrom(start,1,true),last=Selection.findFrom(end,-1,true);
  if(!first||!last||first.from>last.to||first.from>end.pos||last.to<start.pos)return false;
  const backward=state.selection.anchor>state.selection.head;
  tr.setSelection(TextSelection.create(tr.doc,backward?last.to:first.from,backward?first.from:last.to));
  view.dispatch(closeHistory(tr).scrollIntoView());
  view.dispatch(closeHistory(view.state.tr));
  view.focus();
  return true;
}

export const textTransforms = [
  {kind:'upper',label:'UPPERCASE'},
  {kind:'lower',label:'lowercase'},
  {kind:'trim',label:'Trim surrounding spaces'},
  {kind:'formatting',label:'Remove formatting'},
] as const;
export type TextTransform=(typeof textTransforms)[number]['kind'];
const visualMarks=new Set(['bold','italic','underline','strike','code','textStyle','subscript','superscript']);

function changeCase(fragment:Fragment,kind:'upper'|'lower',state:EditorState){
  const convert=(value:string)=>kind==='upper'?value.toUpperCase():value.toLowerCase();
  const result:Node[]=[];
  let textNodes:Node[]=[];
  const flush=()=>{
    const converted=convert(textNodes.map(node=>node.text).join(''));
    let offset=0;
    for(const node of textNodes){
      const units=convert(node.text!).length;
      result.push(state.schema.text(converted.slice(offset,offset+units),node.marks));
      offset+=units;
    }
    textNodes=[];
  };
  fragment.forEach(node=>{if(node.isText)textNodes.push(node);else{flush();result.push(node);}});
  flush();
  return Fragment.fromArray(result);
}

export function planTextTransform(state:EditorState,kind:TextTransform):ConversionPlan|null {
  const range=selectedProse(state);
  if(!range||proseText(range.fragments)===null)return null;
  const {parent,start,first,last,blocks,fragments,retainedBefore,retainedAfter}=range;
  const transformed=fragments.map((fragment,index)=>{
    if(kind==='upper'||kind==='lower')return changeCase(fragment,kind,state);
    if(kind==='formatting')return Fragment.fromArray(fragment.content.map(node=>node.mark(node.marks.filter(
      mark=>!visualMarks.has(mark.type.name),
    ))));
    // Trim the outer horizontal whitespace of the selection. Preserve explicit
    // breaks, even when a selected line is otherwise blank.
    const text=fragment.textBetween(0,fragment.size,'','\n');
    const leading=index===0?(text.match(/^[^\S\r\n]+/u)?.[0].length??0):0;
    const trailing=index===fragments.length-1?(text.match(/[^\S\r\n]+$/u)?.[0].length??0):0;
    return fragment.cut(leading,Math.max(leading,fragment.size-trailing));
  });
  const result=blocks.map((block,index)=>block.copy(
    (index===0?retainedBefore:Fragment.empty).append(transformed[index]).append(
      index===blocks.length-1?retainedAfter:Fragment.empty,
    ),
  ));
  return section(parent,start,first,last,result,[],[],[1+retainedBefore.size,size(result)-1-retainedAfter.size]);
}
