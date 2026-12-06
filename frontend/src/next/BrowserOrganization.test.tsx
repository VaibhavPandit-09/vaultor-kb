// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {EscapeManagerProvider} from '../lib/escape/EscapeManagerProvider';
import {TagsEditor,type BrowserOrganizationRequest} from './BrowserOrganization';

afterEach(cleanup);
const tag=(id:string)=>({id,name:id,color:'#334455'});
const deferred=<T,>()=>{
 let resolve!:(value:T)=>void;
 const promise=new Promise<T>(done=>{resolve=done;});
 return {promise,resolve};
};
type Page={items:ReturnType<typeof tag>[];next:string|null;exact:boolean};

it('only offers connected tag actions and create after the active query resolves',async()=>{
 const late=deferred<Page>(), newest=deferred<Page>();
 const send=vi.fn((path:string)=>{
  if(path.includes('q=second'))return late.promise;
  if(path.includes('q=third'))return newest.promise;
  return Promise.resolve({items:[tag('Old')],next:'old-cursor',exact:false});
 });
 const assign=vi.fn(async()=>{});
 render(<EscapeManagerProvider><TagsEditor send={send as BrowserOrganizationRequest} close={vi.fn()} changed={vi.fn()} assign={assign}/></EscapeManagerProvider>);
 await screen.findByText('Old');
 const search=screen.getByRole('searchbox');
 fireEvent.change(search,{target:{value:'second'}});
 expect(screen.queryByText('Old')).toBeNull();
 expect(screen.queryByRole('button',{name:'Next tags'})).toBeNull();
 expect(screen.queryByRole('button',{name:'Create and assign second'})).toBeNull();
 fireEvent.change(search,{target:{value:'third'}});
 await act(async()=>newest.resolve({items:[tag('Third')],next:null,exact:true}));
 await act(async()=>late.resolve({items:[tag('Second')],next:'stale',exact:false}));
 expect(screen.queryByText('Second')).toBeNull();
 expect(screen.queryByRole('button',{name:'Create and assign third'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:/Third/}));
 await waitFor(()=>expect(assign).toHaveBeenCalledWith(tag('Third'),true));
});

it('keeps keyboard focus but prevents repeating a connected tag write while refreshing',async()=>{
 const refresh=deferred<Page>(), sessionTag=tag('Keep focus');
 const page={items:[sessionTag],next:null,exact:true};
 const send=vi.fn().mockResolvedValueOnce(page).mockReturnValueOnce(refresh.promise);
 const assigned=vi.fn(async()=>{});
 render(<EscapeManagerProvider><TagsEditor send={send as BrowserOrganizationRequest} close={vi.fn()} changed={vi.fn()} assign={assigned}/></EscapeManagerProvider>);
 const row=await screen.findByRole('button',{name:/Keep focus/}); row.focus();
 fireEvent.click(row);
 await waitFor(()=>expect(row.getAttribute('aria-disabled')).toBe('true'));
 fireEvent.click(row);
 expect(assigned).toHaveBeenCalledTimes(1);
 expect(document.activeElement).toBe(row);
 await act(async()=>refresh.resolve(page));
 await waitFor(()=>expect(row.getAttribute('aria-disabled')).toBe('false'));
 expect(document.activeElement).toBe(row);
});
