import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { MenuAction, MenuSeparator } from '../components/MenuAction';
import { useEscapeLayer, ESCAPE_PRIORITIES } from '../lib/escape/escape';
import { useDialogPortal } from '../lib/dialogFocus';
import { shortcutMatchesEvent } from '../lib/shortcuts';
import {moveActionMenuFocus,useActionMenuSize} from '../lib/actionMenu';
import { useAnchoredPortalPosition } from '../lib/useAnchoredPortalPosition';
import type { LucideIcon } from 'lucide-react';
export type ContextAction = { label: string; run: () => void; disabled?: boolean; destructive?: boolean; icon?: LucideIcon; separator?: boolean; hint?: string };
export type ContextRequest = { x: number; y: number; source: HTMLElement; anchor?: HTMLElement; scope: string; label: string; showLabel?: boolean; actions: ContextAction[] };
export default function ContextMenu({ request, dismiss }: { request: ContextRequest; dismiss: () => void }) {
  const panel=useRef<HTMLDivElement>(null),source=useRef<HTMLElement|null>(request.source);
  const anchor=useMemo(()=>({current:request.anchor??null}),[request.anchor]);
  const {size,attach}=useActionMenuSize(panel,true);
  const {position}=useAnchoredPortalPosition(true,anchor,{width:size?.width??120,contentHeight:size?.height,align:'end',offset:4,
    point:request.anchor?undefined:request});
  useDialogPortal(panel,true,source);
  const close=useCallback((restore=true)=>{dismiss();if(restore){const target=request.source.isConnected?request.source:document.querySelector<HTMLElement>('[data-list-focus]');target?.focus({preventScroll:true});}},[dismiss,request.source]);
  useEscapeLayer({active:true,priority:ESCAPE_PRIORITIES.popover,close:()=>close(),restoreFocusOnEscape:false});
  useLayoutEffect(()=>{
    const node=panel.current;if(!node)return;
    node.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({preventScroll:true});
  },[request]);
  useEffect(()=>{
    const outside=(e:PointerEvent)=>{if(!panel.current?.contains(e.target as Node))dismiss();};
    const scroll=(e:Event)=>{const menu=panel.current;if(menu&&!menu.contains(e.target as Node))close(menu.contains(document.activeElement));};
    const blur=()=>dismiss();
    const transferFocus=(event:FocusEvent)=>{
      if(event.target instanceof Node&&!panel.current?.contains(event.target)&&!request.source.contains(event.target))dismiss();
    };
    document.addEventListener('focusin',transferFocus);
    document.addEventListener('pointerdown',outside);document.addEventListener('scroll',scroll,true);window.addEventListener('blur',blur);
    return()=>{document.removeEventListener('focusin',transferFocus);document.removeEventListener('pointerdown',outside);document.removeEventListener('scroll',scroll,true);window.removeEventListener('blur',blur);};
  },[dismiss,close,request.source]);
  return createPortal(<div ref={attach} role="menu" aria-label={request.label} className="library-popover application-menu next-context-menu" data-menu-placement={request.anchor?position?.placement:'point'} style={{position:'fixed',left:position?.left??request.x,top:position?.top??request.y,zIndex:85,width:'max-content',maxHeight:position?.maxHeight??'calc(100vh - 16px)',transform:position?.placement==='top'?'translateY(-100%)':undefined}} onKeyDown={event=>{
    if(event.nativeEvent.isComposing||event.keyCode===229||event.repeat||
      (event.target instanceof Element&&event.target.closest('input,textarea,select,[contenteditable=true]')))return;
    const shortcut=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-menu-shortcut]:not(:disabled)')]
      .find(button=>shortcutMatchesEvent(button.dataset.menuShortcut!,event));
    if(shortcut){event.preventDefault();event.stopPropagation();shortcut.click();return;}
    if(event.key==='Tab'){close();return;}
    moveActionMenuFocus(event);
  }}>{request.showLabel&&<div role="presentation" className="px-2 py-1 text-xs font-semibold">{request.label}</div>}{request.actions.map((action,index)=><div key={action.label}>{action.separator&&index>0&&<MenuSeparator/>}<MenuAction role="menuitem" disabled={action.disabled} destructive={action.destructive} icon={action.icon} hint={action.hint} onClick={()=>{close();action.run();}}>{action.label}</MenuAction></div>)}</div>,document.body);
}
