import {afterEach, expect, it, vi} from 'vitest';
import {ZipReader, Uint8ArrayReader, TextWriter} from '@zip.js/zip.js';
import * as host from 'obsidian';
import {TFile, TFolder, Platform, Notice} from 'obsidian';
import {buildProjectZip} from '../src/project-share';
import {mobileShareFile, MobileExportReceipt} from '../src/modals/mobile-export';
import {resolveMedia} from '../src/sheet-model';
import Plugin from '../src/main';
import * as prompts from '../src/modals/prompts';
import {WritingRepository} from '../src/repository';

const t = (_zh:string,en:string)=>en;
afterEach(()=>{
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Platform.isMobile=false;
  Reflect.deleteProperty(Notice.prototype,'hide');
  Reflect.deleteProperty(MobileExportReceipt.prototype,'open');
});

function projectFixture() {
  const files = new Map<string,TFile|TFolder>();
  const text = new Map<TFile,string>();
  const root = new TFolder('Projects/Archive/Book');
  files.set(root.path,root);
  const add = (path:string, body?:string) => {
    let parent=root;
    for (const name of path.split('/')) {
      const target=parent.path+'/'+name;
      let child=files.get(target);
      if (!child) {
        child=target===root.path+'/'+path && body!==undefined ? new TFile(target) : new TFolder(target);
        files.set(target,child);
        parent.children.push(child);
      }
      if(child instanceof TFile) { text.set(child,body!); return child; }
      parent=child;
    }
  };
  const chapter=add('One/A.md','old text')!;
  add('One/photo.png','photo A');
  add('Two/photo.png','photo B');
  add('Two/B.md','---\nwriter-kind: material\nodyssey-note: keep\n---\n![](photo.png)');
  add('Empty');
  add('_project.md','---\nwriter-goal-words: 250\n---\n');
  add('Extras/Templates/Plan.md','Template');
  add('Extras/Trash/Deleted.md','deleted text');
  add('Extras/Trash/private.png','private');
  add('_assets/old/unused.png','orphan');
  add('_exports/old.md','old export');
  add('_migration/log.md','private');
  add('.private/private.md','private');
  const app:any={
    metadataCache:{getFirstLinkpathDest:()=>null},
    vault:{getAbstractFileByPath:(p:string)=>files.get(p),getName:()=> 'Vault',
      read:vi.fn(async(f:TFile)=>text.get(f)!),cachedRead:vi.fn(async(f:TFile)=>text.get(f)!),readBinary:vi.fn(async(f:TFile)=>new TextEncoder().encode(text.get(f)).buffer),
      createBinary:vi.fn(async(p:string)=>new TFile(p)),create:vi.fn(async(p:string)=>new TFile(p))},
  };
  const plugin = new Plugin(app,{} as never) as any;
  const live=(f:TFile)=>f===chapter?'New text\n![[photo.png|250]]':undefined;
  const repo=new WritingRepository(app,()=>({rootFolder:'Projects'} as never));
  repo.ensureFolder=vi.fn(async p=>new TFolder(p));
  Object.assign(plugin,{app,getLiveMarkdown:live,repository:repo,lock:{isLocked:()=>false},settings:{notesFolder:'Notes'},t});
  Object.assign(Notice.prototype,{hide:vi.fn()});
  Object.assign(MobileExportReceipt.prototype,{open:vi.fn()});
  Platform.isMobile=true;
  return {plugin,app,root,add,live,files,chapter,project:{archived:true,name:root.name,rootPath:root.path}};
}
async function unzip(data:ArrayBuffer) {
  const zip=new ZipReader(new Uint8ArrayReader(new Uint8Array(data)));
  const entries = new Map<string,string>();
  for(const entry of await zip.getEntries()) {
    entries.set(entry.filename,entry.directory?'':await entry.getData!(new TextWriter(),{useWebWorkers:false,checkSignature:true}));
  }
  await zip.close();
  return entries;
}

it('round-trips separate drafts, empty groups, material, notes and duplicate media without private folders',async()=>{
  const {app,root,live}=projectFixture();
  const zip=await buildProjectZip(app,root,live,()=>true,t);
  const entries=await unzip(zip!.data);
  expect(entries.get('Book/One/A.md')).toBe('New text\n![[../_assets/shared/photo.png|250]]');
  expect(entries.get('Book/Two/B.md')).toBe('---\nwriter-kind: material\nodyssey-note: keep\n---\n![](../_assets/shared/photo-2.png)');
  expect(entries.get('Book/_assets/shared/photo.png')).toBe('photo A');
  expect(entries.get('Book/_assets/shared/photo-2.png')).toBe('photo B');
  expect(entries.get('Book/Empty/')).toBe('');
  expect(entries.get('Book/_project.md')).toContain('writer-goal-words: 250');
  expect(entries.get('Book/Extras/Templates/Plan.md')).toBe('Template');
  expect(entries.get('Book/Extras/Trash/')).toBe('');
  expect([...entries.keys()].some(k=>/private|Deleted|unused|_exports|_migration/.test(k))).toBe(false);
  expect(app.vault.readBinary).toHaveBeenCalledTimes(2);
  expect(app.vault.createBinary).not.toHaveBeenCalled();
});

it('resolves a metadata-only attachment after unpacking under another project root',async()=>{
  const {app,root,add,live}=projectFixture();
  const file=add('_assets/abc/ref.pdf','PDF')!;
  add('Extras/Research.md','---\nodyssey-attachments: [ref.pdf]\n---\nNotes');
  vi.spyOn(host,'getFrontMatterInfo').mockReturnValue({exists:true,frontmatter:'data'} as never);
  vi.spyOn(host,'parseYaml').mockReturnValue({'odyssey-attachments':[file.path],'writer-order':10});
  const entries=await unzip((await buildProjectZip(app,root,live,()=>true,t))!.data);
  const metadata=JSON.parse(entries.get('Book/Extras/Research.md')!.split('\n')[1]!);
  expect(metadata['writer-order']).toBe(10);
  const ref=metadata['odyssey-attachments'][0];
  expect(entries.get(ref)).toBe('PDF');
  const moved=new TFile('New/Other/_assets/shared/ref.pdf');
  app.vault.getAbstractFileByPath=(p:string)=>p===moved.path?moved:null;
  expect(resolveMedia(app,new TFile('New/Other/Extras/Research.md'),ref)).toBe(moved);
});

it('stops on lock and excludes references to Trash from the project package',async()=>{
  const {app,root,live,add}=projectFixture();
  add('One/trash.md','![](../Extras/Trash/private.png)');
  const zip=await buildProjectZip(app,root,live,()=>true,t);
  expect(zip!.missing).toBe(1);
  expect(app.vault.readBinary).toHaveBeenCalledTimes(2);
  app.vault.readBinary.mockClear();
  expect(await buildProjectZip(app,root,live,()=>!app.vault.readBinary.mock.calls.length,t)).toBeNull();
  expect(app.vault.readBinary).toHaveBeenCalledOnce();
});

it('shares only the editable ZIP and leaves no copy when the system dialog is cancelled',async()=>{
  const {app,project,plugin}=projectFixture();
  const share=vi.fn(async()=>{throw new DOMException('Cancel','AbortError');});
  vi.stubGlobal('navigator',{canShare:()=>true,share});
  vi.spyOn(prompts,'promptForConfirmation').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await plugin.shareProject(project);
  expect(share).not.toHaveBeenCalled();
  await plugin.shareProject(project);
  const sent=(share.mock.calls as any)[0][0];
  expect(sent.text).toBeUndefined();
  expect(sent.files[0].name).toBe('Book.ulixes.zip');
  expect((await unzip(await sent.files[0].arrayBuffer())).has('Book/One/A.md')).toBe(true);
  expect(app.vault.createBinary).not.toHaveBeenCalled();
});

it('requires explicit save on a phone without file sharing and keeps the archive untouched',async()=>{
  const {app,project,plugin}=projectFixture();
  vi.stubGlobal('navigator',{canShare:()=>false,share:vi.fn()});
  vi.spyOn(prompts,'promptForConfirmation').mockResolvedValue(true);
  await plugin.shareProject(project);
  expect(navigator.share).not.toHaveBeenCalled();
  expect(plugin.repository.ensureFolder).toHaveBeenCalledWith('Notes/_exports');
  expect(app.vault.createBinary.mock.calls[0][0]).toBe('Notes/_exports/Book.ulixes.zip');
  expect(MobileExportReceipt.prototype.open).toHaveBeenCalledOnce();
});

it('exports an archived draft on mobile as Markdown or linked ZIP without touching archive or Extras',async()=>{
  const {app,project,plugin,chapter}=projectFixture();
  plugin.repository.listSheets=async()=>[{file:chapter,kind:'draft'}];
  await plugin.exportMarkdown({project:project.rootPath});
  const [path,bytes]=app.vault.createBinary.mock.calls[0];
  expect(path).toBe('Notes/_exports/Book.zip');
  expect([...(await unzip(bytes)).keys()]).toEqual(['Book.md','assets/photo.png']);
  plugin.getLiveMarkdown=()=> 'latest';
  await plugin.exportMarkdown({project:project.rootPath});
  expect(app.vault.create).toHaveBeenCalledWith('Notes/_exports/Book.md','latest');
  expect(MobileExportReceipt.prototype.open).toHaveBeenCalledTimes(2);
});

it('supports file-only sharing with a working MIME type, and keeps a local fallback if probing throws',async()=>{
  vi.stubGlobal('navigator',{share:vi.fn(),canShare:({files}:any)=>files[0].type==='text/plain'});
  expect(mobileShareFile('中文.md','text')?.name).toBe('中文.md');
  expect(mobileShareFile('a.zip',new ArrayBuffer(1))).toBeUndefined();
  vi.stubGlobal('navigator',{share:vi.fn(),canShare:()=>{throw Error('unsupported');}});
  expect(mobileShareFile('a.zip',new ArrayBuffer(1))).toBeUndefined();
});

it('keeps leading Markdown indentation on single sheet exports',async()=>{
  const {app,plugin,chapter}=projectFixture();
  plugin.getLiveMarkdown=()=> '---\ntags: [A]\n---\n\n    code';
  await plugin.exportMarkdown({file:chapter});
  expect(app.vault.create.mock.calls[0][1]).toBe('    code');
});

it('does not copy a cancelled text share to the clipboard when a host reports a plain AbortError',async()=>{
  const {plugin,chapter}=projectFixture();
  plugin.isOdysseyWritingFile=()=>true;
  const writeText=vi.fn();
  vi.stubGlobal('navigator',{share:vi.fn().mockRejectedValue({name:'AbortError'}),clipboard:{writeText}});
  await plugin.shareWritingFile(chapter);
  expect(writeText).not.toHaveBeenCalled();
});

it('drops a pending share if Ulixes locks before the sheet finishes reading',async()=>{
  const {app,plugin,chapter}=projectFixture();
  plugin.isOdysseyWritingFile=()=>true;
  plugin.getLiveMarkdown=()=>undefined;
  app.vault.read=async()=>{plugin.lock.isLocked=()=>true;return 'private';};
  vi.stubGlobal('navigator',{share:vi.fn(),clipboard:{writeText:vi.fn()}});
  await plugin.shareWritingFile(chapter);
  expect(navigator.share).not.toHaveBeenCalled();
  expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
});

it('stops when an attachment moves while its bytes are still being read',async()=>{
  const {app,files,root,live}=projectFixture();
  app.vault.readBinary.mockImplementationOnce(async(file:TFile)=>{
    files.delete(file.path);
    return new ArrayBuffer(1);
  });
  await expect(buildProjectZip(app,root,live,()=>true,t)).rejects.toThrow(/moved/i);
});

it('respects explicit Wiki paths even when the cache suggests a different image with the same name',async()=>{
  const {app,root,add,chapter}=projectFixture();
  const other=add('Two/photo.png','other')!;
  app.metadataCache.getFirstLinkpathDest=()=>other;
  const entries=await unzip((await buildProjectZip(app,root,file=>file===chapter?'![[./photo.png|250]]':undefined,()=>true,t))!.data);
  expect(entries.get('Book/_assets/shared/photo.png')).toBe('photo A');
});

it('stops if the archived project moves during export, before writing anything',async()=>{
  const {app,plugin,project,root,chapter,files}=projectFixture();
  plugin.repository.listSheets=async()=>{files.delete(root.path);return [{file:chapter,kind:'draft'}];};
  await expect(plugin.exportMarkdown({project:project.rootPath})).rejects.toThrow(/moved/i);
  expect(plugin.repository.ensureFolder).not.toHaveBeenCalled();
  expect(app.vault.createBinary).not.toHaveBeenCalled();
});

it('discards an already packed chapter if it is deleted during attachment collection',async()=>{
  const {app,files,root,live,chapter}=projectFixture();
  app.vault.readBinary.mockImplementationOnce(async()=>{
    files.delete(chapter.path);
    return new ArrayBuffer(1);
  });
  await expect(buildProjectZip(app,root,live,()=>true,t)).rejects.toThrow(/moved/i);
});

it('reports a missing explicit relative image instead of including an unrelated cached namesake',async()=>{
  const {app,root,add,chapter}=projectFixture();
  const privateImage=add('Two/private.png','private photo')!;
  app.metadataCache.getFirstLinkpathDest=()=>privateImage;
  const zip=await buildProjectZip(app,root,file=>file===chapter?'![[./private.png]]':undefined,()=>true,t);
  expect(zip!.missing).toBe(1);
  expect([...(await unzip(zip!.data)).values()]).not.toContain('private photo');
});

it.each(['sheet','attachment','new chapter','draft'])('cancels a mixed project snapshot on a concurrent change to %s',async kind=>{
  const {noteVaultChange}=await import('../src/removal-plan');
  const {app,root,chapter,live,add}=projectFixture();
  let changed=false;
  app.vault.readBinary.mockImplementationOnce(async(file:TFile)=>{
    changed=true;
    if(kind==='sheet')noteVaultChange(chapter);
    if(kind==='attachment')noteVaultChange(file);
    if(kind==='new chapter')add('One/New.md','new');
    return new ArrayBuffer(1);
  });
  await expect(buildProjectZip(app,root,f=>kind==='draft'&&changed&&f===chapter?'new draft':live(f),()=>true,t))
    .rejects.toThrow(/changed/);
});

it('does not include backup drafts, private import files or referenced backup media',async()=>{
  const {app,root,add,live}=projectFixture();
  add('_backups/secret.md','private');
  add('_backups/secret.jpg','private');
  add('_Ulixes Import/log.md','private');
  add('ref.md','![](_backups/secret.jpg)');
  const result=await buildProjectZip(app,root,live,()=>true,t);
  const entries=await unzip(result!.data);
  expect([...entries.keys()].join(' ')).not.toMatch(/secret|_backups|_ulixes import/i);
  expect(result!.missing).toBe(1);
});

it('rechecks already packed data when the share confirmation is accepted',async()=>{
  const {app,plugin,project,chapter}=projectFixture();
  vi.stubGlobal('navigator',{canShare:()=>true,share:vi.fn()});
  vi.spyOn(prompts,'promptForConfirmation').mockImplementation(async()=>{chapter.stat.mtime++;return true;});
  await expect(plugin.shareProject(project)).rejects.toThrow(/changed/);
  expect(navigator.share).not.toHaveBeenCalled();
  expect(app.vault.createBinary).not.toHaveBeenCalled();
});

it('does not share or copy replaced text after an in-flight read',async()=>{
  const {app,plugin,chapter}=projectFixture();
  plugin.isOdysseyWritingFile=()=>true;
  plugin.getLiveMarkdown=()=>undefined;
  const {noteVaultChange}=await import('../src/removal-plan');
  app.vault.read=async()=>{noteVaultChange(chapter);return 'private';};
  vi.stubGlobal('navigator',{share:vi.fn(),clipboard:{writeText:vi.fn()}});
  await plugin.shareWritingFile(chapter);
  expect(navigator.share).not.toHaveBeenCalled();
  expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
});

it('confirms a vault save on desktop and never writes when cancelled',async()=>{
  const {app,plugin,project}=projectFixture();
  Platform.isMobile=false;
  vi.stubGlobal('navigator',{});
  const prompt=vi.spyOn(prompts,'promptForConfirmation').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await plugin.shareProject(project);
  expect(prompt.mock.calls[0]?.[3]).toBe('Save to Vault');
  expect(app.vault.createBinary).not.toHaveBeenCalled();
  await plugin.shareProject(project);
  expect(app.vault.createBinary).toHaveBeenCalledTimes(1);
  expect(app.vault.createBinary.mock.calls[0][0]).toBe('Notes/_exports/Book.ulixes.zip');
});

it.each(['later chapter','later image','new group member'])('rejects changes before reaching a %s',async kind=>{
  const {noteVaultChange}=await import('../src/removal-plan');
  const {root,app,add,files}=projectFixture();
  app.vault.read.mockImplementationOnce(async()=>{
    if(kind==='new group member') add('Two/extra.md','new');
    else noteVaultChange(files.get(root.path+(kind==='later chapter'?'/Two/B.md':'/Two/photo.png'))!);
    return 'A';
  });
  await expect(buildProjectZip(app,root,()=>undefined,()=>true,t)).rejects.toThrow(/changed/);
  expect(app.vault.readBinary).not.toHaveBeenCalled();
});

it('never substitutes a cached private file for a missing subfolder reference',async()=>{
  const {root,app,files,chapter}=projectFixture();
  app.metadataCache.getFirstLinkpathDest=()=>files.get(root.path+'/Two/photo.png');
  const result=await buildProjectZip(app,root,f=>f===chapter?'![](missing/photo.png)':undefined,()=>true,t);
  expect(result!.missing).toBe(1);
  expect((await unzip(result!.data)).get('Book/One/A.md')).toBe('![](missing/photo.png)');
});

it('prefers media in the unpacked project over an unrelated vault-root namesake',()=>{
  const {app,root,add,files,chapter}=projectFixture();
  const local=add('_assets/shared/ref.pdf','correct')!;
  const path=root.name+'/_assets/shared/ref.pdf';
  files.set(path,new TFile(path));
  expect(resolveMedia(app,chapter,path)).toBe(local);
});

it('can preflight a real generated Ulixes ZIP, including directories omitted for assets',async()=>{
  const {readProjectCopy}=await import('../src/project-import');
  const {root,app,live}=projectFixture();
  const zip=await buildProjectZip(app,root,live,()=>true,t);
  const copy=await readProjectCopy(new Blob([zip!.data]),()=>true,t);
  expect(copy).toMatchObject({name:'Book',assets:2});
  expect(copy!.entries.map(e=>e.path)).toEqual(expect.arrayContaining(['Book/Empty','Book/Extras/Trash','Book/_assets/shared','Book/_assets/shared/photo.png','Book/One/A.md']));
  expect(new TextDecoder().decode(copy!.entries.find(e=>e.path==='Book/One/A.md')!.data)).toContain('New text');
});

it('cancels project sharing even if the app unlocks again before the confirmation returns',async()=>{
  const {app,plugin,project}=projectFixture();
  app.workspace={getLeavesOfType:()=>[]};
  vi.stubGlobal('navigator',{canShare:()=>true,share:vi.fn()});
  vi.spyOn(prompts,'promptForConfirmation').mockImplementation(async()=>{plugin.cancelPrivateRequests();return true;});
  await plugin.shareProject(project);
  expect(navigator.share).not.toHaveBeenCalled();
  expect(app.vault.createBinary).not.toHaveBeenCalled();
});

it('does not leak a vault-root namesake if local shared media is missing',async()=>{
  const {app,root,files,chapter}=projectFixture();
  const path=root.name+'/_assets/shared/reference.pdf';
  const unrelated=new TFile(path);
  files.set(path,unrelated);
  expect(resolveMedia(app,chapter,path)).toBeNull();
});

it('reports an unavailable shared attachment and does not package the unrelated PDF',async()=>{
  const {app,root,files,chapter}=projectFixture();
  const path=root.name+'/_assets/shared/reference.pdf';
  const unrelated=new TFile(path);
  files.set(path,unrelated);
  vi.spyOn(host,'getFrontMatterInfo').mockReturnValue({exists:true,frontmatter:'data'} as never);
  vi.spyOn(host,'parseYaml').mockReturnValue({'odyssey-attachments':[path]});
  const raw='---\nodyssey-attachments: ['+path+']\n---\nOnly prose';
  const result=await buildProjectZip(app,root,file=>file===chapter?raw:undefined,()=>true,t);
  expect(result!.missing).toBe(1);
  expect(app.vault.readBinary).not.toHaveBeenCalledWith(unrelated);
  expect((await unzip(result!.data)).has(path)).toBe(false);
});

it.each([true,false])('resolves shared links in a top-level sheet only inside its package, local available = %s',async available=>{
  const {app,add,root,files,live}=projectFixture();
  const path='_assets/shared/reference.pdf';
  const unrelated=new TFile(path);
  files.set(path,unrelated);
  add('top.md','![[_assets/shared/reference.pdf]]\n[PDF](_assets/shared/reference.pdf)');
  if(available) add(path,'correct');
  const result=await buildProjectZip(app,root,live,()=>true,t);
  expect(app.vault.readBinary).not.toHaveBeenCalledWith(unrelated);
  expect(result!.missing).toBe(available?0:1);
  const entries=await unzip(result!.data);
  expect(entries.get(root.name+'/'+path)).toBe(available?'correct':undefined);
});

it('keeps live Trash groups, excludes project trash and refuses to read private history bytes',async()=>{
  const {app,root,live,add,files}=projectFixture();
  add('Chapters/Trash/live.md','alive');
  add('Chapters/Link.md','[version](/_Ulixes%20History/v-demo.json)');
  add('Chapters/board.canvas','{"nodes":[]}');
  const privateFile=new TFile('_Ulixes History/v-demo.json');files.set(privateFile.path,privateFile);
  const copy=await buildProjectZip(app,root,live,()=>true,t);
  const entries=await unzip(copy!.data);
  expect(entries.get('Book/Chapters/Trash/live.md')).toBe('alive');
  expect(entries.has('Book/Extras/Trash/Deleted.md')).toBe(false);
  expect(copy?.missing).toBe(1);expect(copy?.native).toBe(1);
  expect(app.vault.readBinary).not.toHaveBeenCalledWith(privateFile);
});
it('accepts a project named Trash in both directions',async()=>{
  const {app,files}=projectFixture();const root=new TFolder('Projects/Trash');
  const sheet=new TFile(root.path+'/A.md');root.children.push(sheet);files.set(root.path,root);files.set(sheet.path,sheet);
  const copy=await buildProjectZip(app,root,()=> 'alive',()=>true,t);
  expect((await unzip(copy!.data)).get('Trash/A.md')).toBe('alive');
});
it.each(['svg','json'])('refuses to offer a non-importable %s attachment',async ext=>{
  const {app,root,live,add}=projectFixture();
  add('One/art.'+ext,'bytes');add('One/Link.md','![](art.'+ext+')');
  await expect(buildProjectZip(app,root,live,()=>true,t)).rejects.toThrow(/attachment/i);
  expect(app.vault.createBinary).not.toHaveBeenCalled();
});

it('discloses native dependencies and omitted items before sharing a project',async()=>{
  const {plugin,project,add,app}=projectFixture();
  add('Chapters/Diagram.canvas','{"nodes":[]}');
  const confirm=vi.spyOn(prompts,'promptForConfirmation').mockResolvedValue(false);
  await plugin.shareProject(project);
  expect(confirm.mock.calls[0]?.[2]).toMatch(/Canvas or Base.*linked files aren’t included automatically/s);
  expect(confirm.mock.calls[0]?.[6]?.text).toMatch(/Excludes Trash.*hidden or reserved/s);
  expect(app.vault.createBinary).not.toHaveBeenCalled();
});
