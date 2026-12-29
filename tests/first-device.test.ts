import {afterEach,it,expect,vi} from 'vitest';
import {MockElement,Platform,TFile} from 'obsidian';
import Plugin from '../src/main';
import {localKey} from '../src/storage-profile';
import { nativeSwitchRow, nativeToggleOn } from '../src/views/native-interface-guide';

const notices=vi.hoisted(()=>vi.fn());
vi.mock('obsidian',async original=>({
  ...await original<typeof import('obsidian')>(),
  requireApiVersion:()=>true,
  Notice:class {
    constructor(text:unknown,duration:number){notices(text,duration);} hide(){} },
}));
const defaults={...Platform};
afterEach(()=>{
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Object.assign(Platform,defaults,{isPhone:false,isIosApp:false});
});
function device(phone=false, native=false) {
  Object.assign(Platform,{isPhone:phone,isIosApp:phone,isMobile:phone,isDesktopApp:!phone});
  const prefs=new Map<string,unknown>();
  const view={showHome:vi.fn(),showNotes:vi.fn()};
  const workspace={
    rootSplit:{doc:{body:{classList:new Set<string>()},createDocumentFragment:vi.fn()}},
    getLeavesOfType:()=>[] as unknown[],getActiveFile:():TFile|null=>null,
  };
  const classes = new Set(native?['has-native-chrome']:[]);
  Object.assign(workspace.rootSplit.doc.body,{classList:{contains:(c:string)=>classes.has(c)}});
  const settings={isOpen:false,open:vi.fn(),openTabById:vi.fn()};
  const plugin=new Plugin({workspace,setting:settings,loadLocalStorage:(k:string)=>prefs.get(k),
    saveLocalStorage:(k:string,v:unknown)=>prefs.set(k,v)} as never,{} as never) as any;
  Object.assign(plugin,{settings:{language:'en'},lock:{isLocked:()=>false},register:vi.fn(),
    activateProjectNavigator:vi.fn(async()=>view),offerFirstImport:vi.fn(),offerLibraryEntry:vi.fn()});
  const start=(firstLibrary=false)=>{
    plugin.pendingFirstEntry={firstLibrary};
    return plugin.finishFirstEntry();
  };
  return {workspace,view,plugin,start,prefs,classes,settings};
}
it.each([false,true])('opens an empty workspace once per device, even with synced settings, phone=%s',async phone=>{
  const {plugin,start,view}=device(phone);
  await start();await start();
  expect(plugin.activateProjectNavigator).toHaveBeenCalledOnce();
  expect(phone?view.showHome:view.showNotes).toHaveBeenCalledOnce();
  expect(plugin.offerFirstImport).not.toHaveBeenCalled();
  expect(notices).not.toHaveBeenCalled();
});
it('does not take over unrelated writing or claim the library opened',async()=>{
  const {plugin,start,workspace,prefs}=device();
  workspace.getActiveFile=()=>new TFile('unrelated.md');
  await start(true);
  expect(plugin.offerLibraryEntry).toHaveBeenCalledWith(true);
  expect(plugin.offerFirstImport).not.toHaveBeenCalled();
  expect(plugin.activateProjectNavigator).not.toHaveBeenCalled();
  expect(prefs.size).toBe(0);
});
it('waits for unlock, reuses the phone navigator, and defers native advice until after welcome',async()=>{
  vi.useFakeTimers();vi.stubGlobal('window',globalThis);
  const {plugin,start,workspace,settings}=device(true,true);
  workspace.getLeavesOfType=()=>[{}];
  plugin.lock.isLocked=()=>true;
  await start(true);
  expect(notices).not.toHaveBeenCalled();
  expect(plugin.offerFirstImport).not.toHaveBeenCalled();
  plugin.lock.isLocked=()=>false;
  const welcome={};
  plugin.offerFirstImport.mockImplementation(()=>{plugin.migrationModal=welcome;});
  await plugin.finishFirstEntry();
  expect(plugin.activateProjectNavigator).not.toHaveBeenCalled();
  expect(plugin.offerFirstImport).toHaveBeenCalledOnce();
  expect(notices).not.toHaveBeenCalled();
  expect(settings.open).not.toHaveBeenCalled();
  plugin.onMigrationFlowClosed(welcome);
  expect(settings.openTabById).toHaveBeenCalledExactlyOnceWith('interface');
  plugin.showNativeAdvice();
  await start();
  expect(settings.open).toHaveBeenCalledOnce();
  expect(notices).not.toHaveBeenCalled();
  plugin.clearNativeGuide();
});
it('shows a visible fallback on navigator failure, allowing a later retry',async()=>{
  const {plugin,start,view}=device();
  plugin.activateProjectNavigator.mockRejectedValueOnce(new Error('startup'));
  await start();
  expect(plugin.offerLibraryEntry).toHaveBeenCalledOnce();
  await start();
  expect(view.showNotes).toHaveBeenCalledOnce();
});
it('hides Properties by default, with a per-view override only in Ulixes',()=>{
  const {plugin,workspace}=device();
  const cmds:any[]=[];
  plugin.addCommand=(c:unknown)=>cmds.push(c);
  plugin.registerCommands();
  const toggle=cmds.find(c=>c.id==='toggle-sheet-properties').checkCallback;
  const view={file:new TFile('Notes/test.md'),containerEl:{toggleClass:vi.fn()}};
  Object.assign(workspace,{getActiveViewOfType:()=>view});
  plugin.isOdysseyWritingFile=()=>false;
  expect(toggle(false)).toBe(false);
  plugin.isOdysseyWritingFile=()=>true;
  expect(toggle(true)).toBe(true);
  expect(view.containerEl.toggleClass).not.toHaveBeenCalled();
  toggle(false);toggle(false);
  expect(view.containerEl.toggleClass.mock.calls).toEqual([['ms-show-properties',true],['ms-show-properties',false]]);
});

it('opens Interface directly for late native chrome, once until the switch is off',async()=>{
  vi.useFakeTimers();vi.stubGlobal('window',globalThis);
  const {plugin,start,classes,settings}=device(true);
  await start();
  expect(settings.open).not.toHaveBeenCalled();
  for(let cycle=1;cycle<=2;cycle++){
    classes.add('has-native-chrome');
    plugin.showNativeAdvice();
    plugin.showNativeAdvice();
    expect(settings.open).toHaveBeenCalledTimes(cycle);
    expect(settings.openTabById).toHaveBeenCalledTimes(cycle);
    expect(settings.openTabById).toHaveBeenLastCalledWith('interface');
    classes.delete('has-native-chrome');
    plugin.showNativeAdvice();
    expect(plugin.clearNativeGuide).toBeUndefined();
    vi.advanceTimersByTime(3000);
    expect(notices).not.toHaveBeenCalled();
  }
});
it('checks each launch even if preferences have synced',async()=>{
  vi.useFakeTimers();vi.stubGlobal('window',globalThis);
  const stored=new Map<string,unknown>();
  for(const enabled of [true,true,true,false,true]){
    const {plugin,start,prefs,settings}=device(true,enabled);
    for(const [k,v] of stored)prefs.set(k,v);
    await start(stored.size===0);
    plugin.showNativeAdvice();
    expect(settings.openTabById).toHaveBeenCalledTimes(enabled?1:0);
    plugin.clearNativeGuide?.();
    for(const [k,v] of prefs)stored.set(k,v);
    expect(stored.size).toBeGreaterThan(0);
  }
});
it('avoids re-navigating an open Interface tab and respects leaving before the row loads',async()=>{
  vi.useFakeTimers();vi.stubGlobal('window',globalThis);
  const {settings,start}=device(true,true);
  const tab={id:'interface',containerEl:{querySelectorAll:()=>[]}};
  Object.assign(settings,{isOpen:true,activeTab:tab});
  await start();
  tab.id='editor';
  vi.advanceTimersByTime(3000);
  expect(settings.open).not.toHaveBeenCalled();
  expect(settings.openTabById).not.toHaveBeenCalled();
  expect(notices).not.toHaveBeenCalled();
});
it('uses the host switch state even if a drawer still looks native',async()=>{
  const {plugin,start,settings}=device(true,true);
  plugin.app.nativeChrome={isShown:()=>false};
  await start();
  expect(settings.openTabById).not.toHaveBeenCalled();
});
it('never opens Interface on Android, iPad or desktop',async()=>{
  for (const [phone,ios] of [[true,false],[false,true],[false,false]]){
    const {start,settings}=device(phone,true);
    Object.assign(Platform,{isIosApp:ios});
    await start();
    expect(settings.openTabById).not.toHaveBeenCalled();
  }
});
it('falls back to a single manual route if navigation throws or controls never appear',async()=>{
  vi.useFakeTimers();vi.stubGlobal('window',globalThis);
  for(const fail of [true,false]){
    notices.mockClear();
    const {plugin,settings,start}=device(true,true);
    plugin.settings.language='zh-CN';
    if(fail)settings.openTabById.mockImplementation(()=>{throw new Error('unavailable');});
    await start();
    if(!fail)expect(notices).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3000);
    plugin.showNativeAdvice();
    expect(settings.openTabById).toHaveBeenCalledExactlyOnceWith('interface');
    expect(notices).toHaveBeenCalledExactlyOnceWith('为使 Ulixes 正常显示，请在 Obsidian 的「设置」→「界面」中关闭「原生界面」。',10000);
  }
});
it('matches the control key in a group even when the host language differs',()=>{
  const definition={control:{key:'mobileNativeInterface'}},row={};
  const tab={id:'interface',settingItems:[{control:{key:'other'}},{items:[definition]}],
    containerEl:{contains:(node:unknown)=>node===row},getElementForDefinition:(d:unknown)=>d===definition?row:null};
  expect(nativeSwitchRow(tab as any)).toBe(row);
});
it('never guesses a toggle by position, partial name, or repeated names',()=>{
  const rows=(...labels:string[])=>labels.map(textContent=>({querySelector:()=>({textContent})}));
  const candidates=rows('Native menus','原生界面');
  const tab={id:'interface',containerEl:{querySelectorAll:()=>candidates}};
  expect(nativeSwitchRow(tab as any)).toBe(candidates[1]);
  candidates.push(...rows('原生界面'));
  expect(nativeSwitchRow(tab as any)).toBeUndefined();
  candidates.splice(1);
  expect(nativeSwitchRow(tab as any)).toBeUndefined();
});
it('reads ToggleComponent state instead of the stale checkbox event target',()=>{
  const classes=new Set(['checkbox-container','is-enabled']);
  const toggle={classList:{contains:(c:string)=>classes.has(c)},querySelector:()=>({checked:false})};
  expect(nativeToggleOn(toggle as any)).toBe(true);
  classes.delete('is-enabled');
  expect(nativeToggleOn(toggle as any)).toBe(false);
});

function restoredPhone() {
  vi.useFakeTimers();
  const {plugin,workspace}=device(true);
  const doc=workspace.rootSplit.doc;
  const classes=new Set<string>();
  let next:()=>void=()=>{};
  let ready=false;
  const drawer={querySelector:()=>({}),contains:()=>ready,getBoundingClientRect:()=>({left:0,right:393})};
  Object.assign(doc.body,{classList:{add:(c:string)=>classes.add(c),remove:(c:string)=>classes.delete(c)}});
  const guard={textContent:'',remove:vi.fn()};
  const head={append:vi.fn()};
  Object.assign(doc,{head,importNode:()=>guard,querySelector:()=>drawer,elementFromPoint:()=>({}),defaultView:{
    innerWidth:393, innerHeight:852, setTimeout, clearTimeout,
    requestAnimationFrame:(fn:()=>void)=>{next=fn;return 1;},cancelAnimationFrame:vi.fn(),
  }});
  plugin.deferRestoredEditor();
  expect(head.append).toHaveBeenCalledWith(guard);
  expect(guard.textContent).toContain('opacity:0');
  return {plugin,guard,hidden:()=>classes.has('ms-restoring-phone-library'),frame:(open:boolean)=>{ready=open;next();}};
}

it('keeps restored Markdown out of the way only until Library actually reaches the right edge',()=>{
  const {hidden,frame,guard}=restoredPhone();
  expect(hidden()).toBe(true);
  frame(false);
  expect(hidden()).toBe(true);
  frame(true);
  expect(guard.remove).toHaveBeenCalledOnce();
  expect(hidden()).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});
it('releases the restored editor immediately on navigation or if startup stalls',()=>{
  const first=restoredPhone();
  first.plugin.leavePhoneStartup();
  expect(first.hidden()).toBe(false);
  const second=restoredPhone();
  vi.advanceTimersByTime(3001);
  expect(second.hidden()).toBe(false);
  expect(second.guard.remove).toHaveBeenCalledOnce();
});

it('repairs a stale stock drawer offset during iOS startup only, leaving a visible full-width Library alone',()=>{
  vi.useFakeTimers();
  vi.stubGlobal('window',globalThis);
  const {plugin,workspace}=device(true);
  const doc=workspace.rootSplit.doc;
  const leftSplit={collapsed:false,collapse:vi.fn(),expand:vi.fn()};
  Object.assign(workspace,{leftSplit});
  Object.assign(doc.body,{hasClass:()=>false,addClass:vi.fn(),removeClass:vi.fn()});
  const drawer={offsetParent:{},querySelector:()=>({}),getBoundingClientRect:()=>({width:393})};
  let left=330;
  const root={style:{transform:'translateX(330px)'},getBoundingClientRect:()=>({left}),getAnimations:()=>[]};
  Object.assign(doc,{defaultView:{innerWidth:393},querySelector:(sel:string)=>sel.includes('mod-left')?drawer:root});
  plugin.repairPhoneDrawer();
  expect(leftSplit.collapse).not.toHaveBeenCalled();
  plugin.phoneDrawerCheckUntil=Date.now()+3000;
  plugin.repairPhoneDrawer();
  vi.advanceTimersByTime(380);
  expect(leftSplit.collapse).toHaveBeenCalledOnce();
  expect(leftSplit.expand).toHaveBeenCalledOnce();
  expect(doc.body.removeClass).toHaveBeenCalledWith('manuscript-studio-drawer-repair');
  left=393;
  plugin.repairPhoneDrawer();
  expect(leftSplit.collapse).toHaveBeenCalledOnce();
});

function appearance(phone=false,native=false) {
  const state=device(phone,native);
  const adapter={exists:vi.fn(async()=>true),read:vi.fn(async()=>JSON.stringify({cssTheme:'Community'})),write:vi.fn()};
  state.plugin.app.vault={configDir:'.custom',adapter};
  vi.useFakeTimers();
  vi.stubGlobal('window',globalThis);
  const tips:MockElement[]=[];
  const owner={defaultView:{
    performance,innerWidth:390,cancelAnimationFrame:vi.fn(),
    getComputedStyle:()=>({visibility:'visible'}),
    ResizeObserver:class {observe(){} disconnect(){}},
  },importNode:(tip:MockElement)=>Object.assign(tip,{
    classList:{toggle:vi.fn()},style:{setProperty:vi.fn()},scrollIntoView:vi.fn(),
  })};
  function element(left:number,width:number){
    const classes=new Set<string>();
    return {
      ownerDocument:owner,isConnected:true,
      classList:{add:(v:string)=>classes.add(v),remove:(v:string)=>classes.delete(v),contains:(v:string)=>classes.has(v)},
      getBoundingClientRect:()=>({left,width,right:left+width,bottom:60}),
    };
  }
  const picker={...element(160,100),tagName:'SELECT',selectedIndex:1,
    options:[{value:'',label:'Default'},{value:'Community',label:'Community'}]};
  const toggle=element(270,50);
  toggle.classList.add('checkbox-container');
  toggle.classList.add('is-enabled');
  const settings=state.settings;
  settings.open.mockImplementation(()=>{settings.isOpen=true;});
  settings.openTabById.mockImplementation((id:string)=>{
    const row={...element(10,340),style:{setProperty:vi.fn(),removeProperty:vi.fn()},
      appendChild:(tip:MockElement)=>tips.push(tip),scrollIntoView:vi.fn(),
      querySelector:(selector:string)=>{
        if(selector==='.setting-item-name')return {textContent:id==='interface'?'Native interface':'Themes'};
        if(selector==='.setting-item-control')return {querySelectorAll:()=>[picker]};
        if(selector.includes('.checkbox-container'))return toggle;
      }};
    const tab={id,containerEl:{querySelectorAll:()=>[row],contains:()=>true}};
    Object.assign(settings,{activeTab:tab});
    return tab;
  });
  return {...state,adapter,tips,picker,toggle};
}

it.each([true,false])('offers the default host theme without writing settings or repeating after choosing Default, phone=%s',async phone=>{
  const {start,plugin,settings,adapter,prefs,tips,picker}=appearance(phone);
  await start();await plugin.themeCheck;
  expect(adapter.read).toHaveBeenCalledExactlyOnceWith('.custom/appearance.json');
  expect(notices).not.toHaveBeenCalled();
  expect(settings.open).toHaveBeenCalledOnce();
  expect(tips[0]?.children.map(child=>child.textContent)).toEqual([
    'For Ulixes to display correctly,','switch your theme to Default.']);
  expect(picker.classList.contains('ms-native-toggle')).toBe(true);
  picker.selectedIndex=0;
  vi.advanceTimersByTime(260);
  expect(tips[0]?.isConnected).toBe(false);
  expect(picker.classList.contains('ms-native-toggle')).toBe(false);
  expect(settings.openTabById).toHaveBeenCalledExactlyOnceWith('appearance');
  expect(adapter.write).not.toHaveBeenCalled();
  const next=appearance(phone);
  for(const [key,value] of prefs)next.prefs.set(key,value);
  next.adapter.read.mockResolvedValue('{"cssTheme":""}');
  await next.start();await next.plugin.themeCheck;
  expect(next.adapter.exists).toHaveBeenCalledOnce();
  expect(next.settings.open).not.toHaveBeenCalled();
});

it.each(['{}','{"cssTheme":"","theme":"obsidian","enabledCssSnippets":["A"]}',
  '{"cssTheme":"Default"}','{"cssTheme":42}','{','null'])('does not confuse built-in colors or invalid data with an active community theme: %s',async data=>{
  const {start,adapter,plugin,settings}=appearance();
  adapter.read.mockResolvedValue(data);
  await start();await plugin.themeCheck;
  expect(notices).not.toHaveBeenCalled();
  expect(settings.open).not.toHaveBeenCalled();
});

it('does not prompt on unreadable appearance preferences or interrupt startup',async()=>{
  const {start,adapter,plugin}=appearance();
  adapter.read.mockRejectedValue(new Error('offline'));
  await start();await plugin.themeCheck;
  await start();
  expect(adapter.read).toHaveBeenCalledTimes(1);
  expect(notices).not.toHaveBeenCalled();
});

it.each([true,false])('finishes native setup first, even if chrome lags, layout first=%s',async layoutFirst=>{
  const {start,plugin,settings,classes,adapter,toggle,tips}=appearance(true,true);
  plugin.settings.language='zh-CN';
  plugin.offerFirstImport.mockImplementation(()=>{plugin.migrationModal={};});
  await start(true);
  expect(adapter.exists).not.toHaveBeenCalled();
  plugin.onMigrationFlowClosed(plugin.migrationModal);
  expect(settings.openTabById).toHaveBeenCalledExactlyOnceWith('interface');
  expect(adapter.exists).not.toHaveBeenCalled();
  expect(tips[0]?.children[1]?.textContent).toBe('请关闭「原生界面」');
  toggle.classList.remove('is-enabled');
  if(!layoutFirst)await vi.advanceTimersByTimeAsync(255);
  classes.clear();
  plugin.showNativeAdvice();plugin.showNativeAdvice();await plugin.themeCheck;
  expect(settings.open).toHaveBeenCalledOnce();
  expect(settings.openTabById.mock.calls).toEqual([['interface'],['appearance']]);
  expect(tips[0]?.isConnected).toBe(false);
  expect(tips[1]?.children.map(child=>child.textContent)).toEqual(['为使 Ulixes 正常显示，','请将主题切换为「默认」']);
  expect(notices).not.toHaveBeenCalled();
  expect(adapter.read).toHaveBeenCalledTimes(1);
});

it('discards delayed theme reads after locking, then checks again on unlock',async()=>{
  const {start,plugin,adapter,tips}=appearance();
  let release!:(value:string)=>void;
  adapter.read.mockReturnValueOnce(new Promise<string>(done=>{release=done;}));
  await start();
  const check=plugin.themeCheck;
  plugin.cancelPrivateRequests();
  release('{"cssTheme":"Stale"}');await check;
  expect(notices).not.toHaveBeenCalled();
  await plugin.finishFirstEntry();await plugin.themeCheck;
  expect(tips).toHaveLength(1);
});

it.each(['close','leave','lock'])('removes an active highlight on %s without reopening settings',async action=>{
  const {start,plugin,tips,settings,picker}=appearance();
  await start();await plugin.themeCheck;
  if(action==='close')settings.isOpen=false;
  if(action==='leave')Object.assign(settings,{activeTab:{id:'other'}});
  if(action==='lock')plugin.cancelPrivateRequests();
  vi.advanceTimersByTime(3000);
  plugin.showNativeAdvice();
  expect(tips[0]?.isConnected).toBe(false);
  expect(picker.classList.contains('ms-native-toggle')).toBe(false);
  expect(settings.openTabById).toHaveBeenCalledOnce();
  expect(notices).not.toHaveBeenCalled();
});

it('does not reopen Appearance after the user leaves during a delayed read',async()=>{
  const {start,plugin,settings,adapter,toggle}=appearance(true,true);
  let finish!:(value:string)=>void;
  adapter.read.mockReturnValueOnce(new Promise<string>(resolve=>{finish=resolve;}));
  await start();
  toggle.classList.remove('is-enabled');
  vi.advanceTimersByTime(255);
  await Promise.resolve();
  settings.isOpen=false;
  finish('{"cssTheme":"Community"}');await plugin.themeCheck;
  expect(settings.openTabById.mock.calls).toEqual([['interface']]);
});

it('uses a manual path without guessing if the host cannot show a picker',async()=>{
  const {start,plugin,settings,tips}=appearance();
  settings.openTabById.mockReturnValue(undefined);
  await start();await plugin.themeCheck;
  vi.advanceTimersByTime(2500);
  expect(tips).toHaveLength(0);
  expect(notices).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Settings → Appearance → Themes'),10000);
});

it.each([true,false])('does not let the legacy checked flag hide Cupertino after launch, phone=%s',async phone=>{
  const {start,plugin,adapter,prefs,settings}=appearance(phone);
  prefs.set(localKey('default-theme-checked'),true);
  adapter.read.mockResolvedValue('{"cssTheme":"Cupertino"}');
  await start();await plugin.themeCheck;
  expect(settings.openTabById).toHaveBeenCalledExactlyOnceWith('appearance');
  expect(adapter.write).not.toHaveBeenCalled();
});

it.each([true,false])('rechecks on explicit entry in the same session, without nagging on dismissal, phone=%s',async phone=>{
  const {start,plugin,adapter,settings,tips}=appearance(phone);
  plugin.revealLibrary=vi.fn();
  plugin.enterDesktopWriting=vi.fn();
  adapter.read.mockResolvedValueOnce('{}').mockResolvedValue('{"cssTheme":"Cupertino"}');
  await start();await plugin.themeCheck;
  expect(settings.open).not.toHaveBeenCalled();
  await plugin.activateLibrary();await plugin.themeCheck;
  expect(settings.openTabById).toHaveBeenCalledExactlyOnceWith('appearance');
  settings.isOpen=false;
  vi.advanceTimersByTime(260);
  await plugin.activateLibrary();await plugin.themeCheck;
  plugin.showNativeAdvice();plugin.showNativeAdvice();
  expect(settings.open).toHaveBeenCalledOnce();
  expect(tips[0]?.isConnected).toBe(false);
  adapter.read.mockResolvedValue('{"cssTheme":"Other"}');
  await plugin.activateLibrary();await plugin.themeCheck;
  expect(settings.open).toHaveBeenCalledTimes(2);
});

it('allows a fresh hint after returning to Default and enabling the very same theme',async()=>{
  const {start,plugin,settings,picker}=appearance(true);
  plugin.revealLibrary=vi.fn();
  await start();await plugin.themeCheck;
  picker.selectedIndex=0;
  vi.advanceTimersByTime(260);
  settings.isOpen=false;
  picker.selectedIndex=1;
  await plugin.activateLibrary();await plugin.themeCheck;
  expect(settings.open).toHaveBeenCalledTimes(2);
});

it('leaves unrelated settings alone during a theme change, then checks on opening Ulixes settings',async()=>{
  const {start,plugin,settings,adapter}=appearance(true);
  plugin.manifest.id='ulixes';
  adapter.read.mockResolvedValueOnce('{}');
  await start();await plugin.themeCheck;
  Object.assign(settings,{isOpen:true,activeTab:{id:'editor'}});
  plugin.onHostStyleChange();
  plugin.showNativeAdvice();await plugin.themeCheck;
  expect(settings.openTabById).not.toHaveBeenCalled();
  Object.assign(settings,{activeTab:{id:'ulixes'}});
  plugin.recheckEntryTheme();await plugin.themeCheck;
  expect(settings.openTabById).toHaveBeenCalledExactlyOnceWith('appearance');
  expect(settings.open).not.toHaveBeenCalled();
});

it('discards a stale community theme if the appearance preference changed during a read',async()=>{
  const {start,plugin,settings,adapter}=appearance();
  let finish!:(value:string)=>void;
  adapter.read.mockReturnValueOnce(new Promise<string>(resolve=>{finish=resolve;})).mockResolvedValue('{}');
  await start();
  plugin.onHostStyleChange();
  finish('{"cssTheme":"Community"}');
  await plugin.themeCheck;await plugin.themeCheck;
  expect(adapter.read).toHaveBeenCalledTimes(2);
  expect(settings.openTabById).not.toHaveBeenCalled();
});
