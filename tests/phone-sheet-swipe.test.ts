import { expect, it, vi } from 'vitest';
import { guardPhoneSheetSwipe } from '../src/views/phone-sheet-swipe';
function fixture() {
  const events = new Map();
  const win={addEventListener:(k:string,fn:unknown)=>events.set(k,fn),removeEventListener:(k:string)=>events.delete(k),
    clearTimeout:vi.fn(),setTimeout:vi.fn()};
  const selection={isCollapsed:true};
  const leaf={};
  const panel=()=>({collapsed:true,collapse:vi.fn()});
  const workspace={getActiveViewOfType:()=>({containerEl:leaf}),rightSplit:panel(),leftSplit:panel()};
  const back=vi.fn();
  const clear=guardPhoneSheetSwipe({defaultView:win,getSelection:()=>selection} as never,workspace as never,back);
  const emit=(op:string,x:number,y=80,n=1,timeStamp=50,scope=true)=>{
    const t={identifier:1,clientX:x,clientY:y};
    const e={timeStamp,target:{closest:(s:string)=>scope&&s.includes('ms-sheet-editor')?leaf:null},
      touches:op==="end"?[]:Array(n).fill(t),changedTouches:[t],preventDefault:vi.fn(),cancelable:true,stopPropagation:vi.fn()};
    events.get('touch'+op)(e);return e;
  };
  return {workspace,selection,events,clear,emit,back,win};
}
it.each([-1,1])('opens the list on right swipe and blocks backlinks on left swipe, direction %i',direction=>{
  const {workspace,events,emit,clear,back,win}=fixture();
  emit('start',150);
  const m=emit('move',150+direction*80);
  expect(m.preventDefault).toHaveBeenCalledOnce();
  expect(m.stopPropagation).toHaveBeenCalledOnce();
  const side=direction<0?workspace.rightSplit:workspace.leftSplit;
  side.collapsed=false;emit('end',150+direction*80);
  expect(side.collapse).toHaveBeenCalledTimes(direction<0?1:0);
  expect(back).toHaveBeenCalledTimes(direction>0?1:0);
  expect(win.setTimeout).toHaveBeenCalledTimes(direction<0?1:0);
  clear();expect(events.size).toBe(0);
});
it('leaves normal scrolling, pinch, selection, long press, open panels and non-sheet touches alone',()=>{
  const {workspace,selection,emit}=fixture();
  const untouched=(...args:Parameters<typeof emit>)=>expect(emit(...args).stopPropagation).not.toHaveBeenCalled();
  emit('start',100);untouched('move',106,99);untouched('move',205);
  emit('start',100);untouched('move',205,80,2);
  emit('start',100);untouched('move',205,80,1,560);
  emit('start',100,80,1,50,false);untouched('move',205);
  selection.isCollapsed=false;emit('start',100);untouched('move',205);
  selection.isCollapsed=true;workspace.rightSplit.collapsed=false;emit('start',100);untouched('move',205);
});

it('never navigates for a short, diagonal, reversed or cancelled swipe or after switching editors',()=>{
  const {emit,workspace,back,selection}=fixture();
  for(const [x,y] of [[130,80],[210,178],[70,80]] as const) {
    emit('start',100);emit('move',130);emit('end',x,y);
  }
  emit('start',100);emit('move',60);emit('end',210);
  emit('start',100);emit('move',160);emit('cancel',210);emit('end',210);
  emit('start',100);emit('move',160);emit('end',210,80,1,1200);
  emit('start',100);emit('move',160);selection.isCollapsed=false;emit('end',210);
  selection.isCollapsed=true;
  emit('start',100);emit('move',160);workspace.getActiveViewOfType=()=>({containerEl:{}});emit('end',210);
  expect(back).not.toHaveBeenCalled();
});
