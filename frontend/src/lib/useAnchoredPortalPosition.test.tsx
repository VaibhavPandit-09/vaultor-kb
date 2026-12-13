// @vitest-environment jsdom
import { StrictMode, useRef } from 'react';
import { render, fireEvent, screen, cleanup } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useAnchoredPortalPosition } from './useAnchoredPortalPosition';

afterEach(cleanup);
function Menu() {
  const anchor = useRef<HTMLButtonElement>(null);
  const { position } = useAnchoredPortalPosition(true, anchor, { width: 'anchor', offset: 8 });
  return <><button ref={anchor}>Anchor</button><output>{position?.top}</output></>;
}
it('settles with inline options and continues responding to viewport changes', () => {
  render(<StrictMode><Menu /></StrictMode>);
  expect(screen.getByRole('status').textContent).toBe('8');
  fireEvent(window, new Event('resize'));
  fireEvent(window, new Event('scroll'));
  expect(screen.getByRole('status').textContent).toBe('8');
});
it('bounds ordinary popover width and height to a compact viewport',()=>{
 const previous=window.innerWidth;Object.defineProperty(window,'innerWidth',{value:220,configurable:true});
 function Compact(){const anchor=useRef<HTMLButtonElement>(null);const {position}=useAnchoredPortalPosition(true,anchor,{width:280});return <><button ref={anchor}>Open</button><output>{JSON.stringify(position)}</output></>;}
 render(<Compact/>);const position=JSON.parse(screen.getByRole('status').textContent!);expect(position.width).toBe(196);expect(position.left).toBe(12);expect(position.maxHeight).toBeLessThanOrEqual(window.innerHeight-20);
 Object.defineProperty(window,'innerWidth',{value:previous,configurable:true});
});

it('clamps measured pointer menus at lower and right edges without a fixed panel width',()=>{
 const saved={width:innerWidth,height:innerHeight};
 Object.defineProperty(window,'innerWidth',{value:230,configurable:true});
 Object.defineProperty(window,'innerHeight',{value:190,configurable:true});
 function Pointer(){
  const anchor=useRef<HTMLButtonElement>(null);
  const {position}=useAnchoredPortalPosition(true,anchor,{point:{x:225,y:186},width:132,contentHeight:88});
  return <output>{JSON.stringify(position)}</output>;
 }
 try{
  render(<Pointer/>);
  expect(JSON.parse(screen.getByRole('status').textContent!)).toEqual({width:132,left:86,top:90,maxHeight:166,placement:'bottom'});
  Object.defineProperty(window,'innerWidth',{value:120,configurable:true});
  fireEvent(window,new Event('resize'));
  expect(JSON.parse(screen.getByRole('status').textContent!)).toMatchObject({width:96,left:12});
 }finally{
  Object.defineProperty(window,'innerWidth',{value:saved.width,configurable:true});
  Object.defineProperty(window,'innerHeight',{value:saved.height,configurable:true});
 }
});
