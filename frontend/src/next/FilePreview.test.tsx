// @vitest-environment jsdom
import {act,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {expect,it,vi} from 'vitest';
import {EscapeManagerProvider} from '../lib/escape/EscapeManagerProvider';
import FilePreview from './FilePreview';
import {FileView} from './MediaView';

const {media,original}=vi.hoisted(()=>({media:vi.fn(),original:vi.fn()}));
vi.mock('./media',()=>({media,original,native:vi.fn()}));
const {getDocument}=vi.hoisted(()=>({getDocument:vi.fn()}));
vi.mock('pdfjs-dist',()=>({getDocument,GlobalWorkerOptions:{},AnnotationMode:{DISABLE:0},TextLayer:class{render=async()=>{};cancel=()=>{};},PasswordResponses:{NEED_PASSWORD:1,INCORRECT_PASSWORD:2}}));

it('preserves the viewer across placement changes and gives Escape to the preview',async()=>{
  media.mockResolvedValue({name:'notes.txt',bytes:6});
  original.mockResolvedValue({buffer:new TextEncoder().encode('sample').buffer});
  const close=vi.fn();
  const mounted=render(<EscapeManagerProvider><FilePreview id="file" title="Text" placement="side" opacity={.8} close={close}/></EscapeManagerProvider>);
  const content=await screen.findByText('sample');
  expect(screen.getByRole('region',{name:'Text'})).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('button',{name:'Close file preview'}));
  fireEvent.click(screen.getByRole('button',{name:'Expand file preview'}));
  expect(screen.getByRole('dialog',{name:'Text'})).toBeTruthy();
  expect(screen.getByText('sample')).toBe(content);
  fireEvent.keyDown(document,{key:'Escape'});
  await waitFor(()=>expect(close).toHaveBeenCalledOnce());
  mounted.unmount();
});

it('contains focus only while the file preview is floating',async()=>{
  media.mockResolvedValue({name:'notes.txt',bytes:6});
  original.mockResolvedValue({buffer:new TextEncoder().encode('sample').buffer});
  const geometry=vi.spyOn(HTMLElement.prototype,'getClientRects').mockReturnValue([new DOMRect(0,0,10,10)] as unknown as DOMRectList);
  const mounted=render(<EscapeManagerProvider><button>Workspace control</button><FilePreview id="file" title="Text" placement="side" opacity={.8} close={()=>{}}/></EscapeManagerProvider>);
  try{
    const content=await screen.findByText('sample'),workspace=screen.getByRole('button',{name:'Workspace control'});
    workspace.focus();
    expect(document.activeElement===workspace).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:'Expand file preview'}));
    const floating=screen.getByRole('dialog',{name:'Text'});
    workspace.focus();
    expect(floating.contains(document.activeElement)).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:'Move preview to the side'}));
    expect(screen.getByRole('region',{name:'Text'}).contains(content)).toBe(true);
    workspace.focus();
    expect(document.activeElement===workspace).toBe(true);
  }finally{mounted.unmount();geometry.mockRestore();}
});

it('ignores a prior file receipt after the preview changes identity',async()=>{
  let finishOld!:(result:{name:string;bytes:number})=>void;
  media.mockImplementation((request:{id:string})=>request.id==='old'
    ?new Promise(resolve=>{finishOld=resolve;})
    :Promise.resolve({name:'current.txt',bytes:4}));
  original.mockResolvedValue({buffer:new TextEncoder().encode('current preview').buffer});
  const mounted=render(<FileView id="old" workspace="root"/>);
  mounted.rerender(<FileView id="new" workspace="root"/>);
  await screen.findByText('current preview');
  await act(async()=>{finishOld({name:'stale.txt',bytes:4});});
  expect(screen.queryByText(/stale\.txt/)).toBeNull();
  expect(original).toHaveBeenLastCalledWith('new','root');
  mounted.unmount();
});

it('keeps PDF password retries in the current preview and destroys the task when it closes',async()=>{
  const destroy=vi.fn().mockResolvedValue(undefined);
  const task={promise:new Promise(()=>{}),destroy,onPassword:vi.fn<(send:(value:string)=>void,reason:number)=>void>()};
  getDocument.mockReturnValue(task);
  media.mockResolvedValue({name:'protected.pdf',bytes:8});
  original.mockResolvedValue({buffer:new TextEncoder().encode('%PDF-1.7').buffer});
  const observer=vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}});
  const mounted=render(<FileView id="pdf" workspace="fixture"/>);
  try {
    await waitFor(()=>expect(getDocument).toHaveBeenCalled());
    const send=vi.fn();
    act(()=>task.onPassword(send,1));
    const field=screen.getByLabelText('PDF password') as HTMLInputElement;
    fireEvent.change(field,{target:{value:'wrong fixture password'}});
    fireEvent.submit(field.form!);
    expect(send).toHaveBeenCalledWith('wrong fixture password');
    expect(field.value).toBe('');
    act(()=>task.onPassword(send,2));
    expect(screen.getByRole('alert').textContent).toContain('Incorrect PDF password');
    expect((screen.getByLabelText('PDF password') as HTMLInputElement).value).toBe('');
    mounted.rerender(<FileView id="pdf" workspace="different fixture"/>);
    expect(destroy).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText('PDF password')).toBeNull();
  } finally {
    mounted.unmount();
    observer.unstubAllGlobals();
  }
});

it('cancels a pending PDF search when the find text is changed',async()=>{
  let finish:(()=>void)|undefined;
  const done={done:true};
  const page=(getReader:()=>unknown)=>({
    getViewport:()=>({width:400,height:600}),
    render:()=>({promise:Promise.resolve(),cancel:()=>{}}),
    cleanup:()=>{},streamTextContent:()=>({getReader}),
  });
  const first=page(()=>({read:async()=>done,releaseLock:()=>{}}));
  let settle:((value:unknown)=>void)|undefined;
  const cancel=vi.fn(async()=>settle?.(done));
  const second=page(()=>({
    read:()=>finish?Promise.resolve(done):new Promise(resolve=>{
      settle=resolve;
      finish=()=>resolve({done:false,value:{items:[{str:'needle'}]}});
    }),
    cancel,releaseLock:()=>{},
  }));
  const getPage=vi.fn(async(n:number)=>n===1?first:second);
  getDocument.mockReturnValue({promise:Promise.resolve({numPages:2,getPage}),destroy:vi.fn().mockResolvedValue(undefined)});
  media.mockResolvedValue({name:'fixture.pdf',bytes:8});
  original.mockResolvedValue({buffer:new TextEncoder().encode('%PDF-1.7').buffer});
  const observer=vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}});
  const mounted=render(<EscapeManagerProvider><FileView id="pdf-find" workspace="fixture"/></EscapeManagerProvider>);
  try{
    const find=await screen.findByRole('button',{name:'Find in PDF'});
    await waitFor(()=>expect((find as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(find);
    const input=screen.getByRole('searchbox',{name:'Find PDF text'});
    fireEvent.change(input,{target:{value:'needle'}});
    fireEvent.submit(input.closest('form')!);
    await waitFor(()=>expect(finish).toBeTypeOf('function'));
    fireEvent.change(input,{target:{value:''}});
    await act(async()=>finish?.());
    expect(screen.getByText('Page 1 of 2')).toBeTruthy();
    expect(screen.queryByText(/Found on|Searching PDF text/)).toBeNull();
    expect((screen.getByRole('button',{name:'Next match'}) as HTMLButtonElement).disabled).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
  }finally{mounted.unmount();observer.unstubAllGlobals();}
});

it('dismisses PDF Find without stealing focus back from the editor beside it',async()=>{
 const page={
  getViewport:()=>({width:400,height:600}),
  render:()=>({promise:Promise.resolve(),cancel:()=>{}}),
  cleanup:()=>{},
  streamTextContent:()=>new ReadableStream({
   start(controller){controller.enqueue({items:[{str:'Needle phrase',hasEOL:false}]});controller.close();},
  }),
 };
 getDocument.mockReturnValue({promise:Promise.resolve({numPages:1,getPage:async()=>page}),destroy:vi.fn().mockResolvedValue(undefined)});
 media.mockResolvedValue({name:'fixture.pdf',bytes:8});
 original.mockResolvedValue({buffer:new TextEncoder().encode('%PDF-1.7').buffer});
 vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}});
 const close=vi.fn();
 const mounted=render(<EscapeManagerProvider><button>Editor control</button><FilePreview id="find" title="Fixture PDF" placement="side" opacity={.8} close={close}/></EscapeManagerProvider>);
 try {
  const find=await screen.findByRole('button',{name:'Find in PDF'});
  await waitFor(()=>expect((find as HTMLButtonElement).disabled).toBe(false));
  const search=async()=>{
   fireEvent.click(find);
   const input=await screen.findByRole('searchbox',{name:'Find PDF text'});
   expect(document.activeElement).toBe(input);
   fireEvent.change(input,{target:{value:'needle phrase'}});
   fireEvent.submit(input.closest('form')!);
   await screen.findByText('Found on 1 page.');
   return input;
  };
  const input=await search();
  fireEvent.keyDown(input,{key:'Escape'});
  expect(document.activeElement).toBe(find);
  expect(screen.queryByText('Found on 1 page.')).toBeNull();

  await search();
  const editor=screen.getByRole('button',{name:'Editor control'});
  editor.focus();
  fireEvent.keyDown(editor,{key:'Escape'});
  expect(screen.queryByRole('searchbox',{name:'Find PDF text'})).toBeNull();
  expect(screen.queryByText('Found on 1 page.')).toBeNull();
  expect(document.activeElement).toBe(editor);
  expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(editor,{key:'Escape'});
  expect(close).toHaveBeenCalledOnce();
 } finally {
  mounted.unmount();
  vi.unstubAllGlobals();
 }
});
