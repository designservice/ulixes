import { TFile, type App } from 'obsidian';
import { currentFilters, localKey } from './storage-profile';
import { createWriterId } from './utils';
import { sha256Text, sheetId } from './sheet-model';
import { isObjectRecord } from './record';
import { DEFAULT_SETTINGS, type ManuscriptStudioSettings as Settings } from './types';
import { distinctThemeNames, themeNameLimit, type UlyssesThemePreset as Theme } from './themes/ulysses-theme';

// Use an already reserved namespace. The filter store reads only direct children.
// Every device owns exactly one document. No shared writer, clock or delete pass.
export const preferenceFolder = currentFilters + '/Preferences';
const format = 'ulixes-writing-v1';
const storage = () => localKey(format);
const maxBytes = 2 * 1024 * 1024;
const keys = ['editorTheme','manuscriptLight','focusLineWidth','defaultGoalWords','writingFont','writingSpacing'] as const;
const themeKey = (id:string) => 'theme/' + id;
const same = (a:unknown,b:unknown) => JSON.stringify(a) === JSON.stringify(b);
const builtin = (id:string) => id === 'simple' || id === 'freestraction';
const themeId = (id:string) => /^(?:ulysses-|ulixes-custom-)[\p{L}\p{N}_-]{1,512}$/u.test(id);
type Revision = {key:string; value:unknown; n:number; device:string; origin?:string};
type Ledger = {
  device:string; entries:Revision[]; published?:string; publishing?:string; previous?:string[];
  // Local only. A remote merge does not rewrite the plugin settings file.
  disk?:[string,unknown][];
  originals?:Theme[];
};
type Guard = () => boolean;
type PresetGuard = (value:unknown) => value is Theme;

function snapshot(settings:Settings,detach=false) {
  const state = new Map<string,unknown>();
  for (const key of keys) state.set(key,settings[key] ?? DEFAULT_SETTINGS[key]);
  for (const theme of settings.importedThemes) state.set(themeKey(theme.id),detach ? JSON.parse(JSON.stringify(theme)) as Theme : theme);
  return state;
}

function validTheme(theme:Theme) {
  const color = (s:unknown) => typeof s === 'string' && /^(?:#[a-f\d]{6}|rgba\([\d., ]{1,48}\))$/i.test(s);
  if (!theme.displayName.trim() || theme.displayName.length > themeNameLimit
    || Object.keys(theme).some(k=>!['id','displayName','sourceVersion','light','dark'].includes(k))
    || (theme.sourceVersion!=null && typeof theme.sourceVersion!=='string')) return false;
  for (const mode of [theme.light,theme.dark]) {
    if (!color(mode.background) || !color(mode.foreground)) return false;
    for (const [name,style] of Object.entries({...mode,...mode.headings})) {
      if (['background','foreground','headings'].includes(name)) continue;
      if (!isObjectRecord(style) || !color(style.text) || (style.tag != null && !color(style.tag))
        || (style.highlight != null && !color(style.highlight)) || !Array.isArray(style.traits)
        || !style.traits.every(t=>typeof t === 'string' && t.length <= 64)) return false;
    }
  }
  return true;
}

function validValue(key:string,value:unknown,preset:PresetGuard) {
  switch (key) {
    case 'writingFont': return ['default','serif','sans','mono'].some(v=>v===value);
    case 'writingSpacing': return ['default','compact','loose'].some(v=>v===value);
    case 'manuscriptLight': return typeof value === 'boolean';
    case 'focusLineWidth': return typeof value === 'number' && Number.isInteger(value) && value>=560 && value<=980;
    case 'defaultGoalWords': return typeof value === 'number' && Number.isSafeInteger(value) && value>=0;
    case 'editorTheme': return typeof value === 'string' && (builtin(value) || themeId(value));
    default: return key.startsWith('theme/') && themeId(key.slice(6))
      && (value === null || (preset(value) && key === themeKey(value.id) && validTheme(value)));
  }
}

function entries(raw:unknown,preset:PresetGuard,owner?:string,skipTheme?:()=>void):Revision[] {
  const result:Revision[] = [];
  if (!Array.isArray(raw) || raw.length>4096) throw Error('Bad preferences');
  const seen = new Set<string>();
  for (const item of raw as unknown[]) {
    if (!isObjectRecord(item) || typeof item.n !== 'number' || !Number.isSafeInteger(item.n) || item.n<1 || item.n>1e12
      || (item.origin!=null && !sheetId(item.origin)) || !sheetId(item.device) || (owner && item.device!==owner) || typeof item.key!=='string'
      || seen.has(item.key)) throw Error('Bad preference');
    seen.add(item.key);
    if (!validValue(item.key,item.value,preset)) {
      if (!skipTheme || !item.key.startsWith('theme/')) throw Error('Bad preference');
      skipTheme();
      continue;
    }
    result.push(item as Revision);
  }
  return result;
}

// A counter per field and per preset lets independent offline edits coexist.
// Equal revisions from different devices use the same stable tie break everywhere.
function merge(table:Map<string,Revision>,items:Revision[]) {
  for (const item of items) {
    const prior = table.get(item.key);
    if (!prior || prior.n<item.n || (prior.n===item.n && prior.device<item.device)) table.set(item.key,item);
  }
}

// Preserve the original publisher when a second device edits a shared preset.
// Older entries have no ancestry, so keep distinct publishers conservatively.
function revision(key:string,value:unknown,device:string,prior?:Revision):Revision {
  const next:Revision={key,value,n:(prior?.n ?? 0)+1,device};
  if (key.startsWith('theme/') && value!==null) next.origin=prior?.origin ?? prior?.device ?? device;
  return next;
}

export class WritingSync {
  private ledger:Ledger;
  private baseline:Map<string,unknown>;
  private diskState:Map<string,unknown>;
  private running?:Promise<void>;
  private timer?:number;
  private stopped = false;
  private warned = false;
  private pending?: Ledger;
  private readonly stamps = new Map<string,string>();

  constructor(private app:App, private settings:Settings, private preset:PresetGuard,
      private allowed:Guard, private changed:()=>void, private warn:(unverified?:boolean)=>void,
      hasFile = !same([...snapshot(settings)],[...snapshot(DEFAULT_SETTINGS)])) {
    this.diskState = this.baseline = snapshot(settings,true);
    const saved:unknown = app.loadLocalStorage(storage());
    if (saved == null) this.ledger = {device:createWriterId(),entries:[]};
    else {
      if (!isObjectRecord(saved) || !sheetId(saved.device) || (saved.published!=null
          && (typeof saved.published!=='string' || !/^[a-f0-9]{64}$/.test(saved.published)))) throw Error('Bad local preferences');
      const previous = Array.isArray(saved.previous) ? saved.previous.filter((x):x is string=>
        typeof x==='string' && /^[a-f0-9]{64}$/.test(x)).slice(-32) : [];
      const originals = Array.isArray(saved.originals) ? saved.originals.filter(preset) : [];
      this.ledger = {device:String(saved.device),entries:entries(saved.entries,preset),
        published:saved.published as string|undefined,previous,originals,
        publishing:typeof saved.publishing==='string' && /^[a-f0-9]{64}$/.test(saved.publishing) ? saved.publishing : undefined};
      const table = new Map(this.ledger.entries.map(item=>[item.key,item]));
      const known = Array.isArray(saved.disk);
      const expected = new Map(known ? saved.disk as [string,unknown][] : []);
      // If saveData succeeded but storage was full, the settings file is the
      // durable retry record. Compare against the last disk view, not the
      // last applied (possibly remote) version. Never infer a removal from
      // a missing file, a filtered-out preset or an older format.
      if (hasFile) for (const [key,value] of this.diskState) {
        const prior = table.get(key);
        if (!prior || same(prior.value,value) || !validValue(key,value,preset)) continue;
        if (prior.value===null && key.startsWith('theme/')) continue;
        if (!known) {
          if (key.startsWith('theme/') && prior.value!==null) {
            this.keepBoth(table,value as Theme,originals,createWriterId(),true);
          }
          continue;
        }
        if (same(value,expected.has(key) ? expected.get(key) : prior.value)) continue;
        if (key.startsWith('theme/') && prior.value!==null) originals.push(prior.value as Theme);
        table.set(key,revision(key,value,this.ledger.device,prior));
      }
      if (hasFile) {
        for (const receipt of this.removals()) {
          const key=themeKey(receipt.id), prior=table.get(key);
          if (!this.diskState.has(key) && prior?.value && prior.device===receipt.owner && prior.n===receipt.n) {
            table.set(key,revision(key,null,this.ledger.device,prior));
          }
        }
      }
      this.ledger.entries = [...table.values()];
      this.pending = this.ledger;
      this.apply();
    }
  }

  // The confirmation travels in the same saveData write as the removal.
  // Never infer deletion just because a preset is absent on disk.
  private removals() {
    const data=this.settings.themeRemovals;
    if (data?.device!==this.ledger.device || !Array.isArray(data.items) || data.items.length>4096) return [];
    return data.items.filter(item=>item && typeof item.id==='string' && themeId(item.id)
      && sheetId(item.owner) && Number.isSafeInteger(item.n) && item.n>0);
  }

  recordRemoval(id:string) {
    const table=new Map(this.ledger.entries.map(r=>[r.key,r]));
    const prior=table.get(themeKey(id));
    if (!prior?.value) return;
    const items=this.removals().filter(item=>{
      const row=table.get(themeKey(item.id));
      return item.id!==id && row?.value && row.n===item.n && row.device===item.owner;
    });
    items.push({id,n:prior.n,owner:prior.device});
    this.settings.themeRemovals={device:this.ledger.device,items};
  }

  // Keep the pre-migration palette in device storage. A tombstone for a
  // previously resolved copy wins over a delayed copy of the same conflict.
  private keepBoth(table:Map<string,Revision>,theme:Theme,originals:Theme[],suffix:string,selected:boolean) {
    const id = (theme.id.startsWith('ulysses-') ? 'ulysses-' : 'ulixes-custom-') + suffix;
    const key = themeKey(id);
    const {device} = this.ledger;
    if (!table.has(key)) table.set(key,{key,value:{...theme,id},n:1,device,origin:suffix});
    if (!originals.some(item=>same(item,theme))) originals.push(theme);
    if (selected && this.settings.editorTheme===theme.id && table.get(key)?.value) {
      const n = (table.get('editorTheme')?.n ?? 0)+1;
      table.set('editorTheme',{key:'editorTheme',value:id,n,device});
    }
  }

  matchesExternal(before:unknown,after:unknown):boolean {
    if (!isObjectRecord(before) || !isObjectRecord(after)) return false;
    for (const key of new Set([...Object.keys(before),...Object.keys(after)])) {
      if (same(before[key],after[key])) continue;
      if (key==='importedThemes') {
        if (!same(this.settings.importedThemes,after[key])) return false;
      } else {
        const pref = keys.find(k=>k===key);
        if (!pref || after[key]!==this.settings[pref]) return false;
      }
    }
    return same([...snapshot(this.settings)],[...this.baseline]);
  }

  private store(next:Ledger) {
    // Store only differences. Ordinary local edits need no second copy.
    const disk:[string,unknown][] = [];
    for (const {key,value} of next.entries) {
      const local = this.diskState.get(key) ?? null;
      if (!same(local,value)) disk.push([key,local]);
    }
    next = {...next,disk};
    if (!this.pending && same(this.ledger,next)) return;
    const encoded = JSON.stringify(next);
    if (next.entries.length>4096 || new TextEncoder().encode(encoded).length>maxBytes) throw Error('Preferences too large');
    this.app.saveLocalStorage(storage(),next);
    if (JSON.stringify(this.app.loadLocalStorage(storage()))!==encoded) throw Error('Storage unavailable');
    this.ledger = next;
    this.pending = undefined;
  }

  private issue(unverified=false) {
    if (!this.warned && !this.stopped) this.warn(unverified);
    this.warned = true;
  }

  // Called only after saveData succeeds, with the exact serialized snapshot.
  // A failed upload cannot roll back an already accepted local save.
  committed(saved:Settings) {
    if (this.stopped) return;
    const current = snapshot(saved);
    const table = new Map((this.pending ?? this.ledger).entries.map(item=>[item.key,item]));
    let dirty = !!this.pending || !same([...this.diskState],[...current]);
    this.diskState = current;
    for (const key of new Set([...current.keys(),...this.baseline.keys()])) {
      const value = current.get(key) ?? null;
      if (same(this.baseline.get(key),value)) continue;
      dirty = true;
      if (!validValue(key,value,this.preset)) { this.issue(); continue; }
      table.set(key,revision(key,value,this.ledger.device,table.get(key)));
    }
    if (!dirty) return;
    try {
      this.pending = {...this.ledger,entries:[...table.values()]};
      this.baseline = current;
      this.store(this.pending);
      this.request();
    } catch { this.issue(); }
  }

  request() {
    if (this.timer!==undefined || this.stopped) return;
    this.timer = window.setTimeout(()=>{
      this.timer=undefined;
      void this.sync();
    },300);
  }

  dispose() {
    this.stopped=true;
    if (this.timer!==undefined) window.clearTimeout(this.timer);
  }

  private apply() {
    const s = this.settings;
    const themes = new Map(s.importedThemes.map(theme=>[theme.id,theme]));
    const previous = snapshot(s);
    let selected = s.editorTheme;
    for (const {key,value} of this.ledger.entries) {
      if (key.startsWith('theme/')) {
        const existing = themes.get(key.slice(6));
        if (existing && !validValue(key,existing,this.preset)) continue;
        if (value===null) themes.delete(key.slice(6));
        else themes.set(key.slice(6),JSON.parse(JSON.stringify(value)) as Theme);
      } else if (key==='editorTheme') selected = String(value);
      else if (keys.some(k=>k===key)) Object.assign(s,{[key]:value});
    }
    const next = distinctThemeNames([...themes.values()]);
    if (!same(next,s.importedThemes)) s.importedThemes = next;
    // A selection may arrive before its preset. Keep the current theme until then.
    if (builtin(selected) || themes.has(selected)) s.editorTheme=selected;
    else if (!builtin(s.editorTheme) && !themes.has(s.editorTheme)) s.editorTheme='freestraction';
    this.baseline = snapshot(s,true);
    return !same([...previous],[...this.baseline]);
  }

  sync(force=true):Promise<void> {
    if (this.stopped || !this.allowed()) return Promise.resolve();
    if (this.running) return this.running;
    this.running = this.run(force).catch(()=>{if (this.allowed()) this.issue();})
      .finally(()=>{this.running=undefined;});
    return this.running;
  }

  private async run(force:boolean) {
    if (this.pending) this.store(this.pending);
    const {vault} = this.app;
    const disk = vault.adapter;
    const {device} = this.ledger;
    const usable = () => !this.stopped && this.allowed();
    const pathFor = (id:string) => preferenceFolder+'/p-'+id+'.json';
    const target = pathFor(device);
    const folder = await disk.exists(preferenceFolder);
    const paths = folder ? (await disk.list(preferenceFolder)).files : [];
    const received:Revision[]=[];
    const stamps = new Map<string,string>();
    let failed=false;
    for (const path of paths) {
      if (!usable()) return;
      const id = sheetId(path.slice(preferenceFolder.length+3,-5));
      if (!id || id===device || path!==pathFor(id)) continue;
      try {
        const stat = await disk.stat(path);
        if (!stat || stat.type!=='file' || stat.size>maxBytes) throw Error('Unavailable');
        const stamp = stat.mtime+'/'+stat.size;
        if (!force && this.stamps.get(id)===stamp) continue;
        const raw:unknown = JSON.parse(await disk.read(path));
        if (!isObjectRecord(raw) || raw.format!==format || raw.device!==id
          || raw.check!==await sha256Text(JSON.stringify([format,id,raw.entries]))) throw Error('Damaged preferences');
        received.push(...entries(raw.entries,this.preset,id,()=>{failed=true;}));
        stamps.set(id,stamp);
      } catch { failed=true; }
    }
    if (!usable() || !same([...snapshot(this.settings)],[...this.baseline])) return;
    if (this.pending) this.store(this.pending);
    const table = new Map(this.ledger.entries.map(item=>[item.key,item]));
    const tracked = new Set(table.keys());
    const start = this.ledger;
    const originals = [...(start.originals ?? [])];
    merge(table,received);
    // Offline presets can share a legacy ID, even after several saves, without an
    // edit history. All peers derive the same copy ID for the losing preset.
    const conflicts = new Map<string,Theme>();
    for (const item of [...start.entries,...received]) {
      const winner = table.get(item.key);
      if (!item.key.startsWith('theme/') || !item.value || !winner ||
          (winner.origin ?? winner.device)===(item.origin ?? item.device) ||
          !winner.value || winner.device===item.device || same(winner.value,item.value)) continue;
      conflicts.set(JSON.stringify(item.value),item.value as Theme);
    }
    for (const [key,value] of this.baseline) {
      const remote = table.get(key);
      if (key.startsWith('theme/') && remote?.value===null && !tracked.has(key) &&
          validValue(key,value,this.preset)) originals.push(value as Theme);
      if (key.startsWith('theme/') && remote?.value && !tracked.has(key)
          && !same(value,remote.value) && validValue(key,value,this.preset)) {
        conflicts.set(JSON.stringify(value),value as Theme);
      }
    }
    for (const [raw,theme] of conflicts) {
      const suffix = await sha256Text(raw);
      if (!usable() || this.pending || start!==this.ledger || !same([...snapshot(this.settings)],[...this.baseline])) return;
      this.keepBoth(table,theme,originals,suffix,same(this.baseline.get(themeKey(theme.id)),theme));
    }
    // Bootstrap existing customizations once. A new device's defaults must
    // never reset another device's theme or writing choices.
    const defaults = snapshot(DEFAULT_SETTINGS);
    for (const [key,value] of this.baseline) {
      if (table.has(key) || same(value,defaults.get(key))) continue;
      if (!validValue(key,value,this.preset)) {failed=true;continue;}
      table.set(key,revision(key,value,device));
    }
    this.store({...this.ledger,entries:[...table.values()],originals});
    for (const [id,stamp] of stamps) this.stamps.set(id,stamp);
    if (this.apply()) this.changed();
    const own = this.ledger.entries.filter(item=>item.device===device);
    if (own.length) {
      const check = await sha256Text(JSON.stringify([format,device,own]));
      const text = JSON.stringify({format,device,entries:own,check});
      // A cloud rollback can preserve file size and modification time.
      const existsAlready = paths.includes(target);
      if (existsAlready) {
        const stat = await disk.stat(target);
        if (!stat || stat.type!=='file' || stat.size>maxBytes) throw Error('Unavailable');
      }
      if (check!==this.ledger.published || !existsAlready || await disk.read(target)!==text) {
        if (!usable()) return;
        if (!folder) await vault.createFolder(preferenceFolder);
        const exists = await disk.exists(target);
        if (!usable()) return;
        // Record the exact intended bytes before publishing. If the final
        // checkpoint fails, the next run can still recognize its own write.
        const remember = () => this.store({...this.ledger,publishing:check});
        if (!exists) {
          remember();
          await vault.create(target,text);
        }
        else {
          const file = vault.getAbstractFileByPath(target);
          if (!(file instanceof TFile) || file.stat.size>maxBytes) throw Error('Missing preferences');
          const before = await vault.read(file);
          if (before!==text) {
            let prior:unknown;
            try { prior=JSON.parse(before) as unknown; } catch { this.issue(true);return; }
            if (!isObjectRecord(prior) || prior.format!==format || prior.device!==device
              || typeof prior.check!=='string'
              || (prior.check!==this.ledger.published && prior.check!==this.ledger.publishing && !this.ledger.previous?.includes(prior.check))
              || prior.check!==await sha256Text(JSON.stringify([format,device,prior.entries]))
              || before!==JSON.stringify({format,device,entries:prior.entries,check:prior.check})) { this.issue(true);return; }
            if (!usable() || file.path!==target) return;
            remember();
            await vault.process(file,raw=>{
              if (!usable() || raw!==before || file.path!==target || vault.getAbstractFileByPath(target)!==file) throw Error('Changed preferences');
              return text;
            });
          }
        }
        if (await disk.read(target)!==text) throw Error('Unverified preferences');
        if (this.pending) this.store(this.pending);
        const previous = new Set(this.ledger.previous);
        if (this.ledger.published && this.ledger.published!==check) previous.add(this.ledger.published);
        this.store({...this.ledger,published:check,publishing:undefined,previous:[...previous].slice(-32)});
      }
    }
    if (failed) this.issue();
    else this.warned=false;
  }
}
