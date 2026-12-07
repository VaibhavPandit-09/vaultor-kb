import { afterEach, expect, it, vi } from 'vitest';
import { EditingSession } from './editing';
import { command, type Note } from './client';
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{type:'text',text}] }] });
const note = (): Note => ({id:'a',title:'Test',revision:1,content:doc('saved')});
afterEach(() => vi.useRealTimers());
it('captures once for a burst, protects before commit and performs no idle polling',async()=>{
  vi.useFakeTimers(); const calls: string[]=[]; const capture=vi.fn(()=>doc('draft'));
  const invoke=vi.fn(async(r:{kind:string})=>{calls.push(r.kind);return {revision:2};});
  const changed=vi.fn(),s=new EditingSession(changed,()=>{},invoke as unknown as typeof command);s.adopt(note());
  for(let i=0;i<20;i++)s.edit('a',{capture});
  expect(capture).not.toHaveBeenCalled();expect(changed).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(260);expect(capture).toHaveBeenCalledTimes(1);expect(s.status('a')).toBe('draft protected');
  s.releaseViews();capture.mockImplementation(()=>{throw Error('Editor destroyed');});
  await s.flushAll();expect(calls).toEqual(['draft','commitDraft']);expect(s.status('a')).toBe('saved');
  expect(invoke.mock.calls[1][0]).toEqual({kind:'commitDraft',id:'a',revision:1,proof:{token:expect.any(String),sequence:20}});
  await vi.advanceTimersByTimeAsync(300000);expect(calls).toEqual(['draft','commitDraft']);
});
it('keeps a second edit made during an in-flight save and uses its new revision',async()=>{
  vi.useFakeTimers();let release!:()=>void;const revisions:number[]=[];let saving=0;
  const invoke=vi.fn(async(r:{kind:string;revision?:number})=>{if(r.kind==='commitDraft'){revisions.push(r.revision!);if(++saving===1)await new Promise<void>(r=>release=r);return {revision:r.revision!+1};}return {};});
  const s=new EditingSession(()=>{},()=>{},invoke as unknown as typeof command);s.adopt(note());s.edit('a',{capture:()=>doc('first')});
  const first=s.flushAll();await vi.waitFor(()=>expect(release).toBeDefined());
  s.edit('a',{capture:()=>doc('last')});s.releaseViews();const protection=s.protect('a');release();await first;await protection;
  expect(revisions).toEqual([1,2]);expect(s.get('a')?.content).toEqual(doc('last'));expect(s.status('a')).toBe('saved');
});
it('retains protected conflicts, allows parking and never retries a stale save silently',async()=>{
  vi.useFakeTimers();const conflict=vi.fn();const calls:string[]=[];
  const invoke=vi.fn(async(r:{kind:string})=>{calls.push(r.kind);if(r.kind==='commitDraft')throw Error('Note revision conflict');return {};});
  const s=new EditingSession(()=>{},conflict,invoke as unknown as typeof command);s.adopt(note());s.edit('a',{capture:()=>doc('mine')});
  await expect(s.flushAll()).rejects.toThrow('revision conflict');expect(s.status('a')).toBe('conflict');expect(conflict).toHaveBeenCalledWith('a');
  await expect(s.flushAll()).rejects.toThrow('Saved version changed');expect(calls).toEqual(['draft','commitDraft']);
  expect(s.saveFailure()).toBe('protected');
  s.edit('a',{capture:()=>doc('later unsaved change')});
  expect(s.saveFailure()).toBe('unprotected');
  await s.protect('a');expect(s.saveFailure()).toBe('protected');
  await s.park('a');expect(s.get('a')).toBeUndefined();expect(calls).not.toContain('discardDraft');
});
it('does not discard an old durable draft after protection failure',async()=>{
  vi.useFakeTimers();const invoke=vi.fn(async()=>{throw Error('disk full');});
  const s=new EditingSession(()=>{},()=>{},invoke as unknown as typeof command);s.adopt(note());s.edit('a',{capture:()=>doc('unsent')});
  await expect(s.flushAll()).rejects.toThrow('disk full');expect(s.dirty('a')).toBe(true);expect(s.status('a')).toBe('failed');
});

it('distinguishes a retained older draft from protection of the latest edit',async()=>{
  vi.useFakeTimers();
  let failDraft=false;
  const invoke=vi.fn(async(r:{kind:string})=>{
    if(r.kind==='draft'&&failDraft)throw Error('disk full');
    if(r.kind==='commitDraft'&&!failDraft)throw Error('commit unavailable');
    return {revision:2};
  });
  const s=new EditingSession(()=>{},()=>{},invoke as unknown as typeof command);
  s.adopt(note());s.edit('a',{capture:()=>doc('durable')});
  await expect(s.flush('a')).rejects.toThrow('commit unavailable');
  expect(s.saveFailure()).toBe('protected');
  failDraft=true;
  s.edit('a',{capture:()=>doc('more recent')});
  await expect(s.flush('a')).rejects.toThrow('disk full');
  expect(s.saveFailure()).toBe('unprotected');
  expect(s.get('a')?.content).toEqual(doc('durable'));
});

it('evicts only inactive clean bodies while keeping shared active views and dirty journals',()=>{vi.useFakeTimers();const s=new EditingSession(()=>{},()=>{});s.adopt(note());s.adopt({...note(),id:'b'});s.adopt({...note(),id:'c'});s.edit('c',{title:'Unsaved'});s.releaseInactive(['a','a']);expect(s.get('a')).toBeDefined();expect(s.get('b')).toBeUndefined();expect(s.get('c')?.title).toBe('Unsaved');s.releaseInactive([]);expect(s.get('a')).toBeUndefined();expect(s.get('c')).toBeDefined();});
it('zero-delay autosave still journals before committing and leaves no idle work',async()=>{
 vi.useFakeTimers();const calls:string[]=[];const invoke=vi.fn(async(r:{kind:string})=>{calls.push(r.kind);return {revision:2};});const session=new EditingSession(()=>{},()=>{},invoke as unknown as typeof command);session.adopt(note());session.setAutosaveDelay(0);session.edit('a',{capture:()=>doc('immediate')});await vi.advanceTimersByTimeAsync(1);expect(calls).toEqual(['draft','commitDraft']);expect(session.status('a')).toBe('saved');await vi.advanceTimersByTimeAsync(30000);expect(calls).toEqual(['draft','commitDraft']);
});

it('reports a protected draft after retrying a journal failure, and keeps publication failures visible',async()=>{
  vi.useFakeTimers();
  const invoke=vi.fn()
    .mockRejectedValueOnce(Error('journal unavailable'))
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(Error('commit unavailable'))
    .mockResolvedValueOnce({revision:2});
  const s=new EditingSession(()=>{},()=>{},invoke as unknown as typeof command);
  s.adopt(note());
  s.edit('a',{capture:()=>doc('keep this draft')});
  await expect(s.flush('a')).rejects.toThrow('journal unavailable');
  expect(s.saveFailure()).toBe('unprotected');
  await s.protect('a');
  expect(s.get('a')?.content).toEqual(doc('keep this draft'));
  expect(s.status('a')).toBe('draft protected');
  expect(s.saveFailure()).toBeNull();
  await expect(s.flush('a')).rejects.toThrow('commit unavailable');
  await s.protect('a');
  expect(s.status('a')).toBe('failed');
  expect(s.saveFailure()).toBe('protected');
  await s.flush('a');
  expect(s.status('a')).toBe('saved');
});
