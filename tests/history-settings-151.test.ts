import { afterEach, describe, expect, it, vi } from 'vitest';
import Plugin from '../src/main';
import * as prompts from '../src/modals/prompts';
import { historySize, ManuscriptStudioSettingTab } from '../src/settings';
import { parseGoalInput } from '../src/utils';
import { DeviceHistoryStore, SheetHistory } from '../src/sheet-history';

afterEach(() => vi.restoreAllMocks());

describe('local history settings', () => {
  it('does not open or create IndexedDB to display a fresh vault', async () => {
    const app = { loadLocalStorage: () => null, saveLocalStorage: vi.fn() };
    expect(await new DeviceHistoryStore(app as never).usage()).toEqual({ sheets: 0, versions: 0, bytes: 0 });
    expect(app.saveLocalStorage).not.toHaveBeenCalled();
  });
  it('formats local usage in decimal units', () => {
    expect([0, 999, 1200, 2_300_000, 1_000_000_000].map(historySize))
      .toEqual(['0 B', '999 B', '1.2 KB', '2.3 MB', '1 GB']);
  });
  it('uses the same confirmation for settings and command and rechecks the lock', async () => {
    const plugin = new Plugin({} as never, {} as never) as any;
    const clear = vi.fn();
    let locked = false;
    Object.assign(plugin, { settings: { language: 'en' }, history: { clear }, lock: { isLocked: () => locked } });
    const prompt = vi.spyOn(prompts, 'promptForConfirmation').mockResolvedValueOnce(false)
      .mockImplementationOnce(async () => { locked = true; return true; }).mockResolvedValue(true);
    await plugin.clearDeviceHistory();
    expect(clear).not.toHaveBeenCalled();
    await plugin.clearDeviceHistory();
    expect(clear).not.toHaveBeenCalled();
    await plugin.clearDeviceHistory();
    expect(prompt).toHaveBeenCalledTimes(2);
    locked = false;
    await plugin.clearDeviceHistory();
    expect(clear).toHaveBeenCalledOnce();
    expect(prompt.mock.calls[0]?.[1]).toBe('Clear all local versions?');
    expect(prompt.mock.calls[0]?.[2]?.split('\n')).toEqual([
      expect.stringMatching(/permanently deletes manual saves, conflict copies and unsynced versions/),
      expect.stringMatching(/Current sheets, shared versions and auto-save settings stay unchanged/),
      expect.stringMatching(/Previously received versions won’t download again automatically/),
    ]);
  });
  it.each([true,false])('shows instructions at activation and after enabling on phone=%s', async phone => {
    const {Platform}=await import('obsidian');
    const previous=Platform.isPhone;
    Object.assign(Platform,{isPhone:phone});
    try {
      const rows: any[] = [];
      const { Setting } = await import('obsidian');
      class Row {
        infoEl = { addClass: vi.fn() }; controlEl = { addClass: vi.fn() };
        settingEl = { addClass: vi.fn(), setAttribute: vi.fn(), isConnected: true };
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
      const sync = {sync:vi.fn(),active:false,enable:vi.fn(()=>{sync.active=true;}),disable:vi.fn()};
      const history = { sync, observeVersions: vi.fn(), observe: vi.fn(), automatic: false, minutes: 5, limit: 12, setMinutes: vi.fn(), setLimit: vi.fn(),
        setAutomatic: vi.fn(), usage: vi.fn().mockResolvedValueOnce({bytes: 2000, versions: 1, sheets: 1})
          .mockResolvedValue({bytes: 0, versions: 0, sheets: 0}) };
      const plugin = { history, register: vi.fn(), clearDeviceHistory: vi.fn() };
      const tab = new ManuscriptStudioSettingTab({} as never, plugin as never) as any;
      tab.displayHistory((_: string, en: string) => en);
      const find = (label: string) => rows.find(row => row.name === label);
      const share = find('Cross-Device Sync');
      const confirm = vi.spyOn(prompts,'promptForConfirmation').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      await share.change(true);
      expect(share.desc).toBe('Sync existing and new versions on this device.');
      expect(confirm.mock.calls[0]?.[1]).toBe('Sync version history?');
      const other='On your other devices, open the same vault and turn on Cross-Device Sync in Ulixes → Version History.';
      expect(confirm.mock.calls[0]?.[2]).toBe('Existing and new versions will sync automatically, including versions of deleted sheets.\n\n'+other);
      expect(confirm.mock.calls[0]?.[3]).toBe('Enable sync');
      expect(sync.enable).not.toHaveBeenCalled();
      await share.change(true);
      expect(sync.enable).toHaveBeenCalledOnce();
      expect(share.desc).toBe(other);
      const actions = tab.containerEl.querySelector('.ms-local-actions').children;
      const [exportButton,clear] = actions;
      expect(find('Saved versions')).toBeUndefined();
      expect(clear.textContent).toBe('Clear Local Versions…');
      expect(exportButton.textContent).toBe('Export Local Versions…');
      const toggle = find('Auto-save local versions');
      history.setAutomatic.mockImplementation(enabled=>{history.automatic=enabled;});
      expect(find('Save every').settingEl.hidden).toBe(true);
      expect(find('Keep per sheet').settingEl.hidden).toBe(true);
      toggle.change(true);
      expect(find('Save every').settingEl.hidden).toBe(false);
      expect(find('Keep per sheet').settingEl.hidden).toBe(false);
      find('Save every').change('3');
      find('Keep per sheet').change('20');
      expect(history.setAutomatic).toHaveBeenCalledWith(true);
      expect(history.setMinutes).toHaveBeenCalledWith(3);
      expect(history.setLimit).toHaveBeenCalledWith(20);
      expect(history.usage).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(clear.children[0].textContent).toContain('1 sheet · 1 version'));
      expect(find('On This Device')).toBeUndefined();
      expect(exportButton.hidden).toBe(false);
      expect(clear.hidden).toBe(false);
      history.automatic=false;
      clear.listeners.get('click')[0]();
      await vi.waitFor(() => expect(clear.hidden).toBe(true));
      expect(find('Save every').settingEl.hidden).toBe(true);
      expect(plugin.clearDeviceHistory).toHaveBeenCalledOnce();
      expect(toggle.value).toBe(false);
      expect(actions[2].hidden).toBe(true);
      expect(exportButton.hidden).toBe(true);
      expect(clear.hidden).toBe(true);
      expect(history.usage.mock.calls[0]?.[0].aborted).toBe(true);
      expect(history.usage).toHaveBeenCalledTimes(2);
    } finally { Object.assign(Platform,{isPhone:previous}); }
  });
});

it('exports only after confirmation, checks the saved bytes and uses a unique destination', async () => {
  const backup = vi.fn().mockResolvedValue('{"sheets":[]}');
  const saved = { path: 'Notes/_exports/copy 2.json' };
  const create = vi.fn().mockResolvedValue(saved);
  const read = vi.fn().mockResolvedValue('{"sheets":[]}');
  const plugin = new Plugin({ vault: { create, read } } as never, {} as never) as any;
  const names = vi.fn(() => saved.path);
  Object.assign(plugin, { settings: { notesFolder: 'Notes', language: 'en' },
    lock: { isLocked: () => false }, history: { backup },
    repository: { ensureFolder: vi.fn(), uniqueFilePath: names } });
  const confirm = vi.spyOn(prompts, 'promptForConfirmation').mockResolvedValueOnce(false).mockResolvedValue(true);
  await plugin.exportHistory();
  expect(backup).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  await plugin.exportHistory();
  expect(confirm.mock.calls[0]![2]).toContain('unencrypted');
  expect(names).toHaveBeenCalledWith(expect.stringMatching(/^Notes\/_exports\/Ulixes-History-Vault-.*\.json$/));
  expect(create).toHaveBeenCalledWith(saved.path, '{"sheets":[]}');
  expect(read).toHaveBeenCalledWith(saved);
});

it('does not start date repair after cancellation or a lock during confirmation', async () => {
  const plugin = new Plugin({} as never, {} as never) as any;
  let locked = false;
  Object.assign(plugin, { settings: { language: 'en' }, lock: { isLocked: () => locked } });
  const prompt = vi.spyOn(prompts, 'promptForConfirmation').mockResolvedValueOnce(false)
    .mockImplementationOnce(async () => { locked = true; return true; });
  await expect(plugin.restoreImportedUlyssesDates()).resolves.toBeNull();
  await expect(plugin.restoreImportedUlyssesDates()).resolves.toBeNull();
  await expect(plugin.restoreImportedUlyssesDates()).resolves.toBeNull();
  expect(prompt.mock.calls[0]?.[1]).toBe('Restore original dates?');
  expect(prompt.mock.calls[0]?.[2]).toMatch(/Later edit dates will be replaced.*Text stays unchanged.*imported sheets with saved dates in Notes and unarchived projects/s);
  expect(prompt.mock.calls[0]?.[2]).not.toMatch(/^Restore/);
  expect(prompt).toHaveBeenCalledTimes(2);
});

it('keeps stored and displayed policy unchanged when device preferences cannot be stored', () => {
  const data = new Map<string, unknown>();
  const app = { loadLocalStorage: (key: string) => data.get(key),
    saveLocalStorage: (key: string, value: unknown) => value === null ? data.delete(key) : data.set(key, value) };
  const h = new SheetHistory(app as never, () => true, (_, en) => en, vi.fn());
  h.setMinutes(3);
  h.setLimit(20);
  const before = new Map(data);
  const notify = vi.fn();
  h.observe(notify);
  const save = app.saveLocalStorage;
  app.saveLocalStorage = () => { throw new Error('quota'); };
  expect(() => h.setAutomatic(true)).toThrow('quota');
  expect(() => h.setMinutes(15)).toThrow('quota');
  expect(() => h.setLimit(5)).toThrow('quota');
  expect(data).toEqual(before);
  expect([h.automatic,h.minutes,h.limit]).toEqual([false,3,20]);
  expect(notify).not.toHaveBeenCalled();
  app.saveLocalStorage = save;
  h.setAutomatic(true);
  app.saveLocalStorage = () => { throw new Error('quota'); };
  const enabled = new Map(data);
  expect(() => h.setAutomatic(false)).toThrow('quota');
  expect(h.automatic).toBe(true);
  expect(data).toEqual(enabled);
});

it('accepts grouped and full-width goals and never confuses malformed input with zero', () => {
  for (const input of ['3,000',' ３，０００ ','3000']) expect(parseGoalInput(input)).toBe(3000);
  expect(parseGoalInput('1,250,000')).toBe(1250000);
  expect(parseGoalInput('０')).toBe(0);
  for (const input of ['', '3,00','-20','3.5','1e3','30字','9007199254740992']) expect(parseGoalInput(input)).toBeNull();
});

it.each(['zh', 'en'])('removes obsolete Properties help without changing preferences (%s)', language => {
  const t = (zh:string,en:string) => language === 'zh' ? zh : en;
  const plugin = { t, settings:{}, saveSettings:vi.fn(), register:vi.fn(), lock:{hasPassword:()=>false, touchEnabled:()=>false} };
  const tab = new ManuscriptStudioSettingTab({} as never,plugin as never);
  const groups = tab.getSettingDefinitions();
  const rows = groups.find(g => g.heading===t('写作','Writing'))!.items;
  const index = rows.findIndex(row => row.name===t('如何收起文稿顶部的「属性」？','How do I collapse Properties above my text?'));
  expect(index).toBe(-1);
  expect(plugin.saveSettings).not.toHaveBeenCalled();
});

it('exports the sheet as Markdown with consistent export labels',async()=>{
  const create=vi.fn().mockResolvedValue({path:'Notes/_exports/out.md'});
  const read=vi.fn().mockResolvedValue('# history');
  const plugin=new Plugin({ vault:{create,read} } as never,{} as never) as any;
  const source={file:{basename:'Example'},expected:{}};
  const exportSheet=vi.fn().mockResolvedValue('# history');
  Object.assign(plugin,{ settings:{notesFolder:'Notes',language:'en'},lock:{isLocked:()=>false},history:{exportSheet},
    repository:{ensureFolder:vi.fn(),findProjectRoot:()=>null,uniqueFilePath:(s:string)=>s} });
  const confirm=vi.spyOn(prompts,'promptForConfirmation').mockResolvedValueOnce(false).mockResolvedValue(true);
  await plugin.exportHistory(source);
  expect(exportSheet).not.toHaveBeenCalled();
  await plugin.exportHistory(source);
  expect(confirm.mock.calls.at(-1)?.[1]).toBe('Export this sheet’s version history?');
  expect(confirm.mock.calls.at(-1)?.[3]).toBe('Export');
  expect(create).toHaveBeenCalledWith(expect.stringMatching(/^Notes\/_exports\/Ulixes-History-Example-.*\.md$/),'# history');
  expect(read).toHaveBeenCalledOnce();
});
