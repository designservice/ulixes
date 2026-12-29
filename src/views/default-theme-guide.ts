import { normalizePath, type App } from 'obsidian';
import { isObjectRecord } from '../record';
import { guideSetting, type Translate } from './settings-guide';
import { isDefaultThemeControl, themeControl } from './theme-control';

// Only read the selected community theme. An empty name means Default;
// undefined means the preference could not be checked on this launch.
export async function communityThemeName(app: App): Promise<string | undefined> {
  try {
    const { adapter, configDir } = app.vault;
    const path = normalizePath(configDir + '/appearance.json');
    if (!await adapter.exists(path)) return '';
    const settings: unknown = JSON.parse(await adapter.read(path));
    if (!isObjectRecord(settings)) return;
    const name = settings.cssTheme;
    if (name == null) return '';
    if (typeof name === 'string') return name.trim() === 'Default' ? '' : name.trim();
  } catch { /* Unavailable settings are not evidence of a custom theme. */ }
  return undefined;
}

export function guideDefaultTheme(app: App, name: string, t: Translate,
  cancelled: () => boolean, onPresented: () => void, onComplete?: () => void): () => void {
  return guideSetting(app, t, cancelled, {
    page: 'appearance',
    action: t('请将主题切换为「默认」', 'switch your theme to Default.'),
    fallback: t(
      '为使 Ulixes 正常显示，请在 Obsidian 的「设置」→「外观」→「主题」中选择「默认」。',
      'For Ulixes to display correctly, choose Default in Obsidian Settings → Appearance → Themes.'
    ),
    find: tab => themeControl(tab, name),
    done: isDefaultThemeControl,
    onPresented,
    onComplete,
  });
}
