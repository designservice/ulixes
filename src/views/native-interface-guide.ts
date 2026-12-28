import type { App } from 'obsidian';
import { guideSetting, type GuideTab, type Translate } from './settings-guide';

export function nativeSwitchRow(tab: GuideTab): HTMLElement | undefined {
  const entries = tab.settingItems?.flatMap(item => item.items ?? [item]);
  const definition = entries?.find(item => item.control?.key === 'mobileNativeInterface');
  const row = definition && tab.getElementForDefinition?.(definition);
  if (row && tab.containerEl.contains(row)) return row;
  // Older hosts can expose only labels. Never guess from the row's position.
  const rows = Array.from(tab.containerEl.querySelectorAll<HTMLElement>('.setting-item'));
  const matches = rows.filter(item => {
    const label = item.querySelector('.setting-item-name')?.textContent?.trim();
    return label === '原生界面' || label === 'Native interface' || label === '原生介面';
  });
  return matches.length === 1 ? matches[0] : undefined;
}

// Obsidian ToggleComponent updates is-enabled on the label. The nested
// checkbox is an event target and its checked flag can be stale.
export function nativeToggleOn(toggle: HTMLElement): boolean {
  return toggle.classList.contains('checkbox-container')
    ? toggle.classList.contains('is-enabled')
    : toggle.getAttribute('aria-checked') === 'true';
}

export function guideNativeInterface(app: App, t: Translate, cancelled: () => boolean, onComplete: () => void): () => void {
  return guideSetting(app, t, cancelled, {
    page: 'interface',
    action: t('请关闭「原生界面」', 'turn off Native interface.'),
    fallback: t(
      '为使 Ulixes 正常显示，请在 Obsidian 的「设置」→「界面」中关闭「原生界面」。',
      'For Ulixes to display correctly, turn off Native interface in Obsidian Settings → Interface.'
    ),
    find(tab) {
      const row = nativeSwitchRow(tab);
      const control = row?.querySelector<HTMLElement>('.checkbox-container, [role="switch"]');
      return row && control ? {row, control} : undefined;
    },
    done: control => !nativeToggleOn(control),
    onComplete,
  });
}
