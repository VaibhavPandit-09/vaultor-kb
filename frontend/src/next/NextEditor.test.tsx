// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach,beforeAll,expect, it, vi } from 'vitest';
import type { Editor, JSONContent } from '@tiptap/core';
import { EscapeManagerProvider } from '../lib/escape/EscapeManagerProvider';
import { SharedNoteDocuments } from '../lib/sharedNoteDocuments';
import NextEditor from './NextEditor';
import {beginManagedHighlight,rememberColor,type ColorPreferences} from './editorColors';
import {resourceLinkPluginKey} from '../components/editor/ResourceLinkDefinition';
import {captureImportTarget} from '../lib/importTarget';
vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
afterEach(cleanup);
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
 const mounted=render(<EscapeManagerProvider><div className="next-document"><div className="next-note-bar"/><NextEditor note={note} documents={documents} changed={()=>{}} locked={false} pane={0}/></div></EscapeManagerProvider>);await waitFor(()=>expect(editor?.isInitialized).toBe(true));act(()=>{editor.view.focus();editor.isFocused=false;editor.commands.setTextSelection({from:1,to:6});});await waitFor(()=>expect(mounted.container.querySelector('[data-selection=true]')).toBeTruthy());fireEvent.keyDown(document,{key:'Escape'});await waitFor(()=>expect(mounted.container.querySelector('[data-selection=true]')).toBeNull());act(()=>{editor.commands.setTextSelection(3);editor.commands.setTextSelection({from:1,to:6});});await waitFor(()=>expect(mounted.container.querySelector('[data-selection=true]')).toBeTruthy());mounted.unmount();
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

it('keeps contextual color tools available when keyboard focus leaves the editor for a palette trigger',async()=>{
 const documents=new SharedNoteDocuments();
 const changed=vi.fn();
 let editor!:Editor;
 const prepare=documents.prepare.bind(documents);
 vi.spyOn(documents,'prepare').mockImplementation((value,scope)=>{editor=value;prepare(value,scope);});
 const note={id:'palette-focus',title:'Palette focus',revision:1,content:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'alpha beta'}]}]}};
 const mounted=render(<EscapeManagerProvider><NextEditor pane={0} note={note} documents={documents} locked={false} changed={changed}/></EscapeManagerProvider>);
 await waitFor(()=>expect(editor?.isInitialized).toBe(true));
 act(()=>{editor.view.focus();editor.commands.setTextSelection({from:1,to:6});});
 const trigger=await mounted.findByRole('button',{name:'Choose font color'});
 act(()=>trigger.focus());
 expect(document.activeElement).toBe(trigger);
 expect(mounted.getByRole('button',{name:'Choose font color'})).toBe(trigger);
 fireEvent.click(trigger);
 await mounted.findByRole('menu',{name:'Choose font color'});
 fireEvent.keyDown(document.activeElement??document.body,{key:'Escape'});
 await waitFor(()=>expect(mounted.queryByRole('menu',{name:'Choose font color'})).toBeNull());
 expect(document.activeElement).toBe(trigger);
 expect(editor.getJSON()).toEqual(note.content);
 expect(changed).not.toHaveBeenCalled();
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

it('remembers an explicitly chosen matching color without editing the document or history',async()=>{
 const documents=new SharedNoteDocuments(),changed=vi.fn(),remember=vi.fn();
 let editor!:Editor;
 const prepare=documents.prepare.bind(documents);
 vi.spyOn(documents,'prepare').mockImplementation((value,scope)=>{editor=value;prepare(value,scope);});
 const note={id:'reuse-matching',title:'Colors',revision:1,content:{type:'doc',content:[{type:'paragraph',content:[
  {type:'text',text:'marked',marks:[{type:'bold'},{type:'highlight',attrs:{id:'existing',color:'green'}},{type:'textStyle',attrs:{color:'red'}}]},
  {type:'text',text:' plain'},
 ]}]}};
 const view=(colors:ColorPreferences)=><EscapeManagerProvider><NextEditor note={note} documents={documents} changed={changed}
  locked={false} pane={0} dockedFormatting colorPreferences={colors} rememberColor={remember} highlightAliases={{green:'Evidence'}}/></EscapeManagerProvider>;
 const mounted=render(view({lastHighlightColor:'yellow',lastTextColor:'blue'}));
 await waitFor(()=>expect(editor?.isInitialized).toBe(true));
 act(()=>{editor.view.focus();editor.commands.setTextSelection({from:1,to:7});});
 const original=editor.getJSON();
 for(const [label,option,kind,color] of [
  ['highlight','Evidence','highlight','green'],['font','red','text','red'],
 ] as const){
  fireEvent.click(mounted.getByRole('button',{name:'Choose '+label+' color'}));
  const matching=await mounted.findByRole('menuitemradio',{name:option});
  expect(matching.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(matching);
  expect(remember).toHaveBeenLastCalledWith(kind,color);
  expect(editor.getJSON()).toEqual(original);
  expect(editor.can().undo()).toBe(false);
  expect(editor.state.selection.from).toBe(1);
  expect(document.activeElement).toBe(editor.view.dom);
 }
 expect(changed).not.toHaveBeenCalled();
 mounted.rerender(view({lastHighlightColor:'green',lastTextColor:'red'}));
 const reuse=mounted.getByRole('button',{name:'Apply last highlight color'});
 expect(reuse.getAttribute('aria-description')).toContain('Evidence');
 fireEvent.click(mounted.getByRole('button',{name:'Choose highlight color'}));
 expect(mounted.getByText(/Quick apply:/).textContent).toContain('Evidence');
 fireEvent.keyDown(document,{key:'Escape'});
 act(()=>{editor.view.focus();editor.commands.setTextSelection({from:8,to:13});});
 fireEvent.click(reuse);
 expect(editor.getJSON().content?.[0].content?.at(-1)?.marks?.[0].attrs.color).toBe('green');
 act(()=>editor.commands.undo());
 expect(editor.getJSON()).toEqual(original);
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

it('converts existing selected hard-break lines and keeps surrounding prose',async()=>{
 const documents=new SharedNoteDocuments();let editor!:Editor;
 const prepare=documents.prepare.bind(documents);
 vi.spyOn(documents,'prepare').mockImplementation((value,scope)=>{editor=value;prepare(value,scope);});
 const original={type:'doc',content:[{type:'paragraph',content:[
  {type:'text',text:'Keep alpha'},{type:'hardBreak'},{type:'text',text:'bravo end'}
 ]}]};
 const view=render(<EscapeManagerProvider><NextEditor note={{id:'conversion',title:'Existing lines',revision:1,content:original}} documents={documents} changed={()=>{}} locked={false} pane={0} dockedFormatting/></EscapeManagerProvider>);
 await waitFor(()=>expect(editor?.isInitialized).toBe(true));
 act(()=>{editor.view.focus();editor.commands.setTextSelection({from:6,to:17});});
 const more=await view.findByRole('button',{name:'More formatting actions'});
 fireEvent.click(more);
 fireEvent.click(await view.findByRole('menuitem',{name:'Numbered list'}));
 expect(editor.state.doc.firstChild?.textContent).toBe('Keep ');
 expect(editor.state.doc.child(1).type.name).toBe('orderedList');
 expect(editor.state.doc.child(1).content.content.map(item=>item.textContent)).toEqual(['alpha','bravo']);
 expect(editor.state.doc.child(2).textContent).toBe(' end');
 act(()=>editor.commands.undo());
 expect(editor.state.doc.firstChild?.toJSON()).toEqual(original.content[0]);
 act(()=>editor.commands.redo());
 expect(editor.state.doc.child(1).childCount).toBe(2);
});

async function mountConversionFixture(content:JSONContent){
 const documents=new SharedNoteDocuments();let editor!:Editor;
 const prepare=documents.prepare.bind(documents);
 vi.spyOn(documents,'prepare').mockImplementation((value,scope)=>{editor=value;prepare(value,scope);});
 const note={id:'converted-selection',title:'Conversion',revision:1,content};
 const view=render(<EscapeManagerProvider><NextEditor note={note} documents={documents} changed={()=>{}} locked={false} pane={0} dockedFormatting/></EscapeManagerProvider>);
 await waitFor(()=>expect(editor?.isInitialized).toBe(true));
 const select=(from:number,to:number)=>act(()=>{editor.view.focus();editor.commands.setTextSelection({from,to});});
 const menu=async()=>{
   fireEvent.click(within(view.container).getByRole('button',{name:'Convert to'}));
   return within(await view.findByRole('menu',{name:'Convert to'}));
 };
 return {view,editor,note,select,menu};
}

it('uses keyboard and right-click conversion without deriving lines from visual wrapping',async()=>{
 const paragraph={type:'paragraph',content:[{type:'text',text:'One long marked paragraph that can wrap at a narrow width.',
  marks:[{type:'bold'},{type:'link',attrs:{href:'https://example.invalid'}},
    {type:'highlight',attrs:{id:'saved',color:'green'}},{type:'textStyle',attrs:{color:'red'}}]}]};
 const {view,editor,select}=await mountConversionFixture({type:'doc',content:[paragraph]});
 select(1,1+editor.state.doc.firstChild!.content.size);
 fireEvent.keyDown(editor.view.dom,{key:'F10',shiftKey:true});
 let popup=await view.findByRole('menu',{name:'Convert to'});
 expect(within(popup).getByRole('menuitem',{name:'Split explicit lines'})).toHaveProperty('disabled',true);
 fireEvent.keyDown(document,{key:'Escape'});
 await waitFor(()=>expect(view.queryByRole('menu',{name:'Convert to'})).toBeNull());
 expect(document.activeElement).toBe(editor.view.dom);
 fireEvent.contextMenu(editor.view.dom);
 popup=await view.findByRole('menu',{name:'Convert to'});
 const numbered=within(popup).getByRole('menuitem',{name:'Numbered list'});
 numbered.focus();
 fireEvent.keyDown(numbered,{key:'ArrowDown'});
 const bullets=within(popup).getByRole('menuitem',{name:'Bulleted list'});
 expect(document.activeElement).toBe(bullets);
 fireEvent.click(bullets);
 const list=editor.state.doc.firstChild!;
 expect(list.type.name).toBe('bulletList');
 expect(list.childCount).toBe(1);
 const inline=list.firstChild!.firstChild!.firstChild!;
 expect(inline.marks.map(mark=>mark.type.name)).toEqual(expect.arrayContaining(['bold','link','highlight','textStyle']));
 expect(inline.marks.find(mark=>mark.type.name==='highlight')?.attrs.id).toBe('saved');
 expect(editor.state.doc.textBetween(editor.state.selection.from,editor.state.selection.to)).toBe(inline.text);
 expect(document.activeElement).toBe(editor.view.dom);
 const committed=editor.getJSON();
 view.unmount();
 const reopened=await mountConversionFixture(committed);
 expect(reopened.editor.state.doc.firstChild!.toJSON()).toEqual(list.toJSON());
 reopened.view.unmount();
});

it('converts only touched list items and protects multiline content, nesting and checked states',async()=>{
 const p=(text:string)=>({type:'paragraph',content:[{type:'text',text}]});
 const nested={type:'bulletList',content:[{type:'listItem',content:[p('nested item')]}]};
 const item=(text:string,checked=false)=>({type:'taskItem',attrs:{checked},content:[p(text)]});
 const middle={...item('unused',true),content:[{type:'paragraph',content:[
   {type:'text',text:'first line'},{type:'hardBreak'},{type:'text',text:'second line'},
 ]},nested]};
 const content={type:'doc',content:[{type:'taskList',content:[item('before'),middle,item('after',true)]}]};
 const {view,editor,select,menu}=await mountConversionFixture(content);
 let from=0;
 editor.state.doc.descendants((node,pos)=>{if(node.text==='first line')from=pos;});
 select(from,from+5);
 fireEvent.click((await menu()).getByRole('menuitem',{name:'Numbered list'}));
 let confirm=await view.findByRole('dialog',{name:'Confirm conversion'});
 expect(confirm.textContent).toContain('Checked states');
 fireEvent.click(within(confirm).getByRole('button',{name:'Cancel'}));
 expect(editor.state.doc.firstChild!.childCount).toBe(3);
 fireEvent.click((await menu()).getByRole('menuitem',{name:'Numbered list'}));
 confirm=await view.findByRole('dialog',{name:'Confirm conversion'});
 fireEvent.click(within(confirm).getByRole('button',{name:'Convert'}));
 await waitFor(()=>expect(document.activeElement).toBe(editor.view.dom));
 const doc=editor.state.doc;
 expect([doc.child(0).type.name,doc.child(1).type.name,doc.child(2).type.name]).toEqual(['taskList','orderedList','taskList']);
 expect(doc.child(0).firstChild?.textContent).toBe('before');
 expect(doc.child(1).firstChild?.firstChild?.child(1).type.name).toBe('hardBreak');
 expect(doc.child(1).firstChild?.lastChild?.toJSON()).toEqual(nested);
 expect(doc.child(2).firstChild?.attrs.checked).toBe(true);
 expect(doc.textBetween(editor.state.selection.from,editor.state.selection.to)).toBe('first');
 act(()=>editor.commands.undo());
 expect(editor.state.doc.firstChild!.child(1).attrs.checked).toBe(true);
 act(()=>editor.commands.redo());
 fireEvent.click((await menu()).getByRole('menuitem',{name:'Paragraphs (whole blocks or items)'}));
 expect(editor.state.doc.child(1).type.name).toBe('paragraph');
 expect(editor.state.doc.child(2).toJSON()).toEqual(nested);
 view.unmount();
});

it('leaves the next numbered item untouched when the selection ends at its first character',async()=>{
 const text=(value:string)=>({type:'text',text:value});
 const paragraph=(...content:JSONContent[])=>({type:'paragraph',content});
 const item=(...content:JSONContent[])=>({type:'listItem',content});
 const marked={...text('marked second line'),marks:[
  {type:'link',attrs:{href:'https://example.invalid'}},{type:'highlight',attrs:{id:'scope-mark',color:'green'}},
  {type:'textStyle',attrs:{color:'red'}},
 ]};
 const nested={type:'bulletList',content:[item(paragraph(text('nested child')))]};
 const {view,editor,select,menu}=await mountConversionFixture({type:'doc',content:[
  {type:'orderedList',attrs:{start:7},content:[item(paragraph(text('before'))),
   item(paragraph(text('first line'),{type:'hardBreak'},marked),nested),item(paragraph(text('untouched')))]},
 ]});
 const before=editor.getJSON();
 let from=0,to=0;
 editor.state.doc.descendants((node,pos)=>{if(node.text==='first line')from=pos+3;if(node.text==='untouched')to=pos;});
 select(from,to);
 const selected=editor.state.doc.textBetween(from,to);
 fireEvent.click((await menu()).getByRole('menuitem',{name:'Bulleted list'}));
 const result=editor.state.doc;
 expect(result.content.content.slice(3).map(node=>node.toJSON())).toEqual(before.content?.slice(1));
 const [prefix,converted,suffix]=result.content.content;
 expect([prefix.type.name,converted.type.name,suffix.type.name]).toEqual(['orderedList','bulletList','orderedList']);
 expect([prefix.attrs.start,suffix.attrs.start]).toEqual([7,9]);
 expect(suffix.firstChild?.textContent).toBe('untouched');
 expect(converted.firstChild?.toJSON()).toEqual(before.content?.[0].content?.[1]);
 expect(result.textBetween(editor.state.selection.from,editor.state.selection.to)).toBe(selected);
 act(()=>editor.commands.undo());
 expect(editor.getJSON()).toEqual(before);
 expect(editor.can().undo()).toBe(false);
 view.unmount();
});

it('handles partial paragraphs, ignores blank selected lines and rejects mixed containers',async()=>{
 const p=(text:string)=>({type:'paragraph',content:text?[{type:'text',text}]:[]});
 const {view,editor,select,menu}=await mountConversionFixture({type:'doc',content:[p('Keep one'),p(''),p('two end')]});
 select(6,16);
 fireEvent.click((await menu()).getByRole('menuitem',{name:'Checklist'}));
 expect(editor.state.doc.child(0).textContent).toBe('Keep ');
 expect(editor.state.doc.child(1).type.name).toBe('taskList');
 expect(editor.state.doc.child(1).content.content.map(item=>item.textContent)).toEqual(['one','two']);
 expect(editor.state.doc.child(2).textContent).toBe(' end');
 select(2,editor.state.doc.content.size-2);
 const beforeRejected=editor.getJSON();
 const updates=vi.fn();
 editor.on('update',updates);
 const rejected=(await menu()).getByRole('menuitem',{name:'Numbered list'});
 expect(rejected).toHaveProperty('disabled',true);
 fireEvent.click(rejected);
 expect(editor.getJSON()).toEqual(beforeRejected);
 expect(updates).not.toHaveBeenCalled();
 editor.off('update',updates);
 view.unmount();
});

it('makes heading and quote scope explicit and splits or joins only explicit lines',async()=>{
 const {view,editor,select,menu}=await mountConversionFixture({type:'doc',content:[{type:'paragraph',content:[
   {type:'text',text:'Keep one'},{type:'hardBreak'},{type:'text',text:'two end'},
 ]}]});
 select(6,13);
 fireEvent.click((await menu()).getByRole('menuitem',{name:'Split explicit lines'}));
 expect(editor.state.doc.child(0).textContent).toBe('Keep one');
 expect(editor.state.doc.child(1).textContent).toBe('two end');
 fireEvent.click((await menu()).getByRole('menuitem',{name:'Join selected lines'}));
 expect(editor.state.doc.firstChild!.textContent).toBe('Keep one two end');
 select(6,9);
 fireEvent.click((await menu()).getByRole('menuitem',{name:'Heading 2 (whole blocks)'}));
 expect(editor.state.doc.firstChild?.attrs.level).toBe(2);
 expect(editor.state.doc.firstChild?.textContent).toBe('Keep one two end');
 expect(editor.state.doc.textBetween(editor.state.selection.from,editor.state.selection.to)).toBe('one');
 fireEvent.click((await menu()).getByRole('menuitem',{name:'Quote (whole blocks)'}));
 expect(editor.state.doc.firstChild?.type.name).toBe('blockquote');
 expect(editor.state.doc.firstChild?.firstChild?.attrs.level).toBe(2);
 view.unmount();
});

it('converts an exact reverse selection from a quote or heading to paragraphs with one Undo',async()=>{
 const first={type:'paragraph',content:[{type:'text',text:'Still quoted above'}]};
 const last={type:'paragraph',content:[{type:'text',text:'Still quoted below'}]};
 const marked={type:'text',text:'italic',marks:[{type:'italic'}]};
 const prose=[{type:'text',text:'prefix '},marked,{type:'hardBreak'},{type:'text',text:'second line'}];
 const heading={type:'heading',attrs:{level:2},content:prose};
 const {view,editor,select,menu}=await mountConversionFixture({
  type:'doc',content:[{type:'blockquote',content:[first,heading,last]},heading],
 });
 const original=editor.getJSON();
 const quote=editor.state.doc.firstChild!;
 const starts=[2+quote.firstChild!.nodeSize,quote.nodeSize+1];
 for(const [index,begin] of starts.entries()){
   select(begin+13,begin+7);
   fireEvent.click((await menu()).getByRole('menuitem',{name:'Paragraphs (whole blocks or items)'}));
   const result=editor.getJSON().content!;
   if(index===0){
     expect(result.map(node=>node.type)).toEqual(['blockquote','paragraph','blockquote',...original.content!.slice(1).map(node=>node.type)]);
     expect(result[0].content).toEqual(original.content![0].content!.slice(0,1));
     expect(result[2].content).toEqual(original.content![0].content!.slice(2));
   } else expect(result.map(node=>node.type)).toEqual(['blockquote','paragraph',...original.content!.slice(2).map(node=>node.type)]);
   expect(result[1].content).toEqual(prose);
   const selection=editor.state.selection;
   expect(selection.anchor).toBeGreaterThan(selection.head);
   expect(editor.state.doc.textBetween(selection.from,selection.to,'','\n')).toBe('italic');
   act(()=>editor.commands.undo());
   expect(editor.getJSON()).toEqual(original);
 }
 view.unmount();
});

it('keeps unselected ordered-list numbering and refuses a stale confirmation',async()=>{
 const item=(text:string)=>({type:'listItem',content:[{type:'paragraph',content:[{type:'text',text}]}]});
 const content={type:'doc',content:[{type:'orderedList',attrs:{start:7},content:[item('first'),item('second'),item('third')]}]};
 const {view,editor,select,menu}=await mountConversionFixture(content);
 const at=(text:string)=>{
   let position=0;
   editor.state.doc.descendants((node,pos)=>{if(node.text===text)position=pos;});
   return position;
 };
 select(at('second'),at('second')+6);
 fireEvent.click((await menu()).getByRole('menuitem',{name:'Bulleted list'}));
 expect(editor.state.doc.child(0).attrs.start).toBe(7);
 expect(editor.state.doc.child(2).attrs.start).toBe(9);
 expect(editor.state.doc.child(2).textContent).toBe('third');
 select(at('first'),at('first')+5);
 fireEvent.click((await menu()).getByRole('menuitem',{name:'Checklist'}));
 const confirmation=await view.findByRole('dialog',{name:'Confirm conversion'});
 act(()=>editor.commands.setTextSelection(at('third')));
 const unchanged=editor.getJSON();
 fireEvent.click(within(confirmation).getByRole('button',{name:'Convert'}));
 expect(editor.getJSON()).toEqual(unchanged);
 expect(view.getByRole('alert').textContent).toContain('selection changed');
 view.unmount();
});

it('converts literal line endings in a prose text node without folding its marks',async()=>{
 const value='first\r\n\nsecond';
 const content={type:'doc',content:[{type:'paragraph',content:[{type:'text',text:value,marks:[{type:'italic'}]}]}]};
 const {view,editor,select,menu}=await mountConversionFixture(content);
 select(1,1+editor.state.doc.firstChild!.content.size);
 fireEvent.click((await menu()).getByRole('menuitem',{name:'Numbered list'}));
 const items=editor.state.doc.firstChild!.content.content;
 expect(items.map(item=>item.textContent)).toEqual(['first','second']);
 expect(items.every(item=>item.firstChild!.firstChild!.marks[0].type.name==='italic')).toBe(true);
 view.unmount();
});

it('joins an explicitly selected paragraph boundary without merging words or changing outside marks',async()=>{
 const content={type:'doc',content:[
   {type:'paragraph',content:[{type:'text',text:'First',marks:[{type:'bold'}]}]},
   {type:'paragraph',content:[{type:'text',text:'second',marks:[{type:'italic'}]}]},
 ]};
 const {view,editor,select,menu}=await mountConversionFixture(content);
 select(6,8);
 const join=(await menu()).getByRole('menuitem',{name:'Join selected lines'});
 expect(join).toHaveProperty('disabled',false);
 fireEvent.click(join);
 const paragraph=editor.state.doc.firstChild!;
 expect(paragraph.textContent).toBe('First second');
 expect(paragraph.firstChild?.marks[0].type.name).toBe('bold');
 expect(paragraph.lastChild?.marks[0].type.name).toBe('italic');
 expect(editor.state.doc.textBetween(editor.state.selection.from,editor.state.selection.to)).toBe(' ');
 act(()=>editor.commands.undo());
 expect(editor.state.doc.child(1).textContent).toBe('second');
 view.unmount();
});

it('confirms code conversion loss and keeps exact whitespace through one Undo',async()=>{
 const p=(...content:JSONContent[])=>({type:'paragraph',content});
 const source={type:'doc',content:[p({type:'text',text:'keep'},{type:'text',text:'\t  á ',marks:[{type:'bold'}]},
   {type:'hardBreak'},{type:'text',text:'\t β  '}),p({type:'text',text:'  γ tail'})]};
 const {view,editor,select,menu}=await mountConversionFixture(source);
 const find=(value:string)=>{
   let position=0;
   editor.state.doc.descendants((node,offset)=>{if(node.text===value)position=offset;});
   return position;
 };
 select(5,find('  γ tail')+3);
 const expected=editor.getJSON();
 fireEvent.click((await menu()).getByRole('menuitem',{name:'Code block'}));
 let dialog=await view.findByRole('dialog',{name:'Confirm conversion'});
 expect(dialog.textContent).toContain('formatting, links and highlights');
 fireEvent.click(within(dialog).getByRole('button',{name:'Cancel'}));
 expect(editor.getJSON()).toEqual(expected);
 fireEvent.click((await menu()).getByRole('menuitem',{name:'Code block'}));
 dialog=await view.findByRole('dialog',{name:'Confirm conversion'});
 fireEvent.click(within(dialog).getByRole('button',{name:'Convert'}));
 const doc=editor.state.doc;
 expect(doc.child(0).textContent).toBe('keep');
 expect(doc.child(1).type.name).toBe('codeBlock');
 expect(doc.child(1).textContent).toBe('\t  á \n\t β  \n  γ');
 expect(doc.child(2).textContent).toBe(' tail');
 expect(document.activeElement).toBe(editor.view.dom);
 act(()=>editor.commands.undo());
 expect(editor.getJSON()).toEqual(expected);
 view.unmount();
});

it('previews delimiter, headers and padding explicitly and reverses a whole table to quoted TSV',async()=>{
 const p=(text:string)=>({type:'paragraph',content:[{type:'text',text}]});
 const source={type:'doc',content:[p('beforeName,Value'),p('"a,b","x'),p('y"'),p('lastafter')]};
 const {view,editor,select,menu}=await mountConversionFixture(source);
 const end=editor.state.doc.content.size-6;
 select(7,end);
 const original=editor.getJSON();
 fireEvent.click((await menu()).getByRole('menuitem',{name:'Text to table…'}));
 const preview=within(await view.findByRole('dialog',{name:'Text to table'}));
 fireEvent.change(preview.getByLabelText('Delimiter'),{target:{value:','}});
 fireEvent.click(preview.getByLabelText('Use first row as headers'));
 expect(preview.getAllByRole('columnheader').map(cell=>cell.textContent)).toEqual(['Name','Value']);
 expect(preview.getByRole('button',{name:'Convert to table'})).toHaveProperty('disabled',true);
 fireEvent.click(preview.getByLabelText(/Pad short rows/));
 fireEvent.click(preview.getByRole('button',{name:'Convert to table'}));
 const doc=editor.state.doc;
 const table=doc.child(1);
 expect([doc.child(0).textContent,doc.child(2).textContent]).toEqual(['before','after']);
 expect(table.child(0).child(1).type.name).toBe('tableHeader');
 expect(table.child(1).child(0).textContent).toBe('a,b');
 expect(table.child(1).child(1).textContent).toBe('x\ny');
 expect(table.child(2).child(1).textContent).toBe('');
 act(()=>editor.commands.undo());
 expect(editor.getJSON()).toEqual(original);
 act(()=>editor.commands.redo());
 const beforeReverse=editor.getJSON();
 select(doc.child(0).nodeSize+4,doc.child(0).nodeSize+6);
 fireEvent.contextMenu(editor.view.dom);
 const context=within(await view.findByRole('menu',{name:'Convert to'}));
 fireEvent.click(context.getByRole('menuitem',{name:'Table to TSV (whole table)'}));
 const dialog=within(await view.findByRole('dialog',{name:'Confirm conversion'}));
 expect(dialog.getByText(/whole table/)).toBeTruthy();
 fireEvent.click(dialog.getByRole('button',{name:'Convert'}));
 expect(editor.state.doc.child(1).textContent).toBe('Name\tValue\r\na,b\t"x\ny"\r\nlast\t');
 act(()=>editor.commands.undo());
 expect(editor.getJSON()).toEqual(beforeReverse);
 view.unmount();
});

it('does not apply a stale preview or flatten merged cells',async()=>{
 const paragraph={type:'paragraph',content:[{type:'text',text:'a\tb'}]};
 const {view,editor,select,menu}=await mountConversionFixture({type:'doc',content:[paragraph]});
 select(1,4);
 fireEvent.click((await menu()).getByRole('menuitem',{name:'Text to table…'}));
 const preview=within(await view.findByRole('dialog',{name:'Text to table'}));
 fireEvent.change(preview.getByLabelText('Delimiter'),{target:{value:'\t'}});
 expect(preview.getAllByRole('cell').map(cell=>cell.textContent)).toEqual(['a','b']);
 act(()=>editor.commands.setTextSelection(2));
 fireEvent.click(preview.getByRole('button',{name:'Convert to table'}));
 expect(view.getByRole('alert').textContent).toContain('selection changed');
 expect(editor.state.doc.firstChild?.toJSON()).toEqual(paragraph);
 act(()=>editor.commands.setContent({type:'doc',content:[{type:'table',content:[{type:'tableRow',content:[
   {type:'tableCell',attrs:{colspan:2},content:[paragraph]},
 ]}]}]}));
 select(4,6);
 expect((await menu()).getByRole('menuitem',{name:'Table to TSV (whole table)'})).toHaveProperty('disabled',true);
 view.unmount();
});

it('transforms only selected text, keeps semantic marks and maps selections across case expansion',async()=>{
 const p={type:'paragraph',content:[{type:'text',text:'keep['},
  {type:'text',text:'  straße ',marks:[{type:'bold'},{type:'highlight',attrs:{id:'retain',color:'green'}},
    {type:'link',attrs:{href:'https://example.invalid'}}]},
  {type:'text',text:'] end'}]};
 const {view,editor,select}=await mountConversionFixture({type:'doc',content:[p]});
 const actions=async()=>{
   fireEvent.click(within(view.container).getByRole('button',{name:'Transform text'}));
   return within(await view.findByRole('menu',{name:'Transform text'}));
 };
 select(6,15);
 fireEvent.click((await actions()).getByRole('menuitem',{name:'Trim surrounding spaces'}));
 expect(editor.state.doc.firstChild?.textContent).toBe('keep[straße] end');
 fireEvent.click((await actions()).getByRole('menuitem',{name:'UPPERCASE'}));
 expect(editor.state.doc.firstChild?.textContent).toBe('keep[STRASSE] end');
 expect(editor.state.doc.textBetween(editor.state.selection.from,editor.state.selection.to)).toBe('STRASSE');
 fireEvent.click((await actions()).getByRole('menuitem',{name:'Remove formatting'}));
 const marks=editor.state.doc.firstChild?.child(1).marks.map(mark=>mark.type.name);
 expect(marks?.sort()).toEqual(['highlight','link']);
 act(()=>editor.commands.undo());
 expect(editor.state.doc.firstChild?.child(1).marks.some(mark=>mark.type.name==='bold')).toBe(true);
 fireEvent.click((await actions()).getByRole('menuitem',{name:'lowercase'}));
 expect(editor.state.doc.firstChild?.textContent).toBe('keep[strasse] end');
 view.unmount();
});
