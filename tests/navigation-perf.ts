// Standalone CPU probe. Bundle via esbuild with obsidian aliased to tests/mocks/obsidian.ts.
import { TFile, TFolder, WorkspaceLeaf } from 'obsidian';
import Plugin from '../src/main';
import { NotesRepository } from '../src/notes/notes-repository';
import { WritingRepository } from '../src/repository';
import { WriterLibraryView } from '../src/views/library-view';
Object.assign(globalThis, {window:globalThis});

async function run() {
  const root = new TFolder('');
  const index = new Map<string,TFolder|TFile>();
  function add<T extends TFile|TFolder>(parent:TFolder, file:T) {
    file.parent=parent;
    parent.children.push(file);
    index.set(file.path,file);
    return file;
  }
  const notes=add(root,new TFolder('Notes'));
  const book=add(root,new TFolder('Projects/Book'));
  for (let i=0;i<100;i++) add(root,new TFolder('External'+i));
  const filters = [];
  for (let i=0;i<1000;i++) {
    const group=add(notes,new TFolder('Notes/G'+i));
    for (let j=0;j<20;j++) add(group,new TFile(group.path+'/'+j+'.md'));
    if (i%10===0) filters.push({group:group.path, project:null});
  }
  const files=Array.from({length:20},(_,i)=>add(book,new TFile(book.path+'/'+i+'.md')));
  const body='长篇稿件，今天是晴天。The sun is out.\n'.repeat(1200);
  let reads=0, lists=0, checksum=0;
  const app={
    vault:{getRoot:()=>root,getAbstractFileByPath:(p:string)=>index.get(p),
      cachedRead:async(f:TFile)=>{reads++;return '# '+f.basename+'\n'+body;}},
    metadataCache:{getFileCache:()=>({frontmatter:{}})},
    workspace:{iterateAllLeaves:()=>{}}
  };
  const plugin=new Plugin(app as never,{} as never) as any;
  plugin.settings={rootFolder:'Projects',notesFolder:'Notes'};
  plugin.t=(_:string,en:string)=>en;
  plugin.projectMode={isActive:()=>false};
  plugin.shortcuts={folders:()=>{lists++;return filters.filter(f=>f.project===null);}};
  const repo=plugin.repository=new WritingRepository(app as never,()=>plugin.settings);
  const library=plugin.notesRepository=new NotesRepository(app as never,()=> 'Notes',()=> 'Projects');
  const view=new WriterLibraryView(new WorkspaceLeaf(),plugin) as any;
  view.app=app;
  view.renderNoteGroupRow=()=>{checksum++;};
  view.renderFilters=(_:unknown,rows:unknown[])=>{checksum+=rows.length;};
  view.activateVisibleDocument=()=>{checksum++;return true;};
  plugin.statusBarItem={addClass:()=>{},removeClass:()=>{},style:{},setText:(s:string)=>{checksum+=s.length;},setAttribute:()=>{}};
  async function measure(name:string, task:()=>Promise<void>) {
    const times:number[]=[];
    for(let round=0;round<9;round++) {
      reads=lists=checksum=0;
      const start=performance.now();
      await task();
      if(round>=2) times.push(performance.now()-start);
    }
    console.log(name,times.sort((a,b)=>a-b)[3]!.toFixed(2),'ms',{reads,lists,checksum});
  }
  await measure('folder tree',async()=>{
    const groups=await library.listGroups('Notes',true);
    view.renderNoteTree({},groups,'Notes',0);
  });
  await measure('follow 20 Notes',async()=>{
    for (let i=0;i<20;i++) await view.followNote(index.get('Notes/G0/'+i+'.md'));
  });
  const rows = [...index.values()].filter(f=>f instanceof TFile && f.path.startsWith('Notes/'))
    .map(f=>({file:f,groupPath:f.parent!.path,order:0,title:f.name,documentType:'markdown'}));
  view.selectedGroupPath='Notes/G';
  const grouped = rows.map(row=>({...row,groupPath:row.groupPath.replace('Notes/','Notes/G/')}));
  await measure('20k grouped sort',async()=>{
    const ordered = view.sortNotesDocuments(grouped);
    checksum=ordered.length;
  });
  view.currentVisibleDocuments=rows;
  await measure('100 next checks',async()=>{
    for (let i=0;i<100;i++) checksum+=Number(view.stepSheet(rows[19000+i]!.file,1,true));
  });
  await repo.listDocuments(book.path,false,undefined,()=>true);
  await measure('20 project counters after list',async()=>{
    for (const file of files) await plugin.updateStatusBar(undefined,file);
  });
}
void run();
