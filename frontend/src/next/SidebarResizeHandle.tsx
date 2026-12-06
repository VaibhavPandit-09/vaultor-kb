import {useCallback,useEffect,useRef,useState} from 'react';
import {useEscapeLayer} from '../lib/escape/escape';

type Resize={pointerId:number;x:number;width:number;latest:number;handle:HTMLElement;shell:HTMLElement};
const limit=(width:number)=>Math.max(240,Math.min(400,Math.round(width)));
const preview=(resize:Resize,width:number)=>{
 resize.latest=limit(width);
 resize.shell.style.setProperty('--next-sidebar-width',resize.latest+'px');
};
const release=(resize:Resize)=>{
 if(resize.handle.hasPointerCapture(resize.pointerId))resize.handle.releasePointerCapture(resize.pointerId);
};

export default function SidebarResizeHandle({width,save}:{width:number;save:(width:number)=>void}){
 const origin=useRef<Resize|undefined>(undefined);
 const [active,setActive]=useState(false);
 const cancel=useCallback(()=>{
  const resize=origin.current;if(!resize)return;
  origin.current=undefined;preview(resize,resize.width);release(resize);setActive(false);
 },[]);
 useEscapeLayer({active,priority:450,close:cancel,restoreFocusOnEscape:false});
 useEffect(()=>{
  window.addEventListener('blur',cancel);
  return()=>{window.removeEventListener('blur',cancel);const resize=origin.current;if(resize){origin.current=undefined;preview(resize,resize.width);release(resize);}};
 },[cancel]);
 return <div data-sidebar-resizer className="next-sidebar-resizer" role="separator" aria-label="Resize sidebar" aria-orientation="vertical" aria-valuemin={240} aria-valuemax={400} aria-valuenow={width} tabIndex={0}
  onKeyDown={event=>{
   if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
   event.preventDefault();
   if(!origin.current)save(event.key==='Home'?240:event.key==='End'?400:limit(width+(event.key==='ArrowRight'?4:-4)));
  }}
  onPointerDown={event=>{
   if(event.button!==0||origin.current)return;
   const handle=event.currentTarget,shell=handle.closest<HTMLElement>('.next-shell');if(!shell)return;
   event.preventDefault();event.stopPropagation();
   handle.focus({preventScroll:true});handle.setPointerCapture(event.pointerId);
   origin.current={pointerId:event.pointerId,x:event.clientX,width,latest:width,handle,shell};setActive(true);
  }}
  onPointerMove={event=>{const resize=origin.current;if(resize&&resize.pointerId===event.pointerId)preview(resize,resize.width+event.clientX-resize.x);}}
  onPointerUp={event=>{
   const resize=origin.current;if(!resize||resize.pointerId!==event.pointerId)return;
   origin.current=undefined;setActive(false);release(resize);save(resize.latest);
  }}
  onPointerCancel={event=>{if(origin.current&&origin.current.pointerId===event.pointerId)cancel();}}
  onLostPointerCapture={event=>{if(origin.current&&origin.current.pointerId===event.pointerId)cancel();}}/>;
}
