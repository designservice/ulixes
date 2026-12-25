import { describe, expect, it, vi } from 'vitest';
import { TFile, TFolder } from 'obsidian';
import { WritingRepository } from '../src/repository';
import type { SheetRecord } from '../src/types';

function sheet(path: string, kind: 'draft' | 'material' = 'draft'): SheetRecord {
  const file = new TFile(path);
  return {
    id: path,
    title: file.name.replace(/\.md$/, ''),
    excerpt: '',
    file,
    groupPath: path.slice(0, path.lastIndexOf('/')),
    kind,
    order: 1000,
    favorite: false,
    goalWords: 0,
    words: 10,
  };
}

function harness(archived = false) {
  const projectRoot = archived ? 'Writing/Archive/Novel' : 'Writing/Novel';
  const folders = [new TFolder(projectRoot), new TFolder(projectRoot + '/Extras')];
  const chapters = sheet(`${projectRoot}/Chapters/One.md`);
  const research = sheet(`${projectRoot}/Extras/Research Notes/Source.md`);
  const created: Array<{ path: string; content: string }> = [];
  const app = {
    vault: {
      getAbstractFileByPath: vi.fn((path: string) => {
        return folders.find(folder=>folder.path===path) ?? [chapters.file,research.file].find(file=>file.path===path) ?? null;
      }),
      cachedRead: vi.fn(async (file: TFile) => (
        file.path === chapters.file.path ? '# Chapter\n\nStory' : '# Research\n\nSource'
      )),
      create: vi.fn(async (path: string, content: string) => {
        created.push({ path, content });
        return new TFile(path);
      }),
    },
  };
  const repository = new WritingRepository(app as never, () => ({
    rootFolder: 'Writing',
    notesFolder: 'Notes',
    defaultGoalWords: 0,
    focusLineWidth: 760,
    showMaterialsInLibrary: true,
    manuscriptLight: true,
  }));
  repository.listSheets = vi.fn(async () => [chapters, research]);
  repository.ensureFolder = vi.fn(async (path: string) => new TFolder(path));
  return { chapters, created, projectRoot, repository, research };
}

describe('project compilation boundaries', () => {
  it('keeps Extras out of a whole-project manuscript', async () => {
    const test = harness();

    await test.repository.compile(test.projectRoot, test.projectRoot);

    expect(test.created).toHaveLength(1);
    expect(test.created[0]?.content).toContain('Story');
    expect(test.created[0]?.content).not.toContain('Research');
  });

  it('still allows explicitly compiling an Extras subgroup', async () => {
    const test = harness();
    test.repository.listSheets = vi.fn(async () => [test.research]);

    await test.repository.compile(`${test.projectRoot}/Extras`, test.projectRoot);

    expect(test.created[0]?.content).toContain('Research');
  });
});

it('prepares a project share without creating files or including Extras', async()=>{
  const test=harness();
  const {body}=await test.repository.draftBody(test.projectRoot,test.projectRoot);
  expect(body).toContain('Story');
  expect(body).not.toContain('Research');
  expect(test.repository.ensureFolder).not.toHaveBeenCalled();
  expect(test.created).toHaveLength(0);
});

it('keeps the PDF intermediate manuscript outside the archive and rebases its images', async () => {
  const {repository,projectRoot,created}=harness(true);
  (repository as any).app.vault.cachedRead.mockResolvedValue('![](./cover.png)');
  await repository.compile(projectRoot,projectRoot);
  expect(created[0]!.path).toMatch(/^Notes\/_exports\//);
  expect(created[0]!.content).toContain('![](../../Writing/Archive/Novel/Chapters/cover.png)');
});

it('does not replace an empty open draft with older saved text',async()=>{
  const {repository,projectRoot}=harness();
  await expect(repository.draftBody(projectRoot,projectRoot,undefined,()=> '')).rejects.toThrow(/空白/);
});

function manuscript() {
  const folders=new Map<string,TFolder>();
  function folder(path:string): TFolder {
    if (!folders.has(path)) {
      const f=new TFolder(path);
      folders.set(path,f);
      if(path.includes('/')) {
        f.parent=folder(path.slice(0,path.lastIndexOf('/')));
        f.parent.children.push(f);
      }
    }
    return folders.get(path)!;
  }
  const project='Writing/Novel';
  const files=['A','Z/First','Z/Last','Z','Extras/Trash','Extras/Notes'].map(name=>{
    const file=new TFile(project+'/'+name+'/page.md');
    file.parent=folder(project+'/'+name);
    file.parent.children.push(file);
    return file;
  });
  const cachedRead=vi.fn(async(file:TFile)=>file.parent!.path.slice(project.length+1));
  const app={vault:{cachedRead,getAbstractFileByPath:(p:string)=>folders.get(p)??files.find(f=>f.path===p)},
    metadataCache:{getFileCache:()=>null}};
  const settings={rootFolder:'Writing',navigationOrders:{
    ['folder:'+project]:[project+'/Z',project+'/A'],
    ['folder:'+project+'/Z']:[project+'/Z/Last',project+'/Z/First'],
  }};
  const repository=new WritingRepository(app as never,()=>settings as never);
  return {repository,project,cachedRead,files};
}

it('compiles the manual sidebar order at every level, with each branch kept together',async()=>{
  const {repository,project}=manuscript();
  expect((await repository.draftBody(project,project)).body).toBe('Z\n\nZ/Last\n\nZ/First\n\nA');
  expect(await repository.defaultMainGroup(project)).toBe(project+'/Z');
});

it('reads each closed sheet once, skips Extras entirely and uses the open buffer',async()=>{
  const {repository,project,cachedRead,files}=manuscript();
  const draft=await repository.draftBody(project,project,undefined,file=>file===files[0]?'live':undefined);
  expect(draft.body).toContain('live');
  expect(cachedRead).toHaveBeenCalledTimes(3);
  expect(cachedRead.mock.calls.every(([f])=>!f.path.includes('/Extras/'))).toBe(true);
});

it('aborts the in-vault draft if sync changes a sheet while creating the output folder',async()=>{
  const test=harness();
  const {noteVaultChange}=await import('../src/removal-plan');
  test.repository.ensureFolder=async path=>{
    noteVaultChange(test.chapters.file);
    return new TFolder(path);
  };
  await expect(test.repository.compile(test.projectRoot,test.projectRoot)).rejects.toThrow(/更改/);
  expect(test.created).toHaveLength(0);
});

it('detects new chapters after a draft is prepared without treating export output as a chapter',async()=>{
  const {repository,project,files}=manuscript();
  const {checkCurrent}=await repository.draftBody(project,project);
  const parent=files[0]!.parent!;
  parent.children.push(new TFolder(parent.path+'/_exports'));
  expect(checkCurrent).not.toThrow();
  parent.children.push(new TFile(parent.path+'/another.md'));
  expect(checkCurrent).toThrow(/更改/);
});

it('checks a later batch before reading it even when a device preserves file size and times',async()=>{
  const {repository,project,files,cachedRead}=manuscript();
  const {noteVaultChange}=await import('../src/removal-plan');
  const parent=files[0]!.parent!;
  for(let i=0;i<32;i++) {
    const f=new TFile(parent.path+'/'+i+'.md');
    f.parent=parent;
    files.push(f);
    parent.children.push(f);
  }
  cachedRead.mockImplementationOnce(async()=>{noteVaultChange(files.at(-1)!);return 'first';});
  await expect(repository.draftBody(project,project)).rejects.toThrow(/更改/);
});
