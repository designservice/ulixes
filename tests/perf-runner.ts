// In-memory production code timings. Bundle as for soak-runner.ts. No vault or UI.
import { TFile, TFolder } from 'obsidian';
import { WritingRepository, deriveSheetDisplay } from '../src/repository';
import { quickMatches } from '../src/quick-search';
import { countWords } from '../src/utils';

Object.assign(globalThis,{window:globalThis});
async function run() {
  const folder = new TFolder('Writing/Novel/Chapters');
  const bodies = new Map<TFile,string>();
  let reads = 0;
  const paragraph = '夜深了，走到街角，蓝色霓虹灯下有人轻声说，明天早上出发。 Next stop 3.';
  for (let i=0;i<300;i++) {
    const f = new TFile(folder.path+'/'+i+'.md');
    f.parent = folder;
    folder.children.push(f);
    bodies.set(f, '# 第'+(i*37%300)+'章\n'+(paragraph+i+'\n').repeat(180));
  }
  const app = {
    vault:{getAbstractFileByPath:(p:string)=>p===folder.path?folder:null,
      cachedRead:async (f:TFile)=>{ reads++; return bodies.get(f)!; }},
    metadataCache:{getFileCache:()=>({frontmatter:{}})}
  };
  const repository = new WritingRepository(app as never,()=>({rootFolder:'Writing'} as never));
  const open = () => repository.listDocuments(folder.path,false,undefined,()=>true);
  const documents = Array.from({length:15000},(_,i)=>({
    file:new TFile('Notes/'+i+'.md'),groupPath:'Notes',title:'短篇故事 '+i,excerpt:paragraph+i,
    sheet:{keywords:['故事','旅行'],hasExplicitTitle:true,sourceMarkdown:'正文 '+i+' '+(i%100?'':'新港口')}
  } as any));
  const long = ('# 长篇\n'+(paragraph+'\n').repeat(1800));
  async function measure(name:string, task:()=>number|Promise<number>) {
    const times:number[]=[];
    let checksum=0;
    for(let round=0;round<8;round++) {
      const start=performance.now();
      checksum+=await task();
      if(round) times.push(performance.now()-start);
    }
    console.log(name, times.sort((a,b)=>a-b)[3]!.toFixed(2),'ms',checksum);
  }
  await measure('open',async()=>{
    repository.invalidateSheet(folder.path,true);
    return (await open()).reduce((n,d)=>n+d.words+d.title.length+d.excerpt.length,0);
  });
  await measure('reopen x20',async()=>{
    let n=0;
    for(let i=0;i<20;i++) n+=(await open()).length;
    return n;
  });
  await measure('query x3',()=>['新','新港','新港口'].reduce((n,q)=>
    n+quickMatches({documents,groups:[]},q,d=>d.sheet!.sourceMarkdown!).length,0));
  await measure('preview + count x20',()=>{
    let n=0;
    for(let i=0;i<20;i++){
      const text=long+i;
      n+=deriveSheetDisplay(text,'').excerpt.length+countWords(text);
    }
    return n;
  });
  console.log('reads',reads);
}
void run();
