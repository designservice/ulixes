import { it, expect, vi } from 'vitest';
import { Menu, MockElement, TFile, TFolder, WorkspaceLeaf } from 'obsidian';
import { LibraryShortcuts, validFolder, type SmartFolder } from '../src/library-shortcuts';
import { FILTER_DIRECTORY } from '../src/filter-store';
import { compileFilter, conditionsOf, filterLocation } from '../src/filters';
import { WriterLibraryView } from '../src/views/library-view';

const old: SmartFolder = { id:'mac-1', name:'Interview', project:null, group:'Notes/A',
  projectWide:false, query:'"采访 录音" -正文:失效', scope:'anywhere', keyword:'访谈', filter:'favorite' };
const rule: SmartFolder = { ...old, query:'', keyword:null, filter:'all', match:'all',
  conditions:[{field:'keyword', value:'#访谈'}, {field:'status',value:'unfinished'}, {field:'modified',value:'30'}] };
const now = Date.UTC(2026,11,18);
function documentRow() {
  const file = new TFile('Notes/A/B/1.md');
  file.stat.mtime = now-86400000;
  file.stat.ctime = now-86400000*32;
  return {id:'1', file, title:'采访', excerpt:'采访 录音', documentType:'markdown', groupPath:'Notes/A/B',
    sheet:{file,keywords:['访谈'],hasExplicitTitle:true,goalWords:100,words:50,kind:'draft',favorite:true,
      sourceMarkdown:'# 采访\n采访 录音'} } as any;
}

function vault() {
  const files = new Map<string,string>();
  return {files, exists:async (p:string) => files.has(p), mkdir: async (p:string) => files.set(p,''),
    list:async (dir:string) => ({files:[...files.keys()].filter(p=>p.startsWith(dir+'/'))}),
    read:vi.fn(async (p:string) => files.get(p)!),
    write:vi.fn(async (p:string,body:string) => {files.set(p,body);})};
}
function device(adapter: ReturnType<typeof vault>, legacy: SmartFolder[] = []) {
  const file = documentRow().file;
  const state = {locked:false, local:{folders:legacy} as any};
  const app = { vault:{adapter,getAbstractFileByPath:(p:string)=>p===file.path ? file : null},
    metadataCache:{getFileCache:()=>({})},
    loadLocalStorage:()=>structuredClone(state.local),
    saveLocalStorage:(_:string,data:unknown)=>{state.local=structuredClone(data);} };
  const warning = vi.fn();
  const store = new LibraryShortcuts(app as never,()=>true,vi.fn());
  store.enableFilters(()=>!state.locked,warning);
  const plugin = {app, shortcuts:store,t:(zh:string)=>zh,settings:{showMaterialsInLibrary:true,notesFolder:'Notes'},
    notesRepository:{trashPath:'Trash'}, repository:{}};
  const view = new WriterLibraryView(new WorkspaceLeaf(),plugin as never) as any;
  Object.assign(view,{app,closed:false,refresh:vi.fn(async()=>{})});
  return {state,warning,store,plugin,view,file};
}
it('combines exact keywords, live word goals and rolling date windows with all or any', () => {
  const row=documentRow();
  const all=compileFilter(rule,now);
  expect(all(row)).toBe(true);
  row.sheet.words=100;
  expect(all(row)).toBe(false);
  expect(compileFilter({...rule,match:'any'},now)(row)).toBe(true);
  row.sheet.words=0;
  row.sheet.goalWords=0;
  expect(all(row)).toBe(false);
  row.sheet.goalWords=100;
  expect(compileFilter(rule,now+31*86400000)(row)).toBe(false);
  row.sheet.keywords=['访谈录'];
  expect(all(row)).toBe(false);
});
it('matches literal text, explicit headings, exclusion and creation time without counting canvas files', () => {
  const row=documentRow();
  const match=compileFilter({...rule,conditions:[{field:'title',value:'采访'},
    {field:'created',value:'30',exclude:true},{field:'text',value:'录音'}, {field:'text',value:'草稿',exclude:true}]},now);
  expect(match(row)).toBe(true);
  row.sheet.hasExplicitTitle=false;
  expect(match(row)).toBe(false);
  expect(compileFilter({...rule,match:'any'},now)({...row,documentType:'canvas'})).toBe(false);
});
it('edits old saved searches without dropping scope, quoted terms, keyword or favorite requirements', () => {
  const row=documentRow(), {view}=device(vault());
  const edited={...rule,conditions:conditionsOf(old)};
  for (const expected of [true,false]) {
    view.smart=old;
    expect(view.filteredDocuments([row]).length).toBe(+expected);
    view.smart=edited;
    expect(view.filteredDocuments([row]).length).toBe(+expected);
    row.sheet.sourceMarkdown+='失效';
  }
  expect(conditionsOf({...old,scope:'strong'})[0]?.scope).toBe('strong');
  expect(old.query).toContain('采访 录音');
});
it('keeps temporary search and tags inside the filter without changing the rule', () => {
  const {view}=device(vault()), row=documentRow();
  view.smart={...rule,conditions:[{field:'status',value:'favorite'}]};
  view.keywordStripVisible=true;
  const rail:any[]=[];
  view.searchTerm='采访';
  view.keywordFilter='其他';
  const hidden=documentRow(); hidden.sheet.favorite=false;
  expect(view.filteredDocuments([row,hidden],rail)).toEqual([]);
  expect(rail).toEqual([row]);
  view.searchTerm='';view.keywordFilter=null;
  expect(view.filteredDocuments([row,hidden])).toEqual([row]);
});
it('explicit material conditions can opt into hidden material without widening the rule', () => {
  const {view,plugin}=device(vault()), row=documentRow();
  plugin.settings.showMaterialsInLibrary=false;
  view.smart={...rule,conditions:[{field:'status',value:'material'}]};
  expect(view.filteredDocuments([row])).toEqual([]);
  row.sheet.kind='material';
  expect(view.filteredDocuments([row])).toEqual([row]);
});
it('migrates once, leaves reading history local and propagates edits and removals across devices', async () => {
  const disk=vault(), mac=device(disk,[old]), phone=device(disk);
  mac.store.remember(mac.file);
  await mac.store.refreshFilters();
  expect(mac.state.local.folders).toEqual([]);
  expect(mac.store.opened()).toHaveLength(1);
  await mac.store.refreshFilters();
  expect(disk.write).toHaveBeenCalledTimes(1);
  expect(await phone.store.refreshFilters()).toBe(true);
  expect(phone.store.folders(null)).toEqual([old]);
  expect(phone.store.opened()).toEqual([]);
  await phone.store.changeFilter(rule,old);
  await mac.store.refreshFilters();
  expect(mac.store.folders(null)).toEqual([rule]);
  await mac.store.changeFilter(null,rule);
  await phone.store.refreshFilters();
  expect(phone.store.folders(null)).toEqual([]);
  const late=device(disk,[old]);
  await late.store.refreshFilters();
  expect(late.store.folders(null)).toEqual([]);
  expect(disk.write).toHaveBeenCalledTimes(3);
  for (const [path,body] of disk.write.mock.calls) {
    expect(path).toBe(FILTER_DIRECTORY+'/mac-1.json');
    expect(body).not.toContain(mac.file.path);
  }
});
it('keeps unrelated filters and refuses stale updates and stale deletions', async () => {
  const disk=vault(), mac=device(disk), phone=device(disk);
  await mac.store.changeFilter(rule);
  await phone.store.refreshFilters();
  await mac.store.changeFilter({...rule,name:'Edited'},rule);
  await phone.store.changeFilter({...rule,id:'phone-1',name:'Copy'});
  await expect(phone.store.changeFilter({...rule,name:'Stale'},rule)).rejects.toThrow();
  await expect(phone.store.changeFilter(null,rule)).rejects.toThrow();
  await mac.store.refreshFilters();
  expect(mac.store.folders(null).map(r=>r.name)).toEqual(['Edited','Copy']);
});
it('preserves local rules on I/O failure and never overwrites unparseable or foreign data', async () => {
  const disk=vault(), d=device(disk,[old]);
  disk.write.mockRejectedValueOnce(new Error('offline'));
  await d.store.refreshFilters();
  expect(d.state.local.folders).toEqual([old]);
  expect(d.warning).toHaveBeenCalledOnce();
  const path=FILTER_DIRECTORY+'/mac-1.json';
  disk.files.set(path,'{');
  await d.store.refreshFilters();
  expect(d.state.local.folders).toEqual([old]);
  expect(disk.files.get(path)).toBe('{');
  disk.files.set(path,JSON.stringify({id:'mac-1',version:4,rule:null}));
  await d.store.refreshFilters();
  expect(d.state.local.folders).toEqual([old]);
  expect(disk.write).toHaveBeenCalledOnce();
});
it('does not write on empty or locked startup and retries old filters after unlock', async () => {
  const disk=vault(), d=device(disk,[old]);
  await device(disk).store.refreshFilters();
  d.state.locked=true;
  await d.store.refreshFilters();
  expect(disk.files.size).toBe(0);
  d.state.locked=false;
  await d.store.refreshFilters();
  expect(disk.write).toHaveBeenCalledOnce();
});
it('follows project renames on both devices, keeping nested scope', async () => {
  const disk=vault(), d=device(disk), remote=device(disk);
  const nested={...rule,project:'Projects/Novel',group:'Projects/Novel/Chapter'};
  await d.store.changeFilter(nested);
  d.store.move('Projects/Novel','Projects/Book');
  await d.store.refreshFilters();
  await remote.store.refreshFilters();
  expect(remote.store.folders('Projects/Book')[0]?.group).toBe('Projects/Book/Chapter');
  expect(remote.store.folders('Projects/Novel')).toEqual([]);
});
it('keeps a filter at the depth of its parent and out of sibling menus', async () => {
  const {view,store}=device(vault());
  await store.changeFilter(rule);
  const index = view.filtersByGroup(null);
  expect(index.get('Notes/A')).toEqual([rule]);
  expect(index.has('Notes')).toBe(false);
  expect(index.has('Notes/B')).toBe(false);
  view.menuButton=()=>new MockElement('button');
  const host=new MockElement();
  view.renderFilters(host,[rule],2);
  expect(host.children[0]?.dataset.groupDepth).toBe('2');
  expect(host.children[0]?.dataset.filterId).toBe(rule.id);
  const menu = new Menu();
  view.addFilterItem(menu,null,'Trash');
  view.addFilterItem(menu,'Projects/Book','Projects/Book/Extras/Trash');
  expect(menu.items).toHaveLength(0);
  view.addFilterItem(menu,null,'Notes/A');
  expect((menu.items[0] as any).title).toBe('新建过滤器');
});
it('previews nested groups recursively and excludes trash and archived projects at library scope', async () => {
  const {plugin,view}=device(vault());
  const row=documentRow(), trash=documentRow(); trash.file.path='Trash/old.md';
  const notes=vi.fn(async()=>[row,trash]), project=vi.fn(async()=>[row]);
  Object.assign(plugin.notesRepository,{listDocuments:notes});
  Object.assign(plugin.repository,{listDocuments:project,listProjects:async()=>[{rootPath:'Projects/B'},{rootPath:'Projects/C',archived:true}]});
  expect(await view.filterPreview({...rule,group:'Notes'},()=>true)).toHaveLength(2);
  expect(await view.filterPreview({...rule,group:'Notes',notesOnly:true},()=>true)).toEqual([row]);
  expect(project).toHaveBeenCalledTimes(1);
  expect(project).toHaveBeenCalledWith('Projects/B',true,'Projects/B/Extras',expect.any(Function));
  await view.filterPreview({...rule,project:'Projects/B',group:'Projects/B/A'},()=>true);
  expect(project).toHaveBeenLastCalledWith('Projects/B/A',true,'Projects/B/Extras/Trash',expect.any(Function));
});
it('rejects unsafe paths, unsupported conditions and invalid styles', () => {
  expect(validFolder(rule)).toBe(true);
  for (const patch of [{notesOnly:'yes'}, {notesOnly:true,project:'Notes'}, {group:'../x'}, {color:'red;display:none'}, {project:'Other'}, {conditions:[]},
    {conditions:[{field:'created',value:'-1'}]}, {conditions:[{field:'status',value:'???'}]}]) {
    expect(validFolder({...rule,...patch} as SmartFolder)).toBe(false);
  }
});

it('checks storage before retiring the original and leaves the local copy intact on a partial write', async () => {
  const disk=vault(), d=device(disk,[old]);
  disk.write.mockImplementationOnce(async p=>{ disk.files.set(p,'{'); });
  await d.store.refreshFilters();
  expect(d.state.local.folders).toEqual([old]);
  expect(d.warning).toHaveBeenCalledOnce();
});
it('applies rapid parent and subgroup renames in order', async () => {
  const disk=vault(), d=device(disk);
  await d.store.changeFilter(rule);
  d.store.move('Notes/A','Notes/C');
  d.store.move('Notes/C','Notes/D');
  await d.store.refreshFilters();
  expect(d.store.folders(null)[0]?.group).toBe('Notes/D');
});
it('skips unchanged files on periodic checks, then rechecks on foreground', async () => {
  const disk=Object.assign(vault(),{stat:async()=>({mtime:1,size:123})});
  const d=device(disk);
  await d.store.changeFilter(rule);
  await d.store.refreshFilters();
  disk.read.mockClear();
  await d.store.refreshFilters(false);
  expect(disk.read).not.toHaveBeenCalled();
  await d.store.refreshFilters(true);
  expect(disk.read).toHaveBeenCalledOnce();
});

it('defaults to Notes from Add but keeps Entire Library explicit and old root filters unchanged', async () => {
  const disk = vault();
  const {view,store} = device(disk);
  const oldRoot = {...old,group:'Notes'};
  await store.changeFilter(oldRoot);
  const before = [...disk.files.entries()];
  const remote = device(disk);
  await remote.store.refreshFilters();
  expect(remote.store.folders(null)).toEqual([oldRoot]);
  expect([...disk.files.entries()]).toEqual(before);
  view.editFilter = vi.fn();
  for (const library of [undefined,true]) {
    const menu = new Menu();
    view.addFilterItem(menu,null,'Notes',library);
    menu.items[0].clickHandler!();
    const seed = view.editFilter.mock.lastCall[0];
    expect(seed.group).toBe('Notes');
    expect(!!seed.notesOnly).toBe(!library);
    expect(view.sameLocation(oldRoot,seed)).toBe(!!library);
  }
});

it('moves the same filter between devices and scopes, including a collapsed branch', async () => {
  const disk = vault(), mac = device(disk), phone = device(disk);
  const {view,store,plugin} = mac;
  Object.assign(plugin.app.vault,{getAbstractFileByPath:(path:string)=>new TFolder(path)});
  Object.assign(plugin.repository,{rootPath:'Projects',isArchivedProjectRoot:(p:string)=>p.startsWith('Projects/Archive/')});
  await store.changeFilter(rule);
  await phone.store.refreshFilters();
  view.smart=rule;
  view.collapsedGroupPaths.add('Notes/A');
  view.collapsedStructureSections.add('notes');
  const nested = filterLocation(null,'Notes/A/B','Notes');
  await view.moveFilter(rule,nested);
  expect(view.collapsedGroupPaths.has('Notes/A')).toBe(false);
  expect(view.collapsedStructureSections.has('notes')).toBe(false);
  expect(view.selectedGroupPath).toBe(nested.group);
  await expect(phone.store.changeFilter({...rule,name:'stale'},rule)).rejects.toThrow('Filter changed');
  const destinations = [filterLocation(null,'Notes','Notes'),filterLocation(null,'Notes','Notes',true),
    filterLocation('Projects/B','Projects/B','Notes'),filterLocation('Projects/B','Projects/B/A','Notes')];
  let current = {...rule,...nested};
  for (const target of destinations) {
    await view.moveFilter(current,target);
    await phone.store.refreshFilters();
    current = {...rule,...target};
    expect(phone.store.folders(target.project)).toEqual([current]);
    expect([...disk.files.keys()].filter(k=>k.endsWith('.json'))).toHaveLength(1);
  }
  expect(phone.store.folders(null)).toEqual([]);
  expect(current.projectWide).toBe(false);
  expect(view.smart).toBeUndefined();
  expect(view.mobilePane).toBe('groups');
});

it('does not write into trash, archives, missing or locked destinations', async () => {
  const disk = vault(), {view,plugin,store} = device(disk);
  Object.assign(plugin.app.vault,{getAbstractFileByPath:(p:string)=>p==='Notes/Gone' ? null : new TFolder(p)});
  Object.assign(plugin.repository,{rootPath:'Projects',isArchivedProjectRoot:(p:string)=>p.startsWith('Projects/Archive/')});
  Object.assign(plugin.notesRepository,{listExternalRoots:()=>[]});
  await store.changeFilter(rule);
  disk.write.mockClear();
  for (const [p,g] of [[null,'Notes/Gone'],[null,'Notes/Trash'],[null,'Trash'],[null,'Outside'],
    ['Projects/B','Projects/B/Extras/Trash/X'], ['Projects/Archive/B','Projects/Archive/B']] as const) {
    await view.moveFilter(rule,filterLocation(p,g,'Notes'));
  }
  Object.assign(plugin,{lock:{isLocked:()=>true}});
  await view.moveFilter(rule,filterLocation(null,'Notes','Notes'));
  expect(disk.write).not.toHaveBeenCalled();
  expect(store.folders(null)).toEqual([rule]);
});
