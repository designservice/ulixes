import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Menu, Platform } from 'obsidian';
import Ulixes from '../src/main';
import { nativePhoneUI, PhoneMenu } from '../src/views/phone-menu';

vi.mock('obsidian', async original => ({
  ...await original<typeof import('obsidian')>(),
  requireApiVersion: () => true,
}));

const platform = { isMobileApp: Platform.isMobileApp, isMobile: Platform.isMobile, isIosApp: Platform.isIosApp, isPhone: Platform.isPhone };
beforeEach(() => {
  Object.assign(Platform,{isIosApp:true,isPhone:true});
  Menu.lastShown=null;
});
afterEach(() => {
  PhoneMenu.dismissAll();
  Object.assign(Platform,platform);
  vi.restoreAllMocks();
});

function target(...classes: string[]) {
  const names=new Set(classes);
  const doc={ body:{ classList:{contains:(name:string)=>names.has(name)},
    createDiv:vi.fn(() => { throw new Error('classic panel'); })}, defaultView:{} };
  const anchor={ownerDocument:doc,closest:()=>null,matches:()=>false,
    getBoundingClientRect:()=>({right:132,bottom:60})} as unknown as HTMLElement;
  return {names,anchor};
}

it('uses the 1.5.124 panel on an iPhone with native interface off',()=>{
  const {anchor}=target('is-mobile','is-phone');
  expect(nativePhoneUI(anchor.ownerDocument)).toBe(false);
  const menu=new PhoneMenu().addItem(i=>i.setTitle('Sheet actions'));
  expect(()=>menu.show(anchor,'Back')).toThrow('classic panel');
  expect(Menu.lastShown).toBeNull();
});

it.each(['has-native-chrome','is-sidebar-web-view','is-native-sheet'])('follows %s in the owning document only',marker=>{
  const {anchor,names}=target(marker);
  expect(nativePhoneUI(anchor.ownerDocument)).toBe(true);
  expect(nativePhoneUI(target().anchor.ownerDocument)).toBe(false);
  names.delete(marker);
  expect(nativePhoneUI(anchor.ownerDocument)).toBe(false);
  names.add(marker);
  expect(nativePhoneUI(anchor.ownerDocument)).toBe(true);
});

it('keeps Mac on its existing controls',()=>{
  Object.assign(Platform,{isPhone:false,isIosApp:false});
  expect(nativePhoneUI(target('has-native-chrome').anchor.ownerDocument)).toBe(false);
});

it('uses the classic history menu and checks the selection again on dispatch',()=>{
  Object.assign(Menu.prototype,{onHide:vi.fn(),hide:vi.fn()});
  const {anchor}=target();
  const act=vi.fn();
  let current=true;
  const history=new PhoneMenu('menu').addItem(i=>i.setTitle('Version').onClick(act));
  history.show(anchor,'Back',()=>current);
  const host=Menu.lastShown!;
  expect(host.nativeMenu).toBe(false);
  const item=host.items[0]!;
  if (item==='separator') throw new Error('Missing history action');
  current=false;
  item.clickHandler!();
  expect(act).not.toHaveBeenCalled();
});

it.each([{isMobile:true,isMobileApp:false},{isMobile:false,isMobileApp:true}])('checks truncated settings before phone sizing %o',async state=>{
  Object.assign(Platform,{isPhone:false,...state});
  const plugin=new Ulixes({
    vault:{configDir:'.test',adapter:{exists:async()=>true}},
    loadLocalStorage:()=>null,
  } as never,{} as never);
  plugin.loadData=async()=>null;
  plugin.saveData=vi.fn();
  await expect(plugin.loadSettings()).rejects.toThrow();
  expect(plugin.saveData).not.toHaveBeenCalled();
});

it('updates both bar classes in place on repeated native interface changes',async()=>{
  const {observeDrawerClearance}=await import('../src/views/phone-find');
  const {names,anchor}=target('has-native-chrome');
  const bar=new Set<string>();
  const draw=vi.fn();
  class Observer {
    constructor(readonly callback:()=>void){draw.mockImplementation(callback);}
    observe(){}
    disconnect(){}
  }
  vi.stubGlobal('MutationObserver',Observer);
  vi.stubGlobal('ResizeObserver',Observer);
  try {
    Object.assign(anchor.ownerDocument.defaultView!,{addEventListener:vi.fn(),removeEventListener:vi.fn()});
    const pane = new Set<string>();
    const container={ownerDocument:anchor.ownerDocument,style:{removeProperty:vi.fn()},
      toggleClass:(key:string,on:boolean)=>on?pane.add(key):pane.delete(key),
      querySelector:()=>({offsetWidth:0,hasClass:(key:string)=>bar.has(key),classList:{toggle:(key:string,on:boolean)=>on?bar.add(key):bar.delete(key)}})};
    const stop=observeDrawerClearance(container as unknown as HTMLElement);
    expect([...bar]).toEqual(['ms-ios-dock']);
    for(const enabled of [false,true,false]){
      if(enabled)names.add('has-native-chrome');else names.delete('has-native-chrome');
      draw();
      expect(pane.has('ms-dock-native')).toBe(enabled);
      expect([...bar]).toEqual([enabled?'ms-ios-dock':'ms-classic-ios-bar']);
    }
    stop();
  } finally {vi.unstubAllGlobals();}
});
