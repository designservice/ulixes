import { afterEach, expect, it, vi } from 'vitest';
import { startPhoneSheet } from '../src/modals/phone-sheet';
import { WriterLibraryView } from '../src/views/library-view';
import { WorkspaceLeaf } from 'obsidian';

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const frames: Array<() => void> = [];
  const heading = { focus:vi.fn(),tabIndex:0 };
  const input = { readOnly:false,blur:vi.fn() };
  const events = new EventTarget();
  const modal = Object.assign(events,{
    addClass:vi.fn(),scrollTop:20,isConnected:true,querySelector:()=>heading,
  });
  const content = {scrollTop:25,querySelectorAll:()=>[input]};
  const scroller = {scrollTop:500};
  const document = {activeElement:null as typeof input|null};
  vi.stubGlobal('window',{requestAnimationFrame:(run:()=>void)=>frames.push(run)});
  vi.stubGlobal('document',document);
  startPhoneSheet(modal as never,content as never,scroller as never);
  return {heading,input,modal,content,scroller,document,paint:()=>{while (frames.length) frames.shift()!();}};
}

it('neutralises initial host focus and starts the inner picker at the top',()=>{
  const {heading,input,modal,content,scroller,document,paint}=fixture();
  expect(input.readOnly).toBe(true);
  expect(heading.focus).toHaveBeenCalledWith({preventScroll:true});
  document.activeElement=input;
  scroller.scrollTop=240;
  paint();
  expect(input.blur).toHaveBeenCalledOnce();
  expect(input.readOnly).toBe(false);
  expect([modal.scrollTop,content.scrollTop,scroller.scrollTop]).toEqual([0,0,0]);
});
it.each(['pointerdown','keydown'])('respects an immediate %s instead of stealing focus after opening',type=>{
  const {heading,input,modal,scroller,document,paint}=fixture();
  modal.dispatchEvent(new Event(type));
  expect(input.readOnly).toBe(false);
  document.activeElement=input;
  scroller.scrollTop=42;
  paint();
  expect(input.blur).not.toHaveBeenCalled();
  expect(heading.focus).toHaveBeenCalledOnce();
  expect(scroller.scrollTop).toBe(42);
});
it('never refocuses a dismissed modal',()=>{
  const {heading,modal,paint}=fixture();
  modal.isConnected=false;
  paint();
  expect(heading.focus).toHaveBeenCalledOnce();
});

it('renders the project menu with distinct Edit, Group and Filter callbacks',()=>{
  const plugin = { t: (_zh:string,en:string) => en, shortcuts:{}, settings:{notesFolder:'Notes'},
    openProjectEditor: vi.fn(),notesRepository:{trashPath:'Notes/Trash'} };
  const view = new WriterLibraryView(new WorkspaceLeaf(),plugin as never) as any;
  view.isPhoneLayout=()=>true;
  view.newFilterAt=vi.fn();
  view.createGroup=vi.fn();
  const project={rootPath:'Projects/Book',archived:false};
  let items:any[]=[];
  view.showMenu=(menu:any)=>{items=menu.items};
  view.showProjectMenu({},project,true);
  const pick=(title:string)=>items.find(i=>i.title===title).clickHandler();
  pick('New Filter');
  expect(view.newFilterAt).toHaveBeenCalledExactlyOnceWith(project.rootPath,project.rootPath,false);
  expect(view.createGroup).not.toHaveBeenCalled();
  expect(plugin.openProjectEditor).not.toHaveBeenCalled();
  pick('New Group');
  expect(view.createGroup).toHaveBeenCalledExactlyOnceWith(project,project.rootPath);
  pick('Edit Project');
  expect(plugin.openProjectEditor).toHaveBeenCalledExactlyOnceWith(project);
  view.showProjectMenu({},{...project,archived:true},true);
  expect(items.map(i=>i.title)).toEqual(['Restore from Archive']);
});

it.each([false,true])('uses the same creation labels, icons and locations on phone=%s',phone=>{
  const plugin = { t: (_zh:string,en:string) => en, shortcuts:{}, settings:{notesFolder:'Notes'},
    createExternalFolderFromUi:vi.fn(),openDocumentImport:vi.fn(),createProjectFromUi: vi.fn(), notesRepository:{trashPath:'Notes/Trash'} };
  const view = new WriterLibraryView(new WorkspaceLeaf(),plugin as never) as any;
  Object.assign(view,{isPhoneLayout:()=>phone,newFilterAt:vi.fn(),createGroup:vi.fn(),createNoteGroup:vi.fn()});
  const project={rootPath:'Projects/Book',archived:false};
  let menu:any;
  view.showMenu=(shown:any)=>{menu=shown;};
  const labels=()=>menu.items.map((i:any)=>i==='separator'?i:[i.title,i.icon]);
  const groupItems=[['New Group','odyssey-sheets'],['New Filter','odyssey-filter']];
  view.showAddMenu({});
  expect(labels()).toEqual([['New Project','odyssey-project'],['New Group','odyssey-sheets'],'separator',groupItems[1]]);
  for(const i of menu.items) i.clickHandler?.();
  expect(plugin.createProjectFromUi).toHaveBeenCalledOnce();
  expect(plugin.openDocumentImport).not.toHaveBeenCalled();
  expect(plugin.createExternalFolderFromUi).not.toHaveBeenCalled();
  expect(view.createNoteGroup).toHaveBeenCalledWith('Notes');
  expect(view.newFilterAt).toHaveBeenCalledWith(null,'Notes',false);
  view.showAddMenu({},project);
  expect(labels()).toEqual(groupItems);
  for(const i of menu.items) i.clickHandler();
  expect(view.createGroup).toHaveBeenCalledWith(project,project.rootPath);
  expect(view.newFilterAt).toHaveBeenCalledWith(project.rootPath,project.rootPath,false);
  menu.items=[];
  const extras=project.rootPath+'/Extras';
  view.addGroupItems(menu,project,extras);
  expect(labels()).toEqual(groupItems);
  for(const i of menu.items) i.clickHandler();
  expect(view.createGroup).toHaveBeenLastCalledWith(project,extras);
  expect(view.newFilterAt).toHaveBeenLastCalledWith(project.rootPath,extras,false);
  menu=null;
  view.showAddMenu({},{...project,archived:true});
  expect(menu).toBeNull();
});

it('keeps the archived phone header read-only, with export and statistics inside More',()=>{
  vi.stubGlobal('MouseEvent',class {});
  vi.stubGlobal('navigator',{share:vi.fn()});
  const plugin={t:(_zh:string,en:string)=>en,exportMarkdown:vi.fn(),shareProject:vi.fn(),
    openProjectEditor:vi.fn(),restoreProjectFromUi:vi.fn()};
  const view = new WriterLibraryView(new WorkspaceLeaf(),plugin as never) as any;
  const project={rootPath:'Projects/Archive/Book',archived:true};
  const button={};
  let items:any[]=[];
  Object.assign(view,{isPhoneLayout:()=>true,showMenu:(menu:any)=>{items=menu.items},showProjectStatistics:vi.fn()});
  view.showProjectMenu(button,project);
  expect(items.map(i=>i.title??i)).toEqual(['Edit Project','separator','Export Markdown','Share Project…','Statistics',
    'separator','Restore from Archive']);
  expect(items[0].disabled).toBe(true);
  for (const item of items.slice(0,5)) item.clickHandler?.();
  expect(plugin.openProjectEditor).not.toHaveBeenCalled();
  expect(plugin.restoreProjectFromUi).not.toHaveBeenCalled();
  expect(plugin.exportMarkdown).toHaveBeenCalledWith({project:project.rootPath});
  expect(plugin.shareProject).toHaveBeenCalledWith(project);
  expect(view.showProjectStatistics).toHaveBeenCalledWith(button,project);
  vi.stubGlobal('navigator',{clipboard:{writeText:vi.fn()}});
  view.showProjectMenu(button,{...project,archived:false});
  expect(items.map(i=>i.title??i)).toEqual(['Edit Project','Add Goal','separator','Export Markdown','Share Project…','Statistics']);
});

it('leaves the existing view on cancel and reveals a newly created group in folded Extras',async()=>{
  const project={rootPath:'Projects/Book'};
  const parent=project.rootPath+'/Extras';
  const plugin={settings:{notesFolder:'Notes'},createGroupFromUi:vi.fn().mockResolvedValueOnce(null)
    .mockResolvedValueOnce({path:parent+'/Ideas'})};
  const view = new WriterLibraryView(new WorkspaceLeaf(),plugin as never) as any;
  Object.assign(view,{isPhoneLayout:()=>true,smart:{id:'old'},sheetPage:3,projectFavoritesOnly:true,
    extrasCollapsed:true,refresh:vi.fn(),saveFolds:vi.fn()});
  view.collapsedExtrasRoots.add(project.rootPath);
  await view.createGroup(project,parent);
  expect(view.smart.id).toBe('old');
  expect(view.extrasCollapsed).toBe(true);
  await view.createGroup(project,parent);
  expect(view.extrasCollapsed).toBe(false);
  expect(view.collapsedExtrasRoots.has(project.rootPath)).toBe(false);
  expect(view.smart).toBeUndefined();
  expect(view.projectFavoritesOnly).toBe(false);
  expect(view.sheetPage).toBe(0);
  expect(view.selectedGroupPath).toBe(parent+'/Ideas');
  expect(view.refresh).toHaveBeenCalledOnce();
});

it.each([true,false])('keeps desktop project sharing distinct from combined Markdown, archived=%s',archived=>{
  for(const chinese of [true,false]){
    const plugin={t:(zh:string,en:string)=>chinese?zh:en,shareProject:vi.fn(),exportMarkdown:vi.fn(),
      settings:{notesFolder:'Notes'},shortcuts:{},notesRepository:{trashPath:'Notes/Trash'}};
    const view=new WriterLibraryView(new WorkspaceLeaf(),plugin as never) as any;
    let items:any[]=[];
    Object.assign(view,{isPhoneLayout:()=>false,showMenu:(menu:any)=>{items=menu.items},addNavigationOrderMenuItems:vi.fn()});
    const project={rootPath:'Projects/Book',archived};
    view.showProjectMenu({},project,true);
    expect(items.some(i=>i.icon==='f7-combine')).toBe(false);
    const share=chinese?'共享项目…':'Share Project…';
    items.find(i=>i.title===share).clickHandler();
    expect(plugin.shareProject).toHaveBeenCalledWith(project);
    expect(plugin.exportMarkdown).not.toHaveBeenCalled();
    const markdown=chinese?'导出 Markdown':'Export Markdown';
    items.find(i=>i.title===markdown).clickHandler();
    expect(plugin.exportMarkdown).toHaveBeenCalledWith({project:project.rootPath});
    view.showProjectMenu({},project);
    expect(items.some(i=>i.title===markdown)).toBe(false);
    items.find(i=>i.title===share).clickHandler();
    expect(plugin.shareProject).toHaveBeenCalledTimes(2);
  }
});
