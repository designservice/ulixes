import {afterEach, expect, it, vi} from 'vitest';
import {Platform, TFile, WorkspaceLeaf, type Command} from 'obsidian';
import Plugin from '../src/main';
import {WriterLibraryView} from '../src/views/library-view';
import {QuickSearchModal} from '../src/modals/quick-search';
import {quickMatches, searchWhileCurrent} from '../src/quick-search';
import type {LibraryDocumentRecord} from '../src/types';

afterEach(()=>{Platform.isMobile=false;Reflect.deleteProperty(Platform,'isMacOS');vi.restoreAllMocks();});

function setup(){
  const app={workspace:{getLeavesOfType:()=>[]}};
  const plugin=new Plugin(app as never,{} as never) as any;
  const commands=new Map<string,Command>();
  Object.assign(plugin,{addCommand:(cmd:Command)=>commands.set(cmd.id,cmd),t:(_:string,en:string)=>en,
    projectMode:{getProjectRoot:()=> 'Projects/Book'},lock:{isLocked:()=>false}});
  plugin.registerCommands();
  return {plugin,commands};
}

it('registers quick open without claiming a default shortcut',()=>{
  expect(setup().commands.get('quick-search')).toMatchObject({name:'Quick Open'});
  expect(setup().commands.get('quick-search')?.hotkeys).toBeUndefined();
  Platform.isMobile=true;
  expect(setup().commands.has('quick-search')).toBe(false);
});

it('coalesces shortcuts during startup and discards an opening request even after lock and unlock',async()=>{
  const {plugin,commands}=setup();
  const openQuickSearch=vi.fn();
  plugin.activateProjectNavigator=vi.fn(async()=>({openQuickSearch}));
  commands.get('quick-search')!.callback!();
  commands.get('quick-search')!.callback!();
  expect(plugin.activateProjectNavigator).toHaveBeenCalledExactlyOnceWith('Projects/Book');
  plugin.cancelPrivateRequests();
  await Promise.resolve();
  expect(openQuickSearch).not.toHaveBeenCalled();
  await plugin.quickSearch();
  expect(openQuickSearch).toHaveBeenCalledOnce();
  plugin.lock.isLocked=()=>true;
  await plugin.quickSearch();
  expect(openQuickSearch).toHaveBeenCalledOnce();
});

it('refocuses the same search and closes it on a project change',()=>{
  const {plugin}=setup();
  plugin.settings={notesFolder:'Notes'};
  const view=new WriterLibraryView(new WorkspaceLeaf(),plugin) as any;
  const focus=vi.fn(),open=vi.fn(),close=vi.fn();
  const proto=QuickSearchModal.prototype as any;
  proto.open=function(){open();this.input={isConnected:true,focus};};
  proto.close=function(){close();this.onClose();};
  try {
    view.openQuickSearch();view.openQuickSearch();
    expect(open).toHaveBeenCalledOnce();
    expect(focus).toHaveBeenCalledOnce();
    view.syncProjectSession('Projects/A');
    expect(close).toHaveBeenCalledOnce();
    expect(view.searchDialog).toBeUndefined();
  } finally {delete proto.open;delete proto.close;}
});

it('cancels obsolete matching in a 50,000-sheet library and preserves the new query order',async()=>{
  const documents=Array.from({length:50000},(_,i)=>({file:new TFile('Notes/'+i+'.md'),groupPath:'Notes',
    title:'empty',excerpt:'',sheet:{hasExplicitTitle:true,keywords:[]}} as LibraryDocumentRecord));
  const source={documents,groups:[]};
  let count=0;
  const aborted=await searchWhileCurrent(source,'body:旧',()=>{count++;return '旧';},'Image',()=>count<100);
  expect(aborted).toBeNull();
  expect(count).toBeLessThan(135);
  const body=(row:LibraryDocumentRecord)=>row===documents.at(-1)?'新结果':'内容';
  const results=await searchWhileCurrent(source,'新结果',body,'Image',()=>true);
  expect(results).toHaveLength(1);
  expect(results).toEqual(quickMatches(source,'新结果',body));
});
