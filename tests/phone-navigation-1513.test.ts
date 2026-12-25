import { afterEach, expect, it, vi } from 'vitest';
import { Platform } from 'obsidian';
import Plugin from '../src/main';
import { revealSettingsSection } from '../src/settings';
import { MoveSheetModal } from '../src/modals/move-sheet-modal';

const original = Platform.isPhone;
afterEach(() => {
  Platform.isPhone = original;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each(['library','history','privacy'] as const)('positions %s in the tab below the header', section => {
  vi.useFakeTimers();
  vi.stubGlobal('window',globalThis);
  vi.stubGlobal('getComputedStyle',()=>({paddingTop:'127px'}));
  const panel = {clientHeight:852,scrollTop:340,getBoundingClientRect:()=>({top:12})};
  const heading = {closest:()=>panel,getBoundingClientRect:()=>({top:712}),
    classList:{add:vi.fn(),remove:vi.fn()}};
  const querySelector = vi.fn(()=>heading);
  vi.stubGlobal('document',{querySelector});
  revealSettingsSection(section);
  expect(querySelector).toHaveBeenCalledWith('.manuscript-studio-settings [data-ms-settings="' + section + '"]');
  expect(340+712-12-panel.scrollTop).toBe(215);
  expect(heading.classList.add).toHaveBeenCalledWith('ms-settings-arrival');
  vi.advanceTimersByTime(1900);
  expect(heading.classList.remove).toHaveBeenCalledWith('ms-settings-arrival');
});

it('finds a settings section in its own window and uses that window for measurement', () => {
  const view = { getComputedStyle: vi.fn(() => ({paddingTop:'20px'})), setTimeout: vi.fn() };
  const panel = {clientHeight:800,scrollTop:0,ownerDocument:{defaultView:view},getBoundingClientRect:()=>({top:0})};
  const heading = {closest:()=>panel,getBoundingClientRect:()=>({top:600}),classList:{add:vi.fn()}};
  const tab = {querySelector:vi.fn(()=>heading)};
  revealSettingsSection('history',tab as unknown as HTMLElement);
  expect(view.getComputedStyle).toHaveBeenCalledWith(panel);
  expect(heading.classList.add).toHaveBeenCalledWith('ms-settings-arrival');
  expect(panel.scrollTop).toBe(492);
});

function phone() {
  Platform.isPhone = true;
  const plugin = new Plugin({} as never,{} as never) as any;
  const choices = (root='Notes') => [{path:root+'/A'},{path:root+'/B'},{path:root+'/Extras/Trash'}];
  Object.assign(plugin,{
    t:(_zh:string,en:string)=>en,settings:{notesFolder:'Notes'},
    repository:{
      findProjectRoot:(f:{path:string})=>f.path.startsWith('Projects/')?f.path.split('/').slice(0,2).join('/'):null,
      isArchivedProjectRoot:(path:string)=>path==='Projects/Archive',
      listGroups:vi.fn(choices),
    },
    notesRepository:{listExternalRoots:()=>[{path:'External'}],
      externalRootFor:(path:string)=>path.startsWith('External/')?{path:'External'}:null,trashPath:'Trash',listGroups:vi.fn(choices)},
    getFolderAppearance: () => ({}),
    moveWritingFileToGroup:vi.fn(),
  });
  return plugin;
}

it.each(['Notes','External','Projects/Book'])('shows destinations in %s and moves only on choice',async root=>{
  const plugin=phone();
  let modal: MoveSheetModal;
  const prototype = MoveSheetModal.prototype;
  // The Obsidian test double provides elements but no modal lifecycle.
  prototype.open = function() {
    modal = this;
    this.close = () => this.onClose();
    this.onOpen();
  };
  const file={path:root+'/A/example.md',name:'example.md'};
  try {
    await plugin.moveWritingFileFromUi(file,{isConnected:true});
  } finally {
    Reflect.deleteProperty(prototype, 'open');
  }
  const choices=(modal!.contentEl as any).querySelector('.ms-move-card').children
    .map((row:any)=>row.querySelector('.ms-move-target'));
  expect(choices[0]?.disabled).toBe(true);
  if(root==='Projects/Book') expect(choices.map((i:any)=>i.dataset.groupPath)).toEqual([root+'/A',root+'/B']);
  if(root==='External') expect(plugin.notesRepository.listGroups).toHaveBeenCalledWith(root);
  expect(plugin.moveWritingFileToGroup).not.toHaveBeenCalled();
  choices[0].click();
  expect(plugin.moveWritingFileToGroup).not.toHaveBeenCalled();
  choices[1].click();
  expect(plugin.moveWritingFileToGroup).toHaveBeenCalledExactlyOnceWith(file,
    root==='Projects/Book'?root:null,root+'/B');
  file.path='Other/book.md';
  choices[1].click();
  expect(plugin.moveWritingFileToGroup).toHaveBeenCalledTimes(1);
});

it('disallows moving archived, trashed, template and unrelated files',()=>{
  const plugin=phone();
  for(const folder of ['Projects/Archive','Trash','Projects/Book/Extras/Trash','Projects/Book/Extras/Templates','Unrelated']){
    expect(plugin.canMoveWritingFile({path:folder+'/test.md'}),folder).toBe(false);
  }
});

it.each([['External','Notes'],['Notes','External']])('offers an explicit cross-section move from %s to %s',async (root,destination)=>{
  const plugin=phone();
  let modal: MoveSheetModal;
  const proto=MoveSheetModal.prototype;
  proto.open=function(){modal=this;this.close=()=>this.onClose();this.onOpen();};
  const file={path:root+'/A/test.md',name:'test.md'};
  try {await plugin.moveWritingFileFromUi(file);}
  finally {Reflect.deleteProperty(proto,'open');}
  const choices=(modal!.contentEl as any).querySelector('.ms-move-card').children.map((el:any)=>el.querySelector('.ms-move-target'));
  const button=choices.find((el:any)=>el.dataset.groupPath===destination+'/B');
  expect(plugin.moveWritingFileToGroup).not.toHaveBeenCalled();
  button.click();
  expect(plugin.moveWritingFileToGroup).toHaveBeenCalledExactlyOnceWith(file,null,destination+'/B');
});
