import { expect, it, vi } from 'vitest';
import { TFile, TFolder } from 'obsidian';
import Plugin from '../src/main';
import { WritingRepository } from '../src/repository';
import { NotesRepository } from '../src/notes/notes-repository';
import { RemovalPlan } from '../src/removal-plan';
import { DEFAULT_SETTINGS } from '../src/types';

function setup() {
  const files = new Map<string,TFolder | TFile>();
  const add = (path:string) => {
    const folder = new TFolder(path);
    files.set(path,folder);
    return folder;
  };
  for (const path of ['Ulixes','Ulixes/Notes','Ulixes/Projects','Ulixes/Trash','Other','Books','Books/Notes']) add(path);
  const list = vi.fn(async ():Promise<{files:string[]; folders:string[]}> => ({files:[],folders:[]}));
  const app = {
    vault:{getAbstractFileByPath:(s:string) => files.get(s),createFolder:vi.fn(async (s:string)=>add(s)),
      adapter:{stat:async()=>({type:'folder',ctime:17}),list}},
    saveLocalStorage:vi.fn(),loadLocalStorage:vi.fn(),fileManager:{trashFile:vi.fn()},
  };
  const p = new Plugin(app as never,{} as never);
  Object.assign(p,{settings:structuredClone(DEFAULT_SETTINGS),saveSettings:vi.fn(),rescanNotebookNavigator:vi.fn(),
    refreshLibraryViews:vi.fn(), lock:{isLocked:()=>false}});
  p.repository = new WritingRepository(app as never,()=>p.settings);
  p.notesRepository = new NotesRepository(app as never,()=>p.settings.notesFolder,()=>p.settings.rootFolder);
  return {p,files,add,app,list};
}

const path='Ulixes/Notes/Trash';
it.each([false,true])('verifies the empty bin on a project switch before moving a group, already present %s', async present=>{
  const {p,add,app,files}=setup();
  const prior=files.get('Ulixes/Trash');
  if(present)add(path);
  await p.setLibraryRoot('projects','Other');
  expect(app.vault.createFolder).toHaveBeenCalledTimes(present?0:1);
  expect(p.canEmptyLibraryTrash()).toBe(true);
  expect(app.saveLocalStorage).toHaveBeenCalledWith(expect.any(String),{path,ctime:17});
  const bin=files.get(path) as TFolder;
  bin.children.push(new TFolder(path+'/First'));
  expect(p.canEmptyLibraryTrash()).toBe(true);
  expect(files.get('Ulixes/Trash')).toBe(prior);
  add(path);
  expect(p.canEmptyLibraryTrash()).toBe(false);
});

it('verifies the bin for a new Notes root too',async()=>{
  const {p}=setup();
  await p.setLibraryRoot('notes','Books/Notes');
  expect(p.notesRepository.trashPath).toBe('Books/Notes/Trash');
  expect(p.canEmptyLibraryTrash()).toBe(true);
});

it.each(['unindexed','arrival','replaced','locked','unreadable','stale'])('does not switch when preparation is unsafe: %s',async reason=>{
  const {p,add,files,app,list}=setup();
  if(reason==='stale')vi.spyOn(p,'verifySettingsCurrent').mockRejectedValue(Error('stale'));
  list.mockImplementationOnce(async()=>{
    if(reason==='arrival')(files.get(path) as TFolder).children.push(new TFile(path+'/Other.md'));
    if(reason==='replaced')add(path);
    if(reason==='locked')Object.assign(p.lock,{isLocked:()=>true});
    if(reason==='unreadable')throw Error('offline');
    return {files:reason==='unindexed'?['remote.pdf']:[],folders:[]};
  });
  await expect(p.setLibraryRoot('projects','Other')).rejects.toThrow();
  expect(p.settings.rootFolder).toBe(DEFAULT_SETTINGS.rootFolder);
  expect(p.saveSettings).not.toHaveBeenCalled();
  expect(app.saveLocalStorage).not.toHaveBeenCalled();
  expect(app.fileManager.trashFile).not.toHaveBeenCalled();
  if(reason==='stale')expect(app.vault.createFolder).not.toHaveBeenCalled();
});
it.each(['arrival','replacement','write failure','late lock','disk change'])('does not grant authority across %s during settings save',async reason=>{
  const {p,add,files,app,list}=setup();
  add(path);
  vi.mocked(p.saveSettings).mockImplementationOnce(async()=>{
    if(reason==='arrival')(files.get(path) as TFolder).children.push(new TFile(path+'/foreign.md'));
    if(reason==='replacement')add(path);
    if(reason==='late lock')Object.assign(p.lock,{isLocked:()=>true});
    if(reason==='disk change')list.mockResolvedValue({files:['foreign.md'],folders:[]});
    if(reason==='write failure')throw Error('offline');
  });
  const result=p.setLibraryRoot('projects','Other');
  if(reason==='write failure')await expect(result).rejects.toThrow('offline');
  else await result;
  expect(p.canEmptyLibraryTrash()).toBe(false);
  expect(app.saveLocalStorage).not.toHaveBeenCalled();
});
it('keeps a short singular warning without empty categories',()=>{
  const group=new TFolder('Trash/A');
  group.children.push(new TFile('Trash/A/Draft.md'));
  const plan=new RemovalPlan([group]);
  const zh=plan.summary(s=>s),en=plan.summary((_,s)=>s);
  expect(zh).toContain('1 个文件和 1 个文件夹');
  expect(zh).toContain('含未显示项');
  expect(zh).not.toMatch(/附件|0 个/);
  expect(en).toContain('1 file and 1 folder');
  expect(en).toContain('including unlisted items');
  expect(en).not.toMatch(/0 |1 files|1 folders/);
});

it.each([
  [new TFile('Trash/x.canvas'),'1 个文件','1 file'],
  [new TFile('Trash/x.base'),'1 个文件','1 file'],
  [new TFile('Trash/x.pdf'),'1 个附件或其他文件','1 attachment or other file'],
  [new TFolder('Trash/Empty'),'1 个文件夹','1 folder'],
] as const)('labels a single entry without zero categories: %s',(entry,zh,en)=>{
  const plan=new RemovalPlan([entry]);
  expect(plan.summary(s=>s)).toContain(zh+'（含未显示项）');
  expect(plan.summary((_,s)=>s)).toContain(en+' (including unlisted items)');
});
it('keeps partial completion singular and hides the underlying path',async()=>{
  const {userMessage}=await import('../src/user-message');
  const message=userMessage(Error('已移出 1 个项目；清空在 Trash/private.md 失败'),(_,s)=>s);
  expect(message).toContain('Removed 1 item.');
  expect(message).not.toContain('private.md');
});
