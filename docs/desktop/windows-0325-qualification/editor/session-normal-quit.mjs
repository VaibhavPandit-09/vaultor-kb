import assert from 'node:assert/strict';
import {Script} from 'node:vm';

function createTap({evaluate,send,eventually}) {
  return async(expr,stage)=>{
    const pt=await eventually(()=>evaluate(`(()=>{const target=${expr};
      if(!target?.getClientRects().length||target.disabled)return false;
      const r=target.getBoundingClientRect(),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
      return target.contains(document.elementFromPoint(x,y))&&{x,y};})()`),stage);
    console.log(JSON.stringify({stage,point:pt}));
    await send('Input.dispatchMouseEvent',{type:'mousePressed',...pt,button:'left',buttons:1,clickCount:1});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',...pt,button:'left',buttons:0,clickCount:1});
  };
}
export async function normalQuit({evaluate,send,eventually}){
  const appMenu='document.querySelector(".next-toolbar-actions button[aria-label=\\"Application menu\\"]")';
  const quit='[...document.querySelectorAll(\'[role=menu][aria-label="Application menu"] [role=menuitem]\')].find(b=>b.textContent.trim()==="Quit Vaultor Next")';
  const tap=createTap({evaluate,send,eventually});
  await tap(appMenu,'Open Application menu');
  await tap(quit,'Quit Vaultor Next');
}

export async function checkSession({request, evaluate:inPage, send, eventually, afterQuit}) {
  const evaluate=source=>{new Script(source);return inPage(source);};
  const shell=()=>evaluate(`(()=>({
    viewport:[innerWidth,innerHeight],sessionReady:document.querySelector('.next-shell')?.dataset.sessionReady,
    sidebarOpen:document.querySelector('.sidebar-allocation')?.dataset.open,
    editorVisible:Boolean([...document.querySelectorAll('.next-pane .tiptap')].some(e=>e.getClientRects().length)),
    libraryVisible:Boolean(document.querySelector('.next-library[aria-busy=false]')?.getClientRects().length)
  }))()`);
  const saved=async()=>{
    const session=(await request({kind:'snapshot'})).settings.session;
    return {screen:session?.browse?.screen??null,documents:session?.documents?.length??null,sidebar:session?.sidebar??null};
  };
  const sidebar='[...document.querySelectorAll(".sidebar-primary .sidebar-nav")].find(b=>b.textContent.trim()==="Library")';
  const tap=createTap({evaluate,send,eventually});
  await evaluate("window.__TAURI_INTERNALS__.invoke('plugin:window|set_size',{label:'main',value:{Logical:{width:1440,height:900}}})");
  await eventually(async()=>(await shell()).sessionReady==='true','initial shell ready');
  const note=await request({kind:'createNote',title:'Disposable session differential',collection:null});
  await tap(sidebar,'Refresh via visible sidebar Library');
  const row=`document.querySelector(${JSON.stringify('[data-row-open="'+note.id+'"]')})`;
  await tap(row,'Open disposable note');
  await eventually(async()=>(await shell()).editorVisible,'visible editor');
  const editorSaved=await eventually(async()=>{const view=await saved();return view.documents===1&&view;},'persisted editor session acknowledged');
  console.log(JSON.stringify({editorSaved}));
  await tap(sidebar,'Return to Library through the visible sidebar');
  const library=await eventually(async()=>{const state=await shell();return state.libraryVisible&&!state.editorVisible&&state;},'Library visible after reset');
  const beforeQuit=await saved();
  console.log(JSON.stringify({library,beforeQuit}));
  await normalQuit({evaluate,send,eventually});
  await afterQuit();
  const reopened=await eventually(async()=>{const state=await shell();return state.sessionReady==='true'&&state;},'relaunched shell ready');
  const stored=await saved();
  const passed=stored.documents===0&&stored.screen==='resources'&&reopened.libraryVisible&&!reopened.editorVisible;
  console.log(JSON.stringify({version:process.env.VAULTOR_SESSION_VERSION,normalQuit:true,editorSaved,beforeQuit,stored,reopened,passed}));
  return passed;
}
