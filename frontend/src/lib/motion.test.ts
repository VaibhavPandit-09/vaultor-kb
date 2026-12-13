// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {enterCommandStage,enterSurface,exitSurface,installMotion,motionProfile} from './motion';
let dispose:(()=>void)|undefined;const running:Array<{cancel:ReturnType<typeof vi.fn>;finish:()=>void}>=[];
function setup(){document.documentElement.dataset.animation='smooth';vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()})));Object.defineProperty(Element.prototype,'animate',{configurable:true,value:vi.fn(()=>{let finish!:()=>void;const finished=new Promise<void>(r=>finish=r);const cancel=vi.fn(finish);running.push({cancel,finish});return {finished,cancel};})});}
const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
afterEach(()=>{dispose?.();dispose=undefined;running.splice(0).forEach(a=>a.finish());document.body.innerHTML='';delete document.documentElement.dataset.animation;delete (Element.prototype as unknown as {animate?:unknown}).animate;vi.unstubAllGlobals();});
it('uses bounded expressive durations, quick Snappy and no motion under reduced motion',()=>{
 expect(motionProfile('smooth',false)).toEqual({panel:280,menu:220,page:200,exit:180,stagger:24,lift:2,theme:1100});expect(motionProfile('snappy',false).panel).toBeLessThan(100);expect(Object.values(motionProfile('smooth',true)).every(value=>value===0)).toBe(true);
});
it('keeps menu entrance relative to the live anchor and skips it in reduced motion',()=>{
 setup();
 const menu=document.createElement('div');menu.className='library-popover';
 menu.style.transform='translateY(-100%)';menu.dataset.menuPlacement='top';document.body.append(menu);
 const style=vi.spyOn(window,'getComputedStyle');
 try{
  enterSurface(menu,'menu');
  const frames=vi.mocked(menu.animate).mock.calls[0][0] as Keyframe[];
  expect(frames.every(frame=>frame.transform===undefined)).toBe(true);
  expect(frames.map(frame=>frame.translate)).toEqual(['0 4px','0 0']);
  menu.dataset.menuPlacement='bottom';
  enterSurface(menu,'menu');
  expect((vi.mocked(menu.animate).mock.calls[1][0] as Keyframe[]).map(frame=>frame.translate)).toEqual(['0 -4px','0 0']);
  expect(style).not.toHaveBeenCalled();
  menu.style.transform='';
  document.documentElement.dataset.animation='reduced';
  enterSurface(menu,'menu');
  expect(menu.animate).toHaveBeenCalledTimes(2);
  expect(running[1].cancel).toHaveBeenCalled();
 }finally{style.mockRestore();}
});
it('does not scale page destinations',()=>{
 setup();const page=document.createElement('div');enterSurface(page,'page');
 expect(vi.mocked(page.animate).mock.calls[0][0]).toEqual([{opacity:.4},{opacity:1}]);
});
it('never measures exit-ineligible surfaces during registration, replay or input',async()=>{
 setup();dispose=installMotion();
 const style=vi.spyOn(window,'getComputedStyle');
 const surfaces=['page','category','geometry'].map(type=>{const element=document.createElement('section');element.dataset.motionSurface=type;const bounds=vi.spyOn(element,'getBoundingClientRect');document.body.append(element);return {element,bounds};});
 await flush();
 for(const {element} of surfaces){element.dataset.motionKey='next';element.hidden=true;element.hidden=false;}
 await flush();document.dispatchEvent(new KeyboardEvent('keydown',{key:'x',bubbles:true}));window.dispatchEvent(new Event('resize'));document.dispatchEvent(new Event('scroll'));
 for(const {element,bounds} of surfaces){expect(bounds).not.toHaveBeenCalled();element.remove();}
 await flush();expect(style).not.toHaveBeenCalled();expect(document.querySelector('[data-motion-ghost]')).toBeNull();style.mockRestore();
});
it('continues capturing panel bounds for exit ghosts',async()=>{
 setup();dispose=installMotion();const panel=document.createElement('div');panel.setAttribute('role','dialog');const bounds=vi.spyOn(panel,'getBoundingClientRect').mockReturnValue({top:2,left:3,width:200,height:100} as DOMRect);document.body.append(panel);await flush();
 expect(bounds).toHaveBeenCalled();bounds.mockClear();document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));expect(bounds).toHaveBeenCalled();panel.remove();await flush();expect(document.querySelector('[data-motion-ghost]')).toBeTruthy();
});
it('closed surfaces leave only inert visuals without focus ownership or duplicate IDs',async()=>{
 setup();const input=document.createElement('input');document.body.append(input);input.focus();const original=document.createElement('div');original.setAttribute('role','dialog');original.id='source';original.innerHTML='<button tabindex="0" autofocus>Old action</button>';exitSurface(original,{top:2,left:3,width:200,height:100} as DOMRect);const ghost=document.querySelector<HTMLElement>('[data-motion-ghost]')!;expect(ghost.inert).toBe(true);expect(ghost.getAttribute('aria-hidden')).toBe('true');expect(ghost.querySelector('[tabindex],[autofocus],[id]')).toBeNull();expect(ghost.querySelector('button')?.disabled).toBe(true);expect(document.activeElement).toBe(input);running[0].finish();await flush();expect(ghost.isConnected).toBe(false);
});
it('reopening cancels the old visual and reduced motion creates no ghost',()=>{
 setup();const element=document.createElement('div');element.setAttribute('aria-label','Picker');exitSurface(element,{top:0,left:0,width:100,height:100} as DOMRect);enterSurface(element);expect(document.querySelector('[data-motion-ghost]')).toBeNull();vi.mocked(window.matchMedia).mockReturnValue({matches:true} as MediaQueryList);exitSurface(element,{top:0,left:0,width:100,height:100} as DOMRect);expect(document.querySelector('[data-motion-ghost]')).toBeNull();
});
it('reveals at most six initial rows and never replays for search or background refresh',async()=>{
 setup();dispose=installMotion();const page=document.createElement('section');page.dataset.motionSurface='page';page.dataset.motionKey='library';page.dataset.motionList='true';page.dataset.motionReady='true';page.innerHTML=Array.from({length:20},()=>'<div class="library-row">Row</div>').join('');document.body.append(page);await flush();expect(vi.mocked(page.animate)).toHaveBeenCalledTimes(7);page.dataset.motionList='false';page.innerHTML='<div class="library-row">Search match</div>';await flush();expect(vi.mocked(page.animate)).toHaveBeenCalledTimes(7);page.dataset.motionList='true';page.innerHTML='<div class="library-row">Background update</div>';await flush();expect(vi.mocked(page.animate)).toHaveBeenCalledTimes(7);
});
it('interrupted preference changes cancel animations without replacing mounted editors',async()=>{
 setup();dispose=installMotion();const editor=document.createElement('div');editor.className='tiptap';editor.contentEditable='true';document.body.append(editor);const panel=document.createElement('div');panel.setAttribute('role','dialog');document.body.append(panel);await flush();const animation=running[0];document.documentElement.dataset.animation='snappy';await flush();expect(animation.cancel).toHaveBeenCalled();expect(document.querySelector('.tiptap')).toBe(editor);
});

it('defers hidden cached pages until visible without replacing their rows',async()=>{
 setup();dispose=installMotion();const wrapper=document.createElement('div');wrapper.hidden=true;const page=document.createElement('section');page.dataset.motionSurface='page';page.dataset.motionKey='library';page.dataset.motionList='true';page.dataset.motionReady='true';page.innerHTML='<div class="library-row">Cached</div>';wrapper.append(page);document.body.append(wrapper);await flush();expect(vi.mocked(page.animate)).not.toHaveBeenCalled();const row=page.firstChild;wrapper.hidden=false;await flush();expect(vi.mocked(page.animate)).toHaveBeenCalledTimes(2);expect(page.firstChild).toBe(row);
});
it('leaves geometry-owned preview media unscaled and never clones its iframe on close',()=>{
 setup();const preview=document.createElement('div');preview.dataset.motionSurface='geometry';preview.setAttribute('role','dialog');preview.innerHTML='<iframe title="PDF"></iframe>';
 enterSurface(preview);expect(preview.animate).not.toHaveBeenCalled();exitSurface(preview,{top:0,left:0,width:600,height:500} as DOMRect);expect(document.querySelector('[data-motion-ghost]')).toBeNull();
});

it('keeps command entrance free of overshoot and cancels stage motion when reduced motion changes',async()=>{
 setup();dispose=installMotion();const shell=document.createElement('div');enterSurface(shell,'command');
 expect(vi.mocked(shell.animate).mock.calls[0][0]).toHaveLength(2);
 const content=document.createElement('div');enterCommandStage(content,-1);const stage=running.at(-1)!;
 expect((vi.mocked(content.animate).mock.calls.at(-1)![0] as Keyframe[])[0].transform).toBe('translateX(-8px)');
 document.documentElement.dataset.animation='snappy';await flush();expect(stage.cancel).toHaveBeenCalled();
 vi.mocked(window.matchMedia).mockReturnValue({matches:true} as MediaQueryList);const calls=vi.mocked(content.animate).mock.calls.length;enterCommandStage(content,1);expect(content.animate).toHaveBeenCalledTimes(calls);
});

it('a menu-to-dialog handoff never leaves an exiting menu clone over the new target',()=>{setup();const menu=document.createElement('div');menu.className='library-popover';menu.innerHTML='<button>Rename</button>';document.body.append(menu);enterSurface(menu,'menu');menu.remove();exitSurface(menu,{top:5,left:5,width:280,height:400} as DOMRect);expect(document.querySelector('[data-motion-ghost]')).toBeNull();});
