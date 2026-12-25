import Plugin from '../src/main';
import * as prompts from '../src/modals/prompts';
import { TFile, TFolder } from 'obsidian';

import { afterEach, expect, it, vi } from 'vitest';
const vault = '/mock/vault';
const t = (_zh: string, en: string) => en;
afterEach(() => vi.restoreAllMocks());

function exportFixture() {
  const book = new TFolder('Projects/Book');
  const file = new TFile('Projects/Book/A.md');
  const other = new TFile('Projects/Book/B.md');
  const executeCommandById = vi.fn(() => true);
  const draftBody = vi.fn(async () => ({body: 'Combined text',count: 2}));
  const reveal = vi.fn();
  const compile = vi.fn();
  const create = vi.fn();
  const current = vi.fn(() => ({file}));
  const plugin = new Plugin({} as never, {} as never) as any;
  Object.assign(plugin, {
    t, isOdysseyWritingFile: () => true, lock: {isLocked: () => false},
    app: {
      commands: {executeCommandById}, workspace: {getActiveViewOfType: current},
      vault: {create, adapter:{getBasePath: () => vault}, getAbstractFileByPath: (p:string) => p === book.path ? book : p === file.path ? file : null},
    },
    repository: {findProjectRoot: () => 'Projects/Book', isArchivedProjectRoot: () => false, draftBody, compile},
    openFile: vi.fn(), showMarkdownExport: reveal,
  });
  return {file,other,plugin,current,compile,create,executeCommandById,draftBody,reveal};
}

it('uses the current editor for PDF, never the editor from a later click', async () => {
  const {file,other,plugin,current,executeCommandById} = exportFixture();
  vi.spyOn(prompts, 'promptForExportFormat').mockResolvedValue({scope:'sheet',format:'pdf'});
  await plugin.exportWritingFile(file);
  expect(plugin.openFile).not.toHaveBeenCalled();
  expect(executeCommandById).toHaveBeenCalledWith('workspace:export-pdf');
  current.mockReturnValue({file:other});
  await plugin.exportWritingFile(file);
  expect(plugin.openFile).toHaveBeenCalledWith(file,undefined,'preview');
  expect(executeCommandById).toHaveBeenCalledOnce();
});

it('numbers vault copies before the whole project extension without changing plain ZIP names',async()=>{
  const { WritingRepository } = await import('../src/repository');
  const {plugin}=exportFixture();
  const taken=['Notes/Book.ulixes.zip','Notes/Book 2.ulixes.zip','Notes/Book.zip'];
  plugin.app.vault.getAbstractFileByPath=(path:string)=>taken.includes(path)?new TFile(path):null;
  const repo=new WritingRepository(plugin.app,()=>({rootFolder:'Projects'} as never));
  expect(repo.uniqueFilePath(taken[0]!)).toBe('Notes/Book 3.ulixes.zip');
  expect(repo.uniqueFilePath(taken[2]!)).toBe('Notes/Book 2.zip');
});
