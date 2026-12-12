// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {useState} from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import WritingSettings from './WritingSettings';
import type {WritingPreferences} from './writing';

const invoke=vi.hoisted(()=>vi.fn());
vi.mock('@tauri-apps/api/core',()=>({invoke}));
afterEach(()=>{cleanup();invoke.mockReset();});

it('starts Off and stores live opt-in, dialect and paragraph categories without starting the worker',async()=>{
 const save=vi.fn();
 function Settings(){
  const [value,setValue]=useState<WritingPreferences>();
  return <WritingSettings workspaceAvailable saving={false} preferences={value} save={next=>{save(next);setValue(next);}}/>;
 }
 invoke.mockResolvedValue({words:[]});
 render(<Settings/>);
 const toggle=screen.getByRole('switch',{name:'Live writing feedback'});
 expect(toggle.getAttribute('aria-checked')).toBe('false');
 await act(async()=>{});
 expect(invoke.mock.calls.every(([,args])=>args.request.op==='dictionaryList')).toBe(true);
 fireEvent.click(toggle);
 expect(save).toHaveBeenLastCalledWith({mode:'essential'});
 fireEvent.change(screen.getByRole('combobox',{name:'Default dictionary dialect'}),{target:{value:'indian'}});
 fireEvent.click(screen.getByRole('switch',{name:'Check tables'}));
 expect(save).toHaveBeenLastCalledWith({mode:'essential',dialect:'indian',checkTables:false});
 fireEvent.click(toggle);
 expect(save).toHaveBeenLastCalledWith({mode:'off',dialect:'indian',checkTables:false});
 expect(screen.getByRole('combobox',{name:'Dictionary scope'})).toBeTruthy();
 expect(screen.queryByRole('combobox',{name:'Live feedback level'})).toBeNull();
 expect(invoke.mock.calls.every(([,args])=>args.request.op==='dictionaryList')).toBe(true);
});

it('keeps dictionary scopes separate when adding and removing words',async()=>{
 const words={personal:['personalword'],workspace:['workspaceword']};
 invoke.mockImplementation(async (_command,{request})=>{
  const scope=request.scope as keyof typeof words;
  if(request.op==='dictionaryAdd')words[scope].push(request.word);
  if(request.op==='dictionaryRemove')words[scope]=words[scope].filter(word=>word!==request.word);
  return {words:[...words[scope]]};
 });
 render(<WritingSettings workspaceAvailable saving={false} preferences={{mode:'essential'}} save={()=>{}}/>);
 expect(await screen.findByText('personalword')).toBeTruthy();
 fireEvent.change(screen.getByRole('combobox',{name:'Dictionary scope'}),{target:{value:'workspace'}});
 const workspace=screen.getByRole('region',{name:'Workspace dictionary'});
 expect(await within(workspace).findByText('workspaceword')).toBeTruthy();
 expect(screen.queryByText('personalword')).toBeNull();
 fireEvent.change(within(workspace).getByRole('textbox',{name:'Word to add'}),{target:{value:'  vaultorism  '}});
 fireEvent.click(within(workspace).getByRole('button',{name:'Add word'}));
 expect(await within(workspace).findByText('vaultorism')).toBeTruthy();
 expect(invoke).toHaveBeenCalledWith('writing',{request:{op:'dictionaryAdd',scope:'workspace',word:'vaultorism'}});
 fireEvent.click(within(workspace).getByRole('button',{name:'Remove workspaceword'}));
 await vi.waitFor(()=>expect(within(workspace).queryByText('workspaceword')).toBeNull());
 expect(invoke).toHaveBeenCalledWith('writing',{request:{op:'dictionaryRemove',scope:'workspace',word:'workspaceword'}});
 expect(words.personal).toEqual(['personalword']);
});

it('does not show a late personal response after switching to the workspace dictionary',async()=>{
 let finish!: (result:{words:string[]})=>void;
 invoke.mockImplementation((_command,{request})=>request.scope==='personal'
   ? new Promise(resolve=>{finish=resolve;})
   : Promise.resolve({words:['workspaceword']}));
 render(<WritingSettings workspaceAvailable saving={false} preferences={{mode:'essential'}} save={()=>{}}/>);
 fireEvent.change(screen.getByRole('combobox',{name:'Dictionary scope'}),{target:{value:'workspace'}});
 expect(await screen.findByText('workspaceword')).toBeTruthy();
 await act(async()=>finish({words:['latepersonalword']}));
 expect(screen.queryByText('latepersonalword')).toBeNull();
 expect(screen.getByText('workspaceword')).toBeTruthy();
});


it('maps legacy Review only to live Off and retains its settings until an explicit opt-in',()=>{
 invoke.mockResolvedValue({words:[]});
 const save=vi.fn();
 render(<WritingSettings workspaceAvailable saving={false} preferences={{mode:'reviewOnly',dialect:'indian'}} save={save}/>);
 const toggle=screen.getByRole('switch',{name:'Live writing feedback'});
 expect(toggle.getAttribute('aria-checked')).toBe('false');
 expect(save).not.toHaveBeenCalled();
 fireEvent.click(toggle);
 expect(save).toHaveBeenLastCalledWith({mode:'essential',dialect:'indian'});
});
