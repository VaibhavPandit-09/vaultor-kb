// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import TagFilter from './TagFilter';
import {org} from './client';

vi.mock('./client',()=>({org:vi.fn()}));
const service=vi.mocked(org);
const tag=(id:string)=>({id,name:id,color:'#364f72',count:1});
const tick=()=>act(async()=>{await vi.advanceTimersByTimeAsync(100);});

beforeEach(()=>{vi.useFakeTimers();service.mockReset();});
afterEach(()=>{cleanup();vi.useRealTimers();});

it('hides old choices and cursors immediately when starting a new query',async()=>{
  service.mockResolvedValueOnce({items:[tag('Previous')],next:'old-cursor'}).mockResolvedValueOnce({items:[tag('Current')],next:null});
  const choose=vi.fn();
  render(<TagFilter choose={choose}/>);
  await tick();
  expect(screen.getByRole('option',{name:/Previous/})).toBeTruthy();
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'current'}});
  expect(screen.queryByRole('option',{name:/Previous/})).toBeNull();
  expect(screen.queryByRole('button',{name:'Next tags'})).toBeNull();
  expect(screen.getByRole('listbox').getAttribute('aria-busy')).toBe('true');
  await tick();
  expect(service).toHaveBeenLastCalledWith({op:'tags',query:'current',after:null});
  fireEvent.click(screen.getByRole('option',{name:/Current/}));
  expect(choose).toHaveBeenCalledWith(tag('Current'));
});

it('discards a superseded reply and does not revive it on newer failure',async()=>{
  let resolveOld:(value:unknown)=>void=()=>{};
  service.mockImplementationOnce(()=>new Promise(resolve=>{resolveOld=resolve;})).mockRejectedValueOnce(new Error('Unavailable'));
  render(<TagFilter choose={vi.fn()}/>);
  await tick();
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'new'}});
  await tick();
  await act(async()=>{resolveOld({items:[tag('Stale')],next:'older'});});
  expect(screen.queryByRole('option',{name:/Stale/})).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('Unavailable');
  expect(screen.getByRole('listbox').getAttribute('aria-busy')).toBe('false');
});

it('reports an empty page only after the results arrive and retains the clear option',async()=>{
  service.mockResolvedValueOnce({items:[],next:null});
  const choose=vi.fn();
  render(<TagFilter value="old" name="Old" choose={choose}/>);
  expect(screen.getByRole('status').textContent).toBe('Loading tags…');
  await tick();
  expect(screen.getByRole('status').textContent).toBe('No matching tags.');
  fireEvent.click(screen.getByRole('option',{name:/Old · clear/}));
  expect(choose).toHaveBeenCalledWith();
});
