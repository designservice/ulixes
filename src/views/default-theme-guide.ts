import { normalizePath, Notice, type App } from 'obsidian';
import type Plugin from '../main';
import { resultNotice } from '../modals/result-notice';
import { isObjectRecord } from '../record';

// The public theme-change event doesn't expose the selected theme. Read only
// the vault's appearance preference, never the theme CSS or editor palettes.
export async function hasCommunityTheme(app: App): Promise<boolean | undefined> {
  try {
    const { adapter, configDir } = app.vault;
    const path = normalizePath(configDir + '/appearance.json');
    if (!await adapter.exists(path)) return false;
    const settings: unknown = JSON.parse(await adapter.read(path));
    if (!isObjectRecord(settings)) return;
    const name = settings.cssTheme;
    if (name == null) return false;
    if (typeof name === 'string') return !!name.trim() && name.trim() !== 'Default';
  } catch { /* Unavailable settings are not evidence of a custom theme. */ }
  return undefined;
}

export function guideDefaultTheme(plugin: Plugin): Notice | undefined {
  const message = plugin.t(
    '为使 Ulixes 正常显示，请在 Obsidian 的「设置 → 外观 → 主题」中选择「默认」。这会更改整个库的外观。',
    'For Ulixes to display correctly, choose Default in Obsidian Settings → Appearance → Themes. This affects the entire vault.'
  );
  return resultNotice(plugin, message, plugin.t('打开外观设置','Open appearance settings'), () => {
    const host = (plugin.app as App & {
      setting?: { isOpen?: boolean; open(): void; openTabById?(id: string): void };
    }).setting;
    try {
      if (host?.openTabById) {
        if (!host.isOpen) host.open();
        host.openTabById('appearance');
        return;
      }
    } catch { /* The user can still follow the manual route. */ }
    new Notice(message, 12000);
  }, 0);
}
