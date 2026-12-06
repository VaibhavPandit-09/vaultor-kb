// @vitest-environment jsdom
import {afterEach, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {EscapeManagerProvider} from '../lib/escape/EscapeManagerProvider';
import SidebarResizeHandle from './SidebarResizeHandle';

afterEach(cleanup);
function pointer(target:HTMLElement,type:string,id:number,x=0){
 const e=new MouseEvent(type,{bubbles:true,button:0,clientX:x});
 Object.defineProperty(e,'pointerId',{value:id});fireEvent(target,e);
}
function setup(){
 const save=vi.fn();
 const view=render(<EscapeManagerProvider>
  <div className="next-shell" data-testid="other" />
  <div className="next-shell" data-testid="workspace">
   <SidebarResizeHandle width={288} save={save}/>
  </div>
 </EscapeManagerProvider>);
 const handle=screen.getByRole('separator',{name:'Resize sidebar'});
 handle.setPointerCapture=vi.fn();handle.releasePointerCapture=vi.fn();handle.hasPointerCapture=()=>true;
 return {save,handle,workspace:view.getByTestId('workspace'),other:view.getByTestId('other')};
}
it('keeps the active resize on its owning pointer and sidebar',()=>{
 const {save,handle,workspace,other}=setup();
 pointer(handle,'pointerdown',1,100);pointer(handle,'pointermove',1,135);
 expect(workspace.style.getPropertyValue('--next-sidebar-width')).toBe('323px');
 expect(other.style.getPropertyValue('--next-sidebar-width')).toBe('');
 pointer(handle,'pointerdown',2,500);pointer(handle,'pointermove',2,550);
 pointer(handle,'pointercancel',2);pointer(handle,'lostpointercapture',2);pointer(handle,'pointerup',2);
 expect(workspace.style.getPropertyValue('--next-sidebar-width')).toBe('323px');
 expect(save).not.toHaveBeenCalled();
 pointer(handle,'pointerup',1);
 expect(save).toHaveBeenCalledExactlyOnceWith(323);
});
it('restores the original width if focus leaves mid-resize',()=>{
 const {save,handle,workspace}=setup();
 pointer(handle,'pointerdown',1,100);pointer(handle,'pointermove',1,146);
 fireEvent(window,new Event('blur'));
 expect(workspace.style.getPropertyValue('--next-sidebar-width')).toBe('288px');
 pointer(handle,'pointerup',1);expect(save).not.toHaveBeenCalled();
 fireEvent.keyDown(handle,{key:'ArrowRight'});expect(save).toHaveBeenCalledExactlyOnceWith(292);
});
