import { afterEach, expect, it, vi } from 'vitest';
import { MockElement } from 'obsidian';
import { attachPhoneLibraryActions, phoneActions } from '../src/views/phone-library-actions';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function navigator(width = 358, sheet = false, fixed = false, holdOnly = false, home = !sheet) {
  vi.useFakeTimers();
  vi.stubGlobal('window',globalThis);
  const section = new MockElement();
  class Row extends MockElement {
    setCssProps(props: Record<string,string>) {
      for (const [key,value] of Object.entries(props)) this.style.setProperty(key,value);
    }
    closest(selector:string) {
      if (this.hasClass('ms-sheet-row') && ['button.ms-sheet-main','.ms-sheet-row'].includes(selector)) return this;
      if (this.hasClass('ms-group-row') && ['button.ms-group-main','.ms-group-row'].includes(selector)) return this;
      return !fixed && selector === '.ms-touch-row' ? this : null; }
    getClientRects() { return [{}]; }
    createEl(tag:string,options?:any) {
      const el = super.createEl(tag,options);
      Object.assign(el,{remove:()=>{ this.children = this.children.filter(c=>c!==el); }});
      return el;
    }
  }
  vi.stubGlobal('Element',Row);
  const row = new Row();
  Object.assign(row,{clientWidth:width});
  Object.assign(row.style,{setProperty:vi.fn(),removeProperty:vi.fn()});
  const more = vi.fn();
  const second = vi.fn();
  if (sheet) row.addClass('ms-sheet-row');
  if (!fixed) phoneActions(row as never,{title:'More',icon:'ellipsis',run:more,holdOnly},
    {title:sheet?'Move':'Edit',icon:'test',run:second});
  const {dispose: release, resetPage} = attachPhoneLibraryActions(section as never, () => home);
  const send=(type:string,x=120,y=40,fingers=1)=>{
    const ev={target:row, touches:Array.from({length:fingers},(_,identifier)=>({clientX:x,clientY:y,identifier})),
      preventDefault:vi.fn(), stopPropagation:vi.fn(),stopImmediatePropagation:vi.fn(),cancelable:true};
    for(const listener of section.listeners.get(type) ?? []) listener(ev);
    return ev;
  };
  return {row,more,second,send,release,resetPage, setHome: (value: boolean) => { home = value; }};
}

it('opens one menu on hold, swallowing the following native contextmenu and tap',()=>{
  const {row,send,more}=navigator();
  send('touchstart');
  vi.advanceTimersByTime(800);
  expect(send('contextmenu').stopImmediatePropagation).toHaveBeenCalled();
  send('touchend');
  expect(send('click').stopImmediatePropagation).toHaveBeenCalled();
  expect(more).toHaveBeenCalledExactlyOnceWith(row);
  send('touchstart');
  send('touchend');
  expect(send('click').stopImmediatePropagation).not.toHaveBeenCalled();
});

it('a right swipe cannot open a tray or navigate to a sheet',()=>{
  const {row,send,more}=navigator();
  send('touchstart');
  expect(send('touchmove',234,43).preventDefault).toHaveBeenCalled();
  send('touchend');
  expect(row.children).toHaveLength(0);
  expect(send('click').stopImmediatePropagation).toHaveBeenCalled();
  expect(more).not.toHaveBeenCalled();
});

it('left swipe reveals More and Edit on the right and waits for a tap, even after a full swipe',()=>{
  const {row,send,more}=navigator();
  send('touchstart');
  expect(send('touchmove',-120,43).preventDefault).toHaveBeenCalled();
  send('touchend');
  expect(send('click').stopImmediatePropagation).toHaveBeenCalled();
  const tray = row.children[0]!;
  expect(tray.children.map(b=>b.children.at(-1)?.textContent)).toEqual(['More','Edit']);
  expect(more).not.toHaveBeenCalled();
  const action = tray.children[0]!;
  action.click();
  action.click();
  expect(row.children).toHaveLength(0);
  expect(more).toHaveBeenCalledExactlyOnceWith(action);
});

it('keeps a visible piece of a narrow row, reversing closes without opening the other side',()=>{
  const {row,send}=navigator(288);
  send('touchstart');
  send('touchmove',-120);
  send('touchend');
  expect(row.children[0]!.children).toHaveLength(2);
  send('touchstart');
  send('touchmove',210);
  send('touchend');
  expect(row.children).toHaveLength(0);
  expect(row.hasClass('is-sliding')).toBe(false);
});

it.each(['edge','vertical','cancel','second finger','scroll','short','tap'])('yields to %s',mode=>{
  const {row,send,more}=navigator();
  send('touchstart',mode==='edge'?20:120);
  if(mode==='cancel'||mode==='scroll'||mode==='tap') send('touchmove',31);
  if(mode==='cancel')send('touchcancel');
  if(mode==='scroll')send('scroll');
  if(mode==='vertical')expect(send('touchmove',135,78).preventDefault).not.toHaveBeenCalled();
  if(mode==='second finger')send('touchmove',195,43,2);
  if(mode==='short')send('touchmove',103);
  if(mode==='tap'){send('touchend');send('touchstart');}
  send('touchend');
  expect(row.children).toHaveLength(0);
  expect(more).not.toHaveBeenCalled();
});

it('an interrupted closing transition cannot remove the next swipe',()=>{
  const {row,send}=navigator();
  vi.stubGlobal('matchMedia',()=>({matches:true}));
  send('touchstart');
  send('touchmove',35);
  send('touchend');
  send('touchstart');
  send('touchend');
  expect(row.style.setProperty).toHaveBeenLastCalledWith('--ms-swipe-offset','0px');
  send('touchstart');
  send('touchmove',35);
  send('touchend');
  vi.advanceTimersByTime(300);
  expect(row.children[0]?.children.map(button=>button.attributes.get('aria-label'))).toEqual(['More','Edit']);
});

it.each([false,true])('uses the correct secondary action, sheet=%s',sheet=>{
  const {row,more,second,send}=navigator(358,sheet);
  send('touchstart');
  send('touchmove',20);
  vi.advanceTimersByTime(600);
  send('touchend');
  expect(row.style.setProperty).toHaveBeenLastCalledWith('--ms-swipe-offset',sheet?'-130px':'-186px');
  const action=row.children[0]!.children[1]!;
  expect(action.attributes.get('aria-label')).toBe(sheet?'Move':'Edit');
  expect(second).not.toHaveBeenCalled();
  action.click();
  action.click();
  expect(second).toHaveBeenCalledExactlyOnceWith(action);
  expect(more).not.toHaveBeenCalled();
});

it('protects fixed Library links and gaps from drawer drag without blocking scrolling',()=>{
  const {row,send}=navigator(358,false,true);
  expect(send('touchstart').stopPropagation).toHaveBeenCalled();
  const left = send('touchmove',12);
  expect(left.preventDefault).toHaveBeenCalled();
  expect(left.stopPropagation).toHaveBeenCalled();
  send('touchend');
  expect(send('click').stopImmediatePropagation).toHaveBeenCalled();
  expect(row.children).toHaveLength(0);
  send('touchstart');
  expect(send('touchmove',110,190).preventDefault).not.toHaveBeenCalled();
});

it('keeps edge Back free on a sheet list and cancels hold after scrolling',()=>{
  const {more,send}=navigator(358,true);
  expect(send('touchstart',7).stopPropagation).not.toHaveBeenCalled();
  expect(send('touchmove',89).preventDefault).not.toHaveBeenCalled();
  send('touchend');
  send('touchstart');
  send('touchmove',115,103);
  vi.advanceTimersByTime(700);
  expect(more).not.toHaveBeenCalled();
});

it('requests a single light impact just before a held row opens, never for scrolling',()=>{
  const {send,more}=navigator();
  const impact=vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('Capacitor',{Plugins:{Haptics:{impact}}});
  send('touchstart'); send('scroll'); vi.advanceTimersByTime(600);
  expect(impact).not.toHaveBeenCalled();
  send('touchstart'); vi.advanceTimersByTime(480); send('contextmenu'); send('touchend');
  expect(impact).toHaveBeenCalledExactlyOnceWith({style:'LIGHT'});
  expect(impact).toHaveBeenCalledBefore(more);
  expect(more).toHaveBeenCalledOnce();
});

it('opens the menu even if the native haptics call fails',()=>{
  const {send,more}=navigator();
  vi.stubGlobal('Capacitor',{Plugins:{Haptics:{impact:()=>{throw Error('unavailable');}}}});
  send('touchstart'); vi.advanceTimersByTime(500);
  expect(more).toHaveBeenCalledOnce();
});

it('opens a section menu on hold without making the heading swipeable', () => {
  const { row, send, more } = navigator(358, false, false, true);
  send('touchstart');
  send('touchmove', 30);
  send('touchend');
  expect(row.children).toHaveLength(0);
  expect(more).not.toHaveBeenCalled();
  send('touchstart');
  vi.advanceTimersByTime(500);
  expect(more).toHaveBeenCalledExactlyOnceWith(row);
});

it.each([true, false])('holds the tap highlight through navigation and clears it later, fixed=%s', fixed => {
  const {row,send} = navigator(358,false,fixed);
  row.addClass('ms-group-row');
  send('touchstart');
  send('touchend');
  send('click');
  expect(row.hasClass('ms-phone-pressed')).toBe(true);
  vi.advanceTimersByTime(500);
  expect(row.hasClass('ms-phone-pressed')).toBe(false);
});

it.each(['scroll','swipe','hold','cancel','vertical'])('clears the folder highlight for %s', action => {
  const {row,send,more} = navigator();
  row.addClass('ms-group-row');
  send('touchstart');
  vi.advanceTimersByTime(60);
  expect(row.hasClass('ms-phone-pressed')).toBe(true);
  if (action === 'scroll') send('scroll');
  if (action === 'swipe') send('touchmove',32);
  if (action === 'cancel') send('touchcancel');
  if (action === 'vertical') send('touchmove',119,75);
  if (action === 'hold') vi.advanceTimersByTime(430);
  expect(row.hasClass('ms-phone-pressed')).toBe(false);
  expect(more).toHaveBeenCalledTimes(action === 'hold' ? 1 : 0);
});

it('briefly lights a sheet even for a tap faster than the first paint', () => {
  const {row,send} = navigator(358,true);
  send('touchstart');
  send('touchend');
  send('click');
  expect(row.hasClass('ms-phone-pressed')).toBe(true);
  vi.advanceTimersByTime(180);
  expect(row.hasClass('ms-phone-pressed')).toBe(false);
});

it.each(['scroll','swipe','hold','cancel','vertical'])('removes sheet feedback on %s', action => {
  const {row,send,more} = navigator(358,true);
  send('touchstart');
  vi.advanceTimersByTime(40);
  expect(row.hasClass('ms-phone-pressed')).toBe(true);
  if (action === 'scroll') send('scroll');
  if (action === 'swipe') send('touchmove',32);
  if (action === 'cancel') send('touchcancel');
  if (action === 'vertical') send('touchmove',119,75);
  if (action === 'hold') vi.advanceTimersByTime(450);
  expect(row.hasClass('ms-phone-pressed')).toBe(false);
  expect(more).toHaveBeenCalledTimes(action === 'hold' ? 1 : 0);
});

it.each([false, true])('keeps a blank swipe inside the project or list without opening a row (list=%s)', sheet => {
  const {row, send, more} = navigator(358, sheet, true, false, false);
  // No row, action, or button under the touch, even in a one-sheet folder.
  row.removeClass('ms-sheet-row');
  expect(send('touchstart', 265).stopPropagation).toHaveBeenCalled();
  const left = send('touchmove', 60);
  expect(left.preventDefault).toHaveBeenCalledOnce();
  expect(left.stopPropagation).toHaveBeenCalledOnce();
  send('touchend');
  expect(row.children).toHaveLength(0);
  expect(more).not.toHaveBeenCalled();
  send('touchstart', 265);
  expect(send('touchmove', 253, 165).preventDefault).not.toHaveBeenCalled();
  send('touchend');
  expect(send('touchstart', 12).stopPropagation).not.toHaveBeenCalled();
  expect(send('touchmove', 112).preventDefault).not.toHaveBeenCalled();
  send('touchend');
});

it('reserves edge Back only below Home when the same view changes pages', () => {
  const {send, setHome} = navigator();
  for (const home of [true, false, true]) {
    setHome(home);
    expect(send('touchstart', 8).stopPropagation).toHaveBeenCalledTimes(home ? 1 : 0);
    expect(send('touchmove', 110).preventDefault).toHaveBeenCalledTimes(home ? 1 : 0);
    send('touchend');
  }
});

it('cancels a pending hold and highlight on view unload', () => {
  const {row, send, more, release} = navigator();
  row.addClass('ms-group-row');
  send('touchstart');
  vi.advanceTimersByTime(60);
  expect(row.hasClass('ms-phone-pressed')).toBe(true);
  release();
  vi.advanceTimersByTime(600);
  expect(row.hasClass('ms-phone-pressed')).toBe(false);
  expect(more).not.toHaveBeenCalled();
});

it.each(['hold', 'move', 'end'])('drops an interrupted %s when a row is replaced', phase => {
  const {row, send, more} = navigator();
  send('touchstart');
  if (phase !== 'hold') send('touchmove', 50);
  Object.assign(row, {isConnected: false});
  if (phase === 'move') send('touchmove', 15);
  if (phase === 'hold') vi.advanceTimersByTime(600);
  send('touchend');
  expect(row.children).toHaveLength(0);
  expect(more).not.toHaveBeenCalled();
});

it('cancels a hold or tray on a departing page even while its rows are connected', () => {
  const {row, send, more, resetPage} = navigator();
  send('touchstart');
  resetPage();
  vi.advanceTimersByTime(600);
  expect(more).not.toHaveBeenCalled();
  send('touchstart');
  send('touchmove', 25);
  send('touchend');
  expect(row.children).toHaveLength(1);
  resetPage();
  expect(row.children).toHaveLength(0);
  send('touchstart');
  vi.advanceTimersByTime(600);
  expect(more).toHaveBeenCalledOnce();
});

it('preserves a completed tap through the departure animation', () => {
  const {row, send, resetPage} = navigator();
  row.addClass('ms-group-row');
  send('touchstart');
  send('touchend');
  send('click');
  resetPage();
  expect(row.hasClass('ms-phone-pressed')).toBe(true);
  vi.advanceTimersByTime(500);
  expect(row.hasClass('ms-phone-pressed')).toBe(false);
});

it.each([false,true])('keeps the horizontal guard when momentum scroll ends after touch-down (blank=%s)', blank => {
  const {row, send, more} = navigator(358, false, blank, false, false);
  send('touchstart', 240);
  send('scroll');
  vi.advanceTimersByTime(550);
  expect(more).not.toHaveBeenCalled();
  const move = send('touchmove', 65);
  expect(move.preventDefault).toHaveBeenCalledOnce();
  expect(move.stopPropagation).toHaveBeenCalledOnce();
  expect(send('touchend').preventDefault).toHaveBeenCalledOnce();
  expect(row.children).toHaveLength(0);
  expect(send('click').stopImmediatePropagation).toHaveBeenCalledOnce();
  send('touchstart', 240);
  send('scroll');
  expect(send('touchmove', 235, 220).preventDefault).not.toHaveBeenCalled();
  send('touchend');
});

it('reverses from the current tray position and clears both offsets on scroll', () => {
  const { row, send } = navigator();
  vi.stubGlobal('matchMedia', () => ({matches:true}));
  send('touchstart');
  send('touchmove', 35);
  send('touchend');
  expect(row.style.setProperty).toHaveBeenCalledWith('--ms-swipe-start', '-85px');
  const getComputedStyle = vi.fn(() => ({ transform: 'matrix(1, 0, 0, 1, -109.5, 0)' }));
  class Matrix { m41 = -109.5; }
  Object.assign(row.children[0]!, {ownerDocument:{defaultView:{getComputedStyle,DOMMatrixReadOnly:Matrix}}});
  send('touchstart');
  send('touchend');
  expect(getComputedStyle).toHaveBeenCalledExactlyOnceWith(row.children[0]);
  expect(row.style.setProperty).toHaveBeenCalledWith('--ms-swipe-start', '-109.5px');
  expect(row.style.setProperty).toHaveBeenLastCalledWith('--ms-swipe-offset', '0px');
  send('scroll');
  expect(row.style.removeProperty).toHaveBeenCalledWith('--ms-swipe-start');
  expect(row.style.removeProperty).toHaveBeenCalledWith('--ms-swipe-offset');
  expect(row.hasClass('is-returning')).toBe(false);
});
