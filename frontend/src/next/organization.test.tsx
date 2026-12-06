// @vitest-environment jsdom
import {render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react';
import {afterEach,it,expect,vi} from 'vitest';
import {EscapeManagerProvider} from '../lib/escape/EscapeManagerProvider';
import {TagBrowser,TagPicker,TagForm,LifecycleReview} from './Organization';
const org=vi.hoisted(()=>vi.fn());vi.mock('./client',()=>({org}));
vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
afterEach(()=>{cleanup();vi.clearAllMocks();});
it('finds exact existing tags, owns text input and toggles assignments',async()=>{org.mockImplementation(async(r:{op:string;query:string})=>r.op==='assigned'?[{id:'a',tags:['t']}]:{items:[{id:'t',name:'Research',color:'#334455',count:1}],next:null,exact:r.query==='Research'});render(<EscapeManagerProvider><TagPicker ids={['a']} close={vi.fn()} changed={vi.fn()}/></EscapeManagerProvider>);const input=screen.getByRole('searchbox');fireEvent.change(input,{target:{value:'Research'}});await screen.findByText('Assigned');await waitFor(()=>expect(screen.queryByRole('button',{name:/Create “Research”/})).toBeNull());fireEvent.keyDown(input,{key:'a',ctrlKey:true});expect(org).not.toHaveBeenCalledWith(expect.objectContaining({op:'tagging'}));fireEvent.keyDown(input,{key:'ArrowDown'});expect(document.activeElement).toBe(screen.getByRole('button',{pressed:true}));fireEvent.click(screen.getByRole('button',{pressed:true}));await waitFor(()=>expect(org).toHaveBeenCalledWith({op:'tagging',ids:['a'],tag:'t',add:false}));});
it('creates a missing tag and immediately reloads choices',async()=>{let created=false;org.mockImplementation(async(r:{op:string})=>{if(r.op==='assigned')return [];if(r.op==='tag'){created=true;return {id:'new'};}return r.op==='tags'?{items:created?[{id:'new',name:'New',color:'#334455',count:1}]:[],next:null,exact:created}:{};});const changed=vi.fn();render(<EscapeManagerProvider><TagPicker ids={['a']} close={vi.fn()} changed={changed}/></EscapeManagerProvider>);fireEvent.change(screen.getByRole('searchbox'),{target:{value:'New'}});fireEvent.click(await screen.findByRole('button',{name:'Create “New” and assign'}));await screen.findByText('New');expect(changed).toHaveBeenCalled();expect(org).toHaveBeenCalledWith({op:'tagging',ids:['a'],tag:'new',add:true});});
it('retains a failed lifecycle review and respects Escape',async()=>{const close=vi.fn();render(<EscapeManagerProvider><LifecycleReview title="Empty Trash" description="All eligible resources" close={close} apply={async()=>{throw Error('protected');}}/></EscapeManagerProvider>);fireEvent.click(screen.getByRole('button',{name:'Confirm'}));await screen.findByRole('alert');await waitFor(()=>expect((screen.getByRole('button',{name:'Confirm'}) as HTMLButtonElement).disabled).toBe(false));expect(close).not.toHaveBeenCalled();fireEvent.keyDown(document,{key:'Escape'});await waitFor(()=>expect(close).toHaveBeenCalled());});

it('reports stable tag identity and fresh labels for rename and deletion',async()=>{org.mockResolvedValue({id:'t'});const changed=vi.fn();render(<EscapeManagerProvider><TagForm tag={{id:'t',name:'Before',color:'#334455',count:2}} close={vi.fn()} changed={changed}/></EscapeManagerProvider>);fireEvent.change(screen.getByRole('textbox',{name:'Tag name'}),{target:{value:'After'}});fireEvent.click(screen.getByRole('button',{name:'Save tag'}));await waitFor(()=>expect(changed).toHaveBeenCalledWith({id:'t',name:'After',color:'#334455',count:2}));org.mockResolvedValue(null);fireEvent.click(screen.getByRole('checkbox'));fireEvent.click(screen.getByRole('button',{name:'Delete tag'}));await waitFor(()=>expect(changed).toHaveBeenLastCalledWith({id:'t',name:'',color:'#334455',count:2}));});

it('keeps the focused assignment choice available during a durable write',async()=>{let finish!:()=>void;org.mockImplementation(async(r:{op:string})=>r.op==='assigned'?[{id:'a',tags:[]}]:r.op==='tagging'?new Promise<void>(resolve=>{finish=resolve;}):{items:[{id:'t',name:'Focus',color:'#334455',count:0}],next:null,exact:true});render(<EscapeManagerProvider><TagPicker ids={['a']} close={vi.fn()} changed={vi.fn()}/></EscapeManagerProvider>);const option=(await screen.findByText('Focus')).closest('button')!;option.focus();fireEvent.click(option);await waitFor(()=>expect(option.getAttribute('aria-disabled')).toBe('true'));expect((option as HTMLButtonElement).disabled).toBe(false);expect(document.activeElement).toBe(option);finish();await waitFor(()=>expect(option.getAttribute('aria-disabled')).toBe('false'));});

it('removes old tag choices and pagination when an assignment query changes',async()=>{
 const fixture=(name:string,next:string|null=null)=>({items:[{id:name,name,color:'#334455',count:0}],next,exact:true});
 org.mockImplementation(async(r:{op:string;query:string})=>{
  if(r.op==='assigned')return [{id:'a',tags:[]}];
  if(r.op==='tags')return r.query==='current'?fixture('Current'):fixture('Old','old-cursor');
  return {};
 });
 render(<EscapeManagerProvider><TagPicker ids={['a']} close={vi.fn()} changed={vi.fn()}/></EscapeManagerProvider>);
 await screen.findByText('Old');
 fireEvent.change(screen.getByRole('searchbox'),{target:{value:'current'}});
 expect(screen.queryByText('Old')).toBeNull();
 expect(screen.queryByRole('button',{name:'Next tags'})).toBeNull();
 expect(screen.getByRole('status').textContent).toBe('Loading tags…');
 fireEvent.click((await screen.findByText('Current')).closest('button')!);
 await waitFor(()=>expect(org).toHaveBeenCalledWith({op:'tagging',ids:['a'],tag:'Current',add:true}));
 expect(org).not.toHaveBeenCalledWith(expect.objectContaining({op:'tagging',tag:'Old'}));
});

it('never offers a refreshed tag assignment with stale membership data',async()=>{
 let assigned=false;
 let refresh!:()=>void;
 org.mockImplementation(async(r:{op:string})=>{
  if(r.op==='tags')return {items:[{id:'t',name:'Refresh',color:'#334455',count:0}],next:null,exact:true};
  if(r.op==='tagging'){assigned=true;return {};}
  if(r.op==='assigned')return !assigned?[{id:'a',tags:[]}]:new Promise(resolve=>{refresh=()=>resolve([{id:'a',tags:['t']}]);});
  return {};
 });
 render(<EscapeManagerProvider><TagPicker ids={['a']} close={vi.fn()} changed={vi.fn()}/></EscapeManagerProvider>);
 const option=(await screen.findByText('Refresh')).closest('button')!;
 option.focus();
 fireEvent.click(option);
 await waitFor(()=>expect(option.getAttribute('aria-disabled')).toBe('true'));
 fireEvent.click(option);
 expect(org.mock.calls.filter(([r])=>r.op==='tagging')).toHaveLength(1);
 await waitFor(()=>expect(typeof refresh).toBe('function'));
 refresh();
 await waitFor(()=>expect(option.getAttribute('aria-pressed')).toBe('true'));
 expect(option.getAttribute('aria-disabled')).toBe('false');
 expect(document.activeElement).toBe(option);
});

it('starts a fresh tag browser page when a controlled query or inventory changes',async()=>{
 org.mockImplementation(async(r:{op:string;query:string;after:string|null})=>({
  items:[{id:r.query,name:r.query+(r.after?' page two':' first'),color:'#334455',count:1}],
  next:r.after?null:'old-cursor',
 }));
 const choose=vi.fn(),changed=vi.fn();
 const tree=(queryValue:string,revision:number)=><EscapeManagerProvider><TagBrowser choose={choose} changed={changed} queryValue={queryValue} revision={revision}/></EscapeManagerProvider>;
 const view=render(tree('alpha',1));
 await screen.findByRole('button',{name:'Show resources tagged alpha first'});
 fireEvent.click(screen.getByRole('button',{name:'Next tags'}));
 await screen.findByRole('button',{name:'Show resources tagged alpha page two'});
 view.rerender(tree('beta',1));
 expect(screen.queryByRole('button',{name:'Show resources tagged alpha page two'})).toBeNull();
 await screen.findByRole('button',{name:'Show resources tagged beta first'});
 expect(org).toHaveBeenLastCalledWith({op:'tags',query:'beta',after:null});
 fireEvent.click(screen.getByRole('button',{name:'Next tags'}));
 await screen.findByRole('button',{name:'Show resources tagged beta page two'});
 view.rerender(tree('beta',2));
 await screen.findByRole('button',{name:'Show resources tagged beta first'});
 expect(org).toHaveBeenLastCalledWith({op:'tags',query:'beta',after:null});
});
