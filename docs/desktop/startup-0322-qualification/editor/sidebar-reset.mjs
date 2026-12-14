import assert from 'node:assert/strict';
import {Script} from 'node:vm';
export const libraryVisible = "Boolean(document.querySelector('.next-library[aria-busy=false]')?.getClientRects().length)";
const measure = `(()=>{
  const sidebar=document.querySelector('.sidebar-allocation');
  const button=[...document.querySelectorAll('.sidebar-primary button.sidebar-nav')].find(b=>b.textContent.trim()==='Library');
  const toolbar=document.querySelector('.next-toolbar-actions [aria-label="Return to Library"]');
  const bounds=button?.getClientRects().length?button.getBoundingClientRect():null;
  const x=bounds?Math.round(bounds.left+bounds.width/2):null;
  const y=bounds?Math.round(bounds.top+bounds.height/2):null;
  const top=bounds&&document.elementFromPoint(x,y);
  return {viewport:[innerWidth,innerHeight],main:document.querySelector('.next-main')?.clientWidth,
    sidebar:{open:sidebar?.dataset.open,floating:sidebar?.dataset.floating,width:sidebar?.clientWidth},
    titlebarReturnVisible:Boolean(toolbar?.getClientRects().length),role:button?.tagName==='BUTTON'?'button':button?.getAttribute('role'),
    name:button?.textContent.trim(),enabled:button&&!button.disabled,hit:Boolean(top&&button.contains(top)),
    hitTarget:top?.closest('button')?.textContent.trim()??null,bounds:bounds?.toJSON(),x,y};
})()`;
new Script(measure);
export async function resetToSidebarLibrary({evaluate,send,eventually}) {
  assert.equal(await evaluate(libraryVisible),false,'Titlebar scenario must start reset with the editor active');
  console.log(JSON.stringify({sidebarLibraryBeforeReset:await evaluate(measure)}));
  const target=await eventually(async()=>{
    const state=await evaluate(measure);
    return state.hit&&state.enabled&&state.role==='button'&&state;
  },'visible sidebar Library receives pointer');
  console.log(JSON.stringify({sidebarLibraryReset:target}));
  await send('Input.dispatchMouseEvent',{type:'mousePressed',x:target.x,y:target.y,button:'left',buttons:1,clickCount:1});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:target.x,y:target.y,button:'left',buttons:0,clickCount:1});
  await eventually(()=>evaluate(libraryVisible),'visible idle Library after sidebar reset');
}
