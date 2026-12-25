import { setIcon } from 'obsidian';

export interface PaletteColor {
  label: string;
  englishLabel: string;
  value: string | null;
}

/** Automatic is kept as null in storage, even when a project supplies a tint. */
export function appearanceTint(color: string | null, automatic?: string | null): string {
  return color ?? automatic ?? 'var(--text-normal)';
}

// Obsidian and themes may style button text independently of the picker.
// Keep this override on the button so its selection ring uses the same tint.
export function applyIconTint(button: HTMLElement, color: string): void {
  button.style.setProperty('color', color, 'important');
}

/** Both pickers use the same dots. The compact card redraws when its tint
 * changes, while the desktop dialog keeps the focused button mounted. */
export function mountColorPalette(
  section: HTMLElement,
  colors: readonly PaletteColor[],
  translate: (chinese: string, english: string) => string,
  selected: string | null,
  layout: 'compact' | 'desktop',
  choose: (value: string | null) => void,
): void {
  const palette = section.createDiv({ cls: 'ms-color-palette' });
  for (const { label, englishLabel, value } of colors) {
    const active = selected === value;
    const button = palette.createEl('button', {
      cls: `ms-color-swatch${active ? ' is-selected' : ''}`,
      attr: {
        type: 'button',
        'aria-label': translate(label, englishLabel),
        ...(layout === 'compact' ? { 'aria-pressed': String(active) } : {}),
      },
    });
    button.style.setProperty('--ms-swatch', value ?? 'transparent');
    if (value === null) setIcon(button, 'f7-circle-off');
    button.addEventListener('click', () => {
      if (layout === 'desktop') {
        for (const sibling of Array.from(palette.children)) sibling.removeClass('is-selected');
        button.addClass('is-selected');
      }
      choose(value);
    });
  }
}
