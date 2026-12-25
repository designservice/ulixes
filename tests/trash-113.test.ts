import {expect,it,vi,afterEach} from 'vitest';
import {TFile,TFolder,WorkspaceLeaf} from 'obsidian';
import {trashCopy} from '../src/trash-destination';
import {RemovalPlan} from '../src/removal-plan';
import {WriterLibraryView} from '../src/views/library-view';
import * as prompts from '../src/modals/prompts';
import {DEFAULT_SETTINGS} from '../src/types';
import {userMessage} from '../src/user-message';

const zh=(a:string)=>a;
const en=(_:string,b:string)=>b;
afterEach(()=>vi.restoreAllMocks());
function fixture(mode:unknown,t=zh as (a:string,b:string)=>string){
  const folder=new TFolder('Ulixes/Trash');
  const item=new TFile(folder.path+'/Alpha.md');
  folder.children.push(item);
  const files=new Map<string,TFile|TFolder>([[folder.path,folder],[item.path,item]]);
  const manager={getTrashOption:vi.fn(()=>mode),trashFile:vi.fn(async (f:TFile)=>{files.delete(f.path)})};
  const app:any={fileManager:manager,vault:{readBinary:async()=>new ArrayBuffer(0),getConfig:()=> 'system',getAbstractFileByPath:(path:string)=>files.get(path)},workspace:{getLeavesOfType:()=>[]}};
  const plugin:any={t,privacyEpoch:1,lock:{isLocked:()=>false},settings:structuredClone(DEFAULT_SETTINGS),
    canEmptyLibraryTrash:()=>true,notesRepository:{trashPath:folder.path,externalRootFor:()=>folder},
    repository:{emptyProjectTrash:vi.fn(),removeFromProjectTrash:vi.fn()},closeNativeForDeletion:vi.fn()};
  const view=new WriterLibraryView(new WorkspaceLeaf(),plugin) as any;
  Object.assign(view,{app,refresh:vi.fn()});
  const ask=vi.spyOn(prompts,'promptForConfirmation').mockResolvedValue(false);
  return {view,plugin,app,folder,item,manager,files,ask};
}
const cases=[
 ['none',zh],['none',en],['local',zh],['local',en],['system',zh],['system',en],
] as const;
it.each(cases)('uses a single Trash and warns only for permanent deletion (%s, %s)',async(mode,t)=>{
 const {view,item,ask,manager,files,plugin}=fixture(mode,t);
 const folder=new TFolder('Ulixes/Imports');files.set(folder.path,folder);
 plugin.notesRepository.externalRootFor=()=>folder;
 const project={name:'Book',rootPath:'Ulixes/Projects/Book'};
 view.projectTrashEntries=()=>[item];
 await view.emptyNotesTrash();
 await view.trashExternalFolder({path:folder.path,projectRoot:folder.path});
 await view.trashLibraryDocument({file:item,documentType:'markdown'});
 await view.deleteProjectNativeDocument({file:item},project.rootPath);
 await view.removeTrashedSheet({file:item},project);
 await view.emptyTrash(project);
 expect(ask).toHaveBeenCalledTimes(6);
 for(const [i,call] of ask.mock.calls.entries()){
   if(i===1){
     expect(call[1]).toContain('Imports');
     expect(call[3]).toBe(t('移动到废纸篓','Move to Trash'));
     expect(call[2]).not.toMatch(/permanent|删除/);
     continue;
   }
   const empty=i===0 || i===5;
   const permanent=mode==='none';
   const warning=t('所有内容将被永久删除，无法撤销。','All items will be permanently deleted. This cannot be undone.');
   const message=t('清倒后，无法在 Ulixes 中恢复。','You won’t be able to restore these items in Ulixes.');
   if(empty){
     expect(call[1]).toBe(t('清倒废纸篓？','Empty Trash?'));
     expect(call[2]).toBe(permanent ? message+'\n'+warning : message);
   }
   expect(call[3]).toBe(permanent ? t('永久删除','Delete Permanently')
     : empty ? t('清倒废纸篓','Empty Trash') : t('删除','Delete'));
   expect(call[2]+call[3]).not.toMatch(/[.]trash|回收站|系统废纸篓|vault trash|system trash/i);
   expect(/永久|permanent/i.test(call[2])).toBe(permanent);

   if(i>=2&&i<=4)expect(call[2]).toContain('Alpha.md');
 }
 expect(manager.trashFile).not.toHaveBeenCalled();
});
it.each([null,undefined,'','remote','delete',true])('never guesses for unsupported %s',async option=>{
 const {view,ask,manager}=fixture(option);
 ask.mockResolvedValue(true);
 await view.emptyNotesTrash();
 expect(ask).not.toHaveBeenCalled();expect(manager.trashFile).not.toHaveBeenCalled();
});
it.each(['missing','throws'])('stops if the effective getter is %s',async kind=>{
 const {view,ask,manager,app}=fixture('system');
 if(kind==='missing')delete app.fileManager.getTrashOption;
 else manager.getTrashOption.mockImplementation(()=>{throw Error('unavailable')});
 await view.emptyNotesTrash();expect(ask).not.toHaveBeenCalled();expect(manager.trashFile).not.toHaveBeenCalled();
});
it.each(['system','none','local'])('stops on a change from %s during the dialog',async mode=>{
 const {view,manager,ask}=fixture(mode);
 ask.mockImplementation(async()=>{manager.getTrashOption.mockReturnValue(mode==='none'?'local':'none');return true});
 await view.emptyNotesTrash();
 expect(ask).toHaveBeenCalledOnce();expect(manager.trashFile).not.toHaveBeenCalled();
});
it('checks again after async editor and settings validation',async()=>{
 const {view,plugin,manager,ask}=fixture('local');
 ask.mockResolvedValue(true);
 plugin.verifySettingsCurrent=async()=>manager.getTrashOption.mockReturnValue('none');
 await view.emptyNotesTrash();expect(manager.trashFile).not.toHaveBeenCalled();
});
it('does not continue under a new destination partway through a batch',async()=>{
 const {view,folder,manager,files,ask,item}=fixture('local');
 const b=new TFile(folder.path+'/B.md');folder.children.push(b);files.set(b.path,b);
 ask.mockResolvedValue(true);
 manager.trashFile.mockImplementationOnce(async()=>{files.delete(item.path);manager.getTrashOption.mockReturnValue('none')});
 await view.emptyNotesTrash();
 expect(manager.trashFile).toHaveBeenCalledExactlyOnceWith(item);expect(files.get(b.path)).toBe(b);
});
it('never grants permission to delete a live note',async()=>{
 const {view,ask}=fixture('none');await view.trashLibraryDocument({file:new TFile('Ulixes/Notes/Inbox/Draft.md')});
 expect(ask).not.toHaveBeenCalled();
});
it('keeps the file action distinct from external folder deletion',()=>{
 const {view,item}=fixture('local',en);
 const labels:string[]=[];const fake:any={setTitle:(s:string)=>{labels.push(s);return fake},setIcon:()=>fake,onClick:()=>fake};
 view.addNotesTrashMenuItems({addItem:(cb:(o:any)=>void)=>cb(fake)},{file:item});
 expect(labels).toEqual(['Restore to Inbox','Delete…']);
});
it('reports a changed setting without including file names',()=>{
 expect(userMessage(Error('删除设置已更改，请重新确认。'),en)).toContain('settings changed');
});
it.each(['none',null])('cannot rebind a previously approved plan to %s',async changed=>{
 const {app,manager,item}=fixture('local');
 const plan=new RemovalPlan([item]);
 expect(plan.captureDestination(app)).toBe('local');
 manager.getTrashOption.mockReturnValue(changed);
 expect(plan.captureDestination(app)).toBeNull();
 await expect(plan.moveToHostTrash(app,item)).rejects.toThrow('删除设置已更改');
 expect(manager.trashFile).not.toHaveBeenCalled();
});
it.each([false,undefined])('does not report a successful move if the host leaves the file in place (%s)',async result=>{
 const {app,manager,item}=fixture('system');
 const plan=new RemovalPlan([item]);
 plan.captureDestination(app);
 await plan.captureContents(app,()=>true);
 app.fileManager.trashFile=vi.fn(async()=>result);
 await expect(plan.moveToHostTrash(app,item)).rejects.toThrow('删除已停止');
 expect(manager.trashFile).toHaveBeenCalledOnce();
});

it.each([zh,en])('keeps non-permanent copy identical through completion (%s)', t=>{
 const local=trashCopy('local','empty',t);
 expect(local).toEqual(trashCopy('system','empty',t));
 expect(local.done).toBe(t('废纸篓已清倒。','Trash emptied.'));
 expect(trashCopy('none','empty',t).done).toBe(t('已永久删除。','Permanently deleted.'));
});
it.each([['local','system'],['system','local']])('still stops after switching %s to %s despite identical wording',async(from,to)=>{
 const {view,manager,ask,item,files}=fixture(from);
 ask.mockImplementation(async()=>{manager.getTrashOption.mockReturnValue(to);return true});
 await view.emptyNotesTrash();
 expect(ask).toHaveBeenCalledOnce();
 expect(manager.trashFile).not.toHaveBeenCalled();
 expect(files.get(item.path)).toBe(item);
});
it.each(['system','local','none'])('does not authorize other projects when emptying one trash (%s)',async mode=>{
 const {view,plugin,ask,manager,app,files}=fixture(mode);
 const project={name:'Book',rootPath:'Ulixes/Projects/Book'};
 const folder=new TFolder(project.rootPath+'/Extras/Trash');
 const f=new TFile(folder.path+'/test.md');
 folder.children.push(f);
 files.set(folder.path,folder);files.set(f.path,f);
 ask.mockResolvedValue(true);
 plugin.repository.emptyProjectTrash.mockResolvedValue(1);
 await view.emptyTrash(project);
 expect(ask).toHaveBeenCalledOnce();
 expect(plugin.repository.emptyProjectTrash).toHaveBeenCalledExactlyOnceWith(project.rootPath,expect.any(RemovalPlan));
 const plan=plugin.repository.emptyProjectTrash.mock.calls[0][1];
 expect(plan.postorder).toEqual([f]);
 expect(plan.captureDestination(app)).toBe(mode);
 expect(manager.trashFile).not.toHaveBeenCalled();
});

it.each(['local','system','none'])('never hands a folder to recursive removal, including on %s',async mode=>{
 const {item,folder,app,manager,files}=fixture(mode);
 const p=new RemovalPlan([folder]);p.captureDestination(app);
 await expect(p.moveToHostTrash(app,folder)).rejects.toThrow();
 expect(manager.trashFile).not.toHaveBeenCalled();
 expect(files.get(item.path)).toBe(item);
});
it('does not lose the permanent route on an interrupted batch',()=>{
 expect(userMessage(Error('已永久删除 1 个项目；清空在 X 失败'),en)).toContain('Permanently deleted 1 item.');
});

it.each(['md','canvas','base','png'])('refuses same-size replacement without any change notification (%s)',async ext=>{
  const {app,manager,files,folder}=fixture('none');
  const item=new TFile(folder.path+'/swap.'+ext);files.set(item.path,item);
  let data=Uint8Array.of(0,255,1);
  app.vault.adapter={readBinary:async()=>data.buffer};
  const plan=new RemovalPlan([item]);plan.captureDestination(app);
  await plan.captureContents(app,()=>true);
  data=Uint8Array.of(0,254,1);
  await expect(plan.checkEditors(app)).rejects.toThrow('文件已变更');
  await expect(plan.moveToHostTrash(app,item)).rejects.toThrow('文件已变更');
  expect(manager.trashFile).not.toHaveBeenCalled();
});
it.each(['lock','read','contents','route'])('rechecks after final provider read (%s)',async scenario=>{
  const {app,manager,item}=fixture('system');
  let safe=true;
  const plan=new RemovalPlan([item]);plan.captureDestination(app);
  await plan.captureContents(app,()=>safe);
  await plan.checkEditors(app);
  app.vault.readBinary=async()=>{
    if(scenario==='lock')safe=false;
    if(scenario==='read')throw Error('offline');
    if(scenario==='route')manager.getTrashOption.mockReturnValue('none');
    return new ArrayBuffer(scenario==='contents'?1:0);
  };
  await expect(plan.moveToHostTrash(app,item)).rejects.toThrow();
  expect(manager.trashFile).not.toHaveBeenCalled();
});
it('blocks the whole batch when the last document changes before confirmation',async()=>{
  const {view,app,folder,manager,files,ask}=fixture('local');
  const second=new TFile(folder.path+'/B.md');folder.children.push(second);files.set(second.path,second);
  let changed=false;
  app.vault.readBinary=async(file:TFile)=>Uint8Array.of(file===second&&changed?2:1).buffer;
  ask.mockImplementation(async()=>{changed=true;return true});
  await view.emptyNotesTrash();
  expect(ask).toHaveBeenCalledOnce();expect(manager.trashFile).not.toHaveBeenCalled();
});
it('does not ask to delete when bytes cannot be read',async()=>{
  const {view,app,ask,manager}=fixture('none');
  app.vault.readBinary=async()=>{throw Error('unavailable')};
  await view.emptyNotesTrash();
  expect(ask).not.toHaveBeenCalled();expect(manager.trashFile).not.toHaveBeenCalled();
});
