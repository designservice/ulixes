import { Platform, type App } from 'obsidian';
import { historyFolder, localKey } from './storage-profile';
import { sha256Text, sheetId } from './sheet-model';
import { isObjectRecord } from './record';
import { createWriterId } from './utils';
import type { HistoryStore, Version } from './sheet-history';

// Ordinary vault files, separate from every legacy encrypted archive. No
// implicit migration, shared mutable index, remote edits or remote deletions.
export { historyFolder };
const setting = () => localKey('history-sharing-v3');
const deviceKey = () => localKey('history-device-v3');
const inventory = () => localKey('history-inventory-v1');
const receipt = (id:string) => localKey('history-seen-v3-' + id);
const limit = 64 * 1024 * 1024;
const format = 'ulixes-history-v3';
export const maxResumeBases = 4;
const labels = ['Mac','iPhone','Desktop','Mobile'];
const deviceLabel = () => Platform.isIosApp ? 'iPhone' : Platform.isMobile ? 'Mobile' : Platform.isMacOS ? 'Mac' : 'Desktop';
const supported = (key:string) => key.startsWith('id:') && !!sheetId(key.slice(3));
type Policy = { device:string };

async function decode(raw:string, id:string) {
  const obj:unknown = JSON.parse(raw);
  if (!isObjectRecord(obj) || obj.format !== format || obj.id !== id || !isObjectRecord(obj.data)
    || obj.check !== await sha256Text(JSON.stringify([format,id,obj.data]))) throw Error('Invalid record');
  const data = obj.data;
  if (typeof data.sheet !== 'string' || !supported(data.sheet) || typeof data.device !== 'string' || !sheetId(data.device)
    || typeof data.label !== 'string' || !labels.includes(data.label) || !isObjectRecord(data.version)) throw Error('Invalid record');
  const v = data.version;
  if (typeof v.id !== 'string' || !sheetId(v.id) || typeof v.name !== 'string' || v.name.length > 100
    || typeof v.body !== 'string' || typeof v.digest !== 'string' || v.digest !== await sha256Text(v.body)
    || typeof v.time !== 'number' || !Number.isFinite(new Date(v.time).getTime())
    || (v.kind !== 'auto' && v.kind !== 'manual' && v.kind !== 'before')
    || (v.base !== undefined && (typeof v.base !== 'string' || !/^[0-9a-f]{64}$/.test(v.base)))
    || (v.resumeBases !== undefined && (v.kind!=='auto' || !Array.isArray(v.resumeBases)
      || v.resumeBases.length>maxResumeBases || v.resumeBases.some(b=>typeof b!=='string'||!/^[0-9a-f]{64}$/.test(b))))) throw Error('Invalid version');
  if (v.resolves!==undefined && (v.kind!=='manual' || v.base!==undefined || v.conflict===true ||
      !Array.isArray(v.resolves) || v.resolves.length!==2 || v.resolves.some(ref=>!isObjectRecord(ref) ||
        !sheetId(ref.id) || ref.id===v.id || typeof ref.digest!=='string' || !/^[0-9a-f]{64}$/.test(ref.digest)) ||
      !isObjectRecord(v.resolves[0]) || !isObjectRecord(v.resolves[1]) || v.resolves[0].id===v.resolves[1].id)) throw Error('Invalid decision');
  const row:Version = {id:v.id,name:v.name,time:v.time,kind:v.kind,body:v.body,digest:v.digest,base:v.base,
    resumeBases:v.resumeBases,resolves:v.resolves,conflict:v.conflict===true,source:data.device,origin:data.label,shared:true};
  return {key:data.sheet,row,check:obj.check};
}

export class HistorySync {
  private readonly disk;
  private policy?:Policy;
  private device = '';
  private epoch = 0;
  private stopped = false;
  private timer?:number;
  private running?:Promise<void>;
  private followUp?:Promise<void>;
  private readonly pending = new Set<string>();
  // Receipts survive local history clearing. Store opaque IDs and verified
  // checks only. Never store draft text, file names or paths in this index.
  private readonly known = new Map<string,string>();
  private readonly invalid = new Set<string>();
  private readonly observed = new Map<string,string>();
  private dirty = false;
  private loaded = false;
  private cursor = 0;
  private scan = true;
  private announced = false;
  available = false;
  issue = false;
  get active() { return !!this.policy; }

  constructor(private app: App, private store:HistoryStore, private paused:()=>boolean,
    private changed:()=>void, private received:(key:string,review:string[]|undefined,row:Version)=>void,
    private protect:(rows:Version[])=>Version[]) {
    this.disk = app.vault.adapter;
    const saved:unknown = app.loadLocalStorage(setting());
    if (saved == null || saved === 'off') return;
    if (!isObjectRecord(saved) || !sheetId(saved.device)) throw Error('Invalid preference');
    this.device = sheetId(app.loadLocalStorage(deviceKey())) ?? '';
    if (!this.device || this.device!==saved.device) throw Error('Device unavailable');
    this.policy = {device:this.device};
  }

  private commit(policy?:Policy) {
    const value = policy ?? 'off';
    this.app.saveLocalStorage(setting(),value);
    if (JSON.stringify(this.app.loadLocalStorage(setting())) !== JSON.stringify(value)) throw Error('Storage unavailable');
    this.policy = policy;
  }

  enable() {
    if (this.active || this.paused() || this.stopped) return;
    const previous:unknown = this.app.loadLocalStorage(deviceKey());
    if (previous==null) this.app.saveLocalStorage(deviceKey(),createWriterId());
    this.device = sheetId(this.app.loadLocalStorage(deviceKey())) ?? '';
    if (!this.device) throw Error('Device unavailable');
    this.commit({device:this.device});
    this.resetPasses();
    this.changed();
    this.request();
  }

  disable() {
    if (!this.active || this.paused() || this.stopped) return;
    this.commit();
    this.lock();
    this.issue = false;
    this.changed();
  }

  private resetPasses() {
    this.epoch++;
    this.followUp=undefined;
    this.scan = true;
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = undefined;
  }
  lock() { this.resetPasses(); }
  dispose() { this.stopped=true; this.lock(); }

  mark(key:string,row:Version):Version {
    if (!this.policy || !supported(key) || row.shared || row.outbox) return row;
    return {...row, rollingUntil:undefined, outbox:{id:createWriterId()}};
  }

  request(key?:string) {
    if (key) this.pending.add(key);
    if (this.stopped || this.paused() || !this.policy || this.timer !== undefined) return;
    this.timer = window.setTimeout(()=>{
      this.timer=undefined;
      void this.sync();
    },350);
  }

  private guard(epoch:number) {
    if (this.stopped || this.paused() || epoch !== this.epoch) throw Error('History paused');
  }

  private async read(path:string) {
    const stat=await this.disk.stat(path);
    if (!stat || stat.type!=='file' || stat.size>limit) throw Error('Record unavailable');
    return this.disk.read(path);
  }

  private async append(path:string,text:string,epoch:number) {
    if (new TextEncoder().encode(text).length>limit) throw Error('Record too large');
    if (!await this.disk.exists(historyFolder)) {
      this.guard(epoch);
      await this.app.vault.createFolder(historyFolder);
    }
    if (!await this.disk.exists(path)) {
      this.guard(epoch);
      await this.app.vault.create(path,text);
    }
    this.guard(epoch);
    if (await this.read(path)!==text) throw Error('Write not verified');
    this.guard(epoch);
  }

  private loadInventory() {
    if (this.loaded) return;
    const data: unknown = this.app.loadLocalStorage(inventory());
    if (data != null) {
      if (!Array.isArray(data)) throw Error('History index unavailable');
      for (const pair of data) {
        if (!Array.isArray(pair) || !sheetId(pair[0]) || typeof pair[1] !== 'string'
          || !/^[a-f0-9]{64}$/.test(pair[1])) throw Error('History index unavailable');
        this.known.set(String(pair[0]),pair[1]);
      }
    }
    this.loaded=true;
  }

  private persistInventory() {
    if (!this.dirty) return;
    const data=Array.from(this.known);
    this.app.saveLocalStorage(inventory(),data);
    if (JSON.stringify(this.app.loadLocalStorage(inventory()))!==JSON.stringify(data)) throw Error('History index unavailable');
    this.dirty=false;
  }

  private remember(id:string,check:string) {
    this.app.saveLocalStorage(receipt(id),true);
    if (this.app.loadLocalStorage(receipt(id))!==true) throw Error('Receipt unavailable');
    if (!this.known.has(id)) { this.known.set(id,check); this.dirty=true; }
  }

  private async send(key:string,row:Version,epoch:number) {
    const id=row.outbox!.id;
    if (!sheetId(id) || !supported(key)) throw Error('Invalid local version');
    const version = {id:row.id,name:row.name,kind:row.kind,time:row.time,body:row.body,digest:row.digest,
      base:row.base,resumeBases:row.resumeBases,resolves:row.resolves,conflict:row.conflict===true};
    const data = {device:row.source || this.device,label:row.origin || deviceLabel(),sheet:key,version};
    const check=await sha256Text(JSON.stringify([format,id,data]));
    const text=JSON.stringify({format,id,data,check});
    await decode(text,id);
    this.guard(epoch);
    await this.append(historyFolder+'/v-'+id+'.json',text,epoch);
    this.remember(id,check);
    await this.store.change(key,rows=>{
      this.guard(epoch);
      return rows.map(v=>v.id===row.id && v.digest===row.digest && v.outbox?.id===id
        ? {...v,shared:true,outbox:undefined}:v);
    });
  }

  private async outgoing(epoch:number) {
    if (!this.announced) {
      await this.append(historyFolder+'/device-'+this.device+'.json',JSON.stringify({format,device:this.device}),epoch);
      this.announced=true;
    }
    if (this.scan) {
      await this.store.scan((key,rows)=>{
        if (supported(key) && rows.some(r=>!r.shared)) this.pending.add(key);
      });
      this.guard(epoch);
      this.scan=false;
    }
    let batch=0;
    for (const key of [...this.pending]) {
      this.guard(epoch);
      this.pending.delete(key);
      try {
        const rows=await this.store.change(key,current=>{
          this.guard(epoch);
          return current.map(row=>this.mark(key,row));
        });
        for (const row of rows) {
          if (!row.outbox) continue;
          if (batch>=24) { this.pending.add(key);this.request();return; }
          try { await this.send(key,row,epoch); batch++; }
          catch { this.guard(epoch); this.issue=true; this.pending.add(key); }
        }
      } catch { this.guard(epoch);this.issue=true;this.pending.add(key); }
    }
    this.guard(epoch);

  }

  private async receive(path:string,id:string,epoch:number) {
    const {key,row,check}=await decode(await this.read(path),id);
    this.guard(epoch);
    const expected=this.known.get(id);
    if (expected && expected!==check) throw Error('Shared version changed');
    if (expected || this.app.loadLocalStorage(receipt(id))===true || row.source===this.device) {
      if (!expected) this.remember(id,check);
      return;
    }
    let review: string[] | undefined;
    await this.store.change(key,rows=>{
      this.guard(epoch);
      const existing=rows.find(r=>r.id===row.id);
      if (existing) {
        if (existing.body!==row.body || existing.digest!==row.digest) throw Error('Version identity conflict');
        return rows;
      }
      const merged=[row,...rows].sort((a,b)=>b.time-a.time);
      const protectedRows=this.protect(merged);
      // Old imports on a new device are not a new incident. Only flag this
      // sheet when a local draft actually became protected on this device.
      const local=protectedRows.filter((v,i)=>v.conflict && !v.origin && !merged[i]?.conflict);
      if (local.length) review=[row.id,...local.map(v=>v.id)];
      return protectedRows;
    });
    this.guard(epoch);
    this.received(key,review,row);
    this.remember(id,check);
  }

  private async run(epoch:number) {
    const policy=this.policy;
    if (policy) {
      this.loadInventory();
      try { await this.outgoing(epoch); } catch { this.guard(epoch);this.issue=true; }
    }
    this.guard(epoch);
    const files=await this.disk.exists(historyFolder) ? (await this.disk.list(historyFolder)).files:[];
    this.guard(epoch);
    this.available=false;
    // A receipt documents an earlier transfer, not continued availability.
    // Report a missing file without recreating a deliberately removed copy.
    if (policy && this.known.size) {
      const listed = new Set(files);
      for (const id of this.known.keys()) {
        if (!listed.has(historyFolder+'/v-'+id+'.json')) { this.issue=true; break; }
      }
    }
    // Recheck changed records immediately and rotate through unchanged
    // ones to catch replacements that preserve both size and timestamp.
    const budget=Math.min(24,files.length);
    const start=this.cursor % Math.max(files.length,1);
    this.cursor=start+budget;
    for (const [i,path] of files.entries()) {
      if (!path.startsWith(historyFolder+'/')) continue;
      const name=path.slice(historyFolder.length+1);
      const item=/^v-([a-zA-Z0-9_-]{1,128})\.json$/.exec(name);
      if (!item && !/^device-[a-zA-Z0-9_-]{1,128}\.json$/.test(name)) continue;
      this.available=true;
      if (!policy) break;
      if (!item) continue;
      this.guard(epoch);
      const id=item[1]!;
      const file=this.app.vault.getAbstractFileByPath?.(path);
      const stat=file && 'stat' in file ? (file as import('obsidian').TFile).stat : null;
      const revision=stat ? stat.mtime+'/'+stat.size+'/'+stat.ctime : '';
      const rotate=(i-start+files.length)%files.length<budget;
      if (this.known.has(id) && !this.invalid.has(id) && !rotate && revision && this.observed.get(id)===revision) continue;
      try {
        await this.receive(path,id,epoch);
        this.guard(epoch);
        this.observed.set(id,revision);
        this.invalid.delete(id);
      } catch {this.guard(epoch);this.invalid.add(id);this.issue=true;}
    }
  }

  async sync():Promise<void> {
    if (this.stopped || this.paused()) return;
    // A pass already in progress may have taken both its outbox and folder
    // snapshots. Join one fresh pass, not the stale one. A lock invalidates
    // queued work even if we unlock before the current pass finishes.
    if (this.followUp) return this.followUp;
    const epoch=this.epoch;
    if (this.running) {
      this.followUp=this.running.then(async()=>{
        if (epoch!==this.epoch) return;
        this.followUp=undefined;
        await this.sync();
      });
      return this.followUp;
    }
    // This pass also covers requests still waiting for the debounce timer.
    if (this.timer!==undefined) window.clearTimeout(this.timer);
    this.timer=undefined;
    this.issue=false;
    this.running=this.run(epoch).catch(()=>{if(epoch===this.epoch)this.issue=true;})
      .finally(()=>{
        try {this.persistInventory();} catch {this.issue=true;}
        this.running=undefined;
        if(!this.stopped)this.changed();
      });
    return this.running;
  }
}
