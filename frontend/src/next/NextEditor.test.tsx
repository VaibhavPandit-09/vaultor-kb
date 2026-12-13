// @vitest-environment jsdom
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { beforeAll,expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/core';
import { EscapeManagerProvider } from '../lib/escape/EscapeManagerProvider';
import { SharedNoteDocuments } from '../lib/sharedNoteDocuments';
import NextEditor from './NextEditor';
import {beginManagedHighlight,rememberColor} from './editorColors';
import {resourceLinkPluginKey} from '../components/editor/ResourceLinkDefinition';
import {captureImportTarget} from '../lib/importTarget';
vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
// jsdom has no text layout; these tests assert editor state,not popup geometry.
beforeAll(()=>Object.defineProperties(Range.prototype,{getClientRects:{configurable:true,value:()=>[]},getBoundingClientRect:{configurable:true,value:()=>new DOMRect(0,0,1,16)}}));

it('replaces only the mapped image placement across shared views and undoes without changing the sibling placement',async()=>{
  const documents=new SharedNoteDocuments(),editors:Editor[]=[],prepare=documents.prepare.bind(documents);
  vi.spyOn(documents,'prepare').mockImplementation((editor,scope)=>{editors.push(editor);prepare(editor,scope);});
  const image={type:'image',attrs:{resourceId:'existing-image',width:60,alignment:'right',alt:'Preserved caption'}};
  const note={id:'replacement-fixture',title:'Placements',revision:1,content:{type:'doc',content:[{type:'paragraph'},image,image]}};
  vi.stubGlobal('IntersectionObserver',class{observe(){}disconnect(){}});
  const mounted=render(<EscapeManagerProvider>{[0,1].map(pane=><NextEditor key={pane} pane={pane} note={note} documents={documents} changed={()=>{}} locked={false}/>)}</EscapeManagerProvider>);
  try{
    await waitFor(()=>expect(editors.filter(editor=>editor.isInitialized)).toHaveLength(2));
    const [first,second]=editors;
    const expected=first.state.doc.child(1),position=first.state.doc.child(0).nodeSize;
    const target=captureImportTarget(first,{from:position,to:position});
    act(()=>{second.commands.insertContentAt(1,'A shared edit');});
    act(()=>target.replaceNode(expected,{resourceId:'replacement-image'}));
    expect(second.state.doc.child(1).attrs).toMatchObject({resourceId:'replacement-image',width:60,alignment:'right'});
    expect(second.state.doc.child(2).attrs.resourceId).toBe('existing-image');
    act(()=>{second.commands.undo();});
    expect(first.state.doc.child(1).attrs.resourceId).toBe('existing-image');
    expect(first.getText()).toContain('A shared edit');
  }finally{mounted.unmount();vi.unstubAllGlobals();vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});}
});
it('journals document edits but does not treat locking and selection as edits',async()=>{
  const documents=new SharedNoteDocuments(),changed=vi.fn();let editor!:Editor;
  const prepare=documents.prepare.bind(documents);
  vi.spyOn(documents,'prepare').mockImplementation((value,scope)=>{editor=value;prepare(value,scope);});
  const note={id:'a',title:'A',revision:1,content:{type:'doc',content:[{type:'paragraph'}]}};
  const view=(locked:boolean)=><EscapeManagerProvider><div className="next-document"><div className="next-note-bar"><div className="next-note-actions"/></div><NextEditor note={note} documents={documents} changed={changed} locked={locked} pane={0}/></div></EscapeManagerProvider>;
  const mounted=render(view(false));await waitFor(()=>expect(editor?.isInitialized).toBe(true));
  expect((await mounted.findByRole('button',{name:'Note formatting'})).closest('.next-note-actions')).toBeTruthy();
  expect(changed).not.toHaveBeenCalled();
  expect(mounted.getByRole('button',{name:'Note formatting'}).closest('.next-note-bar')).toBeTruthy();fireEvent.click(mounted.getByRole('button',{name:'Note formatting'}));await waitFor(()=>expect(mounted.getByLabelText('Insert resource link')).toBeTruthy());fireEvent.click(mounted.getByRole('button',{name:'Paragraph style: Paragraph'}));expect((await mounted.findByRole('menuitemradio',{name:'Paragraph'})).getAttribute('aria-checked')).toBe('true');fireEvent.keyDown(document,{key:'Escape'});await waitFor(()=>expect(mounted.queryByRole('menuitemradio',{name:'Paragraph'})).toBeNull());expect(changed).not.toHaveBeenCalled();fireEvent.click(mounted.getByLabelText('Insert resource link'));act(()=>{editor.commands.insertContent('M9');});expect(resourceLinkPluginKey.getState(editor.state)).toMatchObject({active:true,query:'M9'});act(()=>{editor.commands.setContent(note.content);editor.view.dispatch(editor.state.tr.setMeta(resourceLinkPluginKey,{active:false,range:null,query:''}));});changed.mockClear();
  const target=captureImportTarget(editor,editor.state.selection);act(()=>target.insert([{type:'text',text:'mapped anchor'}]));expect(editor.getText()).toContain('mapped anchor');changed.mockClear();
  act(()=>{editor.commands.insertContent('actual edit');});expect(changed).toHaveBeenCalledTimes(1);
  mounted.rerender(view(true));await waitFor(()=>expect(editor.isEditable).toBe(false));
  const protectedContent=editor.getJSON();act(()=>{editor.commands.insertContent('must not change a locked document');});expect(editor.getJSON()).toEqual(protectedContent);expect(changed).toHaveBeenCalledTimes(1);
  mounted.rerender(view(false));await waitFor(()=>expect(editor.isEditable).toBe(true));
  act(()=>{editor.commands.setTextSelection(1);});expect(changed).toHaveBeenCalledTimes(1);
  mounted.unmount();
});
it('shares rich managed blocks and undo between panes without enabling the linked schema',async()=>{
  const documents=new SharedNoteDocuments(),editors:Editor[]=[];const prepare=documents.prepare.bind(documents);vi.spyOn(documents,'prepare').mockImplementation((value,scope)=>{editors.push(value);prepare(value,scope);});
  const note={id:'rich',title:'Rich',revision:1,content:{type:'doc',content:[{type:'paragraph'}]}};
  const mounted=render(<EscapeManagerProvider>{[0,1].map(pane=><NextEditor key={pane} note={note} documents={documents} changed={()=>{}} locked={false} pane={pane}/>)}</EscapeManagerProvider>);
  await waitFor(()=>expect(editors.filter(e=>e.isInitialized)).toHaveLength(2));
  act(()=>{editors[0].commands.insertContent([{type:'paragraph',content:[{type:'resourceLink',attrs:{resourceId:'target',label:'Target',type:'note'}}]},{type:'codeBlock',attrs:{language:'javascript'},content:[{type:'text',text:'const value = 1;'}]}]);});
  expect(editors[1].getJSON()).toEqual(editors[0].getJSON());expect(editors[0].getJSON().content?.some(n=>n.type==='codeBlock')).toBe(true);
  let linkPosition=0;editors[0].state.doc.descendants((node,pos)=>{if(node.type.name==='resourceLink')linkPosition=pos;});act(()=>{editors[0].view.focus();editors[0].commands.setNodeSelection(linkPosition);});expect(mounted.container.querySelector('.next-editor-tools[data-selection=true]')).toBeNull();
  act(()=>{editors[0].commands.insertTable({rows:2,cols:2,withHeaderRow:true});editors[0].commands.addColumnAfter();});expect(editors[1].getJSON()).toEqual(editors[0].getJSON());
  mounted.unmount();
});

it('restores a bounded caret without treating restoration or later selection as document edits',async()=>{const documents=new SharedNoteDocuments(),changed=vi.fn(),positionChanged=vi.fn();let editor!:Editor;const prepare=documents.prepare.bind(documents);vi.spyOn(documents,'prepare').mockImplementation((value,scope)=>{editor=value;prepare(value,scope);});const note={id:'caret',title:'Caret',revision:1,content:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Reading position'}]}]}};const mounted=render(<EscapeManagerProvider><NextEditor note={note} documents={documents} changed={changed} locked={false} pane={0} initialSelection={{from:7,to:7}} positionChanged={positionChanged}/></EscapeManagerProvider>);await waitFor(()=>expect(editor?.state.selection.from).toBe(7));expect(changed).not.toHaveBeenCalled();act(()=>editor.commands.setTextSelection(4));expect(positionChanged).toHaveBeenLastCalledWith({from:4,to:4});expect(changed).not.toHaveBeenCalled();mounted.unmount();});

it('uses the original resource chip for ordinary journey navigation and modified beside opening',async()=>{const openResource=vi.fn(),changed=vi.fn();const mounted=render(<EscapeManagerProvider><NextEditor note={{id:'links',title:'Links',revision:1,content:{type:'doc',content:[{type:'paragraph',content:[{type:'resourceLink',attrs:{resourceId:'target',label:'Target',type:'note'}}]}]}}} documents={new SharedNoteDocuments()} changed={changed} locked={false} pane={0} openResource={openResource}/></EscapeManagerProvider>);const chip=await mounted.findByRole('button',{name:'Open Note · Target'});fireEvent.click(chip);expect(openResource).toHaveBeenLastCalledWith('target',false);fireEvent.click(chip,{ctrlKey:true});expect(openResource).toHaveBeenLastCalledWith('target',true);expect(changed).not.toHaveBeenCalled();mounted.unmount();});
it('reopens contextual formatting when the same text is selected again after Escape',async()=>{
 const documents=new SharedNoteDocuments();let editor!:Editor;const prepare=documents.prepare.bind(documents);vi.spyOn(documents,'prepare').mockImplementation((value,scope)=>{editor=value;prepare(value,scope);});
 const note={id:'reselect',title:'Reselect',revision:1,content:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Hello world'}]}]}};
 const mounted=render(<EscapeManagerProvider><div className="next-document"><div className="next-note-bar"/><NextEditor note={note} documents={documents} changed={()=>{}} locked={false} pane={0}/></div></EscapeManagerProvider>);await waitFor(()=>expect(editor?.isInitialized).toBe(true));act(()=>{editor.view.focus();editor.commands.setTextSelection({from:1,to:6});});await waitFor(()=>expect(mounted.container.querySelector('[data-selection=true]')).toBeTruthy());fireEvent.keyDown(document,{key:'Escape'});await waitFor(()=>expect(mounted.container.querySelector('[data-selection=true]')).toBeNull());act(()=>{editor.commands.setTextSelection(3);editor.commands.setTextSelection({from:1,to:6});});await waitFor(()=>expect(mounted.container.querySelector('[data-selection=true]')).toBeTruthy());mounted.unmount();
});

it.each([false,true])('pastes Vaultor clipboard text literally into code and shares Undo (inside table %s)',async inTable=>{
 const documents=new SharedNoteDocuments(),editors:Editor[]=[],changed=vi.fn();
 const prepare=documents.prepare.bind(documents);
 vi.spyOn(documents,'prepare').mockImplementation((editor,scope)=>{editors.push(editor);prepare(editor,scope);});
 const before='const original = true;';
 const code={type:'codeBlock',attrs:{language:'javascript'},content:[{type:'text',text:before}]};
 const peer={type:'tableCell',content:[{type:'paragraph',content:[{type:'text',text:'Preserved cell'}]}]};
 const root=inTable?{type:'table',content:[{type:'tableRow',content:[{type:'tableCell',content:[code]},peer]}]}:code;
 const content={type:'doc',content:[root,{type:'paragraph'}]};
 const note={id:'paste-code',title:'Code paste',revision:1,content};
 const mounted=render(<EscapeManagerProvider>{[0,1].map(pane=><NextEditor
  key={pane} pane={pane} note={note} documents={documents} changed={changed} locked={false} workspace="fixture"
 />)}</EscapeManagerProvider>);
 try{
  await waitFor(()=>expect(editors.filter(editor=>editor.isInitialized)).toHaveLength(2));
  const [first,second]=editors;
  const codeNode=()=>inTable?first.state.doc.child(0).child(0).child(0).child(0):first.state.doc.child(0);
  let position=0;
  first.state.doc.descendants((node,offset)=>{if(node.type.name==='codeBlock')position=offset+1+node.content.size;});
  act(()=>{first.view.focus();first.commands.setTextSelection(position);});
  const text='\n\t[reference](https://example.invalid)\n';
  const html='<span data-vaultor-clipboard="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa">reference</span>';
  fireEvent.paste(first.view.dom,{clipboardData:{files:[],types:['text/plain','text/html'],getData:(mime:string)=>mime==='text/plain'?text:mime==='text/html'?html:''}});
  expect(codeNode().type.name).toBe('codeBlock');
  expect(codeNode().textContent).toBe(before+text);
  expect(first.state.doc.childCount).toBe(2);
  if(inTable)expect(first.state.doc.child(0).child(0).child(1).textContent).toBe('Preserved cell');
  expect(second.getJSON()).toEqual(first.getJSON());
  expect(changed).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(first.view.dom,{key:'z',code:'KeyZ',ctrlKey:true});
  expect(codeNode().textContent).toBe(before);
  expect(second.getJSON()).toEqual(first.getJSON());
 }finally{mounted.unmount();}
});

it('colors selected managed text, remembers both colors, and restores their marks on reopen',async()=>{
 const documents=new SharedNoteDocuments();
 const changed=vi.fn(),remember=vi.fn();
 let editor!:Editor;
 const prepare=documents.prepare.bind(documents);
 vi.spyOn(documents,'prepare').mockImplementation((value,scope)=>{editor=value;prepare(value,scope);});
 const note={id:'colors',title:'Colors',revision:1,content:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'alpha beta'}]}]}};
 const view=(value=note,linked=false)=><EscapeManagerProvider><NextEditor pane={0} note={value} documents={documents} locked={false} changed={changed} rememberColor={remember} colorPreferences={{lastHighlightColor:'green',lastTextColor:'purple'}} followLink={linked?()=>{}:undefined}/></EscapeManagerProvider>;
 const mounted=render(view());
 await waitFor(()=>expect(editor?.isInitialized).toBe(true));
 act(()=>{editor.view.focus();editor.commands.setTextSelection({from:1,to:6});});
 fireEvent.click(await mounted.findByRole('button',{name:'Apply last highlight color'}));
 fireEvent.click(mounted.getByRole('button',{name:'Choose font color'}));
 fireEvent.click(await mounted.findByRole('menuitemradio',{name:'red'}));
 expect(remember.mock.calls).toEqual([['highlight','green'],['text','red']]);
 const formatted=editor.getJSON();
 expect(formatted.content?.[0]?.content?.[0]?.marks).toEqual([
  expect.objectContaining({type:'highlight',attrs:expect.objectContaining({id:expect.any(String),createdAt:expect.any(String),color:'green'})}),
  {type:'textStyle',attrs:{color:'red'}},
 ]);
 expect(formatted.content?.[0]?.content?.[1]?.marks).toBeUndefined();
 expect(changed.mock.calls.at(-1)?.[0]()).toEqual(formatted);
 mounted.unmount();
 const reopened=render(view({...note,content:formatted as typeof note.content}));
 await waitFor(()=>expect(editor.getJSON()).toEqual(formatted));
 expect(editor.view.dom.querySelector('mark')?.textContent).toBe('alpha');
 act(()=>{editor.view.focus();editor.commands.setTextSelection({from:7,to:11});});
 fireEvent.click(await reopened.findByRole('button',{name:'Apply last font color'}));
 expect(editor.getJSON().content?.[0]?.content?.at(-1)?.marks).toEqual([{type:'textStyle',attrs:{color:'purple'}}]);
 fireEvent.click(reopened.getByRole('button',{name:'Choose highlight color'}));
 fireEvent.click(await reopened.findByRole('menuitemradio',{name:'blue'}));
 expect([...editor.view.dom.querySelectorAll('mark')].map(mark=>mark.getAttribute('data-color'))).toEqual(['green','blue']);
 expect(remember.mock.calls.at(-1)).toEqual(['highlight','blue']);
 act(()=>{editor.commands.undo();});
 expect(editor.view.dom.querySelector('mark[data-color="blue"]')).toBeNull();
 expect(editor.view.dom.querySelector('mark[data-color="green"]')).toBeTruthy();
 reopened.unmount();
 const linked=render(view({...note,id:'linked:colors'},true));
 await waitFor(()=>expect(editor.isInitialized).toBe(true));
 act(()=>{editor.view.focus();editor.commands.setTextSelection({from:1,to:6});});
 expect(linked.queryByRole('button',{name:'Apply last highlight color'})).toBeNull();
 linked.unmount();
});

it('keeps independent compatible recent palettes within the profile contract',()=>{
 const prefs={lastTextColor:'purple',recentHighlightColors:['green','blue','bad','red','orange','purple','pink']};
 const highlight=rememberColor(prefs,'highlight','blue');
 expect(highlight).toEqual({lastHighlightColor:'blue',recentHighlightColors:['blue','green','red','orange','purple','pink']});
 const text=rememberColor({...prefs,...highlight},'text','red');
 expect(text).toEqual({lastTextColor:'red',recentTextColors:['red']});
});

it('selects a verified saved highlight and keeps selection on mismatch or a newer draft',async()=>{
 const documents=new SharedNoteDocuments(),handled=vi.fn(),changed=vi.fn();
 let editor!:Editor;
 const prepare=documents.prepare.bind(documents);
 vi.spyOn(documents,'prepare').mockImplementation((value,scope)=>{editor=value;prepare(value,scope);});
 const note={id:'jump',title:'Journal',revision:3,content:{type:'doc',content:[{type:'paragraph',content:[
  {type:'text',text:'😀 '},{type:'text',text:'jump here',marks:[{type:'highlight',attrs:{id:'jump-id',color:'blue'}}]},
 ]}]}};
 const target={status:'resolved' as const,resourceId:note.id,highlightId:'jump-id',committedRevision:3,occurrenceIdx:0,occurrenceId:'3:0',
  blockPath:'0',nodePath:'0/1',utf16Span:{start:3,end:12},matchedText:'jump here'};
 const view=(revision:number,saveStatus:'saved'|'saving'='saved')=><EscapeManagerProvider><NextEditor pane={0} note={note} documents={documents} locked={false}
  changed={changed} saveStatus={saveStatus} highlightTarget={{...target,committedRevision:revision}} highlightHandled={handled}/></EscapeManagerProvider>;
 const mounted=render(view(3));
 await waitFor(()=>expect(handled).toHaveBeenCalledWith(true));
 expect(editor.state.selection.from).toBe(4);
 expect(editor.state.selection.to).toBe(13);
 act(()=>{editor.commands.setTextSelection(1);});
 mounted.rerender(view(4));
 await waitFor(()=>expect(handled).toHaveBeenLastCalledWith(false));
 expect(editor.state.selection.from).toBe(1);
 handled.mockClear();
 mounted.rerender(view(3,'saving'));
 await waitFor(()=>expect(handled).toHaveBeenCalledWith(false));
 expect(editor.state.selection.from).toBe(1);
 expect(changed).not.toHaveBeenCalled();
 mounted.unmount();
});

it('offers writing review with live feedback off on a managed note and preserves Undo',async()=>{
 const documents=new SharedNoteDocuments();
 let editor!:Editor;
 const prepare=documents.prepare.bind(documents);
 vi.spyOn(documents,'prepare').mockImplementation((value,scope)=>{editor=value;prepare(value,scope);});
 const note={id:'writing-note',title:'Writing',revision:1,content:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Draft text'}]}]}};
 const host=document.createElement('aside');
 document.body.append(host);
 const open=vi.fn();
 const changed=vi.fn();
 const view=(enabled=false,linked=false,reviewOpen=false)=><EscapeManagerProvider>
  <NextEditor pane={0} note={note} documents={documents} locked={false} changed={changed}
   followLink={linked?()=>{}:undefined} writingPreferences={enabled?{mode:'reviewOnly'}:undefined}
   openWritingInspector={open} writingInspectorHost={reviewOpen?host:null}/>
 </EscapeManagerProvider>;
 const selectWord=()=>act(()=>{editor.view.focus();editor.commands.setTextSelection({from:1,to:6});});
 const mounted=render(view());
 try{
  await waitFor(()=>expect(editor?.isInitialized).toBe(true));
  selectWord();
  await mounted.findByRole('button',{name:'Apply last highlight color'});
  fireEvent.click(await mounted.findByRole('button',{name:'Review writing'}));
  expect(open).toHaveBeenCalledOnce();
  const original=editor;
  act(()=>{editor.commands.insertContentAt(1,'Keep ');});
  selectWord();
  const selection=editor.state.selection;
  mounted.rerender(view(false,false,true));
  expect(await mounted.findByRole('button',{name:'Check note'})).toBeTruthy();
  expect(mounted.queryByRole('dialog',{name:'Review writing'})).toBeNull();
  expect(editor).toBe(original);
  expect(editor.state.selection.eq(selection)).toBe(true);
  expect(changed).toHaveBeenCalledTimes(1);
  mounted.rerender(view());
  expect(host.childElementCount).toBe(0);
  act(()=>{editor.commands.undo();});
  expect(editor.getText()).toBe('Draft text');
 }finally{mounted.unmount();}
 const linked=render(view(true,true));
 try{
  await waitFor(()=>expect(editor?.isInitialized).toBe(true));
  selectWord();
  expect(linked.queryByRole('button',{name:'Review writing'})).toBeNull();
 }finally{linked.unmount();host.remove();}
});


it('switches formatting surfaces without remounting and preserves selection, identity and Undo through recolor',async()=>{
 const documents=new SharedNoteDocuments();
 const changed=vi.fn(),remember=vi.fn();
 let editor!:Editor;
 const prepare=documents.prepare.bind(documents);
 vi.spyOn(documents,'prepare').mockImplementation((value,scope)=>{editor=value;prepare(value,scope);});
 const originalMark={type:'highlight',attrs:{id:'existing-a',color:'green',createdAt:'2026-12-10T00:00:00Z'}};
 const note={id:'dock',title:'Dock',revision:1,content:{type:'doc',content:[{type:'paragraph',content:[
  {type:'text',text:'blue green',marks:[originalMark,{type:'bold'}]},{type:'text',text:' plain'},
 ]}]}};
 const view=(dockedFormatting:boolean)=><EscapeManagerProvider><NextEditor pane={0} note={note} documents={documents} locked={false}
  changed={changed} dockedFormatting={dockedFormatting} rememberColor={remember} highlightAliases={{green:'Evidence'}}/></EscapeManagerProvider>;
 const mounted=render(view(false));
 try{
  await waitFor(()=>expect(editor?.isInitialized).toBe(true));
  const original=editor;
  const dom=editor.view.dom;
  expect(mounted.getByRole('button',{name:'Note formatting'})).toBeTruthy();
  act(()=>{editor.view.focus();editor.commands.setTextSelection({from:1,to:11});});
  const before=editor.state.selection;
  mounted.rerender(view(true));
  expect(editor).toBe(original);expect(editor.view.dom).toBe(dom);
  const toolbar=mounted.getByRole('toolbar',{name:'Note formatting'});
  expect(toolbar.getAttribute('data-selection')).toBe('false');
  expect(mounted.queryByRole('button',{name:'Note formatting'})).toBeNull();
  const trigger=mounted.getByRole('button',{name:'Choose highlight color'});
  fireEvent.click(trigger);
  const evidence=await mounted.findByRole('menuitemradio',{name:'Evidence'});
  expect(evidence.getAttribute('aria-checked')).toBe('true');
  evidence.focus();
  fireEvent.keyDown(evidence,{key:'ArrowRight'});
  expect(document.activeElement).not.toBe(evidence);
  fireEvent.keyDown(document,{key:'Escape'});
  await waitFor(()=>expect(mounted.queryByRole('menu',{name:'Choose highlight color'})).toBeNull());
  expect(document.activeElement).toBe(trigger);
  expect(editor.state.selection.eq(before)).toBe(true);
  fireEvent.click(trigger);
  fireEvent.click(await mounted.findByRole('menuitemradio',{name:'blue'}));
  expect(editor.view.dom.querySelector('mark[data-highlight-id="existing-a"]')?.getAttribute('data-color')).toBe('blue');
  expect(editor.view.dom.querySelector('mark[data-highlight-id="existing-a"]')?.getAttribute('data-highlight-created-at')).toBe(originalMark.attrs.createdAt);
  expect(editor.state.selection.eq(before)).toBe(true);
  expect(remember.mock.calls).toEqual([['highlight','blue']]);
  act(()=>editor.commands.setTextSelection({from:1,to:5}));
  fireEvent.click(trigger);
  fireEvent.click(await mounted.findByRole('menuitemradio',{name:'red'}));
  expect(editor.view.dom.querySelector('mark[data-color=red]')?.getAttribute('data-highlight-id')).not.toBe('existing-a');
  expect(editor.view.dom.querySelector('mark[data-highlight-id="existing-a"]')?.textContent).toBe(' green');
  expect(editor.state.doc.textContent).toBe('blue green plain');
  const originalBold=editor.state.doc.firstChild!.firstChild!.marks.some(mark=>mark.type.name==='bold');
  expect(originalBold).toBe(true);
  fireEvent.click(mounted.getByRole('button',{name:'Undo'}));
  expect(editor.view.dom.querySelector('mark')?.getAttribute('data-color')).toBe('blue');
  mounted.rerender(view(false));
  expect(editor.view.dom).toBe(dom);
  expect(mounted.getByRole('toolbar',{name:'Note formatting'}).getAttribute('data-selection')).toBe('true');
 }finally{mounted.unmount();}
});

it('starts a slash highlight using the same managed color and identity contract',async()=>{
 const documents=new SharedNoteDocuments();
 let editor!:Editor;
 const prepare=documents.prepare.bind(documents);
 vi.spyOn(documents,'prepare').mockImplementation((value,scope)=>{editor=value;prepare(value,scope);});
 const note={id:'slash-color',title:'Color',revision:1,content:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'/highlight'}]}]}};
 const mounted=render(<EscapeManagerProvider><NextEditor pane={0} note={note} documents={documents} locked={false} changed={()=>{}}/></EscapeManagerProvider>);
 try{
  await waitFor(()=>expect(editor?.isInitialized).toBe(true));
  act(()=>{
   editor.commands.setTextSelection(11);
   beginManagedHighlight(editor,{from:1,to:11},{lastHighlightColor:'green'});
   editor.commands.insertContent('captured');
  });
  expect(editor.state.doc.textContent).toBe('captured');
  expect(editor.getJSON().content?.[0]?.content?.[0]?.marks).toEqual([
   expect.objectContaining({type:'highlight',attrs:expect.objectContaining({color:'green',id:expect.any(String),createdAt:expect.any(String)})}),
  ]);
 }finally{mounted.unmount();}
});
