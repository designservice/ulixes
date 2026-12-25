import {expect, it, vi} from 'vitest';
import {MarkdownView, TFile} from 'obsidian';
import Ulixes from '../src/main';

vi.mock('obsidian',async original=>({
  ...await original<typeof import('obsidian')>(),
  getFrontMatterInfo(text:string) {
    const m=text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    return {exists:!!m,frontmatter:m?.[1],contentStart:m?.[0].length??0};
  },
  parseYaml:(text:string)=>({'writer-id':text.match(/writer-id: (.*)/)?.[1]}),
}));

const blank='---\nwriter-id: sample-1\nodyssey-sheet-version: 1\n---\n\n';
function setup(path='Ulixes/Trash/sample.md') {
  const file=new TFile(path);
  const state={raw:blank,saved:blank,pinned:false,locked:false};
  const rootSplit={};
  const view=Object.assign(new MarkdownView(),{file,getViewData:()=>state.raw});
  const leaf:any={view,getRoot:()=>rootSplit,getViewState:()=>({pinned:state.pinned}),
    setViewState:vi.fn(async()=>{leaf.view={getViewType:()=>'empty'};})};
  const workspace={rootSplit,getMostRecentLeaf:()=>leaf,leftSplit:{collapsed:false},requestSaveLayout:vi.fn()};
  const vault={read:vi.fn(async()=>state.saved)};
  const plugin:any=new Ulixes({workspace,vault} as never,{} as never);
  Object.assign(plugin,{notesRepository:{trashPath:'Ulixes/Trash'},phoneRestoredPath:path,
    lock:{isLocked:()=>state.locked},lastWritingSheet:file});
  return {plugin,file,leaf,workspace,vault,state,run:()=>plugin.releaseDiscardedBlank(leaf,file)};
}
it('forgets only the restored tab of a saved, blank, discarded phone sheet',async()=>{
  const h=setup();
  await h.run();
  expect(h.leaf.setViewState).toHaveBeenCalledExactlyOnceWith({type:'empty'});
  expect(h.workspace.requestSaveLayout).toHaveBeenCalledOnce();
  expect(h.plugin.lastWritingSheet).toBeNull();
  expect(h.state.saved).toBe(blank);
});
it.each(['notes','nearby folder','pinned','locked','body','unidentified','dirty','navigation','other active tab','editor','unloading','opening','offline'])('keeps the tab when %s',async(reason)=>{
  const h=setup(reason==='notes'?'Ulixes/Notes/sample.md':reason==='nearby folder'?'Ulixes/Trash2/sample.md':undefined);
  if(reason==='pinned')h.state.pinned=true;
  if(reason==='locked')h.state.locked=true;
  if(reason==='body')h.state.raw=h.state.saved=blank+'Text';
  if(reason==='unidentified')h.state.raw=h.state.saved='---\nother: 1\n---\n';
  if(reason==='dirty')h.state.saved+='Remote edit';
  if(reason==='navigation')h.plugin.phoneRestoredPath=undefined;
  if(reason==='other active tab')h.workspace.getMostRecentLeaf=()=>null;
  if(reason==='editor')h.workspace.leftSplit.collapsed=true;
  if(reason==='unloading')h.plugin.unloading=true;
  if(reason==='opening')h.plugin.leafOpens.set(h.leaf,Promise.resolve());
  if(reason==='offline')h.vault.read.mockRejectedValueOnce(new Error('offline'));
  await h.run();
  expect(h.leaf.setViewState).not.toHaveBeenCalled();
  expect(h.workspace.requestSaveLayout).not.toHaveBeenCalled();
});
it.each(['edit','move','lock','pin','switch'])('rechecks %s during the disk read',async(reason)=>{
  const h=setup();
  h.vault.read.mockImplementationOnce(async()=>{
    if(reason==='edit')h.state.raw+='fresh typing';
    if(reason==='move')h.file.path='Ulixes/Notes/sample.md';
    if(reason==='lock')h.state.locked=true;
    if(reason==='pin')h.state.pinned=true;
    if(reason==='switch')h.leaf.view={};
    return blank;
  });
  await h.run();
  expect(h.vault.read).toHaveBeenCalledOnce();
  expect(h.leaf.setViewState).not.toHaveBeenCalled();
});
