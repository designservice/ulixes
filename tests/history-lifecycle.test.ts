import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownView, TFile } from 'obsidian';
import { SheetHistory, type Version, type HistoryStore } from '../src/sheet-history';


vi.mock('obsidian', async importOriginal => ({
  ...await importOriginal<typeof import('obsidian')>(),
  getFrontMatterInfo(text: string) {
    const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    return { exists: !!m, frontmatter: m?.[1], contentStart: m?.[0].length ?? 0 };
  },
  parseYaml: (text: string) => ({ 'writer-id': text.match(/writer-id: (.*)/)?.[1] }),
}));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const header = '\uFEFF---\r\nwriter-id: sheet-a\r\ncolor: blue\r\n---\r\n';
function harness() {
  const file = new TFile('Notes/书.md');
  file.stat.ctime = 123;
  const editor = Object.assign(new MarkdownView(), { file, getViewData: () => 'dirty' });
  const data = { raw: header + '前稿', allowed: true, dirty: false, concurrent: '', fail: false,
    duplicate: false, moved: false, files: [file] };
  const prefs = new Map();
  const versions = new Map<string, Version[]>();
  const store: HistoryStore = {
    scan: async visit => { for (const [key, rows] of versions) visit(key, structuredClone(rows)); },
    usage: async () => ({ sheets: versions.size, versions: [...versions.values()].flat().length, bytes: 0 }),
    clear: async () => { versions.clear(); },
    list: async key => structuredClone(versions.get(key) ?? []),
    change: async (key, fn) => {
      if (data.fail) throw new Error('out of space');
      const rows = fn(await store.list(key));
      versions.set(key, structuredClone(rows));
      return rows;
    },
  };
  const app = {
    loadLocalStorage: prefs.get.bind(prefs), saveLocalStorage: prefs.set.bind(prefs),
    metadataCache: { getFileCache: () => ({ frontmatter: { 'writer-id': data.duplicate ? 'sheet-a' : '' } }) },
    workspace: { getLeavesOfType: () => data.dirty ? [{ view: editor }] : [] },
    vault: {
      getAbstractFileByPath: () => data.moved ? null : file,
      getMarkdownFiles: () => data.files,
      read: vi.fn(async () => data.raw),
      process: vi.fn(async (_file, fn) => {
        if (data.concurrent) data.raw = data.concurrent;
        data.raw = fn(data.raw);
      }),
    },
  };
  const notify = vi.fn();
  const create = (when = 0, paused = () => false) => new SheetHistory(app as never, () => data.allowed, (_, en) => en, notify, store, when, paused);
  return { file, versions, prefs, data, app, notify, create, store };
}

import {OdysseyLock} from '../src/lock';
import {Platform} from 'obsidian';
import {Text} from '@codemirror/state';

import { proposeMerge, reviewMatch, sharedBase } from '../src/history-merge';

async function twoDevices() {
    vi.useFakeTimers();
    vi.stubGlobal('window',{setTimeout,clearTimeout,setInterval:()=>1});
    const files=new Map<string,string>();
    const replica=async()=>{
      const h=harness();
      Object.assign(h.app.vault,{
        adapter:{exists:async(p:string)=>files.has(p),list:async()=>({files:[...files.keys()]}),
          stat:async(p:string)=>({type:'file',size:files.get(p)?.length}),read:async(p:string)=>files.get(p)},
        createFolder:async(p:string)=>files.set(p,''),create:async(p:string,v:string)=>files.set(p,v),
      });
      const history=h.create();
      history.setAutomatic(true);
      history.connect({registerInterval:vi.fn(),registerDomEvent:vi.fn()} as never);
      const sync=history.sync!;
      await sync.sync();
      sync.enable();
      const text=(s:string)=>Text.of(s.replace(/\r\n/g,'\n').split('\n'));
      const edit=(body:string)=>{
        const before=text(h.data.raw);
        h.data.raw=header+body;
        history.edited(h.file,text(h.data.raw),before);
      };
      const commit=async()=>{
        history.flush(true);
        await vi.waitFor(()=>expect(history.status(h.file)).toBe(''));
      };
      return {...h,history,edit,commit,send:()=>sync.sync(),rows:()=>h.store.list('id:sheet-a')};
    };
    const mac=await replica(),phone=await replica();
    return {mac,phone};
}

const initial='观测在星期一。\n\n标本来自北京。\n\n晚上记录数据。';
const tuesday=initial.replace('一','二');
const shanghai=initial.replace('北京','上海');
const deleted=initial.replace('标本来自北京。\n\n','');
const cases=[
  ['append',tuesday,tuesday+'\n\niPhone 离线修改',tuesday+'\n\nMac 在线修改',true],
  ['same line',tuesday,tuesday.replace('二','三'),tuesday.replace('二','四'),false],
  ['different paragraphs',initial,tuesday,shanghai,true],
  ['delete vs edit',initial,deleted,shanghai,false],
  ['identical',initial,tuesday,tuesday,false],
] as const;
for (const [name,base,mobile,desktop,canMerge] of cases) {
  it.each(['Mac','iPhone'])('replays '+name+' with %s text arriving last',async winner=>{
    const {mac,phone}=await twoDevices();
    const key='id:sheet-a';
    mac.data.raw=phone.data.raw=header+base;
    await mac.history.save(mac.file,'manual','共同原稿');
    await mac.send();await phone.send();
    vi.setSystemTime(Date.now()+180000);
    phone.edit(mobile);
    await phone.commit();
    vi.setSystemTime(Date.now()+121000);
    mac.edit(desktop);
    await mac.commit();
    const current=winner==='Mac'?desktop:mobile;
    mac.data.raw=phone.data.raw=header+current;
    const sequence=winner==='Mac'?[phone,mac]:[mac,phone];
    for(const device of [...sequence,...sequence,...sequence]) await device.send();
    for (const d of [mac,phone]) {
      const rows=await d.rows();
      const local=d.create();
      const pending=rows.filter(v=>v.conflict && local.needsReview(key,v.id));
      expect(local.needsReview(key)).toBe(mobile!==desktop);
      expect(d.data.raw).toBe(header+current);
      if(mobile===desktop) {
        expect(rows.some(v=>v.conflict)).toBe(false);
        continue;
      }
      expect(pending.map(v=>v.body).sort()).toEqual([mobile,desktop].sort());
      const other=pending.find(v=>v.body!==current)!;
      const match=reviewMatch(pending,other,current);
      expect(match?.body).toBe(current);
      const original=sharedBase(other,match!,rows);
      expect(original?.body).toBe(base);
      const parts=proposeMerge(original?.body,other.body,current);
      expect(!!parts).toBe(canMerge);
      const decision=parts?.map(p=>p.text).join('')??other.body;
      if(name==='different paragraphs') expect(decision).toBe(tuesday.replace('北京','上海'));
      if(name==='append') expect(decision).toBe(other.body+current.slice(base.length));
      const snap=await local.snapshot(d.file);
      await local.resolveEdits(d.file,snap,other,match,decision,original);
      expect(d.data.raw).toBe(header+decision);
      expect(d.create().needsReview(key)).toBe(false);
      const after=await d.rows();
      expect(after.map(v=>v.body)).toEqual(expect.arrayContaining([mobile,desktop]));
      expect(after.some(v=>v.kind==='before' && v.body===current)).toBe(true);
    }
  });
}

// Share only the version files. Both editors can be closed when the files arrive.
it.each(['phone first','mac first','phone before Mac checkpoint','handoff','same text'])(
  'detects branches after a deletion coalesced with later edits (%s)',async order=>{
    const {mac,phone}=await twoDevices();
    const shared='观测在星期二。\n\n\n\n这行代表对照样本。';
    const mobile=shared+'\n\niPhone 离线修改';
    const desktop=order==='same text'?mobile:(order==='handoff'?mobile:shared)+'\n\nMac 在线修改';
    mac.edit('观测在星期二。\n\n待删除\n\n这行代表对照样本。');
    await mac.history.save(mac.file,'manual','删除前');
    mac.edit(shared);
    phone.data.raw=header+shared;
    vi.setSystemTime(Date.now()+180000);
    phone.edit(mobile);
    await phone.commit();
    if(order==='handoff'){
      await phone.send();
      await mac.send();
      mac.data.raw=header+mobile;
    }
    mac.edit(desktop);
    vi.setSystemTime(Date.now()+121000);
    if(order==='phone before Mac checkpoint'){await phone.send();await mac.send();}
    await mac.commit();
    phone.data.raw=mac.data.raw;
    if(order==='mac first')await mac.send();
    await phone.send();await mac.send();await phone.send();await mac.send();
    const conflict=order!=='handoff' && order!=='same text';
    for(const d of [mac,phone]){
      const rows=await d.rows();
      expect(rows.filter(r=>r.conflict).map(r=>r.body).sort()).toEqual(conflict?[mobile,desktop].sort():[]);
      expect(rows).toHaveLength(3);
      expect(d.notify).not.toHaveBeenCalled();
      const key='id:sheet-a';
      expect(d.history.needsReview(key)).toBe(conflict);
      const reopened=d.create();
      expect(reopened.needsReview(key)).toBe(conflict);
      expect(reopened.needsReview('id:other')).toBe(false);
      if (conflict) {
        const ids=rows.filter(v=>reopened.needsReview(key,v.id)).map(v=>v.id);
        expect(ids).toHaveLength(2);
        const pair=rows.filter(v=>ids.includes(v.id));
        const other=pair.find(v=>v.body===mobile)!;
        const match=reviewMatch(pair,other,desktop);
        expect(match?.body).toBe(desktop);
        // The exact pre-append text was never checkpointed in this scenario.
        expect(sharedBase(other,match!,rows)).toBeUndefined();
        expect(proposeMerge(undefined,other.body,desktop)).toBeUndefined();
        reopened.reviewed(key,ids);
        expect(d.create().needsReview(key)).toBe(false);
        expect(await d.rows()).toEqual(rows);
      }
      reopened.dispose();
      expect(d.app.vault.process).not.toHaveBeenCalled();
      expect(d.data.raw).toBe(header+desktop);
      d.history.dispose();
    }
  });

import {ManuscriptStudioSettingTab} from '../src/settings';
function setupLock(enabled:boolean,mobile=true){
  vi.useFakeTimers()
  Object.assign(Platform,{isMobile:mobile,isDesktopApp:!mobile,isMacOS:!mobile,isIosApp:mobile})
  const handlers=new Map<string,Function[]>()
  const doc={hidden:false,hasFocus:()=>false,body:{classList:{toggle:vi.fn()}}}
  vi.stubGlobal('document',doc)
  vi.stubGlobal('window',{setTimeout,clearTimeout})
  const h=harness()
  const plugin:any={app:h.app,registerDomEvent:(_target:any,type:string,fn:Function)=>{handlers.set(type,[...(handlers.get(type)||[]),fn])},
   register:vi.fn(),registerEvent:vi.fn(),t:(_:string,en:string)=>en,settings:{},cancelPrivateRequests:vi.fn()}
  Object.assign(plugin.app.workspace,{on:vi.fn(),onLayoutReady:vi.fn(),iterateAllLeaves:vi.fn()})
  const lock:any=plugin.lock=new OdysseyLock(plugin)
  lock.password.read=()=>null
  lock.open=vi.fn()
  lock.start()
  if(enabled)lock.record='mock'
  const history=plugin.history=h.create(0,()=>lock.isLocked())
  history.setAutomatic(true)
  history.mount(plugin)
  const event=(type:string)=>{for(const fn of handlers.get(type)??[])fn()}
  const hide=()=>{doc.hidden=true;event('visibilitychange')}
  const show=()=>{doc.hidden=false;event('visibilitychange');lock.locked=false;history.flush(true)}
  return {...h,plugin,history,lock,event,hide,show}
}
it.each(['resume','relaunch','no-lock','pagehide'])('mobile pending conflict, %s',async mode=>{
  const {history,file,data,hide,show,lock,event,versions,app,create}=setupLock(mode!=='no-lock')
  const local=Text.of((header+'local-only').split('\n'))
  const remote=Text.of((header+'remote').split('\n'))
  data.raw=header+'remote'
  history.edited(file,local)
  history.received(file,remote)
  if(mode==='pagehide')event('pagehide')
  else hide()
  await vi.advanceTimersByTimeAsync(5000)
  const list=()=>[...versions.values()].flat().map(v=>[v.body,v.conflict])
  await vi.waitFor(()=>expect(list()).toEqual([['local-only',true]]))
  expect(history.status(file)).toBe('')
  expect(app.vault.read).not.toHaveBeenCalled()
  if(mode==='relaunch'){
    history.dispose()
    const next=create()
    expect((await next.list(await next.snapshot(file))).map(v=>v.body)).toEqual(['local-only'])
  }else{
    if(mode==='pagehide')event('pageshow')
    show()
    await vi.advanceTimersByTimeAsync(6000)
    expect(list()).toEqual([['local-only',true]])
  }
  expect(app.vault.process).not.toHaveBeenCalled()
  expect(data.raw).toBe(header+'remote')
})
it('separate settings not in workspace leaves while locked',async()=>{
  const {history,lock,plugin,file}=setupLock(true,false)
  const settings={defaultView:{addEventListener:vi.fn(),removeEventListener:vi.fn()},hasFocus:()=>false}
  lock.watchSettings(settings)
  history.edited(file)
  lock.lock()
  expect(lock.isLocked()).toBe(true)
  expect(lock.covers.has(settings)).toBe(false)
    const rows: any[] = [];
    const { Setting } = await import('obsidian');
    class Row {
      infoEl = { addClass: vi.fn() }; controlEl = { addClass: vi.fn() }; settingEl = { addClass: vi.fn(), setAttribute: vi.fn(), isConnected: true };
      buttonEl = { setAttribute: vi.fn(), hidden: false };
      name = ''; desc = ''; value: unknown; change?: Function; click?: Function;
      constructor() { rows.push(this); }
      setHeading() { return this; }
      setName(name: string) { this.name = name; return this; }
      setDesc(desc: string) { this.desc = desc; return this; }
      setButtonText() { return this; }
      setDestructive() { return this; }
      setDisabled() { return this; }
      addOption() { return this; }
      setValue(v: unknown) { this.value = v; this.change?.(v); return this; }
      onChange(fn: Function) { this.change = fn; return this; }
      onClick(fn: Function) { this.click = fn; return this; }
      addToggle(fn: Function) { fn(this); return this; }
      addDropdown(fn: Function) { fn(this); return this; }
      addButton(fn: Function) { fn(this); return this; }
    }
    vi.spyOn(await import('obsidian'), 'Setting').mockImplementation(() => new Row() as unknown as InstanceType<typeof Setting>);

  const tab=new ManuscriptStudioSettingTab(plugin.app,plugin) as any;
  tab.displayHistory((_:string,en:string)=>en)
  const row=rows.find(r=>r.name==='Auto-save local versions')
  expect(history.automatic).toBe(true)
  expect(history.status(file)).not.toBe('')
  row.change(false)
  rows.find(r=>r.name==='Save every').change('15')
  rows.find(r=>r.name==='Keep per sheet').change('30')
  expect(history.automatic).toBe(true)
  expect(history.minutes).toBe(5)
  expect(history.limit).toBe(12)
  expect(history.status(file)).not.toBe('')
  expect(()=>history.setAutomatic(false)).toThrow()
  expect(()=>history.setMinutes(15)).toThrow()
  expect(()=>history.setLimit(30)).toThrow()
  await expect(history.clear()).rejects.toThrow()
  await expect(history.backup()).rejects.toThrow()
})

const docOf=(body:string)=>Text.of((header+body).split('\n'))
it('keeps an unconfirmed conflict pending across quota failure, disable and retry',async()=>{
  const {history,hide,show,file,data,versions,app}=setupLock(true)
  data.raw=header+'remote'
  data.fail=true
  history.edited(file,docOf('本机'))
  history.received(file,docOf('remote'))
  expect(()=>history.setAutomatic(false)).toThrow()
  hide()
  await vi.advanceTimersByTimeAsync(8000)
  expect(versions.size).toBe(0)
  expect(history.status(file)).not.toBe('')
  data.fail=false
  show()
  await vi.waitFor(()=>expect(history.status(file)).toBe(''))
  expect([...versions.values()].flat().map(row=>row.body)).toEqual(['本机'])
  expect(app.vault.process).not.toHaveBeenCalled()
})

it.each(['replacement','duplicate','moved','ctime'])('does not cross identities on %s',async mode=>{
  const {history,hide,file,data,versions}=setupLock(true)
  history.edited(file,docOf('local'))
  if(mode==='duplicate'){data.duplicate=true;data.files.push(new TFile('duplicate.md'))}
  if(mode==='moved')data.moved=true
  if(mode==='ctime')file.stat.ctime++
  history.received(file,mode==='replacement'?Text.of((header.replace('sheet-a','sheet-b')+'remote').split('\n')):docOf('remote'))
  hide()
  await vi.advanceTimersByTimeAsync(3000)
  expect(versions.size).toBe(0)
  expect(history.status(file)).not.toBe('')
})

it('protects successive conflicts while an old automatic read is running and locks immediately',async()=>{
  const {history,file,hide,data,versions}=setupLock(true)
  history.edited(file,docOf('甲'))
  history.flush(true)
  history.received(file,docOf('乙'))
  history.edited(file,docOf('丙'))
  history.received(file,docOf('丁'))
  data.raw=header+'丁'
  hide()
  await vi.waitFor(()=>expect(history.status(file)).toBe(''))
  expect([...versions.values()].flat().map(row=>row.body).sort()).toEqual(['丙','甲'])
})

it('registers an already locked settings tab and restores only its own panel',()=>{
  const {lock}=setupLock(true,false)
  lock.lock()
  const panel=Object.assign(new EventTarget(),{ownerDocument:document,inert:false,setAttribute:vi.fn(),removeAttribute:vi.fn()})
  lock.watchSettingsPanel(panel)
  expect(panel.inert).toBe(true)
  expect(panel.dispatchEvent(new Event('click',{cancelable:true}))).toBe(false)
  lock.dismissSettings(document)
  expect(panel.inert).toBe(false)
  expect(panel.dispatchEvent(new Event('click',{cancelable:true}))).toBe(true)
  panel.inert=true
  lock.watchSettingsPanel(panel)
  lock.locked=false
  lock.close()
  expect(panel.inert).toBe(true)
  expect(panel.removeAttribute).toHaveBeenCalledWith('data-ms-settings-locked')
})

it('does not retire a conflict after a false successful write and verifies the retry',async()=>{
  const {history,store,data,file,versions}=setupLock(true)
  const write=store.change
  store.change=async(_key,update)=>update([])
  data.raw=header+'remote'
  history.edited(file,docOf('本机'))
  history.received(file,docOf('remote'))
  history.flush(true)
  await vi.waitFor(()=>expect(history.failed(file)).toBe(true))
  expect(versions.size).toBe(0)
  store.change=write
  history.retry(file)
  await vi.waitFor(()=>expect(history.status(file)).toBe(''))
  expect([...versions.values()].flat().map(row=>[row.body,row.conflict])).toEqual([['本机',true]])
})

it('finishes a previously authorized local append without requesting transfer under lock',async()=>{
  const {history,hide,file,versions,prefs,app}=setupLock(true)
  history.edited(file,docOf('本机独有'),docOf('起始'))
  history.received(file,docOf('remote'))
  hide()
  await vi.waitFor(()=>expect(history.status(file)).toBe(''))
  expect([...versions.values()].flat()).toMatchObject([{body:'本机独有',conflict:true,base:expect.any(String)}])
  expect(app.vault.read).not.toHaveBeenCalled()
  expect(JSON.stringify([...prefs])).not.toContain('本机独有')
})

describe('lock, remote reload and shutdown ordering',()=>{
  it.each(['mobile','mac','pagehide','repeated','running','dispose','resume','plain-pagehide'])(
    'protects only the authorized immutable edit when delivery follows %s',async mode=>{
      const {history,lock,hide,show,file,versions,app,data,event,create}=setupLock(mode!=='plain-pagehide',mode!=='mac')
      await history.save(file,'manual')
      history.edited(file,docOf('本机唯一修改 📝'),docOf('前稿'))
      if(mode==='running')history.flush(true)
      if(mode==='mac')lock.lock()
      else if(mode.endsWith('pagehide'))event('pagehide')
      else hide()
      if(mode==='repeated'){hide();event('pagehide');lock.lock()}
      expect(lock.isLocked()).toBe(true)
      const lookups=vi.spyOn(app.vault,'getMarkdownFiles')
      const byPath=vi.spyOn(app.vault,'getAbstractFileByPath')
      app.vault.read.mockClear()
      data.raw=header+'remote'
      data.allowed=false
      history.edited(file,docOf('不得采集锁定后的输入'))
      history.received(file,docOf('remote'))
      history.received(file,docOf('remote'))
      if(mode==='dispose')history.dispose()
      await vi.waitFor(()=>expect([...versions.values()].flat().map(v=>v.body)).toEqual(['本机唯一修改 📝','前稿']))
      expect(app.vault.read).not.toHaveBeenCalled()
      expect(app.vault.process).not.toHaveBeenCalled()
      expect(lookups).not.toHaveBeenCalled()
      expect(byPath).not.toHaveBeenCalled()
      data.allowed=true
      if(mode==='resume'){show();await vi.advanceTimersByTimeAsync(10000)}
      history.dispose()
      const next=create()
      const saved=await next.list(await next.snapshot(file))
      expect(saved).toHaveLength(2)
      expect(saved[0]).toMatchObject({conflict:true,kind:'auto',body:'本机唯一修改 📝',base:expect.any(String)})
      expect(saved[1]?.kind).toBe('manual')
      expect(data.raw).toBe(header+'remote')
    })
  it.each(['moved','ctime','id','duplicate','denied','disabled','unknown','same','passive'])(
    'does not extend lock authorization to %s',async mode=>{
      const {history,hide,file,versions,data,app}=setupLock(true)
      if(mode==='unknown')file.stat.ctime=0
      if(mode!=='passive')history.edited(file,mode==='unknown'?Text.of(['local']):docOf('local'))
      if(mode==='disabled')history.setAutomatic(false)
      if(mode==='denied')data.allowed=false
      if(mode==='duplicate'){data.duplicate=true;data.files.push(new TFile('dup.md'))}
      hide()
      if(mode==='moved')file.path='Notes/other.md'
      if(mode==='ctime')file.stat.ctime++
      const incoming=mode==='id'?Text.of((header.replace('sheet-a','sheet-b')+'remote').split('\n')):
        mode==='unknown'?Text.of(['remote']):docOf(mode==='same'?'local':'remote')
      history.received(file,incoming)
      await vi.advanceTimersByTimeAsync(60000)
      expect(versions.size).toBe(0)
      expect(app.vault.read).not.toHaveBeenCalled()
    })
  it('keeps committed late conflicts locally and retries quota failure without duplication',async()=>{
    const {history,hide,show,file,versions,data}=setupLock(true)
    history.edited(file,docOf('A'))
    hide()
    data.raw=header+'B'
    history.received(file,docOf('B'))
    await vi.waitFor(()=>expect(history.status(file)).toBe(''))
    show()
    history.edited(file,docOf('C'))
    hide()
    data.fail=true
    data.raw=header+'D'
    history.received(file,docOf('D'))
    await vi.advanceTimersByTimeAsync(4000)
    expect(history.status(file)).not.toBe('')
    data.fail=false
    show()
    await vi.waitFor(()=>expect(history.status(file)).toBe(''))
    expect([...versions.values()].flat().map(v=>v.body)).toEqual(['C','A'])
  })
  it('does not save a pending edit as a conflict merely on lock',async()=>{
    const {history,hide,show,file,versions,data}=setupLock(true)
    data.raw=header+'unchanged'
    history.edited(file,docOf('unchanged'))
    hide()
    await vi.advanceTimersByTimeAsync(20000)
    expect(versions.size).toBe(0)
    show()
    await vi.waitFor(()=>expect(history.status(file)).toBe(''))
    expect([...versions.values()].flat()).toMatchObject([{body:'unchanged',conflict:false}])
  })
})

function fakeWindow(fail=false){
  const root={hidden:false,inert:false}
  const card={createDiv:vi.fn()}
  const dialog={createDiv:()=>card,setAttribute:vi.fn(),addEventListener:vi.fn(),isConnected:true,open:false,
    showModal:vi.fn(()=>{if(fail)throw Error('closing');dialog.open=true}),remove:vi.fn()}
  return {documentElement:root,dialog,defaultView:{closed:false},body:{createEl:vi.fn(()=>dialog)}}
}
it.each(['closed','missingBody','modal','leaf','enumeration','settings','main','close'])(
  'isolates %s failure while locking all other windows and invalidating requests',mode=>{
    const {lock,plugin,history}=setupLock(true,false)
    const broken:any=fakeWindow(mode==='modal'),live=fakeWindow()
    if(mode==='closed')broken.defaultView.closed=true
    if(mode==='missingBody')broken.body=null
    if(mode==='main')lock.open.mockImplementation(()=>{throw Error('opening')})
    if(mode==='settings')lock.watchSettingsPanel({get inert(){throw Error('detached')}})
    lock.popouts.add(broken)
    if(mode!=='leaf')lock.popouts.add(live)
    plugin.app.workspace.iterateAllLeaves=(visit:Function)=>{
      if(mode==='enumeration')throw Error('layout')
      visit({get view(){throw Error('stale')}})
      visit({view:{containerEl:{ownerDocument:live}}})
    }
    lock.lock()
    expect(lock.locked).toBe(true)
    expect(plugin.cancelPrivateRequests).toHaveBeenCalledOnce()
    expect(live.dialog.showModal).toHaveBeenCalledOnce()
    if(mode==='modal'||mode==='missingBody')expect(broken.documentElement).toEqual({hidden:true,inert:true})
    if(mode==='main')expect(document.body.hidden).toBe(true)
    if(mode==='close')broken.dialog.remove.mockImplementation(()=>{throw Error('destroyed')})
    lock.lock()
    expect(live.dialog.showModal).toHaveBeenCalledOnce()
    lock.locked=false
    lock.close()
    expect(live.dialog.remove).toHaveBeenCalledOnce()
    expect(broken.documentElement).toEqual({hidden:false,inert:false})
  })

it('captures a same-view IME revision before suspension without naming or writing the document',async()=>{
  const {default:Plugin}=await import('../src/main')
  const {plugin,history,file,hide,data,versions,app}=setupLock(true)
  plugin.prepareHistoryPause=Plugin.prototype.prepareHistoryPause
  plugin.editorComposition={file,editor:{},doc:docOf('输入法已交付的文字'),start:docOf('前文')}
  hide()
  expect(plugin.editorComposition).toBeUndefined()
  data.raw=header+'remote'
  history.received(file,docOf('remote'))
  await vi.waitFor(()=>expect(history.status(file)).toBe(''))
  expect([...versions.values()].flat()).toMatchObject([{body:'输入法已交付的文字',conflict:true}])
  expect(app.vault.process).not.toHaveBeenCalled()
})

it('still locks when a closing popout throws from its focus check',()=>{
  const {lock,plugin}=setupLock(true,false)
  lock.popouts.add({defaultView:{closed:false},hasFocus(){throw Error('closing')}})
  lock.scheduleIdle()
  vi.advanceTimersByTime(301000)
  expect(lock.isLocked()).toBe(true)
  expect(plugin.cancelPrivateRequests).toHaveBeenCalledOnce()
})

import { PrivateModal, PrivateSuggestModal, setModalPrivacy } from '../src/private-modal';

describe('Ulixes dialog privacy', () => {
  function dialog(app: never, suggest = false) {
    const modal = suggest ? new (class extends PrivateSuggestModal<string> {
      getSuggestions() { return []; }
      renderSuggestion() {}
      onChooseSuggestion() {}
    })(app) : new PrivateModal(app);
    const classes = new Set<string>();
    const root = Object.assign(new EventTarget(), {
      isConnected:true, inert:false, classList:{add:(key:string)=>classes.add(key),remove:(key:string)=>classes.delete(key)},
    });
    const click = vi.fn();
    root.addEventListener('click',click);
    Object.assign(modal,{modalEl:root,onClose:vi.fn()});
    return {modal,root,classes};
  }
  it('isolates dialogs across vaults and ignores a stale dialog during lock', () => {
    const app = {} as never;
    const broken=dialog(app), good=dialog(app,true), other=dialog({} as never);
    broken.modal.open(); good.modal.open(); other.modal.open();
    broken.root.classList.add=()=>{throw Error('detached');};
    setModalPrivacy(app,true);
    expect(good.classes.has('ms-private-modal-covered')).toBe(true);
    expect(good.root.inert).toBe(true);
    expect(good.root.dispatchEvent(new Event('click',{cancelable:true}))).toBe(false);
    expect(other.root.inert).toBe(false);
    setModalPrivacy(app,false);
    expect(good.root.inert).toBe(false);
    expect(good.root.dispatchEvent(new Event('click',{cancelable:true}))).toBe(true);
  });
  it('keeps a closing phone dialog covered until reused and cancels delayed prompts', () => {
    const app = {} as never;
    const a=dialog(app),late=dialog(app);
    a.modal.open(); setModalPrivacy(app,true); a.modal.close(); late.modal.open();
    expect(late.modal.onClose).toHaveBeenCalledOnce();
    expect(a.root.inert).toBe(true);
    setModalPrivacy(app,false); a.modal.open();
    expect(a.root.inert).toBe(false);
    expect(a.classes.size).toBe(0);
  });
});

describe('local defaults', () => {
  function fresh(h: ReturnType<typeof harness>) {
    return new SheetHistory(h.app as never,()=>true,(_,en)=>en,h.notify,h.store,0,()=>false,true);
  }
  it('starts locally on a fresh install without publishing consent and honors explicit opt-out', () => {
    const h=harness();
    const first=fresh(h);
    expect(first.automatic).toBe(true);
    expect([...h.prefs]).toEqual([['ulixes:auto-history-v1','local-default']]);
    expect(h.create().automatic).toBe(true);
    first.setAutomatic(false);
    expect(fresh(h).automatic).toBe(false);
    expect(h.create().automatic).toBe(false);
    expect(h.app.vault.read).not.toHaveBeenCalled();
  });
  it('retains ambiguous legacy off on upgrade, reinstall and unavailable storage', () => {
    const h=harness();
    expect(h.create().automatic).toBe(false);
    h.prefs.set('ulixes:history-device-v1','previous-profile');
    expect(fresh(h).automatic).toBe(false);
    h.prefs.clear();
    h.app.saveLocalStorage=vi.fn();
    expect(fresh(h).automatic).toBe(false);
  });
  it('restores the local default on failed local preference write', () => {
    const h=harness(),first=fresh(h);
    h.app.saveLocalStorage=()=>{throw Error('out of space');};
    expect(()=>first.setAutomatic(false)).toThrow();
    expect(h.prefs.get('ulixes:auto-history-v1')).toEqual('local-default');
    expect(h.create().automatic).toBe(true);
  });
});

it.each(['same line','append','identical','handoff'])(
  'checks incoming history during the local save interval (%s)',async scenario=>{
    const {mac,phone}=await twoDevices();
    const base='观测在星期二。';
    const remote=scenario==='append'?base+'\n\niPhone':base.replace('二','三');
    const local=scenario==='identical'?remote:scenario==='append'?base+'\n\nMac':
      scenario==='handoff'?remote+'\n\nMac':base.replace('二','四');
    mac.data.raw=header+(scenario==='handoff'?remote:base);
    phone.data.raw=header+base;
    await mac.history.save(mac.file,'manual','start');
    mac.edit(local);
    phone.edit(remote);
    await phone.commit();
    await phone.send();
    await mac.send();
    const key='id:sheet-a';
    if(scenario==='identical' || scenario==='handoff'){
      vi.advanceTimersByTime(500);
      expect(mac.history.needsReview(key)).toBe(false);
      expect((await mac.rows()).some(v=>v.kind==='auto' && !v.origin)).toBe(false);
    } else {
      // Do not wait out the normal five-minute interval or edit again.
      await vi.waitFor(()=>expect(mac.history.needsReview(key)).toBe(true),{timeout:550});
      const reopened=mac.create();
      const pending=(await mac.rows()).filter(v=>reopened.needsReview(key,v.id));
      expect(pending.map(v=>v.body).sort()).toEqual([local,remote].sort());
      expect(pending.every(v=>v.conflict)).toBe(true);
      await mac.send();await phone.send();
      expect(phone.history.needsReview(key)).toBe(true);
    }
    expect(mac.data.raw).toBe(header+local);
    expect(phone.data.raw).toBe(header+remote);
  });

const commonText='# 双组记录练习\n\n观测在星期二。\n\n\n\n这行代表对照样本。';
const phoneText=commonText+'\n\n样本由iPhone登记';
const macText=commonText+'\n\n样本由 Mac 归档。';
it.each(['wait','keep','still typing'])('protects a replaced append before remote history arrives (%s)',async action=>{
  const {mac,phone}=await twoDevices();
  const key='id:sheet-a';
  phone.data.raw=mac.data.raw=header+commonText;
  phone.edit(phoneText);
  if (action!=='still typing') {
    await phone.commit();
    expect((await phone.rows()).map(v=>[v.body,!!v.conflict])).toEqual([[phoneText,false]]);
  }
  mac.edit(macText);
  await mac.commit();
  expect((await mac.rows()).map(v=>[v.body,!!v.conflict])).toEqual([[macText,false]]);
  phone.data.raw=header+macText;
  phone.history.received(phone.file,docOf(macText));
  await vi.waitFor(()=>expect(phone.history.needsReview(key)).toBe(true));
  const [local]=await phone.rows();
  expect(local).toMatchObject({body:phoneText,conflict:true});
  expect(phone.create().needsReview(key,local!.id)).toBe(true);
  expect(phone.app.vault.process).not.toHaveBeenCalled();
  expect(phone.data.raw).toBe(header+macText);
  if (action==='keep') {
    await phone.history.resolveEdits(phone.file,await phone.history.snapshot(phone.file),local!,undefined,macText);
    expect(phone.history.needsReview(key)).toBe(false);
  }
  await mac.send();await phone.send();await mac.send();await phone.send();
  const rows=await phone.rows();
  expect(rows).toHaveLength(2);
  const pair=rows.filter(v=>phone.history.needsReview(key,v.id));
  if(action==='keep')expect(pair).toHaveLength(0);
  else {
    expect(pair.map(v=>v.body).sort()).toEqual([phoneText,macText].sort());
    expect(reviewMatch(pair,local!,macText)?.body).toBe(macText);
  }
  expect(mac.history.needsReview(key)).toBe(true);
});
it.each(['same','handoff','both included','new edit','different ID','disabled','restore','unrelated','old base'])(
  'does not mark a saved append on %s',async kind=>{
    const {phone}=await twoDevices();
    phone.data.raw=header+commonText;
    phone.edit(phoneText);await phone.commit();
    if(kind==='disabled')phone.history.setAutomatic(false);
    if(kind==='restore')await phone.history.save(phone.file,'before');
    if(kind==='new edit'){phone.edit(macText);await phone.history.save(phone.file,'manual');}
    const next=kind==='same'?phoneText:kind==='handoff'?phoneText+'\n\nMac':
      kind==='both included'?macText+'\n\n样本由iPhone登记':
      kind==='unrelated'?'完全不同的文稿':kind==='old base'?commonText:macText;
    phone.data.raw=(kind==='different ID'?header.replace('sheet-a','sheet-b'):header)+next;
    phone.history.received(phone.file,Text.of(phone.data.raw.replace(/\r\n/g,'\n').split('\n')));
    await vi.advanceTimersByTimeAsync(200);
    expect(phone.history.needsReview('id:sheet-a')).toBe(false);
    expect((await phone.rows()).some(v=>v.conflict)).toBe(false);
    expect(phone.app.vault.process).not.toHaveBeenCalled();
  });

it('retires the local watch after a continuation that includes the saved append', async()=>{
  const {phone}=await twoDevices();
  phone.data.raw=header+commonText;
  phone.edit(phoneText);await phone.commit();
  for (const next of [phoneText+'\n\n后续修改', macText]) {
    phone.data.raw=header+next;
    await phone.history.checkSavedAppend(phone.file);
  }
  expect(phone.history.needsReview('id:sheet-a')).toBe(false);
});

it.each(['incoming editor','cached file','includes local','identity changed','retired','disabled'])(
  'rechecks only a watched local append after restart before peer history (%s)',async mode=>{
  const {mac,phone}=await twoDevices();
  const key='id:sheet-a';
  phone.data.raw=mac.data.raw=header+commonText;
  phone.edit(phoneText);await phone.commit();await phone.send();
  if(mode==='retired'){
    phone.data.raw=header+phoneText+'\n\n后续修改';
    await phone.history.checkSavedAppend(phone.file);
  }
  if(mode==='disabled')phone.history.setAutomatic(false);
  phone.history.dispose();
  const next=phone.create();
  next.setAutomatic(true);
  next.connect({registerInterval:vi.fn(),registerDomEvent:vi.fn()} as never);
  next.sync!.enable();await next.sync!.sync();
  mac.edit(macText);await mac.commit();
  const body=mode==='includes local'?macText+'\n\n样本由iPhone登记':macText;
  phone.data.raw=(mode==='identity changed'?header.replace('sheet-a','sheet-b'):header)+body;
  if(mode==='cached file'){
    phone.app.metadataCache.getFileCache=()=>({frontmatter:{'writer-id':'sheet-a'}});
    await next.checkSavedAppend(phone.file);
  } else next.received(phone.file,docOf(body));
  await vi.advanceTimersByTimeAsync(500);
  const expected=['incoming editor','cached file'].includes(mode);
  await vi.waitFor(()=>expect(next.needsReview(key)).toBe(expected));
  expect((await phone.rows()).filter(v=>v.conflict).map(v=>v.body)).toEqual(expected?[phoneText]:[]);
  expect(phone.app.vault.process).not.toHaveBeenCalled();
  if(!expected)return;
  await mac.send();await next.sync!.sync();await mac.send();await next.sync!.sync();
  expect(next.needsReview(key)).toBe(true);
  expect((await phone.rows()).map(v=>v.body).sort()).toEqual([phoneText,macText].sort());
});

it.each(['both','body first','dirty','race','duplicate','same line','disabled','overlap'])('verified concurrent endings %s',async scenario=>{
  const {mac,phone}=await twoDevices();
  const base='# 仪表归档练习\n\n观测在星期一。\n\n这行代表对照样本。';
  const a='样本由iPhone登记。',b='样本由 Mac 归档。';
  const sep=scenario==='same line'?'':'\n\n';
  const mobile=base+sep+a, desktop=base+sep+(scenario==='overlap'?a+'\n\n':'')+b;
  for (const device of [mac,phone]) {
    device.app.metadataCache.getFileCache=()=>({frontmatter:{'writer-id':'sheet-a'}});
    device.data.raw=header+base;
  }
  phone.edit(mobile);mac.edit(desktop);
  await phone.commit();await mac.commit();
  if (scenario==='body first') {
    phone.data.raw=header+desktop;
    await phone.history.checkSavedAppend(phone.file);
    expect(phone.history.needsReview('id:sheet-a')).toBe(true);
    expect(phone.app.vault.process).not.toHaveBeenCalled();
  }
  await mac.send();await phone.send();await mac.send();await phone.send();
  await vi.waitFor(()=>expect(phone.history.needsReview('id:sheet-a')).toBe(true));
  if(scenario==='dirty')phone.data.dirty=true;
  if(scenario==='race')phone.data.concurrent=header+'新一轮修改';
  if(scenario==='duplicate')phone.data.files.push(new TFile('other.md'));
  if(scenario==='disabled')phone.history.setAutomatic(false);
  await vi.advanceTimersByTimeAsync(550);
  if(scenario==='both'||scenario==='body first'){
    await vi.waitFor(()=>expect([mac,phone].some(d=>d.history.needsReview('id:sheet-a'))).toBe(false));
    expect([header+mobile+sep+b,header+desktop+sep+a]).toContain(phone.data.raw);
    expect(mac.data.raw).toBe(phone.data.raw);
    expect((await phone.rows()).filter(v=>v.conflict).map(v=>v.body).sort()).toEqual([mobile,desktop].sort());
    await phone.send();await mac.send();
    expect(phone.app.vault.process).toHaveBeenCalledOnce();
  }else{
    expect(phone.history.needsReview('id:sheet-a')).toBe(true);
    if(scenario==='race')await vi.waitFor(()=>expect(phone.app.vault.process).toHaveBeenCalledOnce());
    expect(phone.data.raw).toBe(scenario==='race'?header+'新一轮修改':header+mobile);
  }
});

it.each([
  ['opening','甲\n\n原文\n\n结尾','乙\n\n原文\n\n结尾',['甲\n\n乙\n\n原文\n\n结尾','乙\n\n甲\n\n原文\n\n结尾']],
  ['middle','原文\n\n甲\n\n结尾','原文\n\n乙\n\n结尾',['原文\n\n甲\n\n乙\n\n结尾','原文\n\n乙\n\n甲\n\n结尾']],
  ['different positions','原文\n\n甲\n\n结尾','原文\n\n结尾\n\n乙',['原文\n\n甲\n\n结尾\n\n乙']],
  ['inline apart','原甲文\n\n结尾','原文\n\n结乙尾',['原甲文\n\n结乙尾']],
  ['inline collision','原甲文\n\n结尾','原乙文\n\n结尾',[]],
  ['replacement','原文\n\n甲','原文\n\n乙',[]],
  ['delete and edit','原文','原文\n\n乙',[]]
] as const)('verified insertion replay after body arrives first: %s',async(_case,mobile,desktop,expected)=>{
  const {mac,phone}=await twoDevices();
  for(const d of [phone,mac]){
    d.app.metadataCache.getFileCache=()=>({frontmatter:{'writer-id':'sheet-a'}});
    d.data.raw=header+'原文\n\n结尾';
  }
  phone.edit(mobile); mac.edit(desktop);
  await phone.commit();await mac.commit();
  phone.data.raw=header+desktop;
  await phone.history.checkSavedAppend(phone.file);
  if(expected.length)expect(phone.history.needsReview('id:sheet-a')).toBe(true);
  expect(phone.app.vault.process).not.toHaveBeenCalled();
  await mac.send();await phone.send();await mac.send();await phone.send();
  await vi.advanceTimersByTimeAsync(550);
  if(expected.length){
    await vi.waitFor(()=>expect(expected.map(text=>header+text)).toContain(phone.data.raw));
    await vi.waitFor(()=>expect(mac.data.raw).toBe(phone.data.raw));
    for(const d of [mac,phone]){
      expect(d.history.needsReview('id:sheet-a')).toBe(false);
      expect((await d.rows()).filter(r=>r.conflict).map(r=>r.body).sort()).toEqual([mobile,desktop].sort());
    }
  }else{
    for(const d of [mac,phone]){
      expect(d.app.vault.process).not.toHaveBeenCalled();
      expect(d.history.needsReview('id:sheet-a')).toBe(true);
    }
  }
});

it.each(['single','many','late','body first','corrupt base','dirty','stale body','late write','restarted'])('three-way delivery: %s',async mode=>{
  const {phone,mac}=await twoDevices();
  const key='id:sheet-a';
  const orig='# 手记\n\n周一\n\n去北京\n\n下雨\n\n晚餐\n\n再见';
  const firstPhone=orig.replace('周一','周二');
  const firstMac=orig.replace('北京','上海');
  const mobile=firstPhone.replace('手记','旅行').replace('下雨\n\n','');
  const desktop=firstMac.replace('晚餐','聚餐')+'\n\n新增';
  const expected=mobile.replace('北京','上海').replace('晚餐','聚餐')+'\n\n新增';
  for (const d of [phone,mac]) {
    d.app.metadataCache.getFileCache=()=>({frontmatter:{'writer-id':'sheet-a'}});
    d.data.raw=header+orig;
  }
  const later=mode==='late';
  if (mode==='many'||later){
    if(!later){phone.edit(firstPhone);await phone.commit();}
    mac.edit(firstMac);await mac.commit();
    vi.setSystemTime(Date.now()+600000);
  }
  phone.edit(mobile);await phone.commit();
  if(!later){mac.edit(desktop);await mac.commit();}
  if(mode==='corrupt base')await phone.store.change(key,r=>r.map(v=>({...v,original:'damaged'})));
  if(mode==='restarted'){
    phone.history.dispose();
    phone.history=phone.create();phone.history.setAutomatic(true);
    phone.history.connect({registerInterval:vi.fn(),registerDomEvent:vi.fn()} as never);
    phone.history.sync!.enable();
  }
  if(mode==='body first'||mode==='restarted'){
    phone.data.raw=header+desktop;
    await phone.history.checkSavedAppend(phone.file);
    expect(phone.history.needsReview(key)).toBe(true);
    expect(phone.app.vault.process).not.toHaveBeenCalled();
  }
  const exchange=async()=>{
    for(const d of [phone,mac,phone,mac])await d.history.sync!.sync();
    await vi.advanceTimersByTimeAsync(1550);
  };
  if(mode==='dirty')phone.data.dirty=true;
  if(mode==='late write')phone.data.concurrent=header+'新改动';
  await exchange();
  if(mode==='late write')await vi.waitFor(()=>expect(phone.app.vault.process).toHaveBeenCalledOnce());
  if(['dirty','late write','corrupt base'].includes(mode)){
    expect(phone.history.needsReview(key)).toBe(true);
    expect(phone.data.raw).toBe(header+(mode==='late write'?'新改动':mobile));
    return;
  }
  if(later){
    await vi.waitFor(()=>expect(phone.data.raw).toBe(header+mobile.replace('北京','上海')));
    await vi.waitFor(()=>expect(phone.history.needsReview(key)).toBe(false));
    mac.data.raw=header+firstMac;
    mac.edit(desktop);await mac.commit();
    await exchange();
  }
  await vi.waitFor(()=>expect(phone.data.raw).toBe(header+expected),{timeout:2000});
  await vi.waitFor(()=>expect(phone.history.needsReview(key)).toBe(false));
  if(mode==='stale body'){
    phone.data.raw=header+desktop;
    await phone.history.checkSavedAppend(phone.file);
    await vi.advanceTimersByTimeAsync(550);
    await vi.waitFor(()=>expect(phone.data.raw).toBe(header+expected));
  }
  if(!later)await vi.waitFor(()=>expect(mac.data.raw).toBe(header+expected));
  await vi.waitFor(()=>expect(phone.history.needsReview(key)).toBe(false));
  expect(phone.history.needsReview(key)).toBe(false);
  expect((await phone.rows()).filter(r=>r.conflict).map(r=>r.body)).toEqual(expect.arrayContaining([mobile,desktop]));
  expect((await mac.rows()).filter(r=>r.origin).every(r=>r.original===undefined)).toBe(true);
});

const travel='# 实验记录初稿\n\n观测在星期一。\n\n标本来自北京。\n\n实验台备有仪器。\n\n晚上记录数据。\n\n结束归档。';
const renamed=travel.replace('实验记录初稿','蓝组实验纪要');
const nextDay=renamed.replace('星期一','星期二');
const withoutCamera=nextDay.replace('实验台备有仪器。\n\n','');
const desktopEdit=(body:string)=>body.replace('北京','杭州').replace('晚上','中午')+'\n\n请标注样本编号。';

it.each(['history','background','timer','restart','peer'])('updates local history during the interval and publishes on %s',async trigger=>{
  const {phone,mac}=await twoDevices();
  for (const d of [phone,mac]) {
    d.app.metadataCache.getFileCache=()=>({frontmatter:{'writer-id':'sheet-a'}});
    d.data.raw=header+travel;
  }
  const pause=async(body:string)=>{
    phone.edit(body);
    await vi.advanceTimersByTimeAsync(3100);
    await vi.waitFor(()=>expect(phone.history.status(phone.file)).toBe(''));
    expect((await phone.rows())[0]?.body).toBe(body);
  };
  await pause(renamed);
  await phone.send();
  await pause(nextDay);
  await pause(withoutCamera);
  expect((await phone.rows()).map(v=>v.body)).toEqual([withoutCamera,renamed]);
  const [latest,first]=await phone.rows();
  expect(latest?.base).toBe(first?.digest);
  expect(latest?.original).toBe(renamed);
  expect(latest?.shared).toBeFalsy();
  expect(first?.shared).toBe(true);
  expect(phone.notify).not.toHaveBeenCalled();
  if(trigger==='history') await phone.history.checkpoint(phone.file);
  if(trigger==='background') phone.history.flush(false);
  if(trigger==='timer') await vi.advanceTimersByTimeAsync(300000);
  if(trigger==='restart'){
    phone.history.dispose();
    phone.history=phone.create();
    phone.history.connect({registerInterval:vi.fn(),registerDomEvent:vi.fn()} as never);
    expect((await phone.rows())[0]?.body).toBe(withoutCamera);
  }
  mac.edit(desktopEdit(travel));
  await mac.commit();
  if(trigger==='peer')await mac.send();
  for(const d of [phone,mac,phone,mac,phone,mac])await d.history.sync!.sync();
  await vi.advanceTimersByTimeAsync(1600);
  for(const d of [phone,mac]){
    await vi.waitFor(()=>expect(d.data.raw).toBe(header+desktopEdit(withoutCamera)));
    expect((await d.rows()).some(v=>v.body===withoutCamera && v.shared)).toBe(true);
    await vi.waitFor(()=>expect(d.history.needsReview('id:sheet-a')).toBe(false));
  }
});
it.each(['hide','history'])('flushes a last committed edit without waiting for pause on %s',async trigger=>{
  const {phone}=await twoDevices();
  phone.data.raw=header+travel;
  phone.edit(renamed);await phone.commit();await phone.send();
  phone.edit(nextDay);
  phone.edit(withoutCamera);
  if(trigger==='hide')phone.history.flush(false);
  else await phone.history.checkpoint(phone.file);
  await vi.waitFor(()=>expect(phone.history.status(phone.file)).toBe(''));
  expect((await phone.rows()).map(v=>v.body)).toEqual([withoutCamera,renamed]);
  expect(phone.app.vault.process).not.toHaveBeenCalled();
});

it('does not overwrite a published head or the last good snapshot on a failed rolling update',async()=>{
  const {phone}=await twoDevices();
  phone.data.raw=header+travel;
  phone.edit(renamed);await phone.commit();await phone.send();
  phone.edit(nextDay);
  await vi.advanceTimersByTimeAsync(3100);
  await vi.waitFor(()=>expect(phone.history.status(phone.file)).toBe(''));
  await phone.history.checkpoint(phone.file);
  await phone.send();
  expect((await phone.rows())[0]?.shared).toBe(true);
  phone.data.fail=true;
  phone.edit(withoutCamera);
  await vi.advanceTimersByTimeAsync(3100);
  await vi.waitFor(()=>expect(phone.history.failed(phone.file)).toBe(true));
  expect((await phone.rows()).map(r=>r.body)).toEqual([nextDay,renamed]);
  phone.data.fail=false;
  phone.history.retry(phone.file);
  await vi.waitFor(()=>expect(phone.history.status(phone.file)).toBe(''));
  expect((await phone.rows()).map(r=>r.body)).toEqual([withoutCamera,nextDay,renamed]);
  expect(phone.notify).not.toHaveBeenCalled();
});
it('updates only the latest unpublished local version during a long interval',async()=>{
  vi.useFakeTimers();
  vi.stubGlobal('window',{setTimeout,clearTimeout});
  const h=harness(),history=h.create();
  history.setAutomatic(true);
  history.setMinutes(30);
  let prior=travel;
  for(const body of [renamed,nextDay,withoutCamera]){
    h.data.raw=header+body;
    history.edited(h.file,docOf(body),docOf(prior));
    await vi.advanceTimersByTimeAsync(3100);
    await vi.waitFor(()=>expect(history.status(h.file)).toBe(''));
    expect((await h.store.list('id:sheet-a'))[0]?.body).toBe(body);
    prior=body;
  }
  expect((await h.store.list('id:sheet-a')).map(v=>v.body)).toEqual([withoutCamera,renamed]);
  expect(h.app.vault.process).not.toHaveBeenCalled();
});

it.each(['exact','other editor','different disk'])('protects a last pre-write revision on pagehide only with an exact parent and buffer (%s)',async mode=>{
  const {phone}=await twoDevices();
  const prefix=header.replace(/\r\n/g,'\n');
  phone.data.raw=prefix+nextDay;
  phone.edit(withoutCamera);
  phone.data.raw=prefix+(mode==='different disk'?travel:nextDay);
  const view=Object.assign(new MarkdownView(),{file:phone.file,getViewData:()=>prefix+(mode==='other editor'?travel:withoutCamera)});
  phone.app.workspace.getLeavesOfType=()=>[{view}];
  phone.history.flush(false);
  if(mode==='exact'){
    await vi.waitFor(()=>expect(phone.history.status(phone.file)).toBe(''));
    expect((await phone.rows()).map(r=>[r.body,r.conflict])).toEqual([[withoutCamera,false]]);
  }else{
    await vi.waitFor(()=>expect(phone.history.failed(phone.file)).toBe(true));
    expect(await phone.rows()).toEqual([]);
  }
  expect(phone.app.vault.process).not.toHaveBeenCalled();
});

it.each(['verified','stale parent','different buffer'])('suspension before pagehide flush protects only authorized continuations (%s)',async mode=>{
  vi.useFakeTimers();
  vi.stubGlobal('window',{setTimeout,clearTimeout});
  const h=harness();
  let locked=false;
  const history=h.create(0,()=>locked);
  history.setAutomatic(true);
  h.data.raw=header+nextDay;
  await history.save(h.file,'auto');
  const view=Object.assign(new MarkdownView(),{file:h.file,getViewData:()=>header+(mode==='different buffer'?travel:withoutCamera)});
  h.app.workspace.getLeavesOfType=()=>[{view}];
  history.edited(h.file,docOf(withoutCamera),docOf(mode==='stale parent'?travel:nextDay));
  h.app.vault.read.mockClear();
  history.preparePause();
  locked=true;
  history.flush(false);
  if(mode==='verified'){
    await vi.waitFor(()=>expect(history.status(h.file)).toBe(''));
    expect((await h.store.list('id:sheet-a')).map(v=>v.body)).toEqual([withoutCamera,nextDay]);
  }else{
    await vi.advanceTimersByTimeAsync(3100);
    expect((await h.store.list('id:sheet-a')).map(v=>v.body)).toEqual([nextDay]);
  }
  expect(h.app.vault.read).not.toHaveBeenCalled();
  expect(h.app.vault.process).not.toHaveBeenCalled();
});

it.each(['delayed','restart','dirty','independent','divergent','late parent'])('reconciles the travel sheet after split delivery (%s)',async mode=>{
  const {phone,mac}=await twoDevices();
  const key='id:sheet-a';
  for (const d of [phone,mac]) {
    d.app.metadataCache.getFileCache=()=>({frontmatter:{'writer-id':'sheet-a'}});
    d.data.raw=header+travel;
  }
  phone.edit(renamed);
  await phone.commit();
  phone.edit(withoutCamera);
  await phone.history.checkpoint(phone.file);
  mac.edit(desktopEdit(travel));
  await mac.commit();
  const partial=header+travel.replace('实验记录初稿','');
  mac.data.raw=partial;
  await mac.history.checkSavedAppend(mac.file);
  expect(mac.history.needsReview(key)).toBe(true);
  const complete=header+desktopEdit(withoutCamera);
  if(mode==='late parent')mac.data.raw=complete;
  for(const d of [phone,mac,phone,mac])await d.history.sync!.sync();
  await vi.advanceTimersByTimeAsync(1800);
  await vi.waitFor(()=>expect(phone.data.raw).toBe(complete));
  if(mode!=='late parent'){
    expect(mac.data.raw).toBe(partial);
    expect(mac.history.needsReview(key)).toBe(true);
    if(mode==='restart')mac.history.dispose();
    mac.data.raw=mode==='independent'?complete+'改稿':mode==='divergent'?header+withoutCamera:complete;
    if(mode==='restart'){
      mac.history=mac.create();
      mac.history.connect({registerInterval:vi.fn(),registerDomEvent:vi.fn()} as never);
    }else{
      mac.data.dirty=mode==='dirty';
      await mac.history.checkSavedAppend(mac.file);
    }
    await vi.advanceTimersByTimeAsync(2500);
    if(mode==='dirty'){
      expect(mac.history.needsReview(key)).toBe(true);
      mac.data.dirty=false;
      await vi.advanceTimersByTimeAsync(6000);
    }
  }
  expect(mac.app.vault.process).not.toHaveBeenCalled();
  await vi.waitFor(()=>expect(mac.history.needsReview(key)).toBe(['independent','divergent'].includes(mode)));
  expect((await mac.rows()).map(v=>v.body)).toEqual(expect.arrayContaining([desktopEdit(travel),renamed,withoutCamera]));
  if(!mac.history.needsReview(key)){
    expect(mac.data.raw).toBe(complete);
    expect((await mac.rows()).find(v=>!v.origin)?.merged?.peer).toBe((await mac.rows()).find(v=>v.body===withoutCamera)?.id);
  }
});

it.each(['decision first','body first','restart','changed','wrong inputs','keep'])('acknowledges only the confirmed conflict on the other device (%s)',async mode=>{
  const {phone,mac}=await twoDevices();
  const key='id:sheet-a';
  const base='\n'+travel.replace('实验记录初稿','实验设备清单');
  const mobile='\n'+withoutCamera.replace('春日','夏日');
  const desktop=desktopEdit(base).replace('星期一','星期三').replace('仪器','两台仪器');
  const result=mode==='keep'?mobile:desktop.replace('实验设备清单','绿组实验纪要').replace('星期三','星期二');
  for (const d of [phone,mac]) {
    d.app.metadataCache.getFileCache=()=>({frontmatter:{'writer-id':'sheet-a'}});
    d.data.raw=header+base;
  }
  phone.edit(base.replace('实验设备清单',''));
  await phone.commit();
  phone.edit(mobile);
  await phone.history.checkpoint(phone.file);
  mac.edit(desktop);
  await mac.commit();
  mac.data.raw=header+mobile;
  for (const d of [mac,phone,mac,phone])await d.send();
  await vi.advanceTimersByTimeAsync(2000);
  await vi.waitFor(()=>expect([mac,phone].every(d=>d.history.needsReview(key))).toBe(true));
  await vi.waitFor(async()=>expect((await mac.rows()).some(v=>v.body===mobile && mac.history.needsReview(key,v.id))).toBe(true));
  const pending=(await mac.rows()).filter(v=>mac.history.needsReview(key,v.id));
  const local=pending.find(v=>v.body===desktop)!;
  const peer=reviewMatch(pending,local,mobile);
  expect(peer?.body).toBe(mobile);
  await mac.history.resolveEdits(mac.file,await mac.history.snapshot(mac.file),local,peer,result);
  expect(mac.data.raw).toBe(header+result);
  expect(mac.history.needsReview(key)).toBe(false);
  if(mode==='wrong inputs')await mac.store.change(key,rows=>rows.map(v=>v.resolves?
    {...v,resolves:v.resolves.map(ref=>({...ref,digest:'a'.repeat(64)}))}:v));
  if(mode==='body first'){
    phone.data.raw=header+result;
    await phone.history.checkSavedAppend(phone.file);
    await vi.advanceTimersByTimeAsync(1100);
    expect(phone.history.needsReview(key)).toBe(true);
  }
  await mac.send();await phone.send();
  await vi.advanceTimersByTimeAsync(1200);
  expect((await phone.rows()).some(v=>v.resolves && v.body===result)).toBe(true);
  if(!['keep','body first'].includes(mode))expect(phone.history.needsReview(key)).toBe(true);
  const raw=header+result+(mode==='changed'?'新草稿':'');
  phone.data.raw=raw;
  if(mode==='restart'){
    phone.history.dispose();
    phone.history=phone.create();
    phone.history.connect({registerInterval:vi.fn(),registerDomEvent:vi.fn()} as never);
  }else await phone.history.checkSavedAppend(phone.file);
  await vi.advanceTimersByTimeAsync(1600);
  await vi.waitFor(()=>expect(phone.history.needsReview(key)).toBe(['changed','wrong inputs'].includes(mode)));
  expect(phone.data.raw).toBe(raw);
  expect(phone.app.vault.process).not.toHaveBeenCalled();
  expect((await phone.rows()).map(v=>v.body)).toEqual(expect.arrayContaining([mobile,desktop]));
});

describe('foreground sync with both sheets left open',()=>{
  const key='id:sheet-a';
  async function openSheets(){
    const pair=await twoDevices();
    const alerts:string[]=[];
    for(const d of [pair.mac,pair.phone]){
      d.app.metadataCache.getFileCache=()=>({frontmatter:{'writer-id':'sheet-a'}});
      Object.assign(d.app.workspace,{getActiveFile:()=>d.file});
      d.data.raw=header+travel;
      d.history.observeVersions(()=>{
        const status=d.history.reviewStatus(key);
        if (status) alerts.push(status);
      });
    }
    return {...pair,alerts};
  }

  it.each(['body first','history first','dirty reload'])('no transient banner or dot: %s',async mode=>{
    const {phone,mac,alerts}=await openSheets();
    phone.edit(withoutCamera);await phone.commit();
    mac.edit(desktopEdit(travel));await mac.commit();
    if(mode==='body first'){
      mac.data.raw=header+withoutCamera;
      await mac.history.checkSavedAppend(mac.file);
      expect(mac.history.needsReview(key)).toBe(true);
      expect(mac.history.reviewStatus(key)).toBeUndefined();
    }
    if(mode==='dirty reload')mac.data.dirty=true;
    await phone.send();await mac.send();await phone.send();
    await vi.advanceTimersByTimeAsync(550);
    if(mode==='dirty reload'){
      expect(mac.app.vault.process).not.toHaveBeenCalled();
      mac.data.dirty=false;
    }
    await vi.advanceTimersByTimeAsync(2200);
    for(const d of [mac,phone]){
      await vi.waitFor(()=>expect(d.history.needsReview(key)).toBe(false));
      expect(d.data.raw).toBe(header+desktopEdit(withoutCamera));
    }
    expect(alerts).toEqual([]);
  });

  it('keeps a missing peer protected and offers neutral review on timeout',async()=>{
    const {mac,alerts}=await openSheets();
    mac.edit(desktopEdit(travel));await mac.commit();await mac.send();
    mac.data.raw=header+withoutCamera;
    await mac.history.checkSavedAppend(mac.file);
    expect(mac.create().needsReview(key)).toBe(true);
    await vi.advanceTimersByTimeAsync(17000);
    expect(alerts).toEqual(['saved']);
    expect(mac.app.vault.process).not.toHaveBeenCalled();
    expect(mac.history.reviewStatus(key)).toBe('saved');
  });

  it('shows verified conflicting choices promptly and does not re-hide an existing alert',async()=>{
    const {phone,mac,alerts}=await openSheets();
    phone.edit(withoutCamera);await phone.commit();
    mac.edit(travel.replace('星期一','星期三').replace('仪器','两台仪器'));await mac.commit();
    await phone.send();await mac.send();await phone.send();
    expect(alerts).toEqual([]);
    await vi.advanceTimersByTimeAsync(1200);
    for(const d of [phone,mac]){
      await vi.waitFor(()=>expect(d.history.reviewStatus(key)).toBe('conflict'));
      d.history.resumeSharing();
      expect(d.history.reviewStatus(key)).toBe('conflict');
      expect(d.app.vault.process).not.toHaveBeenCalled();
      d.history.dispose();
    }
  });

  it.each(['online','idle'])('shares the latest edit without navigation or backgrounding: %s',async mode=>{
    const {phone,mac}=await openSheets();
    phone.edit(renamed);await phone.commit();await phone.send();
    phone.edit(withoutCamera);await phone.commit();
    expect((await phone.rows())[0]?.shared).toBeFalsy();
    if(mode==='online')phone.history.resumeSharing();
    await vi.advanceTimersByTimeAsync(mode==='online'?700:5700);
    await vi.waitFor(async()=>expect((await phone.rows())[0]?.shared).toBe(true));
    await mac.send();
    expect((await mac.rows()).some(v=>v.body===withoutCamera)).toBe(true);
    phone.history.dispose();mac.history.dispose();
  });

  it('finds delayed version files after reconnect without vault or file-open notifications',async()=>{
    const {mac,phone}=await openSheets();
    mac.history.resumeSharing();
    await vi.advanceTimersByTimeAsync(650);
    await mac.send();
    phone.edit(renamed);await phone.commit();await phone.send();
    expect(await mac.rows()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1600);
    await vi.waitFor(async()=>expect((await mac.rows())[0]?.body).toBe(renamed));
    expect(mac.app.vault.process).not.toHaveBeenCalled();
    mac.history.dispose();phone.history.dispose();
  });
});
