import { type App, getIconIds, setIcon } from 'obsidian';
import { odysseyIcon, availableIcons } from '../appearance-icons';
import type { FolderAppearance } from '../types';
import { iconForPicker } from '../icon-search';
import { FolderAppearanceModal, APPEARANCE_COLORS, APPEARANCE_ICON_GROUPS, iconAriaLabel } from './folder-appearance-modal';

type Translator = (chinese: string, english: string) => string;

/**
 * New Group and New Project both offer an icon in the reference.
 *
 * The reference's New Project / New Group sheet is one card: twelve colour
 * dots in two rows of six, a hairline, a grid of icons six across TINTED with
 * the chosen colour, another hairline, and "More Icons ›". Choosing an
 * appearance is part of naming the thing, not a second trip through Edit Group
 * afterwards.
 *
 * This is the band, shared by both prompts and drawn with the same classes the
 * Edit Group dialog already owns — `.ms-color-swatch` and `.ms-icon-choice` —
 * so there is one look to maintain rather than two.
 */

/**
 * The set the reference shows before "More Icons" is simply the FIRST rows of
 * the Edit Group catalogue, taken in catalogue order rather than hand-picked.
 *
 * A hand-picked list was the first attempt, and it read as arbitrary and too
 * solid — fair: choosing names by meaning, without looking
 * at what each one actually draws, mixed correct glyphs with wrong ones and
 * outline with solid. Deriving the compact set removes the invention: whatever
 * the catalogue shows, the create dialog shows the same thing in the same
 * order, and fixing one fixes both.
 */
const COMPACT_ROWS = 6;
const COMPACT_COUNT = COMPACT_ROWS * 6;

export class AppearanceBand {
  private selection: FolderAppearance;
  private app!: App;
  private host: HTMLElement | null = null;

  constructor(
    private readonly t: Translator,
    initial: FolderAppearance = { icon: null, color: null },
    private readonly automaticColor?: string | null,
  ) {
    this.selection = { ...initial };
  }

  /** What the caller stores when the dialog is confirmed. */
  get value(): FolderAppearance {
    return { ...this.selection };
  }

  mount(container: HTMLElement, app: App): void {
    this.app = app;
    this.host = container.createDiv({ cls: 'ms-appearance-band' });
    this.render();
  }

  private render(): void {
    const host = this.host;
    if (!host) return;
    host.empty();

    const palette = host.createDiv({ cls: 'ms-color-palette' });
    for (const color of APPEARANCE_COLORS) {
      const swatch = palette.createEl('button', {
        cls: `ms-color-swatch${this.selection.color === color.value ? ' is-selected' : ''}`,
        attr: { type: 'button', 'aria-label': this.t(color.label, color.englishLabel),
          'aria-pressed': String(this.selection.color === color.value) },
      });
      swatch.style.setProperty('--ms-swatch', color.value ?? 'transparent');
      if (color.value === null) setIcon(swatch, 'f7-circle-off');
      swatch.addEventListener('click', () => {
        this.selection = { ...this.selection, color: color.value };
        this.render();
      });
    }

    host.createDiv({ cls: 'ms-appearance-band-rule' });

    /* Same availability filter the Edit Group catalogue applies: an icon the
       host has not registered renders as an empty tile, and offering one here
       that the catalogue hides would make the two dialogs disagree. */
    const available = new Set(getIconIds().map((id) => id.replace(/^lucide-/, '')));
    const usable = availableIcons(available);
    const usableIn = (icons: string[]): string[] => icons.filter(usable);

    const tint = this.selection.color ?? this.automaticColor ?? 'var(--text-normal)';
    const addTile = (grid: HTMLElement, icon: string): void => {
      const choice = grid.createEl('button', {
        cls: `ms-icon-choice${this.selection.icon === icon ? ' is-selected' : ''}`,
        attr: { type: 'button', 'aria-label': iconAriaLabel(icon, this.t),
          'aria-pressed': String(this.selection.icon === icon) },
      });
      const symbol = choice.createSpan({ cls: 'ms-icon-choice-symbol' });
      const fallback = iconForPicker(icon, available);
      if (fallback) setIcon(symbol, fallback);
      else setIcon(symbol, odysseyIcon(icon));
      /* The reference tints the icons with the colour you picked, which is what
         makes the two halves of the card read as one decision. Cupertino
         restyles generic buttons, so the foreground is set here rather than
         left to a stylesheet a theme can outrank. */
      choice.style.setProperty('color', tint, 'important');
      choice.addEventListener('click', () => {
        /* Tapping the chosen icon again clears it: "automatic" has to be
           reachable without reopening the dialog. */
        this.selection = { ...this.selection, icon: this.selection.icon === icon ? null : icon };
        // Keep the tapped row in place, even at the bottom of the catalogue.
        const previous = host.querySelector('.ms-icon-choice.is-selected');
        previous?.classList.remove('is-selected');
        previous?.setAttribute('aria-pressed', 'false');
        choice.toggleClass('is-selected', this.selection.icon === icon);
        choice.setAttribute('aria-pressed', String(this.selection.icon === icon));
      });
    };

    const grid = host.createDiv({ cls: 'ms-appearance-band-icons' });
    const compact = APPEARANCE_ICON_GROUPS.flatMap(group => usableIn(group.icons)).slice(0, COMPACT_COUNT);
    if (this.selection.icon && !compact.includes(this.selection.icon)) {
      compact.splice(COMPACT_COUNT - 1, 1, this.selection.icon);
    }
    for (const icon of compact) addTile(grid, icon);

    host.createDiv({ cls: 'ms-appearance-band-rule' });
    const more = host.createEl('button', {
      cls: 'ms-appearance-band-more',
      attr: { type: 'button' },
    });
    more.createSpan({
      cls: 'ms-appearance-band-more-label',
      text: this.t('更多图标', 'More Icons'),
    });
    const chevron = more.createSpan({ cls: 'ms-appearance-band-more-chevron' });
    setIcon(chevron, 'f7-chevron-right');
    more.addEventListener('click', () => {
      FolderAppearanceModal.browse(this.app, this.t, { ...this.value, color: this.selection.color ?? this.automaticColor ?? null }, icon => {
        this.selection = { ...this.selection, icon };
        this.render();
      });
    });
  }
}
