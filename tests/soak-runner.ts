// Standalone Node soak. Bundle with esbuild, alias obsidian to tests/mocks/obsidian.ts.
// No file I/O, plugin instance, UI or vault. Duration in real seconds, optional seed.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { TFile } from 'obsidian';
import { SheetReadCache } from '../src/sheet-read-cache';
import { SheetVisits } from '../src/sheet-visits';
import { LibraryShortcuts } from '../src/library-shortcuts';
import { quickMatches } from '../src/quick-search';

const seconds=Number(process.argv[2]??300);
let seed=Number(process.argv[3]??1552);
const next=(n:number)=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)*n/4294967296)|0;
assert(Number.isFinite(seconds)&&seconds>0&&global.gc);
Object.assign(globalThis,{window:globalThis});
const memory=()=>{global.gc!();return +(process.memoryUsage().heapUsed/1048576).toFixed(2);};
async function run(){
  console.log({seconds,seed});
  const files=Array.from({length:2048},(_,i)=>new TFile('Notes/Book/'+i+'.md'));
  const index=new Map(files.map(f=>[f.path,f]));
  const ids=new WeakMap(files.map((f,i)=>[f,'item'+i]));
  let storage:unknown;
  const app={loadLocalStorage:()=>storage,saveLocalStorage:(_:string,v:unknown)=>{storage=structuredClone(v);},
    vault:{getAbstractFileByPath:(p:string)=>index.get(p),getMarkdownFiles:()=>files},
    metadataCache:{getFileCache:(f:TFile)=>({frontmatter:{'writer-id':ids.get(f)}})}};
  const shortcuts=new LibraryShortcuts(app as never,()=>true,()=>assert.fail('save failed'));
  const history=new SheetVisits();
  const cache=new SheetReadCache();
  const state=cache as any;
  let reads=0,cycles=0,lookups=0,changed=0;
  const versions=new Map(files.map(f=>[f,0]));
  const start=performance.now();
  let sample=0;
  const samples:number[]=[];
  do {
    const offset=next(files.length-256);
    const batch=files.slice(offset,offset+256);
    for(let i=0;i<8;i++){
      const f=batch[next(batch.length)]!;
      cache.invalidate(f.path);
      versions.set(f,++changed);
      if(next(12)===0) {
        const old=f.path;
        index.delete(old);
        f.path='Notes/Book/'+changed+'-new.md';
        index.set(f.path,f);
        shortcuts.move(old,f.path);
      }
      history.visit(f);
      shortcuts.remember(f);
    }
    shortcuts.recoverIfNeeded();
    const recent=shortcuts.opened();
    assert(recent.length<=50 && new Set(recent.map(r=>r.file)).size===recent.length);
    const rows=await cache.list(batch,f=>cache.read(f,async()=>{
      reads++;
      const title=ids.get(f)+' '+versions.get(f);
      return {file:f,title,keywords:[],sourceMarkdown:title+'汉字'.repeat(1900+next(1700))} as any;
    }));
    const documents=rows.map((r,i)=>{
      assert.equal(r.title,ids.get(batch[i]!)+' '+versions.get(batch[i]!));
      return {file:r.file,groupPath:'Notes/Book',title:r.title,excerpt:'',sheet:r} as any;
    });
    lookups+=documents.length;
    const matches=quickMatches({documents,groups:[]},'item',r=>r.sheet!.sourceMarkdown!);
    assert.equal(matches.length,documents.length);
    assert(state.ready.size<=768 && state.characters<=4000000 && !state.pending.size);
    assert((history as any).entries.length<=100);
    cycles++;
    const elapsed=(performance.now()-start)/1000;
    if(elapsed>=sample || elapsed>=seconds){
      const heap=memory();
      samples.push(heap);
      assert.equal([...state.ready.values()].reduce((n,x)=>n+x.sheet.sourceMarkdown.length,0),state.characters);
      console.log(JSON.stringify({s:+elapsed.toFixed(2),cycles,lookups,reads,changed,heapMiB:heap,ready:state.ready.size,chars:state.characters}));
      sample+=Math.max(1,seconds/12);
    }
    if(elapsed>=seconds) break;
    await sleep(14);
  } while(true);
  if(samples.length>=6) assert(samples.at(-1)!-samples[3]!<12,'retained heap grew over 12 MiB');
}
run().catch(e=>{console.error('state',seed,e);process.exitCode=1;});
