import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {TFile} from 'obsidian';
import {WritingSync, preferenceFolder as dir} from '../src/writing-sync';
import {DEFAULT_SETTINGS} from '../src/types';
import {sha256Text} from '../src/sheet-model';
import {builtinMode, type UlyssesThemePreset as Theme} from '../src/themes/ulysses-theme';

beforeEach(()=>vi.stubGlobal('window',globalThis));
afterEach(()=>{vi.clearAllTimers();vi.unstubAllGlobals();vi.useRealTimers();});

function theme(id:string):Theme {
  const css = {getPropertyValue:()=> '#112233'} as unknown as CSSStyleDeclaration;
  return {id:'ulixes-custom-'+id,displayName:id,sourceVersion:'builtin',light:builtinMode('light',css),dark:builtinMode('dark',css)};
}
function device(files=new Map<string,string>(),local=new Map<string,unknown>(),settings=structuredClone(DEFAULT_SETTINGS)) {
  const nodes = new Map<string,TFile>();
  const warnings = vi.fn(), changed=vi.fn();
  const flags = {locked:false,quota:false,offline:false,replace:false};
  const read = async(path:string)=>{ if (flags.offline) throw Error('offline'); return files.get(path)!; };
  const vault={
    adapter:{exists:async(path:string)=>path===dir || files.has(path),
      stat:async(path:string)=>({type:'file',size:files.get(path)?.length,mtime:0}),
      list:async()=>({files:[...files.keys()]}),read},
    create:vi.fn(async(path:string,body:string)=>{
      if(flags.offline || files.has(path)) throw Error('not writable');
      expect(path).toMatch(/^_Ulixes Filters\/Preferences\/p-[\w-]+\.json$/);
      files.set(path,body);
    }),
    getAbstractFileByPath(path:string){
      if(!nodes.has(path)) nodes.set(path,new TFile(path));
      return nodes.get(path);
    },
    read:(file:TFile)=>read(file.path),
    process:vi.fn(async(file:TFile,run:(value:string)=>string)=>{
      if(flags.replace) files.set(file.path,'unrelated bytes');
      files.set(file.path,run(files.get(file.path)!));
    })
  };
  const app={vault,loadLocalStorage:(k:string)=>structuredClone(local.get(k)),saveLocalStorage:(k:string,value:unknown)=>{
    if(flags.quota)throw Error('storage full'); local.set(k,structuredClone(value));
  }};
  const sync=new WritingSync(app as never,settings,(v):v is Theme=>!!v && typeof v==='object' && 'light' in v,
    ()=>!flags.locked,changed,warnings);
  const save=()=>sync.committed(structuredClone(settings));
  return {sync,files,settings,local,flags,vault,changed,warnings,save};
}

it('does not create files on default startup or send non-writing settings',async()=>{
  const a=device();
  Object.assign(a.settings,{language:'zh-CN',lockIdleMinutes:4,rootFolder:'Secret',followImportedTitles:true,
    nativeTrashOrigins:{'x':'Draft'},favoriteKeywords:['keyword'],navigationOrders:{foo:['bar']}});
  a.save();await a.sync.sync();expect(a.files.size).toBe(0);
  a.settings.writingFont='mono';a.save();await a.sync.sync();
  expect([...a.files.values()][0]).not.toMatch(/Secret|Draft|keyword|language|folder|navigation|lockIdle|history|followImported/i);
});
it('bootstraps existing settings and themes without resetting them on a fresh device',async()=>{
  const mac=device(undefined,undefined,{...structuredClone(DEFAULT_SETTINGS),focusLineWidth:880,
    importedThemes:[theme('A')],editorTheme:theme('A').id});
  await mac.sync.sync();const phone=device(mac.files);await phone.sync.sync();
  expect(phone.settings).toEqual(mac.settings);
  expect(phone.vault.create).not.toHaveBeenCalled();
  expect(device(new Map(),phone.local).settings).toEqual(mac.settings);
});
it('merges independent offline changes, including two custom themes',async()=>{
  const a=device(),b=device();
  a.settings.writingFont='serif';a.settings.importedThemes=[theme('A')];a.save();
  b.settings.writingSpacing='loose';b.settings.importedThemes=[theme('B')];b.save();
  await Promise.all([a.sync.sync(),b.sync.sync()]);
  for(const [k,v] of a.files)b.files.set(k,v);
  for(const [k,v] of b.files)a.files.set(k,v);
  await Promise.all([a.sync.sync(),b.sync.sync()]);
  for (const d of [a,b]){
    expect(d.settings.writingSpacing).toBe('loose');expect(d.settings.writingFont).toBe('serif');
    expect(d.settings.importedThemes.map(t=>t.displayName).sort()).toEqual(['A','B']);
  }
});
it('converges on one value for simultaneous writes and accepts later edits',async()=>{
  const a=device(),b=device(a.files);
  a.settings.focusLineWidth=560;b.settings.focusLineWidth=980;a.save();b.save();
  await a.sync.sync();await b.sync.sync();await a.sync.sync();
  expect(a.settings.focusLineWidth).toBe(b.settings.focusLineWidth);
  b.settings.focusLineWidth=640;b.save();await b.sync.sync();await a.sync.sync();
  expect(a.settings.focusLineWidth).toBe(640);
});
it('does not resurrect a removed theme from delayed older files',async()=>{
  const a=device(),b=device(a.files);
  a.settings.importedThemes=[theme('A')];a.settings.editorTheme=theme('A').id;a.save();
  await a.sync.sync();await b.sync.sync();const [path,text]=[...a.files][0]!;
  a.settings.importedThemes=[];a.settings.editorTheme='simple';a.save();
  await a.sync.sync();await b.sync.sync();b.files.set(path,text);await b.sync.sync();
  expect(b.settings.editorTheme).toBe('simple');expect(b.settings.importedThemes).toEqual([]);
});
it('keeps the previous theme if its replacement has not arrived yet',async()=>{
  const a=device(),b=device(a.files);
  a.settings.editorTheme=theme('Sea').id;a.save();await a.sync.sync();await b.sync.sync();
  expect(b.settings.editorTheme).toBe('freestraction');
  a.settings.importedThemes=[theme('Sea')];a.save();await a.sync.sync();await b.sync.sync();
  expect(b.settings.editorTheme).toBe(theme('Sea').id);
});
it('retries an offline save after a restart',async()=>{
  const a=device();a.flags.offline=true;a.settings.defaultGoalWords=1500;a.save();await a.sync.sync();
  expect(a.warnings).toHaveBeenCalledOnce();expect(a.files.size).toBe(0);
  const restart=device(a.files,a.local);await restart.sync.sync();
  const b=device(a.files);await b.sync.sync();expect(b.settings.defaultGoalWords).toBe(1500);
});
it('retries after local storage recovers',async()=>{
  const a=device();a.flags.quota=true;a.settings.writingSpacing='compact';a.save();
  await a.sync.sync();expect(a.files.size).toBe(0);a.flags.quota=false;await a.sync.sync();
  const b=device(a.files);await b.sync.sync();expect(b.settings.writingSpacing).toBe('compact');
});
it('never replaces a changed document between read and commit',async()=>{
  const a=device();a.settings.writingSpacing='compact';a.save();await a.sync.sync();
  a.flags.replace=true;a.settings.writingSpacing='loose';a.save();await a.sync.sync();
  expect([...a.files.values()]).toEqual(['unrelated bytes']);expect(a.warnings).toHaveBeenCalled();
  await a.sync.sync();expect(a.vault.process).toHaveBeenCalledOnce();
});
it('skips partial files, then applies the repaired copy',async()=>{
  const a=device();a.settings.editorTheme='simple';a.save();await a.sync.sync();
  const [k,v]=[...a.files][0]!;a.files.set(k,v.slice(0,-4));
  const b=device(a.files);await b.sync.sync();expect(b.settings.editorTheme).toBe('freestraction');
  expect(b.warnings).toHaveBeenCalledOnce();a.files.set(k,v);await b.sync.sync();
  expect(b.settings.editorTheme).toBe('simple');
});
it.each([['rootFolder','New'],['lockOnStart',false],['writingFont','url(x)'],['focusLineWidth',99999],
  ['theme/ulixes-custom-A',{...theme('A'),dark:{...theme('A').dark,foreground:'url(x)'}}]])('rejects even checksummed untrusted %s',async(key,value)=>{
  const a=device(),id='external',format='ulixes-writing-v1';
  const entries=[{key,value,n:9,device:id}];
  a.files.set(dir+'/p-'+id+'.json',JSON.stringify({format,device:id,entries,check:await sha256Text(JSON.stringify([format,id,entries]))}));
  await a.sync.sync();expect(a.settings).toEqual(DEFAULT_SETTINGS);expect(a.warnings).toHaveBeenCalledOnce();
});
it('stays idle while locked and after unload',async()=>{
  const a=device();a.flags.locked=true;a.settings.editorTheme='simple';a.save();
  await a.sync.sync();a.sync.dispose();a.flags.locked=false;await a.sync.sync();expect(a.files.size).toBe(0);
});
it('only acknowledges matching external writing fields',async()=>{
  const a=device();const before=structuredClone(a.settings);
  a.settings.writingFont='mono';a.save();
  expect(a.sync.matchesExternal(before,a.settings)).toBe(true);
  for (const overrides of [{writingFont:'serif'},{notesFolder:'Other'},{nativeTrashOrigins:{a:'b'}},{lockOnStart:false}])
    expect(a.sync.matchesExternal(before,{...a.settings,...overrides})).toBe(false);
});
it('queues real commits automatically and never shares an unsaved draft',async()=>{
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
  const a=device();a.settings.writingFont='mono';
  await a.sync.sync();expect(a.files.size).toBe(0);a.save();
  await vi.advanceTimersByTimeAsync(310);await a.sync.sync();
  expect(a.files.size).toBe(1);expect(a.warnings).not.toHaveBeenCalled();
});

it.each([true,false])('only presents focus width on supported layouts (phone %s)',async phone=>{
  const {Platform}=await import('obsidian');
  const {ManuscriptStudioSettingTab}=await import('../src/settings');
  const old=Platform.isPhone;
  try {
    Object.assign(Platform,{isPhone:phone});
    for (const lang of ['zh','en']) {
      const plugin={register:vi.fn(),lock:{hasPassword:()=>false,touchEnabled:()=>false},t:(zh:string,en:string)=>lang==='zh'?zh:en,settings:structuredClone(DEFAULT_SETTINGS)};
      const tab=new ManuscriptStudioSettingTab({} as never,plugin as never);
      const names=tab.getSettingDefinitions().flatMap(g=>g.items.map(item=>item.name));
      expect(names.includes(plugin.t('专注模式正文宽度','Focus mode text width'))).toBe(!phone);
      expect(names).toContain(plugin.t('正文字体','Text font'));
      expect(names).toContain(plugin.t('行距','Line spacing'));
      expect(plugin.settings.focusLineWidth).toBe(760);
    }
  } finally {Object.assign(Platform,{isPhone:old});}
});

it('two legacy custom themes with the same generated ID',async()=>{
 const make=(name:string)=>({...theme(name),id:'ulixes-custom-simple-2'})
 const a=device(undefined,undefined,{...structuredClone(DEFAULT_SETTINGS),importedThemes:[make('Ocean')]})
 const b=device(a.files,undefined,{...structuredClone(DEFAULT_SETTINGS),importedThemes:[make('Moon')]})
 await a.sync.sync();await b.sync.sync()
 expect(b.settings.importedThemes.map(x=>x.displayName)).toContain('Moon')
})
it('preference file restored to an older valid copy',async()=>{
 const a=device();a.settings.focusLineWidth=640;a.save();await a.sync.sync()
 const [id,old]=[...a.files][0]!
 a.settings.focusLineWidth=880;a.save();await a.sync.sync()
 a.files.set(id,old);await a.sync.sync();const b=device(a.files);await b.sync.sync()
 expect(b.settings.focusLineWidth).toEqual(880)
 a.settings.focusLineWidth=980;a.save();await a.sync.sync();await a.sync.sync();await b.sync.sync()
 expect(b.settings.focusLineWidth).toEqual(980)
})
it('cache failure after a successful local theme save, then immediate restart',async()=>{
 const a=device();a.settings.importedThemes=[theme('Blue')];a.save();await a.sync.sync()
 const edit=theme('Blue');edit.displayName='Green';edit.dark.strong.text='#12ff98'
 a.flags.quota=true;a.settings.importedThemes=[edit];a.save()
 const saved=structuredClone(a.settings);a.sync.dispose()
 const b=device(a.files,a.local,saved);await b.sync.sync()
 expect(b.settings.importedThemes[0]?.dark.strong.text).toBe('#12ff98')
 expect(b.settings.importedThemes[0]?.displayName).toBe('Green')
})
it('same-name independent custom themes with unique IDs',async()=>{
 const a=device(),b=device(a.files)
 a.settings.importedThemes=[theme('Ocean')];a.save();await a.sync.sync()
 b.settings.importedThemes=[{...theme('Ocean'),id:'ulixes-custom-other'}];b.save();await b.sync.sync()
 expect(new Set(b.settings.importedThemes.map(t=>t.displayName)).size).toBe(2)
})
it('one invalid local theme must not stop unrelated incoming preferences',async()=>{
 const a=device(),b=device(a.files)
 b.settings.importedThemes=[{...theme('Ocean'),displayName:'x'.repeat(520)}];b.save()
 a.settings.writingFont='mono';a.save();await a.sync.sync();await b.sync.sync()
 expect(b.settings.writingFont).toBe('mono')
})

function legacy(name:string,color:string,id='ulixes-custom-simple-2') {
  const t = {...theme(name),id};
  t.light.strong.text=color;
  return {...structuredClone(DEFAULT_SETTINGS),importedThemes:[t],editorTheme:id};
}
it.each(['ulixes-custom-simple-2','ulysses-ocean'])('preserves old themes and selection in either order: %s',async id=>{
  for (const colors of [['#331122','#229900'],['#229900','#331122']] as const) {
    const a=device(undefined,undefined,legacy('Ocean',colors[0],id));await a.sync.sync();
    const input=legacy('Ocean',colors[1],id);
    const b=device(a.files,undefined,structuredClone(input));await b.sync.sync();
    const verify=(d:ReturnType<typeof device>)=>{
      const list=d.settings.importedThemes;
      expect(list.map(t=>t.displayName).sort()).toEqual(['Ocean','Ocean (2)']);
      expect(list.find(t=>t.id===d.settings.editorTheme)?.light.strong.text).toBe(colors[1]);
      expect(list.every(t=>t.id.startsWith(id.startsWith('ulysses-')?'ulysses-':'ulixes-custom-'))).toBe(true);
    };
    verify(b);
    expect([...b.local.values()][0]).toMatchObject({originals:input.importedThemes});
    b.sync.dispose();
    const c=device(a.files,b.local,input);await c.sync.sync();verify(c);
    c.settings.defaultGoalWords=500;c.save();await a.sync.sync();await c.sync.sync();
    verify(c);verify(a);
    const restart=device(c.files,c.local,structuredClone(c.settings));await restart.sync.sync();verify(restart);
    expect(restart.warnings).not.toHaveBeenCalled();
  }
});
it('deduplicates identical initial themes, respects confirmed removal on a late device',async()=>{
  const old=()=>legacy('Lake','#432156');
  const a=device(undefined,undefined,old());await a.sync.sync();
  const b=device(a.files,undefined,old());await b.sync.sync();
  expect(b.settings.importedThemes).toHaveLength(1);
  a.settings.importedThemes=[];a.settings.editorTheme='simple';a.save();await a.sync.sync();
  const late=device(a.files,undefined,old());await late.sync.sync();
  expect(late.settings.importedThemes).toHaveLength(0);
  await b.sync.sync();expect(b.settings.importedThemes).toHaveLength(0);
});
it('resolves independently bootstrapped legacy themes once even with delayed replicas',async()=>{
  const a=device(undefined,undefined,legacy('Moon','#221133'));
  const b=device(undefined,undefined,legacy('Lake','#115544'));
  await a.sync.sync();await b.sync.sync();
  const old=[...a.files,...b.files];
  const relay=async()=>{
    for(const [k,v] of a.files) if(k===old[0]![0]) b.files.set(k,v);
    for(const [k,v] of b.files) if(k===old[1]![0]) a.files.set(k,v);
    await a.sync.sync();await b.sync.sync();
  };
  await relay();await relay();await relay();
  for(const d of [a,b]) expect(d.settings.importedThemes.map(t=>t.displayName).sort()).toEqual(['Lake','Moon']);
  expect(a.settings.editorTheme).toBe(b.settings.editorTheme);
  const copy=a.settings.importedThemes.find(t=>t.id!=='ulixes-custom-simple-2')!;
  a.settings.importedThemes=a.settings.importedThemes.filter(t=>t!==copy);a.settings.editorTheme='simple';a.save();
  await a.sync.sync();await relay();await relay();
  expect(b.settings.importedThemes).toHaveLength(1);
  for(const [k,v] of old)a.files.set(k,v);
  await a.sync.sync();await a.sync.sync();
  expect(a.settings.importedThemes).toHaveLength(1);
});
it('recovers a quota failure twice, including another setting saved before quit',async()=>{
  const a=device();a.settings.importedThemes=[theme('Blue')];a.save();await a.sync.sync();
  a.flags.quota=true;
  a.settings.importedThemes[0]!.displayName='Green';a.save();a.settings.defaultGoalWords=888;a.save();
  a.sync.dispose();
  const b=device(a.files,a.local,structuredClone(a.settings));
  b.flags.quota=true;await b.sync.sync();b.sync.dispose();
  const c=device(b.files,b.local,structuredClone(b.settings));
  c.settings.writingSpacing='loose';c.save();await c.sync.sync();
  const other=device(a.files);await other.sync.sync();
  expect(other.settings).toMatchObject({writingSpacing:'loose',defaultGoalWords:888,importedThemes:[{displayName:'Green'}]});
});
it('retains edits when the ledger is over its size limit, then retries after reducing it',async()=>{
  const a=device();a.settings.importedThemes=[theme('Blue')];a.save();await a.sync.sync();
  a.settings.importedThemes=[{...theme('Blue'),displayName:'Green',sourceVersion:'x'.repeat(2100000)}];a.save();
  expect(a.warnings).toHaveBeenCalledOnce();
  const b=device(a.files,a.local,structuredClone(a.settings));await b.sync.sync();
  expect(b.settings.importedThemes[0]?.displayName).toBe('Green');
  b.settings.importedThemes[0]!.sourceVersion='builtin';b.save();await b.sync.sync();
  const other=device(a.files);await other.sync.sync();
  expect(other.settings.importedThemes[0]?.displayName).toBe('Green');
});
it('does not replay old settings from disk after receiving a newer remote palette and font',async()=>{
  const a=device(),b=device(a.files);a.settings.importedThemes=[theme('Lake')];a.save();await a.sync.sync();await b.sync.sync();
  b.save();const onDisk=structuredClone(b.settings);
  a.settings.writingFont='mono';a.settings.importedThemes[0]!.displayName='Sea';a.save();
  await a.sync.sync();await b.sync.sync();
  const c=device(a.files,b.local,onDisk);await c.sync.sync();
  expect(c.settings.writingFont).toBe('mono');
  expect(c.settings.importedThemes.map(t=>t.displayName)).toEqual(['Sea']);
});
it('repairs a known rollback on a timed pass after two restarts, refuses a foreign replacement',async()=>{
  const a=device();a.settings.focusLineWidth=640;a.save();await a.sync.sync();
  const [path,old]=[...a.files][0]!;
  a.settings.focusLineWidth=880;a.save();await a.sync.sync();
  const b=device(a.files,a.local,structuredClone(a.settings));await b.sync.sync();
  const c=device(a.files,a.local,structuredClone(b.settings));
  c.files.set(path,old);await c.sync.sync(false);
  expect(c.files.get(path)).toContain('880');
  const raw=JSON.parse(old);raw.entries[0].value=740;
  raw.check=await sha256Text(JSON.stringify([raw.format,raw.device,raw.entries]));
  for(const text of [JSON.stringify(raw),old.slice(0,-1)]){
    c.files.set(path,text);await c.sync.sync();expect(c.files.get(path)).toBe(text);
    expect(c.settings.focusLineWidth).toBe(880);expect(c.warnings).toHaveBeenCalled();
  }
});
it('skips an invalid preset but accepts a valid font in the same checked document',async()=>{
  const a=device(),id='peer',format='ulixes-writing-v1';
  const entries=[{key:'theme/ulixes-custom-A',value:{...theme('A'),displayName:'A'.repeat(513)},n:1,device:id},
    {key:'writingFont',value:'serif',n:1,device:id}];
  const raw=JSON.stringify({format,device:id,entries,check:await sha256Text(JSON.stringify([format,id,entries]))});
  a.files.set(dir+'/p-'+id+'.json',raw);
  await a.sync.sync();expect(a.settings.writingFont).toBe('serif');
  expect(a.settings.importedThemes).toHaveLength(0);expect([...a.files.values()]).toEqual([raw]);
  expect(a.warnings).toHaveBeenCalled();
});
it('reserves existing suffixes, built-ins and Unicode-equivalent names regardless of order',async()=>{
  const {distinctThemeNames,themeCopy,numberedName}=await import('../src/themes/ulysses-theme');
  const list=['Ocean','oCEAN','Ocean (2)',' SIMPLE ','café','cafe\u0301'].map((displayName,i)=>({...theme(String(i)),displayName}));
  const names=distinctThemeNames(list).map(t=>t.displayName);
  expect(names).toEqual(['Ocean','oCEAN (3)','Ocean (2)','SIMPLE (2)','café','cafe\u0301 (2)']);
  expect(distinctThemeNames([...list].reverse()).reverse().map(t=>t.displayName)).toEqual(names);
  const long='A'.repeat(507)+'🌊🌊X';
  expect(numberedName(long,2)).toBe('A'.repeat(507)+' (2)');
  expect(themeCopy({...theme('Ocean'),displayName:long},[]).displayName.length).toBeLessThanOrEqual(512);
});

it.each([1,3])('preserves independently edited legacy themes after %i offline saves',async(count)=>{
  for (const both of [true,false]) {
    const mac=device(undefined,undefined,legacy('Ocean','#112233'));
    const phone=device(undefined,undefined,legacy('Moon','#ff00aa'));
    for(const d of [mac,phone]){
      await d.sync.sync();
      if(d===phone && !both)continue;
      for(let n=0;n<count;n++){
        d.settings.importedThemes[0]!.displayName+='!';
        d.save();await d.sync.sync();
      }
    }
    for(let i=0;i<3;i++)for(const [a,b] of [[mac,phone],[phone,mac]] as const){
      for(const [k,v] of a.files)b.files.set(k,v);
      await b.sync.sync();
      const colors=b.settings.importedThemes.map(t=>t.light.strong.text);
      expect(colors.sort()).toEqual(['#112233','#ff00aa']);
      if(i===0 && b===phone && !both)
        expect(b.settings.importedThemes.find(t=>t.id===b.settings.editorTheme)?.light.strong.text).toBe('#ff00aa');
    }
  }
});
it('keeps one theme for repeated edits by peers with shared ancestry',async()=>{
  const a=device(undefined,undefined,legacy('Ocean','#112233')),b=device(a.files);
  await a.sync.sync();await b.sync.sync();
  for (const d of [b,a,b,a]){
    d.settings.importedThemes[0]!.displayName+=' 2';d.save();
    await d.sync.sync();await a.sync.sync();await b.sync.sync();
    expect(a.settings.importedThemes).toEqual(b.settings.importedThemes);
    expect(b.settings.importedThemes).toHaveLength(1);
  }
});
it('retries confirmed removals after lost cache writes, even across another settings save',async()=>{
  const a=device(), b=device(a.files);
  a.settings.importedThemes=[theme('A'),theme('B')];a.save();
  await a.sync.sync();await b.sync.sync();
  a.flags.quota=true;
  for (const preset of [...a.settings.importedThemes]){
    a.settings.importedThemes=a.settings.importedThemes.filter(v=>v.id!==preset.id);
    a.sync.recordRemoval(preset.id);a.save();
  }
  a.settings.defaultGoalWords=450;a.save();a.sync.dispose();
  const c=device(a.files,a.local,structuredClone(a.settings));
  expect(c.settings.importedThemes).toEqual([]);await c.sync.sync();await b.sync.sync();
  expect(b.settings.importedThemes).toEqual([]);
  expect([...a.files.values()].join('')).not.toContain('themeRemovals');
});
it('ignores missing presets and foreign or stale removal records',async()=>{
  const a=device();a.settings.importedThemes=[theme('A')];a.save();await a.sync.sync();
  a.settings.importedThemes=[];
  a.sync.recordRemoval(theme('A').id);
  for (const kind of ['missing','owner','device','revision']){
    const s=structuredClone(a.settings);
    if(kind==='missing')delete s.themeRemovals;
    if(kind==='owner')s.themeRemovals!.items[0]!.owner='someone';
    if(kind==='device')s.themeRemovals!.device='someone';
    if(kind==='revision')s.themeRemovals!.items[0]!.n++;
    const b=device(a.files,structuredClone(a.local),s);
    expect(b.settings.importedThemes).toHaveLength(1);
  }
});
