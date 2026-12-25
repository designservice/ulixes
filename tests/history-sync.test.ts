import {expect, it} from 'vitest';
import {addVersion, protectBranches, type Version} from '../src/sheet-history';

it('never rotates conflict drafts, legacy pending or imported versions',()=>{
  const row:Version={kind:'auto',id:'a',name:'',time:0,body:'a',digest:'a',base:'original'};
  let rows=protectBranches([row,{...row,source:'phone',body:'b',id:'b',digest:'b'}]);
  rows.push({...row,base:undefined,id:'c',transfer:'waiting'},{...row,base:undefined,id:'d',origin:'Mac'});
  for(let i=0;i<100;i++) rows=addVersion(rows,{...row,base:undefined,id:String(i),body:String(i),time:i+1},{limit:5,minutes:0});
  expect(rows.filter(v=>v.conflict)).toHaveLength(2);
  expect(rows).toHaveLength(9);
});

it('classifies 20,000 same-base revisions without pairwise scans, matching the original rule on mixed histories',()=>{
  const base='b'.repeat(64);
  const rows:Version[]=Array.from({length:20000},(_,i)=>({id:String(i),name:'',body:'sample',time:i,base,kind:'auto',digest:String(i%251),source:'A'}));
  const start=performance.now();
  const result=protectBranches(rows);
  console.log('20k same-base history rows',Math.round(performance.now()-start),'ms');
  expect(result.every(r=>!r.conflict)).toBe(true);
  for(let i=0;i<130;i++){
    const row=rows[i]!;
    if(i%4===0)row.source=undefined;
    if(i%7===0)row.source='B';
    if(i%3===0)row.digest='same';
    if(i%5===0)row.kind='before';
    if(i%11===0)row.conflict=true;
    if(i%13===0)row.base='other';
  }
  for(const size of [3,16,31,127]){
    const list=rows.slice(0,size);
    const expected=list.map(r=>!!r.conflict||list.some(o=>o.kind!=='before'&&o.base!==o.digest&&o.base===r.base&&o.source!==r.source&&o.digest!==r.digest));
    expect(protectBranches(list).map(r=>!!r.conflict)).toEqual(expected);
  }
});

import {afterEach,beforeEach,vi} from 'vitest';
import {HistorySync,historyFolder} from '../src/history-sync';
import {sha256Text} from '../src/sheet-model';

const key='id:shared-draft';
async function version(id:string,body=id):Promise<Version>{
  return {id,name:id,time:100,body,digest:await sha256Text(body),kind:'auto',base:'a'.repeat(64)};
}
beforeEach(()=>vi.stubGlobal('window',{setTimeout:()=>1,clearTimeout:()=>{}}));
afterEach(()=>{vi.unstubAllGlobals();});

function device(files=new Map<string,string>()){
  let locked=false;
  const saved=new Map<string,unknown>(), versions=new Map<string,Version[]>();
  const adapter={
    exists:async(path:string)=>files.has(path),
    list:async()=>({files:Array.from(files.keys())}),
    stat:async(path:string)=>({type:'file',size:files.get(path)?.length}),
    read:vi.fn(async(path:string)=>files.get(path)),
  };
  const create=vi.fn(async(path:string,text:string)=>{
    if(files.has(path))throw Error('collision');
    files.set(path,text);
  });
  const app={loadLocalStorage:(k:string)=>saved.get(k),saveLocalStorage:(k:string,v:unknown)=>saved.set(k,v),
    vault:{adapter,create,createFolder:async(p:string)=>create(p,'')}};
  const store={
    scan:async(fn:(k:string,v:Version[])=>void)=>versions.forEach((v,k)=>fn(k,v)),
    change:async(k:string,f:(a:Version[])=>Version[])=>{
      const next=f(versions.get(k)??[]);versions.set(k,next);return next;
    },
  };
  const notify=vi.fn();
  const start=()=>new HistorySync(app as never,store as never,()=>locked,()=>{},notify,protectBranches);
  return {start,sync:start(),files,versions,notify,saved,adapter,create,
    paths:()=>Array.from(files.keys()).filter(p=>p.startsWith(historyFolder+'/v-')),
    rows:()=>versions.get(key)??[],lock:(v:boolean)=>{locked=v;}};
}

it('does not infer consent from legacy state or shared files, and catches up after a pause',async()=>{
  const a=device(),b=device(a.files);
  a.versions.set(key,[await version('old','以前的中文稿件')]);
  a.versions.set('path:private',[await version('unidentified')]);
  await a.sync.sync();
  expect(a.files.size).toBe(0);
  a.sync.enable();await a.sync.sync();
  expect(a.sync.issue).toBe(false);
  expect(a.paths()).toHaveLength(1);
  await b.sync.sync();
  expect(b.sync.available).toBe(true);
  expect(b.adapter.read).not.toHaveBeenCalled();
  expect(b.rows()).toHaveLength(0);
  b.sync.enable();await b.sync.sync();
  expect(b.rows()[0].body).toBe('以前的中文稿件');
  b.sync.disable();
  b.versions.set(key,[await version('offline'),...b.rows()]);
  await b.sync.sync();
  expect(a.paths()).toHaveLength(1);
  b.sync.enable();await b.sync.sync();await a.sync.sync();
  expect(a.paths()).toHaveLength(2);
  expect(a.rows().map(v=>v.conflict)).toEqual([true,true]);
  expect(b.rows().some(v=>v.shared&&v.id==='offline')).toBe(true);
  await b.start().sync();
  expect(a.paths()).toHaveLength(2);
  expect(b.notify).toHaveBeenCalledTimes(1);
});
it('batches existing versions and does not echo imported records or resurrect local removals',async()=>{
  const a=device(),b=device(a.files);
  a.versions.set(key,await Promise.all(Array.from({length:51},(_,i)=>version('v'+i))));
  a.sync.enable();
  for(const count of [24,48,51]){await a.sync.sync();expect(a.paths()).toHaveLength(count);}
  b.sync.enable();await b.sync.sync();
  expect(b.rows().length).toBe(51);
  b.versions.clear();await b.start().sync();await a.sync.sync();
  expect(b.rows()).toHaveLength(0);
  expect(a.paths()).toHaveLength(51);
  expect(a.rows()).toHaveLength(51);
});
it('retries incomplete incoming files and rejects changed text, without discarding local work',async()=>{
  const a=device(),b=device(a.files);
  a.versions.set(key,[await version('draft')]);
  b.versions.set(key,[await version('pending')]);
  a.sync.enable();await a.sync.sync();
  const path=a.paths()[0],raw=a.files.get(path)!;
  b.sync.enable();
  for(const invalid of ['{',raw.replace('"body":"draft"','"body":"else"')]){
    a.files.set(path,invalid);
    await b.sync.sync();
    expect(b.sync.issue).toBe(true);
    expect(b.rows().map(r=>r.id)).toEqual(['pending']);
  }
  a.files.set(path,raw);
  await b.sync.sync();expect(b.sync.issue).toBe(false);expect(b.rows()).toHaveLength(2);
});
it('will not overwrite a colliding file or acknowledge a failed write',async()=>{
  const a=device();
  a.sync.enable();
  const v=a.sync.mark(key,await version('pending'));
  const path=historyFolder+'/v-'+v.outbox!.id+'.json';
  a.files.set(path,'untouched');
  a.versions.set(key,[v]);
  await a.sync.sync();
  expect(a.files.get(path)).toBe('untouched');
  expect(a.rows()[0].outbox).toEqual(v.outbox);
  expect(a.sync.issue).toBe(true);
  a.files.delete(path);await a.start().sync();
  expect(a.rows()[0].shared).toBe(true);
  expect(a.paths()).toHaveLength(1);
});
it('pauses before any uncommitted write on lock and safely resumes on restart',async()=>{
  const a=device();
  a.sync.enable();
  await a.sync.sync();
  const row=a.sync.mark(key,await version('pending'));
  a.versions.set(key,[row]);a.sync.request(key);
  const running=a.sync.sync();
  a.lock(true);a.sync.lock();
  await running;expect(a.paths()).toHaveLength(0);
  a.lock(false);await a.start().sync();
  expect(a.paths()).toHaveLength(1);
  expect(a.rows()[0].shared).toBe(true);
});
it('keeps both devices independent on mismatched versions with the same ID',async()=>{
  const a=device(),b=device(a.files);
  a.versions.set(key,[await version('same','A')]);
  b.versions.set(key,[await version('same','B')]);
  a.sync.enable();await a.sync.sync();b.sync.enable();await b.sync.sync();
  expect(b.sync.issue).toBe(true);
  expect(b.rows().map(r=>r.body)).toEqual(['B']);
  expect(a.rows().map(r=>r.body)).toEqual(['A']);
});
it('a batch of unavailable files does not block other sheets',async()=>{
  const a=device();a.sync.enable();
  const drafts=await Promise.all(Array.from({length:25},(_,i)=>version('bad'+i)));
  a.versions.set(key,drafts.map(row=>({...row,digest:'damaged'})));
  a.versions.set('id:next',[await version('good')]);
  await a.sync.sync();
  expect(a.sync.issue).toBe(true);
  expect(a.paths()).toHaveLength(1);
  expect(a.versions.get('id:next')![0].shared).toBe(true);
  expect(a.rows()).toHaveLength(25);
});

it('reports a missing shared version without republishing it',async()=>{
  const a=device();a.versions.set(key,[await version('previous')]);
  a.sync.enable();await a.sync.sync();const path=a.paths()[0]!;
  expect(path).toBeTruthy();a.files.delete(path);await a.sync.sync();
  expect(a.sync.issue).toBe(true);
  expect(a.paths()).toHaveLength(0);
  expect(a.rows()[0]?.body).toBe('previous');
});

it.each(['sent','received'])('checks missing and changed %s files across restart without replaying local removals',async side=>{
  const a=device(), b=device(a.files);
  a.versions.set(key,[await version('saved','Draft')]);
  a.sync.enable();await a.sync.sync();b.sync.enable();await b.sync.sync();
  const d=side==='sent'?a:b,path=a.paths()[0]!,original=a.files.get(path)!;
  a.files.set(path,original.replace('Draft','Other'));
  await d.sync.sync(); expect(d.sync.issue).toBe(true);
  a.files.delete(path);
  const restarted=d.start();await restarted.sync();
  expect(restarted.issue).toBe(true);expect(a.paths()).toHaveLength(0);
  d.versions.clear();a.files.set(path,'{"broken":');
  await restarted.sync();expect(restarted.issue).toBe(true);
  a.files.set(path,original);await restarted.sync();
  expect(restarted.issue).toBe(false);expect(d.rows()).toEqual([]);
});

it('replays a request received while the previous file listing is in flight',async()=>{
  vi.useFakeTimers();
  vi.stubGlobal('window',{setTimeout,clearTimeout});
  const a=device(),b=device(a.files);
  try {
    a.sync.enable();b.sync.enable();
    await vi.advanceTimersByTimeAsync(400);
    await a.sync.sync();await b.sync.sync();
    let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    const list=vi.spyOn(a.adapter,'list').mockImplementationOnce(async()=>{
      const files=[...a.files.keys()];
      await gate;
      return {files};
    });
    const slow=a.sync.sync();
    await vi.waitFor(()=>expect(list).toHaveBeenCalledOnce());
    b.versions.set(key,[await version('new-last-edit')]);
    b.sync.request(key);
    await b.sync.sync();
    a.sync.request();a.sync.request();
    await vi.advanceTimersByTimeAsync(500);
    release();await slow;
    expect(a.rows()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(()=>expect(a.rows()[0]?.id).toBe('new-last-edit'));
    expect(list).toHaveBeenCalledTimes(2);
  } finally {
    a.sync.dispose();b.sync.dispose();vi.useRealTimers();
  }
});

// Freeze a pass after its outgoing batch and directory snapshot are fixed.
// An overlapping caller must wait for a fresh pass, even with timers stopped.
async function holdListing(d:ReturnType<typeof device>){
  let started!:()=>void,release!:()=>void;
  const ready=new Promise<void>(resolve=>{started=resolve;});
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const list=vi.spyOn(d.adapter,'list').mockImplementationOnce(async()=>{
    const files=[...d.files.keys()];
    started();
    await gate;
    return {files};
  });
  const first=d.sync.sync();
  await ready;
  return {first,release,list};
}

it('publishes a late edit before overlapping sync calls finish, with one follow-up',async()=>{
  const mac=device(),phone=device(mac.files);
  mac.sync.enable();phone.sync.enable();
  await mac.sync.sync();await phone.sync.sync();
  const pass=await holdListing(mac);
  mac.versions.set(key,[await version('late-edit')]);
  mac.sync.request(key);
  const waiting=Array.from({length:8},()=>mac.sync.sync());
  expect(pass.list).toHaveBeenCalledOnce();
  pass.release();
  await Promise.all([pass.first,...waiting]);
  await phone.sync.sync();
  expect(phone.rows().map(v=>v.id)).toEqual(['late-edit']);
  expect(pass.list).toHaveBeenCalledTimes(2);
  expect(mac.paths()).toHaveLength(1);
});

it('includes records arriving after a phone scan started before the next sync resolves',async()=>{
  const mac=device(),phone=device(mac.files);
  mac.sync.enable();phone.sync.enable();
  await mac.sync.sync();await phone.sync.sync();
  const pass=await holdListing(phone);
  mac.versions.set(key,[await version('arrived')]);
  mac.sync.request(key);
  await mac.sync.sync();
  const next=phone.sync.sync();
  pass.release();
  await next;
  expect(phone.rows().map(v=>v.id)).toEqual(['arrived']);
  expect(phone.notify).toHaveBeenCalledOnce();
  expect(pass.list).toHaveBeenCalledTimes(2);
});

it.each(['lock','disable','dispose'] as const)('cancels queued passes on %s',async action=>{
  const mac=device();
  mac.sync.enable();
  await mac.sync.sync();
  const pass=await holdListing(mac);
  mac.versions.set(key,[await version('local-only')]);
  mac.sync.request(key);
  const next=mac.sync.sync();
  mac.sync[action]();
  pass.release();
  await Promise.all([pass.first,next]);
  expect(pass.list).toHaveBeenCalledOnce();
  expect(mac.paths()).toHaveLength(0);
});

it('does not debounce twice when a notification matures during a slow scan',async()=>{
  vi.useFakeTimers();
  vi.stubGlobal('window',{setTimeout,clearTimeout});
  const phone=device();
  try {
    phone.sync.enable();
    await phone.sync.sync();
    const pass=await holdListing(phone);
    phone.sync.request();
    await vi.advanceTimersByTimeAsync(350);
    expect(pass.list).toHaveBeenCalledOnce();
    pass.release();
    await pass.first;
    await vi.advanceTimersByTimeAsync(0);
    expect(pass.list).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(500);
    expect(pass.list).toHaveBeenCalledTimes(2);
  } finally {
    phone.sync.dispose();vi.useRealTimers();
  }
});

it('does not lose a new request when sharing is restarted during a queued scan',async()=>{
  const mac=device();
  mac.sync.enable();
  await mac.sync.sync();
  const pass=await holdListing(mac);
  const old=mac.sync.sync();
  mac.sync.disable();
  mac.versions.set(key,[await version('on-restart')]);
  mac.sync.enable();
  const fresh=mac.sync.sync();
  pass.release();
  await Promise.all([pass.first,old,fresh]);
  expect(mac.paths()).toHaveLength(1);
  expect(pass.list).toHaveBeenCalledTimes(2);
});
