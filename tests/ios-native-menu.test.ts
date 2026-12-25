import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Menu, Platform, requireApiVersion } from 'obsidian';
import { drawerClearance } from '../src/views/phone-find';
import { iosPhoneInterface, PhoneMenu } from '../src/views/phone-menu';

vi.mock('obsidian', async importOriginal => {
  const original = await importOriginal<typeof import('obsidian')>();
  return { ...original, requireApiVersion:vi.fn(() => true) };
});

function anchor() {
  const doc = {defaultView:{},body:{classList:{contains:(s:string)=>s==='has-native-chrome'},createDiv:vi.fn(() => { throw new Error('custom layer'); })}};
  return {ownerDocument:doc,closest:()=>null,matches:()=>false,
    getBoundingClientRect:()=>({right:150,bottom:82})} as unknown as HTMLElement;
}
const hidden = new WeakMap<Menu,()=>void>();
const hide = vi.fn(function(this:Menu) { hidden.get(this)?.(); });
const methods = {hide,onHide(this:Menu,cb:()=>void){hidden.set(this,cb);}};
beforeEach(()=>{
  Object.assign(Platform,{isIosApp:true,isPhone:true});
  Object.assign(Menu.prototype,methods);
  vi.mocked(requireApiVersion).mockReturnValue(true);
  Menu.lastShown = null;
});
afterEach(()=>{
  PhoneMenu.dismissAll();
  Object.assign(Platform,{isIosApp:false,isPhone:false});
  vi.restoreAllMocks();
  hide.mockClear();
});

function show(target = anchor(), current = () => true) {
  const run=vi.fn();
  const menu=new PhoneMenu();
  menu.addItem(i=>i.setTitle('项目').setIcon('folder').setChecked(true).onClick(run))
    .addSeparator().addItem(i=>i.setTitle('只读').setDisabled(true).onClick(run));
  const close=menu.show(target,'返回',current);
  const host=Menu.lastShown!;
  const [first,sep,second]=host.items;
  expect(sep).toBe('separator');
  if(!first || first==='separator' || !second || second==='separator')throw Error('missing menu items');
  expect(first).toMatchObject({title:'项目',icon:'folder',checked:true});
  expect(second.disabled).toBe(true);
  return {run,close,host,select:first.clickHandler!,disabled:second.clickHandler!};
}

it('uses the default host Menu in the anchor document without opting out of native UI',()=>{
  const target=anchor();
  const spy=vi.spyOn(Menu.prototype,'showAtPosition');
  const m=show(target);
  expect(spy).toHaveBeenCalledWith({x:150,y:82,left:true},target.ownerDocument);
  expect(m.host.nativeMenu).toBeUndefined();
  m.disabled();expect(m.run).not.toHaveBeenCalled();
  m.select();m.select();expect(m.run).toHaveBeenCalledTimes(1);
});
it('rejects stale selections on close, replacement, project change and privacy lock across documents',()=>{
  const a=anchor();
  const one=show(a),two=show(a),other=show();
  one.select();two.close();two.select();
  const stale=show(a,()=>false);stale.select();
  const latest=show(a);
  PhoneMenu.dismissAll();
  latest.select();other.select();
  for(const m of [one,two,other,stale,latest])expect(m.run).not.toHaveBeenCalled();
});
it('does not dispatch a late click after the host dismisses the menu',async()=>{
  const m=show();m.host.hide();await Promise.resolve();m.select();
  expect(m.run).not.toHaveBeenCalled();
});
it('keeps held rows and nested menus on the preview and details renderer',()=>{
  const target=anchor();
  const nested=new PhoneMenu().addItem(i=>i.setSubmenu().addItem(c=>c.setTitle('子项')));
  expect(()=>nested.show(target,'返回')).toThrow('custom layer');
  target.matches=()=>true;
  expect(()=>new PhoneMenu().addItem(i=>i.setTitle('编辑')).show(target,'返回')).toThrow('custom layer');
  expect(Menu.lastShown).toBeNull();
});
it('leaves other hosts on the existing UI',()=>{
  expect(iosPhoneInterface()).toBe(true);
  expect(requireApiVersion).toHaveBeenCalledWith('1.16.0');
  vi.mocked(requireApiVersion).mockReturnValue(false);
  expect(iosPhoneInterface()).toBe(false);
  vi.mocked(requireApiVersion).mockReturnValue(true);
  Object.assign(Platform,{isPhone:false});expect(iosPhoneInterface()).toBe(false);
  Object.assign(Platform,{isPhone:true,isIosApp:false});expect(iosPhoneInterface()).toBe(false);
});

it('subtracts the space already reserved by the drawer exactly once',()=>{
  expect(drawerClearance(852,852,0)).toBe(0);
  expect(drawerClearance(852,800,0)).toBe(52);
  expect(drawerClearance(852,486,314)).toBe(52);
  expect(drawerClearance(852,539,314)).toBe(0);
});
