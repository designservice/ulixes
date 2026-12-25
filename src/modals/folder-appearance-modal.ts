import { PrivateModal as Modal } from '../private-modal';
import { isCompositionKey } from '../ime';
import { userMessage } from '../user-message';
import { startPhoneSheet } from './phone-sheet';
import { getIconIds, Notice, Platform, setIcon, type App } from 'obsidian';
import { odysseyIcon } from '../appearance-icons';
import { parseGoalInput } from '../utils';
import type { FolderAppearance } from '../types';

type Translator = (chinese: string, english: string) => string;

const chineseOnly: Translator = (chinese) => chinese;

export { APPEARANCE_ICON_GROUPS, iconAriaLabel } from '../icon-search';
import { APPEARANCE_ICON_GROUPS, iconAriaLabel, pickerGroups, iconForPicker } from '../icon-search';

// Ulysses' Edit Group offers twelve dots in two rows of six: the automatic
// ring first, then the system palette. Project purple and the built-in
// Favorites magenta stay selectable — Extras rows are painted with exactly
// those values and the dialog must be able to reproduce them.
export const APPEARANCE_COLORS: Array<{ label: string; englishLabel: string; value: string | null }> = [
  { label: '自动', englishLabel: 'Automatic', value: null },
  { label: '红色', englishLabel: 'Red', value: '#ff3b30' },
  { label: '橙色', englishLabel: 'Orange', value: '#ff9500' },
  { label: '黄色', englishLabel: 'Yellow', value: '#ffcc00' },
  { label: '绿色', englishLabel: 'Green', value: '#34c759' },
  { label: '青色', englishLabel: 'Teal', value: '#30b0c7' },
  { label: '蓝色', englishLabel: 'Blue', value: '#007aff' },
  { label: '项目紫', englishLabel: 'Project purple', value: '#5b5ce2' },
  { label: '紫色', englishLabel: 'Purple', value: '#af52de' },
  { label: '最爱紫红', englishLabel: 'Favorites magenta', value: '#c23184' },
  { label: '棕色', englishLabel: 'Brown', value: '#a2845e' },
  { label: '灰色', englishLabel: 'Gray', value: '#8e8e93' },
];

export class FolderAppearanceModal extends Modal {
  protected editedName: string;
  protected selectedIcon: string | null;
  private readonly originalIcon: string | null;
  protected selectedColor: string | null;
  private iconGrid: HTMLElement | null = null;
  private query = '';
  private catalogueScroll = 0;
  private chooseOnly?: (icon: string) => void;

  // The parent form stays mounted, including its uncommitted fields and scroll position.
  static browse(app: App, t: Translator, current: FolderAppearance, choose: (icon: string) => void): void {
    const picker = new FolderAppearanceModal(app, '', current, async () => {}, t);
    picker.chooseOnly = choose;
    picker.open();
  }
  private editedGoal: number | null = 0;
  protected saving = false;
  /** Ulysses shows a compact dialog first; the catalogue lives behind "…". */
  protected mode: 'main' | 'catalogue';

  constructor(
    app: App,
    private readonly folderName: string,
    current: FolderAppearance,
    private readonly onSaveAppearance: (
      name: string,
      appearance: FolderAppearance,
      goalWords: number,
    ) => Promise<void>,
    protected readonly t: Translator = chineseOnly,
    private readonly editableName = false,
    /* Edit Project used to open a dialog titled "Edit Group": the dialog is
       shared, and it was naming itself after the commoner of the two callers. What it edits is
       the caller's to say. */
    private readonly wording: {
      title: [string, string];
      name: [string, string];
      confirm?: [string, string];
      filter?: boolean;
    } = { title: ['编辑组', 'Edit Group'], name: ['组名称', 'Group name'] },
    /* New Project asks for one thing a group never does. It is the only
       difference between the two dialogs, so it arrives as an option rather
       than as a second dialog. */
    private readonly goalField?: { label: [string, string]; placeholder: string; value: number },
  ) {
    super(app);
    this.editedGoal = goalField?.value ?? 0;
    this.editedName = folderName;
    // Match by drawing so aliases imported from an older version are selected too.
    const original = this.originalIcon = current.icon;
    this.selectedIcon = original && (APPEARANCE_ICON_GROUPS.flatMap(group => group.icons)
      .find(id => odysseyIcon(id) === odysseyIcon(original)) ?? original);
    this.selectedColor = current.color;
    this.mode = editableName ? 'main' : 'catalogue';
  }

  protected get labels() { return this.wording; }

  onOpen(): void {
    this.modalEl.addClass('ms-icon-picker-modal');
    /* Two stacked fields have to share a label column or their inputs step
       sideways; one field has nothing to line up with. */
    this.modalEl.toggleClass('has-goal', Boolean(this.goalField));
    this.render();
  }

  private render(): void {
    this.contentEl.empty();
    this.contentEl.className = '';
    this.contentEl.addClass('modal-content', 'ms-icon-picker');
    this.modalEl.toggleClass('is-catalogue', this.mode === 'catalogue');
    if (this.mode === 'main') this.modalEl.removeAttribute('aria-label');
    if (this.mode === 'main') this.renderMain();
    else this.renderCatalogue();
    if (!this.chooseOnly) this.renderFooter();
  }

  /** The compact Ulysses dialog: name, then one band of colour dots and
   *  three icon wells separated by a hairline. */
  protected renderMain(): void {
    this.titleEl.setText(this.t(this.wording.title[0], this.wording.title[1]));
    const nameRow = this.contentEl.createDiv({ cls: 'ms-group-name-editor' });
    nameRow.createEl('label', {
      text: this.t('名称', 'Name'),
      cls: 'ms-picker-label',
    });
    const name = nameRow.createEl('input', {
      type: 'text',
      cls: 'ms-group-name-input',
      attr: { 'aria-label': this.t(this.wording.name[0], this.wording.name[1]) },
    });
    name.value = this.editedName;
    name.addEventListener('input', () => { this.editedName = name.value; });

    if (this.goalField) {
      const goalRow = this.contentEl.createDiv({ cls: 'ms-group-name-editor is-goal' });
      goalRow.createEl('label', {
        text: this.t(this.goalField.label[0], this.goalField.label[1]),
        cls: 'ms-picker-label',
      });
      const goal = goalRow.createEl('input', {
        type: 'text',
        cls: 'ms-group-name-input',
        attr: { 'aria-label': this.t(this.goalField.label[0], this.goalField.label[1]) },
      });
      goal.placeholder = this.goalField.placeholder;
      if (this.editedGoal) goal.value = String(this.editedGoal);
      goal.addEventListener('input', () => { this.editedGoal = !goal.value.trim() && !this.goalField?.value ? 0 : parseGoalInput(goal.value); });
    }

    const band = this.contentEl.createDiv({ cls: 'ms-eg-band' });
    const colors = band.createDiv({ cls: 'ms-appearance-colors' });
    colors.createDiv({ text: this.t('颜色', 'Color'), cls: 'ms-picker-label' });
    this.renderColors(colors);
    band.createDiv({ cls: 'ms-eg-divider' });
    const icons = band.createDiv({ cls: 'ms-eg-icons' });
    icons.createDiv({ text: this.t('图标', 'Icon'), cls: 'ms-picker-label' });
    this.renderIconWells(icons.createDiv({ cls: 'ms-eg-icon-wells' }));
    window.setTimeout(() => { name.focus(); name.select(); }, 0);
  }

  /** The three wells: document, folder and the
   *  current custom glyph carrying the "…" badge that opens the catalogue. */
  private renderIconWells(wells: HTMLElement): void {
    const automatic = this.wording.filter ? 'folder-search' : 'folder';
    const isCustom = this.selectedIcon !== null
      && this.selectedIcon !== 'file-text'
      && this.selectedIcon !== automatic;
    const options: Array<{ icon: string | null; glyph: string; label: string; badge?: boolean; selected: boolean }> = [
      { icon: 'file-text', glyph: odysseyIcon('file-text'), label: this.t('文稿', 'Sheet'), selected: this.selectedIcon === 'file-text' },
      { icon: this.wording.filter ? null : 'folder', glyph: this.wording.filter ? odysseyIcon(automatic) : 'f7-folder',
        label: this.wording.filter ? this.t('自动（过滤器）','Automatic (filter)') : this.t('文件夹', 'Folder'),
        selected: this.selectedIcon === null || this.selectedIcon === automatic },
      {
        icon: isCustom ? this.selectedIcon : null,
        glyph: isCustom && this.selectedIcon ? odysseyIcon(this.selectedIcon) : 'f7-circle-ellipsis',
        label: this.t('更多图标…', 'More Icons…'),
        badge: true,
        selected: isCustom,
      },
    ];
    for (const option of options) {
      const well = wells.createEl('button', {
        cls: `ms-eg-icon-well${option.selected ? ' is-selected' : ''}`,
        attr: { 'aria-label': option.label, type: 'button' },
      });
      const symbol = well.createSpan({ cls: 'ms-icon-choice-symbol' });
      const fallback = option.icon && option.badge
        ? iconForPicker(option.icon, new Set(getIconIds().map(id => id.replace(/^lucide-/, '')))) : undefined;
      setIcon(symbol, fallback ?? option.glyph);
      if (option.badge) {
        well.createSpan({ cls: 'ms-eg-well-badge', text: '…', attr: { 'aria-hidden': 'true' } });
      }
      well.addEventListener('click', () => {
        if (option.badge) {
          this.mode = 'catalogue';
          this.render();
          return;
        }
        this.selectedIcon = option.icon;
        this.render();
      });
    }
  }

  /** The full icon catalogue, reached from the "…" well (or directly when the
   *  modal is opened purely to choose an icon). */
  private renderCatalogue(): void {
    this.titleEl.setText(this.t('选择图标', 'Choose an icon'));
    this.modalEl.setAttribute('aria-label', this.t('选择图标', 'Choose an icon'));
    if (this.chooseOnly) {
      this.modalEl.addClass('ms-symbol-browser');
      const back = this.contentEl.createEl('button', {
        cls: 'clickable-icon ms-symbol-back', attr: { type: 'button', 'aria-label': this.t('返回', 'Back') },
      });
      setIcon(back, 'f7-chevron-left');
      back.onclick = () => this.close();
    }
    const searchWrap = this.contentEl.createDiv({ cls: 'ms-icon-search' });
    if (this.editableName) {
      const back = searchWrap.createEl('button', {
        cls: 'clickable-icon ms-eg-back',
        attr: { 'aria-label': this.t('返回', 'Back'), type: 'button' },
      });
      setIcon(back, 'f7-chevron-left');
      back.addEventListener('click', () => {
        this.mode = 'main';
        this.query = '';
        this.render();
      });
    }
    const searchIcon = searchWrap.createSpan();
    setIcon(searchIcon, 'f7-search');
    const search = searchWrap.createEl('input', {
      type: 'search',
      attr: { placeholder: this.t('搜索图标', 'Search icons'), 'aria-label': this.t('搜索图标', 'Search icons') },
    });
    search.addEventListener('input', () => {
      if (!this.query) this.catalogueScroll = this.iconGrid?.scrollTop ?? 0;
      this.query = search.value.trim();
      this.renderIcons();
      if (this.iconGrid) this.iconGrid.scrollTop = this.query ? 0 : this.catalogueScroll;
    });
    search.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || isCompositionKey(event)) return;
      event.preventDefault();
      this.iconGrid?.querySelector<HTMLButtonElement>('button')?.focus();
    });
    this.iconGrid = this.contentEl.createDiv({ cls: 'ms-icon-groups' });
    if (Platform.isPhone) this.contentEl.appendChild(searchWrap);
    this.renderIcons();
    this.iconGrid.scrollTop = this.catalogueScroll;
    if (Platform.isPhone) startPhoneSheet(this.modalEl,this.contentEl);
    else window.setTimeout(() => search.focus(), 0);
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private renderColors(section: HTMLElement): void {
    const palette = section.createDiv({ cls: 'ms-color-palette' });
    for (const color of APPEARANCE_COLORS) {
      const button = palette.createEl('button', {
        cls: `ms-color-swatch${this.selectedColor === color.value ? ' is-selected' : ''}`,
        attr: { 'aria-label': this.t(color.label, color.englishLabel), type: 'button' },
      });
      button.style.setProperty('--ms-swatch', color.value ?? 'transparent');
      if (color.value === null) {
        setIcon(button, 'f7-circle-off');
      }
      button.addEventListener('click', () => {
        this.selectedColor = color.value;
        for (const sibling of Array.from(palette.children)) sibling.removeClass('is-selected');
        button.addClass('is-selected');
      });
    }
  }

  private renderIcons(): void {
    if (!this.iconGrid) return;
    this.iconGrid.empty();
    const available = new Set(getIconIds().map((id) => id.replace(/^lucide-/, '')));
    const groups = pickerGroups(available, this.query, this.selectedIcon);

    let visibleCount = 0;
    for (const group of groups) {
      if (group.icons.length === 0) continue;
      visibleCount += group.icons.length;
      const section = this.iconGrid.createEl('section');
      const label = this.t(group.label, group.englishLabel);
      section.setAttribute('aria-label', label);
      if (!Platform.isPhone) section.createEl('h3', { text: label });
      const grid = section.createDiv({ cls: 'ms-icon-grid' });
      for (const icon of group.icons) {
        const button = grid.createEl('button', {
          cls: `ms-icon-choice${this.selectedIcon === icon ? ' is-selected' : ''}`,
          attr: {
            'aria-label': iconAriaLabel(icon, this.t),
            'aria-pressed': String(this.selectedIcon === icon),
            'data-tooltip-position': 'top',
            type: 'button',
          },
        });
        // Cupertino applies a decorative layer to generic buttons. Keeping the
        // SVG in its own foreground span prevents that layer from covering it.
        const symbol = button.createSpan({ cls: 'ms-icon-choice-symbol' });
        const fallback = iconForPicker(icon, available);
        if (fallback) setIcon(symbol, fallback);
        else setIcon(symbol, odysseyIcon(icon));
        this.stabilizeChoiceIcon(button, this.selectedIcon === icon);
        button.addEventListener('click', () => {
          if (this.chooseOnly) {
            this.chooseOnly(icon);
            this.close();
            return;
          }
          this.selectedIcon = icon;
          if (this.editableName) {
            // Choosing from the catalogue returns to the compact dialog, as
            // Ulysses' "…" popover does on selection.
            if (!this.query) this.catalogueScroll = this.iconGrid?.scrollTop ?? 0;
            this.mode = 'main';
            this.query = '';
            this.render();
            return;
          }
          const previous = this.iconGrid?.querySelector<HTMLButtonElement>('button.is-selected');
          previous?.classList.remove('is-selected');
          previous?.setAttribute('aria-pressed', 'false');
          previous?.style.setProperty('color', this.selectedColor ?? 'var(--text-normal)', 'important');
          button.classList.add('is-selected');
          button.setAttribute('aria-pressed', 'true');
          this.stabilizeChoiceIcon(button, true);
        });
      }
    }
    if (visibleCount === 0) {
      this.iconGrid.createEl('p', { text: this.t('没有找到图标。', 'No icons found.'), cls: 'ms-list-empty' });
    }
  }

  /**
   * Cupertino deliberately restyles generic buttons and SVGs. Obsidian's
   * setIcon output is still the canonical icon, but the picker must own its
   * foreground so theme rules cannot turn every choice into an empty tile.
   */
  private stabilizeChoiceIcon(button: HTMLButtonElement, selected: boolean): void {
    button.style.setProperty(
      'color',
      selected && !Platform.isPhone ? 'var(--text-on-accent, #fff)' : this.selectedColor ?? 'var(--text-normal)',
      'important',
    );
    button.style.setProperty('--icon-color', 'currentColor', 'important');
    const svg = button.querySelector<SVGElement>('svg');
    if (svg && !svg.querySelector('[data-odyssey-line]')) svg.classList.add('ms-choice-fallback');
  }

  protected renderFooter(): void {
    // Keep confirmation outside the scrollable icon catalogue. On short
    // windows (and under themes that enlarge the choices), putting this footer
    // in contentEl allowed it to be pushed entirely below the modal viewport
    // after a colour was chosen.
    this.modalEl.querySelector('.ms-icon-picker-footer')?.remove();
    const footer = this.modalEl.createDiv({ cls: 'ms-icon-picker-footer' });
    // Ulysses' dialog carries only Cancel and Done: automatic colour is the
    // ringed first dot and the automatic icon is the folder well.
    const actions = footer.createDiv();
    const cancel = actions.createEl('button', { text: this.t('取消', 'Cancel') });
    cancel.addEventListener('click', () => this.close());
    const confirm = this.wording.confirm ?? ['完成', 'Done'];
    const save = actions.createEl('button', { text: this.t(confirm[0], confirm[1]), cls: 'mod-cta' });
    save.addEventListener('click', () => void this.save(save));
  }

  protected async save(button: HTMLButtonElement): Promise<void> {
    if (this.saving) return;
    if (this.editedGoal === null) {
      new Notice(this.t('请输入非负整数，例如 3,000。设为 0 可清除目标。', 'Enter a whole number such as 3,000. Use 0 to clear the goal.'));
      return;
    }
    this.saving = true;
    button.disabled = true;
    try {
      await this.onSaveAppearance(this.editedName.trim() || this.folderName, {
        icon: this.originalIcon && this.selectedIcon && odysseyIcon(this.originalIcon) === odysseyIcon(this.selectedIcon)
          ? this.originalIcon : this.selectedIcon,
        color: this.selectedColor,
      }, this.editedGoal);
      this.close();
    } catch (error) {
      this.saving = false;
      button.disabled = false;
      new Notice(userMessage(error, this.t));
    }
  }
}
