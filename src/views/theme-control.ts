type Definition = { control?: { key?: string }; items?: Definition[] };

export type ThemeControlTab = {
  containerEl: HTMLElement;
  settingItems?: Definition[];
  getElementForDefinition?(item: Definition): HTMLElement | undefined;
};
export type ThemeControl = { row: HTMLElement; control: HTMLElement; isDefault: boolean };

const themes = new Set(['Themes', 'Community themes', '主题', '社区主题', '佈景主題', '主題', '社群主題']);
const baseColors = new Set(['Base color scheme', 'Base theme', '基础配色方案', '基本配色方案']);
const defaults = new Set(['Default', '默认', '預設主題', '預設']);

function keyedRows(tab: ThemeControlTab): Set<HTMLElement> {
  const rows = new Set<HTMLElement>();
  const items = new Set(tab.settingItems);
  for (const item of items) {
    for (const child of item.items ?? []) items.add(child);
    if (item.control?.key !== 'cssTheme') continue;
    const el = tab.getElementForDefinition?.(item);
    if (el && tab.containerEl.contains(el)) rows.add(el.closest<HTMLElement>('.setting-item') ?? el);
  }
  return rows;
}

function visible(el: HTMLElement): boolean {
  return el.isConnected && !el.hidden && el.getBoundingClientRect().width > 0
    && el.ownerDocument.defaultView?.getComputedStyle(el).visibility !== 'hidden';
}

function defaultOption(option: HTMLOptionElement): boolean {
  return option.value === '' || defaults.has(option.value) || defaults.has(option.label.trim());
}

function buttonLabel(control: HTMLElement): string {
  return (control.querySelector('.combobox-button-label') ?? control).textContent?.trim() ?? '';
}

export function isDefaultThemeControl(control: HTMLElement): boolean {
  if (control.tagName !== 'SELECT') return defaults.has(buttonLabel(control));
  const select = control as HTMLSelectElement;
  const option = select.options[select.selectedIndex];
  return !!option && defaultOption(option);
}

// A theme picker can share its row with Manage. Older hosts render it
// imperatively, so a setting definition isn't always available.
function match(row: HTMLElement, name: string, known: boolean): ThemeControl | undefined {
  const group = row.querySelector<HTMLElement>('.setting-item-control') ?? row;
  const matches: ThemeControl[] = [];
  const controls = group.querySelectorAll<HTMLElement>('select, .dropdown, .combobox-button, [role="combobox"], button, [role="button"]');
  for (const control of Array.from(controls)) {
    if (!visible(control)) continue;
    if (control.tagName === 'SELECT') {
      const select = control as HTMLSelectElement;
      const selected = select.options[select.selectedIndex];
      if (!selected) continue;
      const isDefault = isDefaultThemeControl(control);
      // In unknown locales require both the custom theme and Default.
      // Keep identifying this picker when the user changes it to Default.
      if (!known) {
        const current = (o: HTMLOptionElement) => !!name && (o.value === name || o.label.trim() === name);
        const options = Array.from(select.options);
        if (isDefault ? !options.some(current) : !current(selected) || !options.some(defaultOption)) continue;
      }
      matches.push({row, control, isDefault});
    } else if (known) {
      const isDefault = isDefaultThemeControl(control);
      if (!isDefault && (!name || buttonLabel(control) !== name)) continue;
      matches.push({row, control, isDefault});
    }
  }
  const selects = matches.filter(m => m.control.tagName === 'SELECT');
  if (selects.length) return selects.length === 1 ? selects[0] : undefined;
  return matches.length === 1 ? matches[0] : undefined;
}

export function themeControl(tab: ThemeControlTab, currentName: string): ThemeControl | undefined {
  const name = currentName.trim();
  const keyed = keyedRows(tab);
  const named: ThemeControl[] = [];
  const inferred: ThemeControl[] = [];
  for (const row of Array.from(tab.containerEl.querySelectorAll<HTMLElement>('.setting-item'))) {
    if (!visible(row)) continue;
    const label = row.querySelector('.setting-item-name')?.textContent?.trim() ?? '';
    if (baseColors.has(label)) continue;
    const known = keyed.has(row) || themes.has(label);
    const result = match(row, name, known);
    if (result) (known ? named : inferred).push(result);
  }
  const explicit = named.filter(item => keyed.has(item.row));
  const candidates = explicit.length ? explicit : named.length ? named : inferred;
  return candidates.length === 1 ? candidates[0] : undefined;
}
