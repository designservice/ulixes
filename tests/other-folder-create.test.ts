import { expect, it, vi, afterEach } from 'vitest';
import Plugin from '../src/main';
import * as prompts from '../src/modals/prompts';
import { TFolder } from 'obsidian';
afterEach(() => vi.restoreAllMocks());
function setup(name: string | null) {
  const root = new TFolder('/');
  const map = new Map<string,TFolder>();
  const createFolder = vi.fn(async(path:string) => {
    const f = new TFolder(path);
    map.set(path,f);
    return f;
  });
  const folder = new TFolder('Drafts');
  root.children.push(folder);
  vi.spyOn(prompts,'promptForName').mockResolvedValue(name);
  const plugin=Object.assign(Object.create(Plugin.prototype),{
    app:{vault:{getAbstractFileByPath:(p:string)=>map.get(p),getRoot:()=>root,createFolder}},
    settings:{notesFolder:'Ulixes/Notes',rootFolder:'Ulixes/Projects'},
    verifySettingsCurrent:vi.fn(),setGlobalExternalFolder:vi.fn(),t:(_:string,en:string)=>en,
  });
  return {plugin, createFolder};
}
it('creates a single vault folder and includes it in All',async()=>{
  const {plugin,createFolder}=setup('  素材  ');
  await plugin.createExternalFolderFromUi();
  expect(createFolder).toHaveBeenCalledWith('素材');
  expect(plugin.setGlobalExternalFolder).toHaveBeenCalledWith('素材',true);
});
it.each([null,'  ','DRAFTS','A/B','../Other','.obsidian','Ulixes','_Ulixes Filters','_Ulixes History','Trash','_assets'])('skips cancellation, duplicates and reserved names %s',async name=>{
  const {plugin,createFolder}=setup(name);
  await plugin.createExternalFolderFromUi();
  expect(createFolder).not.toHaveBeenCalled();
  expect(plugin.setGlobalExternalFolder).not.toHaveBeenCalled();
});
it('stops if the screen locked during the prompt',async()=>{
  const {plugin,createFolder}=setup('Research');
  plugin.verifySettingsCurrent.mockImplementation(()=>{plugin.lockEpoch=4});
  await plugin.createExternalFolderFromUi();
  expect(createFolder).not.toHaveBeenCalled();
});
