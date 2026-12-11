// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {EscapeManagerProvider} from '../lib/escape/EscapeManagerProvider';
import {MenuAction} from './MenuAction';
import LibraryPopover from './LibraryPopover';
vi.stubGlobal('ResizeObserver',class {observe(){} disconnect(){}});
afterEach(cleanup);
it('dismisses via Escape or outside click and restores its trigger on Escape',async()=>{
 render(<EscapeManagerProvider><button>Outside</button><LibraryPopover label="Options">{()=> <button>Inside</button>}</LibraryPopover></EscapeManagerProvider>);
 const trigger=screen.getByRole('button',{name:'Options'});fireEvent.click(trigger);await waitFor(()=>expect(document.activeElement).toBe(screen.getByText('Inside')));fireEvent.keyDown(document.activeElement!,{key:'Escape'});expect(screen.queryByText('Inside')).toBeNull();expect(document.activeElement).toBe(trigger);fireEvent.click(trigger);fireEvent.pointerDown(screen.getByText('Outside'));expect(screen.queryByText('Inside')).toBeNull();
});

it('row commands own context invocation over a background menu; keyboard/Escape restore the row',async()=>{render(<EscapeManagerProvider><section className="library-view"><LibraryPopover contextTarget=".library-view" label="Background">{()=> <button>New note</button>}</LibraryPopover><div className="library-row"><button>Resource row</button><LibraryPopover contextTarget=".library-row" label="Row commands">{()=> <><button>Open resource</button><button disabled>Unavailable</button><button>Copy resource</button></>}</LibraryPopover></div><div className="library-row"><button>No supported row actions</button></div></section></EscapeManagerProvider>);const row=screen.getByText('Resource row');fireEvent.keyDown(row,{key:'F10',shiftKey:true});await screen.findByRole('menu',{name:'Row commands'});expect(screen.queryByRole('menu',{name:'Background'})).toBeNull();fireEvent.keyDown(screen.getByText('Open resource'),{key:'End'});expect(document.activeElement).toBe(screen.getByText('Copy resource'));fireEvent.keyDown(document.activeElement!,{key:'Escape'});expect(document.activeElement).toBe(row);fireEvent.contextMenu(screen.getByText('No supported row actions'));expect(screen.queryByRole('menu')).toBeNull();});

it('resizing an open menu preserves the focused command',async()=>{render(<EscapeManagerProvider><LibraryPopover label="Resize commands" contextTarget=".owner">{()=> <><button>First command</button><button>Last command</button></>}</LibraryPopover></EscapeManagerProvider>);const trigger=screen.getByRole('button',{name:'Resize commands'});let left=400;vi.spyOn(trigger,'getBoundingClientRect').mockImplementation(()=>({left,right:left+50,top:30,bottom:50,width:50,height:20,x:left,y:30,toJSON(){}}));fireEvent.click(trigger);await waitFor(()=>expect(document.activeElement).toBe(screen.getByText('First command')));fireEvent.keyDown(document.activeElement!,{key:'End'});left=650;fireEvent.resize(window);await waitFor(()=>expect(screen.getByRole('menu').style.left).toBe('580px'));await new Promise(resolve=>setTimeout(resolve,40));expect(document.activeElement).toBe(screen.getByText('Last command'));});
it('menu accelerators click the same command while IME, repeat and text input remain native',async()=>{const rename=vi.fn(),copy=vi.fn();render(<EscapeManagerProvider><LibraryPopover label="Accelerators" contextTarget=".owner">{()=> <><MenuAction hint="F2" onClick={rename}>Rename</MenuAction><MenuAction hint="Ctrl+C" onClick={copy}>Copy</MenuAction><input aria-label="Menu text"/></>}</LibraryPopover></EscapeManagerProvider>);fireEvent.click(screen.getByRole('button',{name:'Accelerators'}));const command=await screen.findByRole('menuitem',{name:'Rename'});fireEvent.keyDown(command,{key:'F2',isComposing:true});fireEvent.keyDown(command,{key:'F2',repeat:true});expect(rename).not.toHaveBeenCalled();fireEvent.keyDown(command,{key:'F2'});expect(rename).toHaveBeenCalledTimes(1);fireEvent.keyDown(command,{key:'c',ctrlKey:true});expect(copy).toHaveBeenCalledTimes(1);fireEvent.keyDown(screen.getByRole('textbox'),{key:'c',ctrlKey:true});expect(copy).toHaveBeenCalledTimes(1);expect(command.getAttribute('aria-keyshortcuts')).toBe('F2');});

it('standalone action menus expose menu semantics and the same local accelerators without a context target',async()=>{const copy=vi.fn();render(<EscapeManagerProvider><LibraryPopover menu label="Bulk actions">{()=> <MenuAction hint="Ctrl+C" onClick={copy}>Copy selection</MenuAction>}</LibraryPopover></EscapeManagerProvider>);const trigger=screen.getByRole('button',{name:'Bulk actions'});expect(trigger.getAttribute('aria-haspopup')).toBe('menu');fireEvent.click(trigger);const command=await screen.findByRole('menuitem',{name:'Copy selection'});fireEvent.keyDown(command,{key:'c',ctrlKey:true});expect(copy).toHaveBeenCalledTimes(1);});

it('a new focus owner dismisses the menu without stealing dialog or palette focus',async()=>{render(<EscapeManagerProvider><input aria-label="Palette input"/><LibraryPopover menu label="Owned menu">{()=> <button>Inside menu</button>}</LibraryPopover></EscapeManagerProvider>);fireEvent.click(screen.getByRole('button',{name:'Owned menu'}));await waitFor(()=>expect(document.activeElement).toBe(screen.getByText('Inside menu')));const input=screen.getByLabelText('Palette input');act(()=>input.focus());expect(screen.queryByRole('menu')).toBeNull();expect(document.activeElement).toBe(input);});


it('anchors content-sized menus near short and long triggers and uses the available viewport',async()=>{
 const size=vi.spyOn(HTMLElement.prototype,'offsetWidth','get').mockImplementation(function(this:HTMLElement){
  if(this.getAttribute('aria-label')==='More')return 134;
  if(this.getAttribute('aria-label')==='Import')return 238;
  return 0;
 });
 const height=vi.spyOn(HTMLElement.prototype,'scrollHeight','get').mockReturnValue(96);
 try{
  render(<EscapeManagerProvider>
   <LibraryPopover menu label="More">{()=> <button>Settings</button>}</LibraryPopover>
   <LibraryPopover menu label="Import" align="start">{()=> <button>Merge archive into this workspace</button>}</LibraryPopover>
  </EscapeManagerProvider>);
  const more=screen.getByRole('button',{name:'More'}),importer=screen.getByRole('button',{name:'Import'});
  const rect=(left:number,top:number)=>({left,right:left+30,top,bottom:top+20,width:30,height:20,x:left,y:top,toJSON(){}});
  vi.spyOn(more,'getBoundingClientRect').mockReturnValue(rect(440,22));
  vi.spyOn(importer,'getBoundingClientRect').mockReturnValue(rect(14,22));
  fireEvent.click(more);
  const compact=await screen.findByRole('menu',{name:'More'});
  expect(compact.style.width).toBe('max-content');
  expect(compact.style.left).toBe('336px');
  expect(compact.style.top).toBe('46px');
  await waitFor(()=>expect(document.activeElement).toBe(screen.getByRole('menuitem',{name:'Settings'})));
  fireEvent.keyDown(document.activeElement!,{key:'Escape'});
  expect(document.activeElement).toBe(more);
  fireEvent.click(importer);
  const wide=await screen.findByRole('menu',{name:'Import'});
  expect(wide.style.left).toBe('14px');
  expect(wide.style.width).toBe('max-content');
 }finally{size.mockRestore();height.mockRestore();}
});
