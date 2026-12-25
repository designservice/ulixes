import {afterEach,expect,it,vi} from 'vitest';
import {MarkdownView,TFile,TFolder,WorkspaceLeaf} from 'obsidian';
import Plugin from '../src/main';
import {NotesRepository} from '../src/notes/notes-repository';
import {LibraryFolderPicker} from '../src/settings';
import {WriterLibraryView} from '../src/views/library-view';
import {MarkdownBundle} from '../src/markdown-bundle';
import * as prompts from '../src/modals/prompts';
import {DEFAULT_SETTINGS} from '../src/types';

const t=(_:string,en:string)=>en;
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals()});
function fixture(){
 const files=new Map<string,TFile|TFolder>();
 const app:any={vault:{readBinary:async()=>new ArrayBuffer(0),getAbstractFileByPath:(p:string)=>files.get(p),getAllFolders:()=>[...files.values()].filter(f=>f instanceof TFolder)},
 workspace:{getLeavesOfType:()=>[],getActiveViewOfType:()=>null},fileManager:{getTrashOption:()=> 'local',trashFile:vi.fn()}};
 const p=new Plugin(app,{} as never) as any;
 Object.assign(p,{t,settings:structuredClone(DEFAULT_SETTINGS),lock:{isLocked:()=>false},saveData:vi.fn(),applyAppearanceClass:vi.fn(),refreshWritingAppearance:vi.fn(),refreshLibraryViews:vi.fn(),rescanNotebookNavigator:vi.fn()});
 p.notesRepository=new NotesRepository(app,()=>p.settings.notesFolder,()=>p.settings.rootFolder);
 const v=new WriterLibraryView(new WorkspaceLeaf(),p) as any;v.app=app;
 return {files,app,p,v};
}
it.each(['notes','projects'])('blocks the shared trash as a %s root and refuses stale deletion',async kind=>{
 const {files,app,p,v}=fixture();
 const folder=new TFolder('Ulixes/Trash'), file=new TFile(folder.path+'/Active.md');
 folder.children.push(file);files.set(folder.path,folder);files.set(file.path,file);
 const picker=new LibraryFolderPicker(app,t,vi.fn(),p.settings);
 expect(picker.getSuggestions(folder.path)).not.toContain(folder.path);
 await expect(p.setLibraryRoot(kind,'ulixes/TRASH')).rejects.toThrow();
 await expect(p.setLibraryRoot(kind,folder.path+'/Drafts')).rejects.toThrow();
 p.settings[kind==='notes'?'notesFolder':'rootFolder']=folder.path;
 expect(p.libraryPathsReady()).toBe(false);
 vi.spyOn(prompts,'promptForConfirmation').mockResolvedValue(true);
 await v.emptyNotesTrash();
 expect(app.fileManager.trashFile).not.toHaveBeenCalled();
 expect(p.saveData).not.toHaveBeenCalled();
});
it('never takes over a populated ordinary group when the trash location changes',async()=>{
 const {files,p}=fixture();const group=new TFolder('Ulixes/Notes/Trash');
 group.children.push(new TFile(group.path+'/Active.md'));files.set(group.path,group);
 await expect(p.setLibraryRoot('projects','Elsewhere')).rejects.toThrow();
 expect(p.saveData).not.toHaveBeenCalled();
});
it('rejects case and Unicode aliases of a root',async()=>{
 const {p}=fixture();p.settings.notesFolder='Bóok/Notes';
 await expect(p.setLibraryRoot('projects','BO\u0301OK/notes/A')).rejects.toThrow();
});
it('never overwrites an external change with a stale whole-settings save',async()=>{
 let disk:any={...DEFAULT_SETTINGS};
 const pair=[fixture().p,fixture().p];
 const bin=new TFolder('Writing/Notes/Trash');
 pair[0].app.vault.adapter={stat:async()=>({type:'folder',ctime:1}),list:async()=>({files:[],folders:[]})};
 pair[0].repository={ensureFolder:async()=>bin};
 pair[0].app.vault.getAbstractFileByPath=(path:string)=>path===bin.path?bin:null;
 for(const p of pair){p.loadData=async()=>structuredClone(disk);p.saveData=async(s:any)=>{disk=structuredClone(s)};await p.loadSettings()}
 await pair[0].setLibraryRoot('notes','Writing/Notes');
 pair[1].settings.language='en';
 await expect(pair[1].saveSettings()).rejects.toThrow();
 expect(disk.notesFolder).toBe('Writing/Notes');
});
it.each([{notesFolder:12},{importedThemes:{}},{rootFolder:'../Books'}])('stops before using malformed settings %j',async value=>{
 const {p}=fixture();p.loadData=async()=>value;
 await expect(p.loadSettings()).rejects.toThrow(/settings/i);
 expect(p.saveData).not.toHaveBeenCalled();
});
it('observes new background editors and rejects diverging copies',()=>{
 const {app,p}=fixture();const f=new TFile('Book/A.md');const reader=p.projectReader();
 const leaf=(text:string)=>({view:Object.assign(Object.create(MarkdownView.prototype),{file:f,getMode:()=>'source',getViewData:()=>text})});
 app.workspace.getLeavesOfType=()=>[leaf('latest')];
 expect(reader(f)).toBe('latest');
 app.workspace.getLeavesOfType=()=>[leaf('latest'),leaf('earlier')];
 expect(()=>reader(f)).toThrow();
});
it.each([false,true])('requires consent after a failed text share, API available %s',async api=>{
 const {app,p,files}=fixture();const f=new TFile('Book/A.md');files.set(f.path,f);
 p.isOdysseyWritingFile=()=>true;app.vault.read=async()=> '    indented\n';
 const writeText=vi.fn();vi.stubGlobal('navigator',{clipboard:{writeText},share:api?vi.fn().mockRejectedValue({name:'NotAllowedError'}):undefined});
 const ask=vi.spyOn(prompts,'promptForConfirmation').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
 await p.shareWritingFile(f);expect(writeText).not.toHaveBeenCalled();expect(ask).toHaveBeenCalledOnce();
 await p.shareWritingFile(f);expect(writeText).toHaveBeenCalledWith('    indented\n');
});
it.each([undefined,'Book'])('never collects root history as an attachment, project %s',root=>{
 const {files,app}=fixture();const f=new TFile('Book/A.md');const secret=new TFile('_Ulixes History/v-demo.json');files.set(secret.path,secret);
 const b=new MarkdownBundle(app,t);
 b.sheet(f,'[x](/_Ulixes%20History/v-demo.json)',root);
 expect(b.hasAssets).toBe(false);expect(b.missing.size).toBe(1);
});

it.each(['unknown','role','identity','unindexed','external','lock','replaced'])('refuses unsafe trash operations after %s changes', async scenario=>{
 const {v,p,files,app}=fixture();
 const folder=new TFolder('Ulixes/Trash'),group=new TFolder(folder.path+'/Group');
 files.set(folder.path,folder);
 if(scenario!=='unknown')await p.observeTrash();
 folder.children.push(group);files.set(group.path,group);
 for(const name of ['A.md','x.canvas','y.base','photo.png']){
   const f=new TFile(group.path+'/'+name);group.children.push(f);files.set(f.path,f);
 }
 if(scenario==='unknown')await p.observeTrash();
 const ask=vi.spyOn(prompts,'promptForConfirmation').mockImplementation(async()=>{
   if(scenario==='role')p.settings.rootFolder=folder.path;
   if(scenario==='identity')files.set(folder.path,new TFolder(folder.path));
   if(scenario==='unindexed')app.vault.adapter={list:async()=>({files:[...group.children.map(c=>c.path),'unseen.md'],folders:[]})};
   if(scenario==='external'){p.persistedSettings='null';p.loadData=async()=>({notesFolder:folder.path})}
   if(scenario==='lock')p.lockEpoch++;
   if(scenario==='replaced')files.set(group.children[0].path,new TFile(group.children[0].path));
   return true;
 });
 await v.emptyNotesTrash();
 expect(ask).toHaveBeenCalledTimes(scenario==='unknown'?0:1);
 expect(app.fileManager.trashFile).not.toHaveBeenCalled();
});
it('checks the external role again after a destructive confirmation',async()=>{
 const {p,app,files,v}=fixture();
 const root=new TFolder('Ulixes/Outside'),child=new TFile('Ulixes/Outside/X.canvas');
 root.children.push(child);files.set(root.path,root);files.set(child.path,child);
 root.parent=new TFolder('Ulixes');files.set('Ulixes',root.parent);root.parent.children.push(root);app.fileManager.renameFile=vi.fn();
 const confirm=vi.spyOn(prompts,'promptForConfirmation').mockImplementation(async()=>{p.settings.notesFolder=root.path;return true});
 await v.trashExternalFolder({name:root.name,path:root.path,projectRoot:root.path});
 expect(confirm.mock.calls[0]?.[1]).toContain('Outside');
 expect(confirm.mock.calls[0]?.[2]).toMatch(/subfolders.*Ulixes Trash/);
 expect(app.fileManager.renameFile).not.toHaveBeenCalled();
 expect(confirm.mock.calls[0]?.[2]).not.toContain('.trash');
 expect(app.fileManager.trashFile).not.toHaveBeenCalled();
});
it('rejects clipboard transfer if privacy lock intervenes during confirmation',async()=>{
 const {app,p,files}=fixture();const f=new TFile('Book/A.md');files.set(f.path,f);
 p.isOdysseyWritingFile=()=>true;app.vault.read=async()=> 'stay private';
 const writeText=vi.fn();vi.stubGlobal('navigator',{clipboard:{writeText}});
 vi.spyOn(prompts,'promptForConfirmation').mockImplementation(async()=>{p.lockEpoch++;return true});
 await p.shareWritingFile(f);expect(writeText).not.toHaveBeenCalled();
});

it('requires the same directory creation time after restart, even at an identical path',async()=>{
 let saved:unknown;
 const open=async(ctime:number,populated:boolean)=>{
   const {files,p,app}=fixture();const folder=new TFolder('Ulixes/Trash');
   if(populated)folder.children.push(new TFile(folder.path+'/Live.md'));
   files.set(folder.path,folder);app.vault.adapter={stat:async()=>({type:'folder',ctime})};
   app.saveLocalStorage=(_:string,value:unknown)=>{saved=value};app.loadLocalStorage=()=>saved;
   await p.observeTrash();return p.canEmptyLibraryTrash();
 };
 expect(await open(1,true)).toBe(false);
 expect(await open(1,false)).toBe(true);
 expect(await open(1,true)).toBe(true);
 expect(await open(2,true)).toBe(false);
});
it('stops a single-file delete in a pre-existing unverified bin',async()=>{
 const {files,p,v,app}=fixture();const folder=new TFolder('Ulixes/Trash');
 const file=new TFile(folder.path+'/Live.md');folder.children.push(file);
 files.set(folder.path,folder);files.set(file.path,file);await p.observeTrash();
 const confirm=vi.spyOn(prompts,'promptForConfirmation').mockResolvedValue(true);
 await v.trashLibraryDocument({file,documentType:'markdown'});
 expect(confirm).not.toHaveBeenCalled();expect(app.fileManager.trashFile).not.toHaveBeenCalled();
});

it.each([undefined,'Book'])('blocks metadata, wiki and HTML references to root history, root %s',async root=>{
 const host=await import('obsidian');
 const {files,app}=fixture();const source=new TFile('Book/Manuscript.md');
 const history=new TFile('_Ulixes History/v-demo.json');files.set(history.path,history);
 vi.spyOn(host,'getFrontMatterInfo').mockReturnValue({exists:true,frontmatter:'data'} as never);
 vi.spyOn(host,'parseYaml').mockReturnValue({'odyssey-attachments':[history.path]});
 for (const body of ['![[/_Ulixes History/v-demo.json]]','<img src="/_Ulixes%20History/v-demo.json">','text']){
   const b=new MarkdownBundle(app,t);b.sheet(source,'---\nodyssey-attachments: []\n---\n'+body,root);
   expect(b.hasAssets).toBe(false);expect(b.missing.has(history.path)).toBe(true);
 }
});
it('keeps a similarly named ordinary folder eligible for attachment export',()=>{
 const {files,app}=fixture();const source=new TFile('Book/Manuscript.md');
 const file=new TFile('Research/_Ulixes History/photo.png');files.set(file.path,file);
 const b=new MarkdownBundle(app,t);
 b.sheet(source,'![](/Research/_Ulixes%20History/photo.png)','Book');
 expect(b.hasAssets).toBe(true);expect(b.missing.size).toBe(0);
});
it('binds workspace lifecycle to the root even when a different window is active',async()=>{
 const {workspaceDocument}=await import('../src/windows');
 const primary={},other={};vi.stubGlobal('document',other);vi.stubGlobal('activeDocument',other);
 expect(workspaceDocument({rootSplit:{doc:primary}} as never)).toBe(primary);
});
