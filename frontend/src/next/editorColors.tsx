import type {Mark as DocumentMark} from '@tiptap/pm/model';
import type {CSSProperties} from 'react';
import type {Editor} from '@tiptap/core';
import {Mark} from '@tiptap/core';
import Highlight from '@tiptap/extension-highlight';
import {closeHistory} from '@tiptap/pm/history';
import {TextSelection} from '@tiptap/pm/state';
import {Check, ChevronDown, Highlighter, Palette} from 'lucide-react';
import LibraryPopover from '../components/LibraryPopover';

const presets = {
  yellow: ['#fde68a', '#854d0e'],
  green: ['#bbf7d0', '#166534'],
  blue: ['#bfdbfe', '#1d4ed8'],
  red: ['#fecaca', '#b91c1c'],
  orange: ['#fed7aa', '#9a3412'],
  purple: ['#e9d5ff', '#7e22ce'],
  pink: ['#fbcfe8', '#9d174d'],
  gray: ['#e5e7eb', '#4b5563'],
} as const;

export const highlightPresets=Object.keys(presets);

export type ColorKind = 'highlight' | 'text';
export type ColorPreferences = {
  lastHighlightColor?: string;
  lastTextColor?: string;
  recentHighlightColors?: string[];
  recentTextColors?: string[];
};

export function colorValue(value: unknown, kind: ColorKind): string | null {
  if (typeof value !== 'string') return null;
  if (Object.hasOwn(presets,value)) return presets[value as keyof typeof presets][kind==='highlight'?0:1];
  return /^#[0-9a-f]{6}$/i.test(value) ? value : null;
}

const parseColor = (element: HTMLElement, kind: ColorKind) => {
  const value = element.getAttribute('data-color');
  return colorValue(value,kind) ? value : null;
};

const storedAttribute = (name: string) => ({
  default:null,
  parseHTML:(element:HTMLElement)=>element.getAttribute(name),
  renderHTML:()=>({}),
});

export const ManagedHighlight = Highlight.extend({
  addAttributes() {
    return {
      color:{default:null,parseHTML:(element:HTMLElement)=>parseColor(element,'highlight'),renderHTML:()=>({})},
      id:storedAttribute('data-highlight-id'),
      highlightId:storedAttribute('data-legacy-highlight-id'),
      createdAt:storedAttribute('data-highlight-created-at'),
    };
  },
  renderHTML({mark}) {
    const color = colorValue(mark.attrs.color,'highlight');
    return ['mark',{
      ...(color && {'data-color':mark.attrs.color,style:'background-color:'+color+';color:#171717'}),
      ...(mark.attrs.id && {'data-highlight-id':mark.attrs.id}),
      ...(mark.attrs.highlightId && {'data-legacy-highlight-id':mark.attrs.highlightId}),
      ...(mark.attrs.createdAt && {'data-highlight-created-at':mark.attrs.createdAt}),
    },0];
  },
}).configure({multicolor:true});

export const ManagedTextColor = Mark.create({
  name:'textStyle',
  priority:90,
  addAttributes(){return {color:{default:null,parseHTML:(element:HTMLElement)=>parseColor(element,'text')}};},
  parseHTML(){return [{tag:'span[data-color]',getAttrs:element=>parseColor(element,'text') ? null : false}];},
  renderHTML({mark}){
    const color = colorValue(mark.attrs.color,'text');
    const background = colorValue(mark.attrs.color,'highlight');
    const style = color && '--next-font-color:'+color+';--next-font-color-dark:'+background;
    return ['span',color ? {'data-color':mark.attrs.color,class:'next-font-color',style} : {},0];
  },
});

export function canColorSelection(editor:Editor) {
  const selection=editor.state.selection;
  return editor.isEditable && !editor.view.composing && selection instanceof TextSelection && !selection.empty &&
    !editor.isActive('codeBlock');
}

export function rememberColor(preferences:ColorPreferences,kind:ColorKind,color:string):ColorPreferences {
  const recent=kind==='highlight'?preferences.recentHighlightColors:preferences.recentTextColors;
  const next=[color,...(recent??[]).filter(value=>value!==color && colorValue(value,kind))].slice(0,6);
  return kind==='highlight'?{lastHighlightColor:color,recentHighlightColors:next}:{lastTextColor:color,recentTextColors:next};
}

export function lastEditorColor(preferences:ColorPreferences,kind:ColorKind) {
  const previous=kind==='highlight'?preferences.lastHighlightColor:preferences.lastTextColor;
  return previous&&colorValue(previous,kind)?previous:kind==='highlight'?'yellow':'blue';
}

const highlightIdentity=(createdAt=new Date().toISOString())=>({id:crypto.randomUUID(),highlightId:null,createdAt});

export function beginManagedHighlight(editor:Editor,range:{from:number;to:number},preferences:ColorPreferences) {
  if(!editor.isEditable||editor.view.composing)return;
  editor.chain().command(({tr})=>{closeHistory(tr);return true;}).deleteRange(range)
    .setMark('highlight',{...highlightIdentity(),color:lastEditorColor(preferences,'highlight')}).run();
  editor.view.focus();
}

/** Apply one history transaction, preserving complete saved runs and isolating a partial recolor. */
function setHighlightColor(editor:Editor,color:string) {
  const {state,view}=editor;
  const {from,to}=state.selection;
  const type=state.schema.marks.highlight;
  const transaction=state.tr;
  const createdAt=new Date().toISOString();
  type Run={from:number;to:number;mark?:DocumentMark;key:string;matches:boolean};
  state.doc.nodesBetween(from,to,(block,position)=>{
    if(!block.isTextblock)return;
    if(block.type.spec.code||!block.type.allowsMarkType(type))return false;
    let run:Run|undefined;
    const commit=()=>{
      if(!run||run.from>=to||run.to<=from)return;
      const start=Math.max(from,run.from),end=Math.min(to,run.to);
      const attrs=run.mark?.attrs;
      if(run.matches)return;
      const identity=attrs&&(attrs.id||attrs.highlightId)&&start===run.from&&end===run.to
        ?attrs:highlightIdentity(createdAt);
      transaction.addMark(start,end,type.create({...identity,color}));
    };
    block.forEach((node,offset)=>{
      if(!node.isText){commit();run=undefined;return;}
      const start=position+1+offset;
      const mark=node.marks.find(mark=>mark.type===type);
      // Match the saved index: explicit IDs group across formatting runs, legacy runs by color.
      const key=mark?JSON.stringify([mark.attrs.id??mark.attrs.highlightId??null,
        mark.attrs.id||mark.attrs.highlightId?null:mark.attrs.color]):'unmarked';
      const end=start+node.nodeSize;
      const matches=end<=from||start>=to||mark?.attrs.color===color;
      if(run?.key===key&&run.to===start){run.to=end;run.matches&&=matches;return;}
      commit();
      run={from:start,to:end,mark,key,matches};
    });
    commit();
    return false;
  });
  if(transaction.docChanged)view.dispatch(closeHistory(transaction));
}

function swatchStyle(color:string,kind:ColorKind) {
  return {'--next-swatch':colorValue(color,kind),'--next-swatch-dark':colorValue(color,'highlight')} as CSSProperties;
}

export function EditorColors({editor,preferences={},remember,aliases={},disabled=false}:{
  editor:Editor;preferences?:ColorPreferences;remember?:(kind:ColorKind,color:string)=>void;aliases?:Record<string,string>;disabled?:boolean;
}) {
  const enabled=!disabled&&canColorSelection(editor);
  function apply(kind:ColorKind,color?:string) {
    if(disabled||!canColorSelection(editor))return;
    const mark=kind==='highlight'?'highlight':'textStyle';
    const separated=()=>editor.chain().command(({tr})=>{closeHistory(tr);return true;});
    if(!color){separated().unsetMark(mark).run();editor.view.focus();return;}
    if(!colorValue(color,kind))return;
    const before=editor.state.doc;
    const alreadyApplied=editor.isActive(mark,{color});
    if(!alreadyApplied){
      if(kind==='highlight')setHighlightColor(editor,color);
      else separated().setMark(mark,{color}).run();
    }
    // A palette choice also sets the next quick action, even when the text already matches.
    if(alreadyApplied?color!==lastEditorColor(preferences,kind):!editor.state.doc.eq(before))remember?.(kind,color);
    editor.view.focus();
  }
  return <>{(['highlight','text'] as const).map(kind=>{
    const label=kind==='highlight'?'highlight':'font';
    const last=lastEditorColor(preferences,kind);
    const Icon=kind==='highlight'?Highlighter:Palette;
    const recent=kind==='highlight'?preferences.recentHighlightColors:preferences.recentTextColors;
    const options=[...new Set([...(recent??[]),last,...highlightPresets])].filter(color=>colorValue(color,kind));
    const name=(color:string)=>kind==='highlight'?(aliases[color]??color):color;
    return <span className="next-color-tools" data-color-kind={kind} key={kind}>
      <button type="button" aria-label={'Apply last '+label+' color'} aria-description={'Applies '+name(last)+' to the selection'} title={'Apply '+label+' color: '+name(last)} disabled={!enabled} onClick={()=>apply(kind,last)}>
        <Icon size={14} aria-hidden/><span className="next-color-label">{kind==='highlight'?'Highlight':'Text'}</span>
        <i aria-hidden style={swatchStyle(last,kind)}/>
      </button>
      <LibraryPopover label={'Choose '+label+' color'} trigger={<ChevronDown size={13}/>} priority={340} menu align="start" disabled={!enabled}>
        {close=><><p className="next-color-quick-choice">Quick apply: <strong>{name(last)}</strong></p><div className="next-color-grid" data-color-kind={kind} onKeyDown={event=>{
          const buttons=[...event.currentTarget.querySelectorAll('button')];
          const index=buttons.indexOf(event.target as HTMLButtonElement);
          const step=({'ArrowLeft':-1,'ArrowRight':1,'ArrowUp':-4,'ArrowDown':4})[event.key];
          if(index<0||step===undefined||!buttons[index+step])return;
          event.preventDefault();event.stopPropagation();buttons[index+step].focus();
        }}>{options.map(color=>{
          const current=editor.isActive(kind==='highlight'?'highlight':'textStyle',{color});
          return <button type="button" key={color} role="menuitemradio" aria-checked={current} title={name(color)}
            disabled={!enabled} onClick={()=>{close();apply(kind,color);}}>
            <span className="next-color-sample" aria-hidden style={swatchStyle(color,kind)}>{kind==='text'?'Aa':''}{current&&<Check size={13}/>}</span>
            <span className="next-color-name">{name(color)}</span>
          </button>;
        })}</div><button type="button" role="menuitem" disabled={!enabled} onClick={()=>{close();apply(kind);}}>Remove {label} color</button></>}
      </LibraryPopover>
    </span>;
  })}</>;
}
