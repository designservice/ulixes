import { afterEach, expect, it, vi } from 'vitest';
import { Platform } from 'obsidian';
import { PrivateModal } from '../src/private-modal';
import { presentHistoryExport } from '../src/modals/history-result';
import * as prompts from '../src/modals/prompts';
import Plugin from '../src/main';

const t=(_:string,e:string)=>e;
const path='Ulixes/Notes/_exports/文稿 2.md';
const full='/tmp/demo vault/'+path;
const original={...Platform};
afterEach(()=>{
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Object.assign(Platform,original);
  Reflect.deleteProperty(Platform,'isMacOS');
});

function fixture() {
  Object.assign(Platform,{isDesktopApp:true,isMobile:false,isMacOS:true});
  const showItemInFolder=vi.fn();
  const requireHost=vi.fn(()=>({shell:{showItemInFolder}}));
  const getFullPath=vi.fn(()=>full);
  const app={ workspace:{ rootSplit:{doc:{defaultView:{require:requireHost}}}},
    vault:{adapter:{getFullPath},create:vi.fn(async()=>({path})),read:vi.fn(async()=> 'exported') } };
  const open=vi.spyOn(PrivateModal.prototype,'open');
  const present=(allowed=()=>true)=>presentHistoryExport(app as never,path,t,allowed);
  return {app,open,showItemInFolder,getFullPath,requireHost,present};
}

it('reveals the exact verified Mac file without the timed notice or a second dialog',async()=>{
  const {app,open,showItemInFolder,getFullPath,requireHost}=fixture();
  const plugin=new Plugin(app as never,{} as never) as any;
  Object.assign(plugin,{settings:{notesFolder:'Notes',language:'en'},lock:{isLocked:()=>false},
    history:{exportSheet:async()=>'exported'},repository:{findProjectRoot:()=>null,ensureFolder:vi.fn(),uniqueFilePath:()=>path}});
  const prompt=vi.spyOn(prompts,'promptForConfirmation').mockResolvedValue(true);
  const source={file:{basename:'Example'},expected:{}};
  await plugin.exportHistory(source);
  expect(prompt.mock.calls[0]?.[6]).toBeUndefined();
  expect(prompt.mock.calls[0]?.[2]).toMatch(/unencrypted/);
  expect(getFullPath).toHaveBeenCalledWith(path);
  expect(requireHost).toHaveBeenCalledWith('electron');
  expect(showItemInFolder).toHaveBeenCalledWith(full);
  expect(app.vault.read.mock.invocationCallOrder[0]).toBeLessThan(showItemInFolder.mock.invocationCallOrder[0]!);
  expect(open).not.toHaveBeenCalled();
  app.vault.read.mockResolvedValueOnce('damaged');
  await plugin.exportHistory(source);
  app.vault.read.mockImplementationOnce(async()=>{plugin.lockEpoch++;return 'exported';});
  await plugin.exportHistory(source);
  expect(showItemInFolder).toHaveBeenCalledTimes(1);
});

it('keeps the path selectable and offers copy when Finder fails',async()=>{
  const {present,open,showItemInFolder}=fixture();
  showItemInFolder.mockRejectedValue(new Error('host unavailable'));
  const writeText=vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator',{clipboard:{writeText}});
  let allowed=true;
  await present(()=>allowed);
  const dialog=open.mock.instances[0] as any;
  const [field,actions,status]=dialog.contentEl.children;
  expect(field.value).toBe(full);
  expect(field.attributes.has('readonly')).toBe(true);
  const copy=actions.children[0];
  copy.trigger('click');
  await Promise.resolve();
  expect(writeText).toHaveBeenCalledWith(full);
  expect(status.textContent).toBe('Path copied.');
  writeText.mockRejectedValueOnce(new Error('denied'));
  field.select=vi.fn();
  copy.trigger('click');
  await vi.waitFor(()=>expect(field.select).toHaveBeenCalled());
  allowed=false;
  copy.trigger('click');
  expect(writeText).toHaveBeenCalledTimes(2);
});

it('uses a stable vault-relative path on mobile and never loads Electron',async()=>{
  const {present,open,requireHost,getFullPath}=fixture();
  Object.assign(Platform,{isMobile:true,isDesktopApp:false});
  await present();
  const dialog=open.mock.instances[0] as any;
  expect(dialog.contentEl.children[0].value).toBe(path);
  expect(requireHost).not.toHaveBeenCalled();
  expect(getFullPath).not.toHaveBeenCalled();
});

it('does not reveal a path after locking or unloading',async()=>{
  const {present,open,requireHost}=fixture();
  await present(()=>false);
  expect(open).not.toHaveBeenCalled();
  expect(requireHost).not.toHaveBeenCalled();
});
