import {useCallback,useLayoutEffect,useState,type KeyboardEvent,type RefObject} from 'react';

export function useActionMenuSize(panel:RefObject<HTMLDivElement|null>,visible:boolean){
  const [element,setElement]=useState<HTMLDivElement|null>(null);
  const [size,setSize]=useState<{width:number;height:number}>();
  const attach=useCallback((node:HTMLDivElement|null)=>{
    panel.current=node;
    setElement(node);
  },[panel]);
  useLayoutEffect(()=>{
    if(!visible||!element)return;
    const measure=()=>{
      const width=element.offsetWidth,height=element.scrollHeight+element.offsetHeight-element.clientHeight;
      if(width&&height)setSize(previous=>previous?.width===width&&previous.height===height?previous:{width,height});
    };
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(element);
    return()=>observer.disconnect();
  },[element,visible]);
  return {size,attach};
}

export function moveActionMenuFocus(event:KeyboardEvent<HTMLDivElement>){
  if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
  const buttons=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled):not([hidden])')];
  if(!buttons.length)return;
  event.preventDefault();event.stopPropagation();
  const current=buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next=event.key==='Home'||(current<0&&event.key==='ArrowDown')?0:
    event.key==='End'||(current<0&&event.key==='ArrowUp')?buttons.length-1:
    (current+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;
  buttons[next].focus();
}
