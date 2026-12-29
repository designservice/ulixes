import { afterEach, expect, it, vi } from 'vitest';
import Plugin from '../src/main';
import * as obsidian from 'obsidian';
import { LibraryFolderPicker, ManuscriptStudioSettingTab } from '../src/settings';
import { WriterLibraryView } from '../src/views/library-view';
import type { PhoneMenu } from '../src/views/phone-menu';
import { DEFAULT_SETTINGS } from '../src/types';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function settings(enabled = true, focusLineWidth = 760, status = 'missing', password = false, enrolled = false) {
  const rows: Row[] = [];
  class Row {
    settingEl = new obsidian.MockElement();
    infoEl = new obsidian.MockElement();
    nameEl = new obsidian.MockElement();
    descEl = new obsidian.MockElement();
    buttonEl = new obsidian.MockElement();
    options = new Map<string,string>();
    name = ''; value: unknown;
    change?: Function; click?: Function;
    controlEl = new obsidian.MockElement();
    constructor(public parent: any) {
      rows.push(this);
      this.settingEl.append(this.infoEl, this.controlEl);
    }
    setName(n:string) { this.name = n; this.nameEl.textContent = n; return this; }
    setHeading() {
      this.settingEl.addClass('setting-item-heading');
      this.nameEl.addClass('setting-item-name');
      this.infoEl.children.push(this.nameEl);
      this.parent.children.push(this.settingEl);
      return this;
    }
    desc = "";
    setDesc(d:string) { this.desc = d; return this; }
    setValue(v:unknown) { this.value = v; this.change?.(v); return this; }
    addOption(v:string,label:string) { this.options.set(v,label); return this; }
    onChange(fn:Function) { this.change = fn; return this; }
    onClick(fn:Function) { this.click = fn; return this; }
    buttons: string[] = [];
    setButtonText(label:string) { this.buttons.push(label); return this; }
    setDisabled() { return this; }
    setCta() { return this; }
    setTooltip() { return this; }
    addButton(fn:Function) { fn(this); return this; }
    addDropdown(fn:Function) { fn(this); return this; }
    addToggle(fn:Function) { fn(this); return this; }
    addText() { return this; }
    addSlider() { return this; }
  }
  vi.spyOn(obsidian,'Setting').mockImplementation((el:any) => new Row(el) as never);
  vi.stubGlobal('document',{createElement:()=>new obsidian.MockElement()});
  const plugin = {
    register:vi.fn(), t:(_:string,en:string)=>en, lock:{hasPassword:()=>password, touchStatus:()=>status, canEnableCompanion:()=>false, touchEnabled:()=>enrolled, supportsMacLogin:()=>true, startTouchSetup:vi.fn(), idleMinutes:()=>7, configure:vi.fn()},
    settings:{...DEFAULT_SETTINGS,focusLineWidth,manuscriptLight:enabled,lockIdleMinutes:7},
    saveSettings:vi.fn(), openMigration:vi.fn(), openSheetNames:vi.fn(),
    restoreImportedUlyssesDates:vi.fn(), refreshImportedTitleTracking:vi.fn(),
  };
  const tab = new ManuscriptStudioSettingTab({vault:{configDir:'.obsidian'}} as never,plugin as never);
  Object.assign(tab.containerEl, {ownerDocument: document});
  Object.assign(tab,{displayHistory:vi.fn()});
  tab.renderOverview();
  return {plugin,tab,rows,get:(name:string) => rows.find(row=>row.name===name)!};
}

it('places the editor theme under Writing and exposes no redundant appearance controls by default',()=>{
  const {rows} = settings();
  const names = rows.map(r=>r.name);
  expect(rows.find(row=>row.name==='Editor theme')?.descEl.querySelector('.ms-theme-pick')).toBeTruthy();
  expect(names).not.toContain('Appearance');
  expect(names).not.toContain('Ulixes appearance');
  expect(names).not.toContain('Restore Ulixes layout styling');
  expect(names[names.indexOf('Writing')+1]).toBe('Editor theme');
});

it.each([true, false])('shows the current Apple device in the app lock guide (tablet %s)', tablet => {
  const platform = obsidian.Platform;
  const previous = { isMobile: platform.isMobile, isIosApp: platform.isIosApp, isTablet: platform.isTablet };
  try {
    Object.assign(platform, { isMobile:true, isIosApp:true, isTablet:tablet });
    const guide = settings().get('System app lock (recommended)');
    guide.click!();
    expect(guide.desc).toContain(tablet ? 'iPadOS 18' : 'iOS 18');
    expect(guide.desc).not.toContain(tablet ? 'iOS 18' : 'iPadOS 18');
  } finally { Object.assign(platform, previous); }
});

it.each([true, false])('filters selected theme files before the archive reader (iOS %s)', ios => {
  const platform = obsidian.Platform;
  const previous = { isMobile:platform.isMobile, isIosApp:platform.isIosApp };
  try {
    Object.assign(platform, { isMobile:ios, isIosApp:ios });
    const {get,plugin}=settings();
    const read=vi.fn();
    Object.assign(plugin,{importUlyssesTheme:read});
    const picker=get('Editor theme').settingEl.children.find(e=>e.classes.has('ms-visually-hidden'))!;
    expect(picker.accept).toContain('.ultheme');
    expect(picker.accept).not.toMatch(/video|image/);
    const choose=(name:string,type:string)=>{
      Object.assign(picker,{files:[{name,type}],value:name});
      picker.trigger('change');
      expect(picker.value).toBe('');
    };
    choose('photo.heic','image/heic');
    choose('movie.mov','');
    choose('fake.ultheme','video/mp4');
    expect(read).not.toHaveBeenCalled();
    choose('Text.ULTHEME','application/octet-stream');
    choose('Theme.zip','application/zip');
    expect(read).toHaveBeenCalledTimes(2);
  } finally { Object.assign(platform,previous); }
});

it('does not offer migration controls for private builds',()=>{
  const {rows} = settings(false);
  expect(rows.map(r=>r.name)).not.toContain('Restore Ulixes layout styling');
});

it('does not offer biometric settings when authentication is handled by the OS',()=>{
  const {get} = settings();
  expect(get('Library password lock')).toBeDefined();
  expect(get('Lock after leaving')).toBeUndefined();
  expect(get('Lock on startup')).toBeUndefined();
});

it('groups file actions consistently and keeps display options under General',()=>{
  const {rows,tab,plugin}=settings();
  const names = rows.map(row=>row.name);
  expect(names).not.toContain('Library Display');
  expect(names).not.toContain('Advanced');
  expect(names.some(name => /restore.*dates/i.test(name))).toBe(false);
  expect(names.indexOf('Show archived projects')).toBeGreaterThan(names.indexOf('General'));
  expect(names.indexOf('Show material sheets')).toBeLessThan(names.indexOf('Writing'));
  expect(names.at(-1)).toBe('Library');
  const buttons = tab.containerEl.querySelector('.ms-file-menu')!.children;
  expect(buttons.map(button=>button.firstChild?.textContent)).toEqual([
    'Import','Folders & Naming','Version History',
  ]);
  expect(buttons.every(button=>button.tagName==='button')).toBe(true);
  expect(tab.displayHistory).not.toHaveBeenCalled();
  buttons[0]!.trigger('click');
  expect(plugin.openMigration).toHaveBeenCalledOnce();
  buttons[2]!.trigger('click');
  expect(tab.displayHistory).toHaveBeenCalledOnce();
});

it('opens folder locations without switching either folder',()=>{
  const {tab,get}=settings();
  tab.containerEl.querySelector('.ms-file-menu')!.children[1]!.trigger('click');
  expect(get('Projects folder').desc).toBe('Ulixes/Projects');
  expect(get('Notes folder').desc).toBe('Ulixes/Notes');
});

it('keeps the phone shortcuts short and opens Library from the bookshelf',()=>{
  const openSettings=vi.fn();
  const view = Object.assign(Object.create(WriterLibraryView.prototype), {
    plugin: {...settings().plugin,openSettings}, showMenu: vi.fn(),
  });
  view.showPhoneSettings({});
  const menu:PhoneMenu=view.showMenu.mock.calls[0][0];
  const entries=menu.items.filter(item=>item!=='separator');
  expect(entries.map(item=>item.title)).toEqual(['Writing','Version History','Privacy Lock','Library','All Settings']);
  expect(entries.map(item=>item.icon)).toEqual(['pen-tool','history','lock','library','f7-gear']);
  entries.forEach(item=>item.clickHandler?.());
  expect(openSettings.mock.calls).toEqual([['writing'],['history'],['privacy'],['library'],[]]);
});

it('offers date repair only in the import picker and waits for an explicit action',async()=>{
  const {tab,plugin,get} = settings();
  tab.containerEl.querySelector('.ms-file-menu')!.children[0]!.trigger('click');
  expect(get('Restore Original Dates')).toBeUndefined();
  plugin.openMigration.mock.calls[0]![3].renderPickerFooter();
  expect(get('Name untitled sheets')).toBeUndefined();
  expect(plugin.restoreImportedUlyssesDates).not.toHaveBeenCalled();
  await get('Restore Original Dates').click!();
  expect(plugin.restoreImportedUlyssesDates).toHaveBeenCalledOnce();
});

it('offers untitled sheet review under naming and waits for an explicit action',()=>{
  const {tab,plugin,get} = settings();
  tab.containerEl.querySelector('.ms-file-menu')!.children[1]!.trigger('click');
  expect(get('Auto-rename imported sheets')).toBeDefined();
  expect(get('Restore Original Dates')).toBeUndefined();
  expect(plugin.openSheetNames).not.toHaveBeenCalled();
  expect(plugin.restoreImportedUlyssesDates).not.toHaveBeenCalled();
  get('Name untitled sheets').click!();
  expect(plugin.openSheetNames).toHaveBeenCalledOnce();
  expect(plugin.restoreImportedUlyssesDates).not.toHaveBeenCalled();
});

it('never runs a bulk action on a file naming toggle',async()=>{
  const {get,plugin,tab} = settings();
  tab.containerEl.querySelector('.ms-file-menu')!.children[1]!.trigger('click');
  const naming = get('Auto-rename imported sheets');
  expect(naming.desc).toContain('first H1');
  expect(naming.desc).toContain('Keeps custom filenames');
  expect(get('Name untitled sheets').desc).toContain('Excludes imports');
  await naming.change!(true);
  expect(plugin.settings.followImportedTitles).toBe(true);
  await naming.change!(false);
  expect(plugin.settings.followImportedTitles).toBe(false);
  expect(plugin.refreshImportedTitleTracking).toHaveBeenCalledTimes(2);
  expect(plugin.openMigration).not.toHaveBeenCalled();
  expect(plugin.restoreImportedUlyssesDates).not.toHaveBeenCalled();
  expect(plugin.openSheetNames).not.toHaveBeenCalled();
});

it('keeps a former slider width, and applies and saves a preset immediately',async()=>{
  const {get,plugin} = settings(true,740);
  const field = get('Focus mode text width');
  expect(field.value).toBe('740');
  expect([...field.options.keys()]).toEqual(['560','640','740','760','880','980','custom']);
  expect(field.options.get('740')).toBe('740 px');
  expect(field.options.get('custom')).toBe('Custom…');
  const setProperty = vi.fn();
  const body = {style:{setProperty,removeProperty:vi.fn()},toggleClass:vi.fn(),removeClass:vi.fn(),addClass:vi.fn()};
  vi.stubGlobal('document',{body});
  const writer = new Plugin({} as never) as any;
  writer.settings = plugin.settings;
  plugin.saveSettings.mockImplementation(() => writer.applyAppearanceClass());
  await field.change!('880');
  expect(plugin.settings.focusLineWidth).toBe(880);
  expect(setProperty).toHaveBeenCalledWith('--manuscript-focus-width','880px');
  expect(plugin.saveSettings).toHaveBeenCalledOnce();
});

it('uses the same numeric menu for goals and saves the explicit None option',async()=>{
  const {plugin,get}=settings();
  const goal=get('New sheet word goal');
  expect([...goal.options.values()]).toEqual(['None','500','1,000','2,000','5,000','Custom…']);
  await goal.change!('2000');
  expect(plugin.settings.defaultGoalWords).toBe(2000);
  await goal.change!('0');
  expect(plugin.settings.defaultGoalWords).toBe(0);
  expect(get('Show project sheets').desc).toContain('All, Last 7 Days, Favorites and library filters');
  expect(get('Show archived projects').desc).toBe('');
  expect(get('Language').options.get('auto')).toBe('Match Obsidian');
  expect(get('Language').desc).toBe('');
});

it('filters existing folders locally and defers root changes until a path is chosen',()=>{
  const choose=vi.fn();
  const vault={getAllFolders:vi.fn(()=>[new obsidian.TFolder('Notes'),new obsidian.TFolder('Work/Ideas')]),
    getAbstractFileByPath:(path:string)=>path==='Memo.md'?new obsidian.TFile(path):null};
  const picker=new LibraryFolderPicker({vault} as never,(_,en)=>en,choose);
  expect(picker.getSuggestions('Ide')).toContain('Work/Ideas');
  expect(picker.getSuggestions('New/Projects')).toContain('New/Projects');
  for (const path of ['../bad','.obsidian','Memo.md','/outside']) expect(picker.getSuggestions(path)).toEqual([]);
  expect(vault.getAllFolders).toHaveBeenCalledOnce();
  expect(choose).not.toHaveBeenCalled();
  picker.onChooseSuggestion('Work/Ideas');
  expect(choose).toHaveBeenCalledExactlyOnceWith('Work/Ideas');
});

it.each([true,false])('puts system app lock guidance before the optional mobile password (iOS %s)', ios => {
  const platform = obsidian.Platform;
  const before = {isMobile:platform.isMobile,isIosApp:platform.isIosApp};
  try {
    Object.assign(platform,{isMobile:true,isIosApp:ios});
    const {rows,get} = settings();
    const password = get('Library password lock');
    const guide = get('System app lock (recommended)');
    const summary = guide.desc;
    expect(summary).toContain('all libraries');
    guide.click!();
    expect(guide.desc).toContain(ios ? 'Tap Require Face ID, Touch ID, or Passcode.' : 'If available');
    expect(guide.desc).not.toContain('twice');
    expect(guide.descEl.firstChild?.classes.has('ms-app-lock-guide')).toBe(true);
    expect(get('Privacy Lock')).toBeDefined();
    guide.click!();
    expect(guide.desc).toBe(summary);
    expect(get('Password hint')).toBeUndefined();
    expect(rows.indexOf(guide)).toBeLessThan(rows.indexOf(password));
    expect(password.desc).toBe('Unlock when you open or return to Obsidian.');
    expect(guide.desc).not.toMatch(/both locks/i);
    expect(get('Touch ID (recommended)')).toBeUndefined();
  } finally {Object.assign(platform,before);}
});

it.each(['Privacy Lock', '隐私锁'])('links the phone Library menu to the matching %s heading', label => {
  const {plugin,tab,rows,get} = settings();
  plugin.t = (zh, en) => label === '隐私锁' ? zh : en;
  rows.length = 0;
  tab.renderOverview();
  expect(get(label)).toBeDefined();
  const openSettings = vi.fn();
  const view = Object.assign(Object.create(WriterLibraryView.prototype), {
    plugin: {...plugin, openSettings}, showMenu: vi.fn(),
  });
  view.showPhoneSettings({});
  const menu: PhoneMenu = view.showMenu.mock.calls[0][0];
  const lock = menu.items.find(item => item !== 'separator' && item.icon === 'lock');
  if (!lock || lock === 'separator') throw new Error('Missing lock menu item');
  expect(lock.title).toBe(label);
  lock.clickHandler?.();
  expect(openSettings).toHaveBeenCalledExactlyOnceWith('privacy');
});

it('opens privacy dialogs in the document hosting the Settings tab at click time', () => {
  const {plugin,tab,get} = settings();
  const popupDocument = { defaultView: {} };
  Object.assign(tab.containerEl, {ownerDocument:popupDocument});
  get('Library password lock').click!();
  expect(plugin.lock.configure).toHaveBeenCalledWith('enable', expect.any(Function), popupDocument);
});

it.each([true,false])('describes library password timing in both languages (mobile %s)', mobile => {
  const before = obsidian.Platform.isMobile;
  try {
    Object.assign(obsidian.Platform,{isMobile:mobile});
    for (const enabled of [false,true]) {
      const {get,plugin,tab,rows} = settings(true,760,'ready',enabled);
      const desc = get('Library password lock').desc;
      expect(desc).toContain(mobile ? 'open or return to Obsidian' : enabled ? 'Obsidian starts' : 'at startup');
      expect(desc.startsWith('On.')).toBe(enabled);
      plugin.t = (zh) => zh;
      rows.length = 0;
      tab.renderOverview();
      const zh = get('文库密码锁').desc;
      expect(zh).toContain(mobile ? '打开或切回 Obsidian' : '启动');
      expect(zh.startsWith('已开启。')).toBe(enabled);
    }
  } finally { Object.assign(obsidian.Platform,{isMobile:before}); }
});

it('matches the Mac unlock methods to the current lock state', () => {
  const previous = obsidian.Platform.isMacOS;
  try {
    Object.assign(obsidian.Platform,{isMacOS:true});
    const touch = 'Touch ID (recommended)';
    const standalone = settings(true,760,'ready',false,true);
    expect(standalone.get(touch).desc).toContain('Mac login password');
    expect(standalone.get('Library password lock').desc).toContain('another way to unlock');
    expect(settings(true,760,'unavailable',false,true).get(touch).desc).toBe('Touch ID is unavailable. Use your Mac login password.');
    expect(settings(true,760,'ready',true,true).get(touch).desc).toContain('your library password');
    const fresh = settings(true,760,'ready');
    expect(fresh.get(touch).desc).toBe('Unlock this library with Touch ID or your Mac login password.');
    fresh.plugin.t = (zh) => zh;
    fresh.rows.length = 0;
    fresh.tab.renderOverview();
    expect(fresh.get('触控 ID（推荐）').desc).toBe('用指纹或 Mac 登录密码解锁此文库。');
  } finally { Object.assign(obsidian.Platform,{isMacOS:previous}); }
});

it('shows a reversible install guide beside the Mac password even before setup', () => {
  const previous = obsidian.Platform.isMacOS;
  try {
    Object.assign(obsidian.Platform, {isMacOS:true});
    const {get,rows,plugin} = settings();
    const row = get('Touch ID (recommended)');
    expect(rows.indexOf(row)).toBe(rows.indexOf(get('Library password lock'))-1);
    expect(row.descEl.querySelector('.external-link')?.attributes.get('href')).toBe(
      'obsidian://show-plugin?id=ulixes-touch-id');
    const intro = row.desc;
    row.click!();
    expect(row.buttonEl.attributes.get('aria-expanded')).toBe('true');
    row.click!();
    expect(row.desc).toBe(intro);
    expect(plugin.lock.configure).not.toHaveBeenCalled();
  } finally { Object.assign(obsidian.Platform, {isMacOS:previous}); }
});

it('supports standalone Mac enrollment and authenticated revocation', () => {
  const previous = obsidian.Platform.isMacOS;
  try {
    Object.assign(obsidian.Platform, {isMacOS:true});
    expect(settings(true,760,'disabled',true).get('Touch ID (recommended)').desc).toContain('Community plugins');
    expect(settings(true,760,'unavailable',true).get('Touch ID (recommended)').click).toBeUndefined();
    const fresh = settings(true,760,'ready',false);
    fresh.get('Touch ID (recommended)').click!();
    expect(fresh.plugin.lock.startTouchSetup).toHaveBeenCalledOnce();
    const standalone = settings(true,760,'ready',false,true);
    expect(standalone.get('Lock after leaving')).toBeDefined();
    standalone.get('Touch ID (recommended)').click!();
    expect(standalone.plugin.lock.configure).toHaveBeenCalledWith('revoke', expect.any(Function), document);
    for (const enabled of [false,true]) {
      const {plugin,get} = settings(true,760,enabled?'disabled':'ready',true,enabled);
      get('Touch ID (recommended)').click!();
      expect(plugin.lock.configure).toHaveBeenCalledWith(enabled?'revoke':'enroll',expect.any(Function),document);
    }
  } finally { Object.assign(obsidian.Platform, {isMacOS:previous}); }
});

it.each([true,false])('keeps hints inside password setup and change (mobile %s)', mobile => {
  const before=obsidian.Platform.isMobile;
  try {
    Object.assign(obsidian.Platform,{isMobile:mobile});
    const {get} = settings(true,760,'ready',true,true);
    expect(get('Password hint')).toBeUndefined();
    expect(get('Library password lock').buttons).toContain('Change password');
  } finally {Object.assign(obsidian.Platform,{isMobile:before});}
});

it('distinguishes disabled or unloaded Touch ID from a saved authorization',()=>{
  const previous=obsidian.Platform.isMacOS;
  try {
    Object.assign(obsidian.Platform,{isMacOS:true});
    for(const state of ['missing','disabled','inactive','unavailable']){
      const row=settings(true,760,state,true,true).get('Touch ID (recommended)');
      expect(row.buttons).toContain('Use password only');
      expect(row.desc).not.toMatch(/companion|authorization/i);
      expect(row.buttons).not.toContain('Turn off');
    }
    expect(settings(true,760,'ready',true,true).get('Touch ID (recommended)').buttons).toContain('Turn off');
  } finally { Object.assign(obsidian.Platform,{isMacOS:previous}); }
});

it.each([false,true])('hosts import inside the Library page and releases it on navigation (mobile %s)', mobile => {
  const before = obsidian.Platform.isMobile;
  try {
    Object.assign(obsidian.Platform,{isMobile:mobile});
    const {tab,plugin} = settings();
    const close = vi.fn();
    plugin.openMigration.mockReturnValue({close});
    tab.containerEl.querySelector('.ms-file-menu')!.children[0]!.click();
    const container = tab.containerEl.querySelector('.ms-import-page');
    expect(container).toBeTruthy();
    const header = tab.containerEl.querySelector('.ms-file-header')!;
    expect(header.querySelector('.ms-file-back')?.attributes.get('aria-label')).toBe('Back to Library settings');
    const title = header.querySelector('.setting-item-heading')?.querySelector('.setting-item-name');
    expect(title?.hasClass('ms-file-title')).toBe(true);
    expect(title?.textContent).toBe('Import');
    expect(title?.attributes.get('tabindex')).toBe('-1');
    expect(title?.attributes.get('aria-level')).toBe('2');
    expect(plugin.openMigration).toHaveBeenCalledWith(undefined,false,expect.any(Function),{container,done:expect.any(Function),renderPickerFooter:expect.any(Function)});
    tab.renderOverview();
    expect(close).toHaveBeenCalledOnce();
    expect(tab.containerEl.querySelector('.ms-import-page')).toBeNull();
    expect(tab.containerEl.querySelector('.ms-file-menu')).toBeTruthy();
  } finally { Object.assign(obsidian.Platform,{isMobile:before}); }
});

it('restores the previous choice when saving a number or switch fails', async () => {
  const {get, plugin} = settings();
  plugin.saveSettings.mockRejectedValue(new Error('offline'));
  const goal = get('New sheet word goal');
  await goal.change!('2000');
  expect(plugin.settings.defaultGoalWords).toBe(0);
  expect(goal.value).toBe('0');
  const archived = get('Show archived projects');
  await archived.change!(false);
  expect(plugin.settings.showArchivedProjects).toBe(true);
  expect(archived.value).toBe(true);
  expect(plugin.saveSettings).toHaveBeenCalledTimes(2);
});

it('supplies localized native settings search without mounting subpages', () => {
  const {tab,plugin}=settings();
  const groups=tab.getSettingDefinitions();
  expect(groups.map(group=>group.heading)).toEqual(['General','Writing','Privacy Lock','Library']);
  expect(groups.every(group=>group.type==='group'&&group.items.length)).toBe(true);
  const defs=groups.flatMap(group=>group.items);
  expect(defs.map(row=>row.name)).toEqual(expect.arrayContaining(['Editor theme','Library password lock','Library']));
  expect(defs.find(row=>row.name==='Library')?.aliases).toEqual(expect.arrayContaining(['历史版本','文稿版本','Sheet Versions','Version History']));
  expect(plugin.openMigration).not.toHaveBeenCalled();
});

it('applies selections without a second button and keeps Writing open for comparison', async()=>{
  const {get,tab,plugin}=settings();
  get('Editor theme').click!();
  const panel=tab.containerEl;
  const menu=panel.querySelector('.ms-theme-select')!;
  expect(panel.querySelector('.ms-theme-apply')).toBeNull();
  expect(panel.querySelector('.ms-theme-customize-hint')).toBeNull();
  expect(panel.querySelector('.ms-theme-save')).toBeNull();
  expect(panel.querySelector('.ms-theme-remove')).toBeNull();
  expect(plugin.saveSettings).not.toHaveBeenCalled();
  for (const id of ['simple','freestraction','simple']) {
    Object.assign(menu,{value:id});
    menu.trigger('change');
    expect(plugin.settings.editorTheme).toBe(id);
    await vi.waitFor(()=>expect(menu.disabled).toBe(false));
    expect(panel.querySelector('.ms-sample-'+id+'-dark')).toBeTruthy();
    expect(panel.querySelector('.ms-theme-select')).toBe(menu);
  }
  menu.trigger('change');
  expect(plugin.saveSettings).toHaveBeenCalledTimes(3);
  panel.querySelector('.ms-file-back')!.click();
  expect(panel.querySelector('.ms-theme-page')).toBeNull();
  expect(plugin.settings.editorTheme).toBe('simple');
});

it('does not enable styling on open and rolls back both the preview and the layout after a failed save',async()=>{
  const {get,tab,plugin}=settings(false);
  get('Editor theme').click!();
  const panel=tab.containerEl;
  const menu=panel.querySelector('.ms-theme-select')!;
  expect(menu.value).toBe('');
  expect(plugin.saveSettings).not.toHaveBeenCalled();
  plugin.saveSettings.mockRejectedValueOnce(new Error('disk full'));
  Object.assign(menu,{value:'simple'});
  menu.trigger('change');
  menu.trigger('change');
  await vi.waitFor(()=>expect(plugin.settings.manuscriptLight).toBe(false));
  expect(plugin.settings.editorTheme).toBe('freestraction');
  expect(panel.querySelector('.ms-sample-freestraction-light')).toBeTruthy();
  expect(menu.value).toBe('');
  expect(plugin.saveSettings).toHaveBeenCalledOnce();
  Object.assign(menu,{value:'freestraction'});
  menu.trigger('change');
  await vi.waitFor(()=>expect(menu.disabled).toBe(false));
  expect(plugin.settings.manuscriptLight).toBe(true);
  expect(plugin.saveSettings).toHaveBeenCalledTimes(2);
});

it('rejects invalid, stale or locked theme changes',()=>{
  const {get,tab,plugin}=settings();
  get('Editor theme').click!();
  const menu=tab.containerEl.querySelector('.ms-theme-select')!;
  Object.assign(menu,{value:'missing'});
  menu.trigger('change');
  Object.assign(plugin.lock,{isLocked:()=>true});
  Object.assign(menu,{value:'simple'});
  menu.trigger('change');
  Object.assign(plugin.lock,{isLocked:()=>false});
  plugin.settings.importedThemes=[];
  Object.assign(menu,{value:'simple'});
  menu.trigger('change');
  expect(plugin.saveSettings).not.toHaveBeenCalled();
  expect(plugin.settings.editorTheme).toBe('freestraction');
});

it('aligns only the three writing menus on phones',()=>{
  const previous={isPhone:obsidian.Platform.isPhone,isMobile:obsidian.Platform.isMobile};
  try {
    Object.assign(obsidian.Platform,{isPhone:true,isMobile:true});
    const {rows}=settings();
    const theme = rows.find(row => row.name === 'Editor theme')!;
    expect(theme.settingEl.children.slice(0, 3)).toEqual([theme.infoEl, theme.descEl, theme.controlEl]);
    expect(theme.descEl.querySelector('.ms-theme-pick')).toBeTruthy();
    expect(rows.filter(row=>row.settingEl.classes.has('ms-writing-choice')).map(row=>row.name))
      .toEqual(['New sheet word goal','Text font','Line spacing']);
  } finally {Object.assign(obsidian.Platform,previous);}
});

it('keeps the Mac color hint after the preview and actions on mobile',()=>{
  const previous=obsidian.Platform.isMobile;
  try {
    obsidian.Platform.isMobile=true;
    const {get,tab}=settings();
    get('Editor theme').click!();
    const page=tab.containerEl.querySelector('.ms-theme-page')!;
    const hint=page.querySelector('.ms-theme-customize-hint');
    expect(hint?.textContent).toBe('Customize colors in Ulixes on Mac.');
    expect(page.children.at(-1)).toBe(hint);
    expect(page.querySelector('.ms-theme-preview')).toBeTruthy();
    expect(page.querySelector('.ms-theme-actions')).toBeTruthy();
    expect(tab.containerEl.querySelector('.ms-theme-edit')).toBeNull();
    expect(tab.containerEl.querySelector('.ms-theme-save')).toBeNull();
    expect(tab.containerEl.querySelector('.ms-theme-remove')).toBeNull();
  } finally {obsidian.Platform.isMobile=previous;}
});

it('rejects storage paths from existing, typed and stale folder choices',()=>{
  const choose=vi.fn();
  const reserved=['_Ulixes History','_Ulixes History/device','_ULIXES FILTERS','_Odyssey Filters','_Ulixes Import','_assets',
    'Notes/_Ulixes Import/logs','Notes/_migration','Projects/Book/_exports','Projects/Book/_assets/sheet'];
  const valid=['_题库源','_Ulixes History 2','Notes/_Ulixes History'];
  const vault={getAllFolders:()=>[...reserved,...valid].map(path=>new obsidian.TFolder(path)),getAbstractFileByPath:()=>null};
  const picker=new LibraryFolderPicker({vault} as never,(_,en)=>en,choose,{notesFolder:'Notes',rootFolder:'Projects'});
  expect(picker.getSuggestions('')).toEqual([...valid].sort());
  for (const path of [...reserved,'_ulixes history/new','_Odyssey Import/new']) {
    expect(picker.getSuggestions(path)).not.toContain(path);
    picker.onChooseSuggestion(path);
  }
  expect(choose).not.toHaveBeenCalled();
});

it.each([
  [null,true],[{},false],[{followImportedTitles:false},false],[{followImportedTitles:true},true]
])('uses the new naming default only in a fresh vault (%o)',async(stored,expected)=>{
  const plugin=new Plugin({} as never,{} as never) as any;
  plugin.checkedSettings=async()=>stored;
  await plugin.loadSettings();
  expect(plugin.settings.followImportedTitles).toBe(expected);
});

it('keeps folder picker order, case and creation hints local to each opening', () => {
  const paths = ['Notes/Alpha','Notes/ALPHA','Fiction','Notes/Café'];
  const vault = {
    getAllFolders: vi.fn(() => paths.map(p => new obsidian.TFolder(p))),
    getAbstractFileByPath: () => null,
  };
  const open = () => new LibraryFolderPicker({vault} as never,(_,en) => en,vi.fn());
  const picker = open();
  const setText = vi.fn();
  for (let i=0;i<10;i++) {
    expect(picker.getSuggestions('notes/alpha')).toEqual(['Notes/ALPHA','Notes/Alpha']);
    expect(picker.getSuggestions('CAFÉ')).toEqual(['Notes/Café','CAFÉ']);
    picker.renderSuggestion('Notes/Alpha',{setText} as never);
    expect(setText).toHaveBeenLastCalledWith('Notes/Alpha');
  }
  paths.push('New');
  picker.renderSuggestion('New',{setText} as never);
  expect(setText).toHaveBeenLastCalledWith('Use new folder “New”');
  expect(vault.getAllFolders).toHaveBeenCalledOnce();
  open().renderSuggestion('New',{setText} as never);
  expect(setText).toHaveBeenLastCalledWith('New');
  expect(vault.getAllFolders).toHaveBeenCalledTimes(2);
});

it('keeps Native interface advice out of the iPhone settings list and search',()=>{
  const {isPhone,isMobile,isIosApp}=obsidian.Platform;
  try {
    Object.assign(obsidian.Platform,{isPhone:true,isMobile:true,isIosApp:true});
    const {rows,tab}=settings();
    const names=rows.map(row=>row.name);
    expect(names).not.toContain('Native interface');
    expect(names.indexOf('Show project sheets')).toBe(names.indexOf('Language')+1);
    expect(tab.getSettingDefinitions().flatMap(group=>group.items.map(item=>item.name))).not.toContain('Native interface');
  } finally {Object.assign(obsidian.Platform,{isPhone,isMobile,isIosApp});}
});
