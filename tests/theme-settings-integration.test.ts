import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ThemeImportModal } from '../src/modals/theme-import';
import ManuscriptStudioPlugin from '../src/main';
import { DEFAULT_SETTINGS } from '../src/types';

class TestStyle {
  readonly values = new Map<string, string>();

  setProperty(name: string, value: string): void {
    this.values.set(name, value);
  }

  removeProperty(name: string): string {
    const previous = this.values.get(name) ?? '';
    this.values.delete(name);
    return previous;
  }

  getPropertyValue(name: string): string {
    return this.values.get(name) ?? '';
  }
}

class TestBody {
  readonly classes = new Set<string>();
  readonly style = new TestStyle();

  addClass(...names: string[]): void {
    for (const name of names) this.classes.add(name);
  }

  removeClass(...names: string[]): void {
    for (const name of names) this.classes.delete(name);
  }

  toggleClass(name: string, force?: boolean): void {
    const enabled = force ?? !this.classes.has(name);
    if (enabled) this.classes.add(name);
    else this.classes.delete(name);
  }

  hasClass(name: string): boolean {
    return this.classes.has(name);
  }
}

async function themeArchive(background: string, heading: string): Promise<File> {
  const xml = `
    <theme version="6" displayName="Personal Glass">
      <palette mode="light">
        <color identifier="foreground" value="303030ff"/>
        <color identifier="background" value="${background}ff"/>
        <color value="${heading}ff"/>
      </palette>
      <palette mode="dark">
        <color identifier="foreground" value="eeeeeeff"/>
        <color identifier="background" value="181818ff"/>
        <color value="d0b000ff"/>
      </palette>
      <item definition="heading1" colorsLight="0,0;0,0;" colorsDark="0,0;0,0;" traits="bold"/>
      <item definition="strong" colorsLight="0,0;0,0;" colorsDark="0,0;0,0;" traits="bold"/>
      <item definition="emph" colorsLight=";0,0;" colorsDark=";0,0;" traits="italic"/>
      <item definition="link" colorsLight="0,0;0,0;" colorsDark="0,0;0,0;" traits="underline"/>
    </theme>`;
  const writer = new BlobWriter('application/zip');
  const archive = new ZipWriter(writer, { useWebWorkers: false });
  await archive.add('Theme.xml', new TextReader(xml));
  const blob = await archive.close();
  return new File([blob], 'Personal Glass.ultheme', { type: 'application/zip' });
}

function createPlugin(body: TestBody) {
  vi.stubGlobal('document', { body });
  const plugin = new ManuscriptStudioPlugin() as ManuscriptStudioPlugin & {
    saveData: ReturnType<typeof vi.fn>;
    applyAppearanceClass(): void;
  };
  plugin.settings = {
    ...DEFAULT_SETTINGS,
    importedThemes: [],
    folderAppearances: {},
  };
  plugin.saveData = vi.fn(async () => undefined);
  return plugin;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Ulysses theme settings integration', () => {
  it('reapplies a newly selected theme to mounted writing views immediately', async () => {
    const body = new TestBody();
    body.addClass('theme-light');
    const plugin = createPlugin(body);
    const trigger = vi.fn();
    const syncWritingLeafClasses = vi.fn();
    const scheduleWritingLeafClassSync = vi.fn();
    plugin.app = { workspace: { trigger } } as never;
    plugin.syncWritingLeafClasses = syncWritingLeafClasses;
    Reflect.set(plugin, 'scheduleWritingLeafClassSync', scheduleWritingLeafClassSync);
    plugin.settings.editorTheme = 'simple';

    await plugin.saveSettings();

    expect(body.hasClass('ms-theme-simple')).toBe(true);
    expect(body.hasClass('ms-theme-freestraction')).toBe(false);
    expect(syncWritingLeafClasses).toHaveBeenCalledOnce();
    expect(scheduleWritingLeafClassSync).toHaveBeenCalledOnce();
    expect(trigger).toHaveBeenCalledWith('css-change');
  });

  it('persists, selects, and applies a directly imported .ultheme without replacing Cupertino', async () => {
    const body = new TestBody();
    body.addClass('theme-cupertino', 'theme-light');
    const plugin = createPlugin(body);

    vi.spyOn(ThemeImportModal.prototype,'choose').mockResolvedValue('apply');
    const imported = await plugin.importUlyssesTheme(await themeArchive('f5f5f5', '008fc7'));

    expect(imported?.id).toBe('ulysses-personal-glass');
    expect(plugin.settings.editorTheme).toBe('ulysses-personal-glass');
    expect(plugin.settings.importedThemes).toHaveLength(1);
    expect(plugin.saveData).toHaveBeenCalledOnce();
    expect(plugin.saveData).toHaveBeenLastCalledWith(plugin.settings);

    expect(body.hasClass('theme-cupertino')).toBe(true);
    expect(body.hasClass('theme-light')).toBe(true);
    expect(body.hasClass('manuscript-light')).toBe(true);
    expect(body.hasClass('ms-theme-imported')).toBe(true);
    expect(body.hasClass('ms-theme-freestraction')).toBe(false);
    expect(body.style.getPropertyValue('--ms-import-light-background')).toBe('#f5f5f5');
    expect(body.style.getPropertyValue('--ms-import-light-h1')).toBe('#008fc7');
    expect(body.style.getPropertyValue('--background-primary')).toBe('');
  });

  it('only replaces a matching theme on explicit choice and clears only Ulixes variables when disabled', async () => {
    const body = new TestBody();
    body.addClass('theme-cupertino', 'theme-dark');
    const plugin = createPlugin(body);

    vi.spyOn(ThemeImportModal.prototype,'choose').mockResolvedValueOnce('apply').mockResolvedValueOnce('replace');
    await plugin.importUlyssesTheme(await themeArchive('f5f5f5', '008fc7'));
    await plugin.importUlyssesTheme(await themeArchive('fafafa', 'c23184'));

    expect(plugin.settings.importedThemes).toHaveLength(1);
    expect(plugin.settings.importedThemes[0]?.light.background).toBe('#fafafa');
    expect(body.style.getPropertyValue('--ms-import-light-h1')).toBe('#c23184');
    expect(plugin.saveData).toHaveBeenCalledTimes(2);

    plugin.settings.manuscriptLight = false;
    plugin.applyAppearanceClass();

    expect(body.hasClass('theme-cupertino')).toBe(true);
    expect(body.hasClass('theme-dark')).toBe(true);
    expect(body.hasClass('manuscript-light')).toBe(false);
    expect(body.hasClass('ms-theme-imported')).toBe(false);
    expect(body.style.getPropertyValue('--ms-import-light-background')).toBe('');
    expect(body.style.getPropertyValue('--ms-import-dark-foreground')).toBe('');
  });
});

it('leaves settings untouched on cancel and chooses fresh keys for repeated Keep both',async()=>{
  const plugin=createPlugin(new TestBody());
  const choose=vi.spyOn(ThemeImportModal.prototype,'choose').mockResolvedValueOnce(null)
    .mockResolvedValueOnce('apply').mockResolvedValueOnce(null).mockResolvedValue('copy');
  const file=await themeArchive('f5f5f5','008fc7');
  expect(await plugin.importUlyssesTheme(file)).toBeNull();
  expect(plugin.saveData).not.toHaveBeenCalled();
  await plugin.importUlyssesTheme(file);
  const updated=await themeArchive('cccccc','008fc7');
  expect(await plugin.importUlyssesTheme(updated)).toBeNull();
  await plugin.importUlyssesTheme(updated);
  await plugin.importUlyssesTheme(updated);
  expect(choose).toHaveBeenCalledTimes(5);
  expect(plugin.saveData).toHaveBeenCalledTimes(3);
  expect(plugin.settings.importedThemes.map(t=>t.displayName)).toEqual(['Personal Glass','Personal Glass (2)','Personal Glass (3)']);
  expect(plugin.settings.importedThemes[0]?.light.background).toBe('#f5f5f5');
  expect(plugin.settings.editorTheme).toBe('ulysses-personal-glass-3');
});

it('does not lose the previous selection on failed settings writes or a concurrent import',async()=>{
  const plugin=createPlugin(new TestBody());
  const before=plugin.settings.editorTheme;
  const file=await themeArchive('fafafa','008fc7');
  vi.spyOn(ThemeImportModal.prototype,'choose').mockResolvedValue('apply');
  plugin.saveData.mockRejectedValueOnce(new Error('disk full'));
  const first=plugin.importUlyssesTheme(file);
  expect(await plugin.importUlyssesTheme(file)).toBeNull();
  expect(await first).toBeNull();
  expect(plugin.settings.editorTheme).toBe(before);
  expect(plugin.settings.importedThemes).toHaveLength(0);
  expect(plugin.saveData).toHaveBeenCalledOnce();
});

it('keeps both appearances and the original preset independent when customizing a copy',async()=>{
  const {editableTheme,parseUlyssesTheme}=await import('../src/themes/ulysses-theme');
  const source=await parseUlyssesTheme(await themeArchive('fafafa','008fc7'));
  const copy=editableTheme(source,[source]);
  const second=editableTheme(source,[source,copy]);
  expect(second.displayName).not.toBe(copy.displayName);
  expect(second.id).not.toBe(copy.id);
  const edit=editableTheme(copy,[copy]);
  expect(edit.id).toBe(copy.id);
  edit.light.headings.h1.text='#bbbbbb';
  copy.light.headings.h1.text='#111111';
  expect(source.light.headings.h1.text).toBe('#008fc7');
  expect(edit.light.headings.h1.text).toBe('#bbbbbb');
  expect(edit.dark).toEqual(source.dark);
});

it('applies typography independently and removes only the closing window’s theme', async () => {
  const { applyWritingTheme, removeWritingTheme } = await import('../src/themes/writing-appearance');
  const editor = new TestBody();
  const other = new TestBody();
  other.addClass('theme-dark');
  other.style.setProperty('--host-color', 'red');
  applyWritingTheme(editor as unknown as HTMLElement, {
    ...DEFAULT_SETTINGS, manuscriptLight: true, writingFont: 'serif', writingSpacing: 'loose',
  });
  applyWritingTheme(other as unknown as HTMLElement, {
    ...DEFAULT_SETTINGS, manuscriptLight: true, editorTheme: 'simple', writingFont: 'mono', writingSpacing: 'compact',
  });
  expect(other.style.getPropertyValue('--ms-user-font')).toBe('ui-monospace, monospace');
  expect(other.style.getPropertyValue('--ms-user-spacing')).toBe('1.4');
  expect(other.hasClass('ms-theme-simple')).toBe(true);
  removeWritingTheme(other as unknown as HTMLElement);
  expect([...other.classes]).toEqual(['theme-dark']);
  expect([...other.style.values]).toEqual([['--host-color', 'red']]);
  expect(editor.style.getPropertyValue('--ms-user-font')).toBe('ui-serif, serif');
  expect(editor.style.getPropertyValue('--ms-user-spacing')).toBe('2');
});

it('uses identical emphasis and decoration precedence in the preview and in the editor', async () => {
  const { markupAppearance } = await import('../src/themes/writing-appearance');
  const { parseUlyssesTheme } = await import('../src/themes/ulysses-theme');
  const { light } = await parseUlyssesTheme(await themeArchive('f5f5f5', '008fc7'));
  const traits = ['strike', 'bold', 'italic', 'underline'];
  expect(markupAppearance({ ...light.strong, traits })).toEqual({
    weight: '700', style: 'italic', decoration: 'underline',
  });
  expect(markupAppearance({ ...light.link, traits: ['strikethrough'] })).toEqual({
    weight: 'inherit', style: 'normal', decoration: 'line-through',
  });
});
