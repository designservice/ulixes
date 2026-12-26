import { afterEach, expect, it, vi } from 'vitest';
import { MockElement, Platform, TFolder, WorkspaceLeaf } from 'obsidian';
import Ulixes from '../src/main';
import { PhoneAppearanceModal } from '../src/modals/phone-appearance';
import { FolderAppearanceModal } from '../src/modals/folder-appearance-modal';
import { WriterLibraryView } from '../src/views/library-view';
import { extrasTint } from '../src/appearance-icons';

const root = 'Projects/Test';
const favorites = root + '/Extras/.odyssey-favorites';
const trash = new TFolder(root + '/Extras/Trash');
const platform = Object.getOwnPropertyDescriptor(Platform,'isPhone');
afterEach(() => {
  vi.restoreAllMocks();
  if (platform) Object.defineProperty(Platform,'isPhone',platform);
  else Reflect.deleteProperty(Platform,'isPhone');
});

function fixture(phone: boolean) {
  Object.assign(Platform,{isPhone:phone});
  const plugin = Object.assign(Object.create(Ulixes.prototype), {
    app: {vault:{getAbstractFileByPath:(path:string) => path===trash.path ? trash : null}},
    settings:{folderAppearances:{},folderAppearanceArchive:{},notesFolder:'Notes'},
    t:(_:string,en:string)=>en, saveSettings:vi.fn(), refreshLibraryViews:vi.fn(),
    repository:{findProjectRoot:()=>root,renameGroup:vi.fn()},
    notebookNavigator:{getFolderAppearance:()=>({color:null,icon:null}),setFolderAppearance:vi.fn(async()=>{})},
  });
  const open = vi.spyOn(FolderAppearanceModal.prototype,'open').mockImplementation(()=>{});
  const edit = (which:string) => {
    if (which==='Trash') plugin.openFolderAppearance(trash.path);
    else if (which==='Favorites') plugin.openVirtualFolderAppearance(favorites,which,{icon:'star',color:'#6f5bd4'},root);
    else plugin.openGroupEditor(new TFolder(root+'/Drafts'), {projectRoot:root});
    return open.mock.contexts.at(-1) as any;
  };
  return {plugin,edit};
}

it.each([true,false])('uses the group editor with a fixed name and independent colours (phone %s)',async phone=>{
  const {plugin,edit}=fixture(phone);
  for(const [label,tint,color] of [['Favorites','#6f5bd4','#34c759'],['Trash',extrasTint,'#ff9500']]) {
    const modal=edit(label);
    expect(modal instanceof PhoneAppearanceModal).toBe(phone);
    expect(modal.editableName).toBe(false);
    expect(modal.mode).toBe('main');
    expect(modal.selectedColor).toBeNull();
    expect(modal.labels.automaticColor).toBe(tint);
    modal.selectedColor=color;
    await modal.save({});
    expect(edit(label).selectedColor).toBe(color);
  }
  expect(plugin.settings.folderAppearances[favorites].color).toBe('#34c759');
  expect(plugin.settings.folderAppearances[trash.path].color).toBe('#ff9500');
  expect(plugin.notebookNavigator.setFolderAppearance).toHaveBeenCalledTimes(1);
  expect(plugin.refreshLibraryViews).toHaveBeenCalledWith(root);
  const automatic=edit('Favorites');
  automatic.selectedColor=null;
  await automatic.save({});
  expect(edit('Favorites').selectedColor).toBeNull();
  expect(plugin.getVirtualFolderAppearance(favorites,{icon:'star',color:'#6f5bd4'}).color).toBe('#6f5bd4');
  expect(edit('Drafts').editableName).toBe(true);
  expect(plugin.repository.renameGroup).not.toHaveBeenCalled();
});

it('keeps Empty Trash in the sheet list and only offers appearance in the fixed row menu',()=>{
  const {plugin}=fixture(false);
  const view=new WriterLibraryView(new WorkspaceLeaf(),plugin) as any;
  view.showMenu=vi.fn();
  view.showGroupMenu(new MockElement(),trash,{rootPath:root});
  const [menu]=view.showMenu.mock.calls[0];
  expect(menu.items.map((item:any)=>item.title)).toEqual(['Edit Trash Appearance…']);
});

it('allows colour changes without changing the icon, and cancelling keeps the saved colour',async()=>{
  const {plugin,edit}=fixture(true);
  const create=MockElement.prototype.createEl;
  vi.spyOn(MockElement.prototype,'createEl').mockImplementation(function(this:MockElement,tag,options) {
    const el=create.call(this,tag,options);
    Object.assign(el.style,{setProperty:(key:string,value:string)=>{el.style[key]=value;}});
    return el;
  });
  const render=()=>{
    const modal=edit('Favorites');
    modal.titleEl.setText=vi.fn();
    modal.contentEl.querySelectorAll=()=>[];
    modal.onOpen();
    const palette=modal.contentEl.querySelector('.ms-color-palette') as MockElement;
    const selected=()=>modal.contentEl.querySelector('.ms-appearance-band-icons').children.find((e:MockElement)=>e.hasClass('is-selected'));
    return {modal,palette,selected};
  };
  const first=render();
  expect(first.palette.children).toHaveLength(12);
  expect(first.modal.contentEl.querySelector('.ms-phone-edit-name')).toBeNull();
  expect(first.modal.modalEl.querySelector('.ms-icon-picker-footer')).toBeNull();
  expect(first.selected().style.color).toBe('#6f5bd4');
  first.palette.children[1]!.trigger('click');
  expect(first.selected().style.color).toBe('#ff3b30');
  first.modal.modalEl.querySelector('.ms-modal-commit').trigger('click');
  await vi.waitFor(()=>expect(plugin.refreshLibraryViews).toHaveBeenCalledTimes(1));
  const second=render();
  expect(second.palette.children[1]!.attributes.get('aria-pressed')).toBe('true');
  second.palette.children[2]!.trigger('click');
  second.modal.onClose();
  expect(plugin.saveSettings).toHaveBeenCalledTimes(1);
  expect(edit('Favorites').selectedColor).toBe('#ff3b30');
});

it.each([true, false])('retains custom tints after Back without changing desktop selection (phone %s)', phone => {
  const {plugin} = fixture(phone);
  const view = new WriterLibraryView(new WorkspaceLeaf(),plugin) as any;
  const create = MockElement.prototype.createEl;
  vi.spyOn(MockElement.prototype,'createEl').mockImplementation(function(this: MockElement, tag, options) {
    const el = create.call(this, tag, options);
    Object.assign(el.style, {setProperty: (key:string, value:string) => { el.style[key] = value; }});
    return el;
  });
  Object.assign(view, {bindRowMenu: vi.fn(), bindFilterDrop: vi.fn(), bindNavigationDrag: vi.fn(),
    menuButton: () => new MockElement()});
  for (const folder of ['Drafts/Nested', 'Extras/Templates']) {
    const path = root + '/' + folder;
    view.selectedGroupPath = path;
    for (const color of ['#d73282', null]) {
      plugin.settings.folderAppearances[path] = {icon:'files', color};
      const host = new MockElement();
      view.renderGroupRow(host, {path, name:folder}, {rootPath:root}, 1, false);
      const row = host.querySelector('.ms-group-row')!;
      expect(row.hasClass('is-active')).toBe(true);
      expect(row.style['--ms-group-accent']).toBe(color ?? undefined);
      expect(row.querySelector('.ms-group-icon')!.style.color).toBe(phone && color ? color : undefined);
    }
  }
});
