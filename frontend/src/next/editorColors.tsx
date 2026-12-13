import type {Editor} from '@tiptap/core';
import {Mark} from '@tiptap/core';
import Highlight from '@tiptap/extension-highlight';
import {TextSelection} from '@tiptap/pm/state';
import {ChevronDown, Highlighter, Palette} from 'lucide-react';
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

export function EditorColors({editor,preferences={},remember,aliases={}}:{
  editor:Editor;preferences?:ColorPreferences;remember?:(kind:ColorKind,color:string)=>void;aliases?:Record<string,string>;
}) {
  const enabled=canColorSelection(editor);
  function apply(kind:ColorKind,color?:string) {
    if(!canColorSelection(editor))return;
    const mark=kind==='highlight'?'highlight':'textStyle';
    if(!color){editor.commands.unsetMark(mark);editor.view.focus();return;}
    if(!colorValue(color,kind))return;
    const attrs=kind==='highlight'?{color,id:crypto.randomUUID(),highlightId:null,createdAt:new Date().toISOString()}:{color};
    const before=editor.state.doc;
    editor.commands.setMark(mark,attrs);
    if(!editor.state.doc.eq(before))remember?.(kind,color);
    editor.view.focus();
  }
  return <>{(['highlight','text'] as const).map(kind=>{
    const label=kind==='highlight'?'highlight':'font';
    const previous=kind==='highlight'?preferences.lastHighlightColor:preferences.lastTextColor;
    const last=previous&&colorValue(previous,kind)?previous:kind==='highlight'?'yellow':'blue';
    const Icon=kind==='highlight'?Highlighter:Palette;
    const recent=kind==='highlight'?preferences.recentHighlightColors:preferences.recentTextColors;
    const options=[...new Set([...(recent??[]),last,...Object.keys(presets)])].filter(color=>colorValue(color,kind));
    return <span className="next-color-tools" key={kind}>
      <button type="button" aria-label={'Apply last '+label+' color'} title={'Apply '+last} disabled={!enabled} onClick={()=>apply(kind,last)}>
        <Icon size={14}/><i aria-hidden style={{backgroundColor:colorValue(last,kind)??undefined}}/>
      </button>
      <LibraryPopover label={'Choose '+label+' color'} trigger={<ChevronDown size={13}/>} priority={340} menu>
        {close=><>{options.map(color=><button type="button" key={color} role="menuitem" disabled={!enabled} onClick={()=>{apply(kind,color);close();editor.view.focus();}}>
          <i aria-hidden style={{backgroundColor:colorValue(color,kind)??undefined}}/>{kind==='highlight'?(aliases[color]??color):color}
        </button>)}<button type="button" role="menuitem" disabled={!enabled} onClick={()=>{apply(kind);close();editor.view.focus();}}>Remove {label} color</button></>}
      </LibraryPopover>
    </span>;
  })}</>;
}
