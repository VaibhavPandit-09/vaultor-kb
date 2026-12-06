// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {useState} from 'react';
import WorkspacePaneDividers from './WorkspacePaneDividers';
let width=1400;let resize:()=>void;
beforeEach(()=>{vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockImplementation(()=>width);vi.stubGlobal('PointerEvent',MouseEvent);vi.stubGlobal('ResizeObserver',class{constructor(fn:()=>void){resize=fn;}observe(){}disconnect(){}});HTMLElement.prototype.setPointerCapture=vi.fn();HTMLElement.prototype.hasPointerCapture=vi.fn(()=>true);HTMLElement.prototype.releasePointerCapture=vi.fn();});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();width=1400;});
function Fixture({commit}:{commit:(v:number[])=>void}){const [weights,setWeights]=useState([1/3,1/3,1/3]);return <div data-testid="host"><WorkspacePaneDividers ids={['a','b','c']} weights={weights} change={v=>{commit(v);setWeights(v);}}/></div>;}
it('exposes both keyboard boundaries and changes only their adjacent pair',async()=>{const commit=vi.fn();render(<Fixture commit={commit}/>);const first=await screen.findByRole('separator',{name:'Resize panes 1 and 2'});expect(screen.getAllByRole('separator')).toHaveLength(2);fireEvent.keyDown(first,{key:'ArrowRight'});expect(commit.mock.lastCall?.[0][2]).toBe(1/3);expect(Number(first.getAttribute('aria-valuenow'))).toBe(35);fireEvent.keyDown(screen.getByRole('separator',{name:'Resize panes 2 and 3'}),{key:'End'});expect(commit.mock.lastCall?.[0][0]).toBeCloseTo(1/3+.02);});
it('cancels a pointer resize without committing and commits only on release',async()=>{const commit=vi.fn(),view=render(<Fixture commit={commit}/>);const handle=await screen.findByRole('separator',{name:'Resize panes 1 and 2'}),host=view.getByTestId('host');fireEvent.pointerDown(handle,{button:0,clientX:400});fireEvent.pointerMove(handle,{clientX:600});expect(host.dataset.resizing).toBe('true');expect(commit).not.toHaveBeenCalled();fireEvent.keyDown(handle,{key:'Escape'});expect(host.dataset.resizing).toBeUndefined();expect(commit).not.toHaveBeenCalled();fireEvent.pointerDown(handle,{button:0,clientX:400});fireEvent.pointerMove(handle,{clientX:450});fireEvent.pointerUp(handle);expect(commit).toHaveBeenCalledOnce();expect(commit.mock.lastCall?.[0][2]).toBe(1/3);});
it('removes resize targets when the original layout enters compact mode',async()=>{render(<Fixture commit={()=>{}}/>);await screen.findByRole('separator',{name:'Resize panes 1 and 2'});width=900;resize();await waitFor(()=>expect(screen.queryAllByRole('separator')).toHaveLength(0));});
it('cancels an interrupted drag on window blur',async()=>{const commit=vi.fn(),view=render(<Fixture commit={commit}/>);const handle=await screen.findByRole('separator',{name:'Resize panes 2 and 3'});fireEvent.pointerDown(handle,{button:0,clientX:800});fireEvent.pointerMove(handle,{clientX:880});fireEvent(window,new Event('blur'));expect(view.getByTestId('host').dataset.resizing).toBeUndefined();expect(commit).not.toHaveBeenCalled();expect(Number(view.getByTestId('host').style.getPropertyValue('--pane-weight-1'))).toBeCloseTo(1/3);});
function pointer(target:HTMLElement,type:string,id:number,x=0){
 const e=new MouseEvent(type,{bubbles:true,button:0,clientX:x});
 Object.defineProperty(e,'pointerId',{value:id});fireEvent(target,e);
}
it('does not let a second pointer move, cancel, or finish the active pane resize',async()=>{
 const commit=vi.fn(),view=render(<Fixture commit={commit}/>);
 const first=await screen.findByRole('separator',{name:'Resize panes 1 and 2'});
 const other=screen.getByRole('separator',{name:'Resize panes 2 and 3'}),host=view.getByTestId('host');
 pointer(first,'pointerdown',1,400);pointer(first,'pointermove',1,460);
 await waitFor(()=>expect(Number(host.style.getPropertyValue('--pane-weight-0'))).toBeGreaterThan(1/3));
 const preview=host.style.getPropertyValue('--pane-weight-0');
 pointer(other,'pointerdown',2,800);pointer(other,'pointermove',2,850);
 pointer(other,'pointercancel',2);pointer(other,'lostpointercapture',2);pointer(other,'pointerup',2);
 expect(host.style.getPropertyValue('--pane-weight-0')).toBe(preview);
 expect(host.dataset.resizing).toBe('true');expect(commit).not.toHaveBeenCalled();
 pointer(first,'pointerup',1);expect(commit).toHaveBeenCalledOnce();
 expect(commit.mock.lastCall?.[0][0]).toBeCloseTo(Number(preview));
 expect(commit.mock.lastCall?.[0][2]).toBe(1/3);
});

it('writes pane weights once for a burst and commits the latest sample even before another frame',async()=>{
 const commit=vi.fn(),view=render(<Fixture commit={commit}/>);
 const handle=await screen.findByRole('separator',{name:'Resize panes 1 and 2'}),host=view.getByTestId('host');
 const writes=vi.spyOn(host.style,'setProperty');
 const callbacks=new Map<number,FrameRequestCallback>();
 let frameId=0;
 vi.spyOn(window,'requestAnimationFrame').mockImplementation(callback=>{callbacks.set(++frameId,callback);return frameId;});
 vi.spyOn(window,'cancelAnimationFrame').mockImplementation(id=>{callbacks.delete(id);});
 pointer(handle,'pointerdown',1,400);
 for(let offset=1;offset<=24;offset++)pointer(handle,'pointermove',1,400+offset);
 const beforeFrame=writes.mock.calls.length;
 for(const [id,callback] of callbacks){callbacks.delete(id);callback(16);}
 expect({beforeFrame,throughFrame:writes.mock.calls.length}).toEqual({beforeFrame:0,throughFrame:3});
 expect(Number(host.style.getPropertyValue('--pane-weight-0'))).toBeCloseTo(1/3+24/(1400-32-48));
 pointer(handle,'pointermove',1,450);
 pointer(handle,'pointerup',1,450);
 expect(commit).toHaveBeenCalledOnce();
 expect(commit.mock.lastCall?.[0][0]).toBeCloseTo(1/3+50/(1400-32-48));
 expect(host.dataset.resizing).toBeUndefined();
});
