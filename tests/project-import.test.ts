import {afterEach,expect,it,vi} from 'vitest';
import {BlobWriter,TextReader,ZipWriter} from '@zip.js/zip.js';
import * as host from 'obsidian';
import {readProjectCopy,createProjectCopy} from '../src/project-import';
import {TFolder,TFile} from 'obsidian';
const t=(_:string,en:string)=>en;
const yes=()=>true;
afterEach(()=>vi.restoreAllMocks());

async function archive(paths:string[],text='body'){
  const zip=new ZipWriter(new BlobWriter(),{level:0,useWebWorkers:false});
  for (const path of paths) {
    if(path.endsWith('/')) await zip.add(path,undefined,{directory:true});
    else await zip.add(path,new TextReader(text));
  }
  return zip.close();
}

it.each([
  ['../outside.md'],['.obsidian/'],['C:/'],['Book/','Other/'],['Archive/'],
  ['Book/','Book/File.md','Book/file.md'],['Book/','Book/./A.md'],
  ['Book/','Book/_assets/shared/start.command'],['Book/','Book/Extras/','Book/Extras/Trash/','Book/Extras/Trash/X.md'],
  ['Book/','Book/extra.js'],['Book/','Book/missing-parent/title.md'],
  ['Book/','Book/é.md','Book/e\u0301.md'],
].map(paths=>({paths})))('rejects unsupported layouts before any writes: $paths',async({paths})=>{
  await expect(readProjectCopy(await archive(paths),yes,t)).rejects.toThrow();
});

it('checks integrity of the last sheet before starting the import',async()=>{
  const bytes=new Uint8Array(await (await archive(['Book/','Book/A.md','Book/B.md'],'test-content')).arrayBuffer());
  const index=Buffer.from(bytes).lastIndexOf('test-content');
  expect(index).toBeGreaterThan(0);
  bytes[index]=0;
  await expect(readProjectCopy(new Blob([bytes]),yes,t)).rejects.toThrow();
});

it('assigns fresh IDs and keeps prose, keywords, attachment links and pinning for the copy',async()=>{
  const props={'writer-id':'old','odyssey-pinned':true,'ulysses-source-id':'old-source','odyssey-attachments':['Book/_assets/shared/a.pdf'],tags:['小说']};
  vi.spyOn(host,'getFrontMatterInfo').mockReturnValue({exists:true,frontmatter:'data'} as never);
  vi.spyOn(host,'parseYaml').mockReturnValue({...props});
  const copy=await readProjectCopy(await archive(['Book/','Book/A.md'],'---\nwriter-id: old\n---\n\n    code\n'),yes,t);
  const text=new TextDecoder().decode(copy!.entries[1]!.data);
  const after=JSON.parse(text.split('\n')[1]!);
  expect(after['writer-id']).toBeTruthy();
  expect(after['writer-id']).not.toBe('old');
  expect(after['ulysses-source-id']).toBeUndefined();
  expect(after).toMatchObject({'odyssey-pinned':true,'odyssey-attachments':props['odyssey-attachments'],tags:['小说']});
  expect(text.endsWith('\n---\n\n    code\n')).toBe(true);
});

function destination(){
  const parent=new TFolder('Writing/Projects');
  const files=new Map<string,TFile|TFolder>([[parent.path,parent]]);
  const vault={getAbstractFileByPath:(p:string)=>files.get(p),adapter:{exists:vi.fn(async(p:string)=>files.has(p))},
    createFolder:vi.fn(async(p:string)=>{const created=new TFolder(p);files.set(p,created);return created;}),
    createBinary:vi.fn(async(p:string,_:ArrayBuffer)=>{files.set(p,new TFile(p));})};
  return {parent,files,vault};
}
it('creates an independent project once and refuses to merge into it',async()=>{
  const copy=await readProjectCopy(await archive(['Book/','Book/Empty/','Book/A.md','Book/_assets/shared/photo.jpg']),yes,t);
  const {parent,vault,files}=destination();
  await createProjectCopy(vault as never,parent,copy!,yes,t);
  expect(files.has('Writing/Projects/Book/Empty')).toBe(true);
  expect(vault.createBinary).toHaveBeenCalledTimes(2);
  await expect(createProjectCopy(vault as never,parent,copy!,yes,t)).rejects.toThrow(/exists/);
  expect(vault.createBinary).toHaveBeenCalledTimes(2);
});

it('checks disk for a not-yet-indexed folder and cancels without creating anything',async()=>{
  const copy=await readProjectCopy(await archive(['Book/','Book/A.md']),yes,t);
  const {parent,vault}=destination();
  vault.adapter.exists.mockResolvedValue(true);
  await expect(createProjectCopy(vault as never,parent,copy!,yes,t)).rejects.toThrow(/exists/);
  expect(vault.createFolder).not.toHaveBeenCalled();
});

it('retains all files when another device writes into a new project mid-import',async()=>{
  const copy=await readProjectCopy(await archive(['Book/','Book/A.md','Book/B.md']),yes,t);
  const {parent,files,vault}=destination();
  const other=new TFile(parent.path+'/Book/B.md');
  vault.createBinary.mockImplementationOnce(async(path)=>{files.set(path,new TFile(path));files.set(other.path,other);});
  await expect(createProjectCopy(vault as never,parent,copy!,yes,t)).rejects.toThrow(/partial/);
  expect(files.get(other.path)).toBe(other);
  expect(files.has(parent.path+'/Book/A.md')).toBe(true);
  expect(vault.createBinary).toHaveBeenCalledOnce();
});

it('honours cancellation during validation and while checking the destination',async()=>{
  const file=await archive(['Book/','Book/A.md']);
  expect(await readProjectCopy(file,()=>false,t)).toBeNull();
  const copy=await readProjectCopy(file,yes,t);
  const {parent,vault}=destination();
  await expect(createProjectCopy(vault as never,parent,copy!,()=>!vault.adapter.exists.mock.calls.length,t)).rejects.toThrow();
  expect(vault.createFolder).not.toHaveBeenCalled();
});

it.each([
  [false,'Book.ulixes.zip'], [true,'Book.ulixes.zip'],
  [true,'Book.odyssey 2.zip'], [true,'Book.odyssey (2).zip'],
] as const)('does not create a project before confirmation (accepted = %s, file = %s)',async (accepted,name)=>{
  const {default:Plugin}=await import('../src/main');
  const prompts=await import('../src/modals/prompts');
  const {parent,vault}=destination();
  const plugin=new Plugin({vault} as never,{} as never) as any;
  const file=new File([await archive(['Book/','Book/A.md'])],name);
  const picker={files:[file],onchange:()=>{},click:()=>picker.onchange(),remove:vi.fn()};
  vi.stubGlobal('document',{createElement:()=>picker,body:{append:vi.fn()}});
  const ensureRoot=vi.fn(async()=>parent);
  Object.assign(plugin,{repository:{rootPath:parent.path,ensureRoot},lock:{isLocked:()=>false},t,scheduleLibraryRefresh:vi.fn()});
  const ask=vi.spyOn(prompts,'promptForConfirmation').mockImplementation(async()=>{
    expect(ensureRoot).not.toHaveBeenCalled();
    return accepted;
  });
  try {
    await plugin.importProjectCopy();
    expect(ask).toHaveBeenCalledOnce();
    expect(vault.createBinary).toHaveBeenCalledTimes(accepted?1:0);
    expect(picker.remove).toHaveBeenCalledOnce();
  } finally {vi.unstubAllGlobals();}
});
