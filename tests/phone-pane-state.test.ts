import { afterEach, expect, it, vi } from 'vitest';
import { MockElement, Platform, WorkspaceLeaf } from 'obsidian';
import Plugin from '../src/main';
import { WriterLibraryView } from '../src/views/library-view';
import { syncPhoneDock } from '../src/views/phone-find';

const phone = Platform.isPhone;
afterEach(() => {
  Object.assign(Platform, {isPhone:phone});
  vi.unstubAllGlobals();
});

it('tracks a retained search input when iOS moves the drawer between web views', () => {
  const pane = new MockElement(), bar = new MockElement();
  bar.addClass('ms-phone-bottom-bar','is-searching');
  const sync = () => syncPhoneDock(pane as never,bar as never);
  sync();
  expect(pane.classes).toEqual(new Set(['ms-pane-dock','ms-dock-search']));
  bar.addClass('ms-ios-dock');
  sync();
  expect(pane.classes).toEqual(new Set(['ms-pane-dock','ms-dock-search','ms-dock-native']));
  bar.removeClass('is-searching');
  sync();
  expect(pane.hasClass('ms-dock-search')).toBe(false);
  syncPhoneDock(pane as never,null);
  expect(pane.classes.size).toBe(0);
});

it('sets search styling before focus, retains the live dock on refresh, and clears it when leaving the list', () => {
  Object.assign(Platform, {isPhone:true});
  vi.stubGlobal('window',{matchMedia:()=>({matches:true})});
  const view = new WriterLibraryView(new WorkspaceLeaf(), {
    projectMode: { isActive:()=>false }, settings:{notesFolder:'Notes'},
  } as never) as any;
  view.app={workspace:{leftSplit:{collapsed:false}}};
  view.refresh = vi.fn();
  const pane: MockElement = view.contentEl;
  const previous = pane.createDiv({cls:'ms-library-shell'});
  const bar = previous.createDiv({cls:'ms-phone-bottom-bar ms-ios-dock'});
  const input = {value:'bei',focus:vi.fn(() => expect(pane.hasClass('ms-dock-search')).toBe(true))};
  Object.assign(bar,{replaceChildren:()=>bar.empty(), querySelector:(s:string)=>s==='input'?input:null});
  Object.assign(previous,{
    prepend:(n:MockElement)=>previous.children.unshift(n),
    querySelector:(s:string)=>s==='.ms-phone-bottom-bar.is-searching'?bar:null,
  });
  Object.assign(pane,{replaceChildren:(...nodes:MockElement[])=>{pane.children=nodes;}});
  view.renderPhoneSearchField=vi.fn();
  view.openPhoneSearch();
  expect(input.focus).toHaveBeenCalledWith({preventScroll:true});
  const stage = () => {
    const tree = new MockElement();
    const shell = tree.createDiv({cls:'ms-library-shell'});
    Object.assign(tree,{childNodes:tree.children});
    return {tree,shell};
  };
  // A staged classic dock must not displace an already focused native one.
  const results = stage();
  const screen = results.shell.createDiv({cls:'ms-phone-screen'});
  results.shell.createDiv({cls:'ms-phone-bottom-bar is-searching'});
  view.commitStagedRender(results.tree,0);
  expect(previous.children).toEqual([screen,bar]);
  expect(pane.querySelector('.ms-phone-bottom-bar')).toBe(bar);
  expect(pane.hasClass('ms-pane-sheets')).toBe(true);
  expect(pane.hasClass('ms-dock-native')).toBe(true);
  expect(pane.hasClass('ms-dock-search')).toBe(true);
  view.closePhoneSearch();
  const groups = stage();
  groups.shell.addClass('ms-pane-groups');
  groups.shell.createDiv({cls:'ms-phone-bottom-bar'});
  view.commitStagedRender(groups.tree,0);
  expect(pane.hasClass('ms-pane-groups')).toBe(true);
  expect(pane.hasClass('ms-pane-sheets')).toBe(false);
  expect(pane.hasClass('ms-dock-native')).toBe(false);
  expect(pane.hasClass('ms-dock-search')).toBe(false);
  view.commitStagedRender(results.tree,-1);
  expect(pane.hasClass('ms-pane-groups')).toBe(true);
});

it('drops navigation styling when the host header returns and restores it when needed again', () => {
  const plugin = Object.create(Plugin.prototype);
  plugin.t = (zh:string)=>zh;
  plugin.syncControlLabel = vi.fn();
  const host = new MockElement();
  const leaf = {view:{containerEl:host}};
  const create = host.createDiv.bind(host);
  host.createDiv = options => {
    const nav = create(options);
    return Object.assign(nav,{replaceChildren:()=>nav.empty(), remove:()=>host.empty()});
  };
  plugin.mountIosSheetNav(leaf,true);
  expect(host.hasClass('ms-sheet-navigation')).toBe(true);
  const nav = host.querySelector('.ms-ios-sheet-nav')!;
  expect(nav.querySelector('.ms-ios-inspector')).toBeTruthy();
  plugin.mountIosSheetNav(leaf,false);
  expect(nav.querySelector('.ms-ios-inspector')).toBeNull();
  expect(nav.querySelector('.ms-ios-back')).toBeTruthy();
  plugin.removeIosSheetNav(host);
  expect(host.hasClass('ms-sheet-navigation')).toBe(false);
  expect(host.querySelector('.ms-ios-sheet-nav')).toBeNull();
  plugin.mountIosSheetNav(leaf,false);
  expect(host.hasClass('ms-sheet-navigation')).toBe(true);
  expect(host.querySelector('.ms-ios-sheet-nav')).not.toBe(nav);
  expect(host.querySelector('.ms-ios-back')).toBeTruthy();
});

it.each([
  ['ms-project-structure-column ms-notes-structure-column', 'ms-pane-groups'],
  ['ms-project-structure-column', ''],
  ['ms-phone-screen', 'ms-pane-sheets'],
])('preserves the outgoing %s margins without copying the dock', (pageClasses, state) => {
  const view = Object.create(WriterLibraryView.prototype);
  const shell = new MockElement();
  const page = shell.createDiv({cls:pageClasses});
  const rect = () => ({width:393,height:800,left:0,top:12});
  Object.assign(page, {animate:vi.fn(),getBoundingClientRect:rect});
  Object.assign(shell, {getBoundingClientRect:rect,querySelector:(selector:string) =>
    selector === '.ms-phone-screen, .ms-project-structure-column' ? page : null});
  view.contentEl={getBoundingClientRect:rect};
  const outgoing = view.capturePhonePage(shell);
  expect(outgoing.page).toBe(page);
  expect(outgoing.paneClass).toBe(state ? ' '+state : '');
});
