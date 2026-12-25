import { PrivateModal as Modal } from '../private-modal';
import { App } from 'obsidian';
import type { Translator } from './prompts';
import { builtinMode, editableTheme, type UlyssesMarkupStyle, type UlyssesThemePreset } from '../themes/ulysses-theme';

export type ThemeChoice = 'apply' | 'copy' | 'replace';

function sampleStyle(el: HTMLElement, style: UlyssesMarkupStyle): void {
  el.style.color = style.text || style.tag || 'inherit';
  el.style.fontWeight = style.traits.includes('bold') ? '700' : 'inherit';
  el.style.fontStyle = style.traits.includes('italic') ? 'italic' : 'normal';
  el.style.textDecoration = style.traits.includes('underline') ? 'underline'
    : style.traits.some(v => v === 'strike' || v === 'strikethrough') ? 'line-through' : 'none';
}

// The sample always uses translated fixture text, even with a sheet open.
export function renderThemeSamples(parent: HTMLElement, theme: 'simple' | 'freestraction' | UlyssesThemePreset, t: Translator, changed?: () => void): void {
  const grid = parent.createDiv({cls:'ms-theme-samples'});
  for (const mode of ['light', 'dark'] as const) {
    const panel = grid.createDiv();
    panel.createDiv({cls:'setting-item-description', text: mode === 'light' ? t('浅色','Light') : t('深色','Dark')});
    const paper = panel.createDiv({cls:'ms-theme-paper'});
    const title = paper.createDiv({cls:'ms-sample-title',text:t('海边的清晨','By the sea')});
    paper.createSpan({text:t('晨雾散去，','The mist lifts. A ')});
    const strong = paper.createSpan({cls:'ms-sample-strong',text:t('一艘小船','small boat')});
    paper.createSpan({text:t('驶出港口。风吹满了',' leaves the harbor. The wind fills its ')});
    const emphasis = paper.createSpan({cls:'ms-sample-em',text:t('白帆','white sails')});
    paper.createSpan({text:t('。','.')});
    const link = paper.createDiv({cls:'ms-sample-link',text:t('下一章','Next chapter')});
    if (typeof theme === 'string') {
      paper.addClass('ms-sample-' + theme + '-' + mode);
    } else {
      const colors = theme[mode];
      const paint = () => {
        paper.style.backgroundColor = colors.background;
        paper.style.color = colors.foreground;
        sampleStyle(title, colors.headings.h1);
        sampleStyle(strong, colors.strong);
        sampleStyle(emphasis, colors.emphasis);
        sampleStyle(link, colors.link);
      };
      paint();
      if (!changed) continue;
      const group = panel.createDiv({cls:'ms-theme-colors'});
      const swatch = (label: string, color: string, update: (value: string) => void) => {
        const row = group.createEl('label',{cls:'ms-theme-swatch'});
        row.createSpan({text:label});
        const picker = row.createEl('input',{type:'color',attr:{
          'aria-label':(mode === 'light' ? t('浅色','Light') : t('深色','Dark')) + ' · ' + label,
        }});
        // Imported palettes can use rgba. Preserve alpha, including during edits.
        const rgba = /^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(color);
        picker.value = rgba ? '#' + rgba.slice(1,4).map(v => Number(v).toString(16).padStart(2,'0')).join('') : color;
        picker.addEventListener('input', () => {
          const value = picker.value;
          if (!/^#[a-f0-9]{6}$/i.test(value)) return;
          const rgb = [1,3,5].map(i => parseInt(value.slice(i,i+2),16));
          update(rgba ? 'rgba(' + rgb.join(', ') + ', ' + rgba[4] + ')' : value);
          paint();
          changed();
        });
      };
      swatch(t('背景','Background'),colors.background,v => { colors.background = v; });
      swatch(t('正文','Text'),colors.foreground,v => { colors.foreground = v; });
      swatch(t('一级标题','Heading 1'),colors.headings.h1.text,v => {
        colors.headings.h1.text = v;
        colors.heading = colors.headings.h1;
      });
      swatch(t('粗体','Bold'),colors.strong.text,v => { colors.strong.text = v; });
      swatch(t('斜体','Italic'),colors.emphasis.text,v => { colors.emphasis.text = v; });
      swatch(t('链接','Link'),colors.link.text,v => { colors.link.text = v; });
    }
  }
}

export function themeDraft(preview: HTMLElement, id: string, saved: UlyssesThemePreset[]): UlyssesThemePreset {
  const source = saved.find(preset => preset.id === id);
  if (source) return editableTheme(source,saved);
  if (id !== 'simple' && id !== 'freestraction') throw new Error('Unknown theme');
  const mode = (key: 'light' | 'dark') => {
    const sample = preview.querySelector('.ms-sample-' + id + '-' + key);
    if (!sample) throw new Error('Missing sample');
    return builtinMode(key, sample.ownerDocument.defaultView!.getComputedStyle(sample));
  };
  return editableTheme({id,displayName:id === 'simple' ? 'Simple' : 'Freestraction',
    sourceVersion:'builtin',light:mode('light'),dark:mode('dark')},saved);
}

export class ThemeImportModal extends Modal {
  private resolve?: (choice: ThemeChoice | null) => void;

  constructor(app: App, private theme: UlyssesThemePreset, private existing: UlyssesThemePreset | undefined,
    private t: Translator, private enableStyling: boolean) {
    super(app);
  }

  choose(): Promise<ThemeChoice | null> {
    return new Promise(resolve => { this.resolve = resolve; this.open(); });
  }

  onOpen(): void {
    const {theme, existing, t, contentEl} = this;
    this.modalEl.addClass('ms-theme-import');
    this.titleEl.setText(theme.displayName);
    renderThemeSamples(contentEl, theme, t);
    if (this.enableStyling) contentEl.createEl('p',{text:t('应用主题将启用 Ulixes 排版。','Applying this theme enables Ulixes layout styling.')});
    if (existing) contentEl.createEl('p',{text:t(
      '已有主题「'+existing.displayName+'」。保留两者会为新主题添加序号。',
      '“'+existing.displayName+'” already exists. Keep both adds a number to the new theme.')});
    const actions = contentEl.createDiv('modal-button-container');
    const add = (text: string, choice: ThemeChoice | null, cls = '') => {
      const button = actions.createEl('button',{text,cls,attr:{type:'button'}});
      button.onclick = () => { this.resolve?.(choice); this.close(); };
    };
    add(t('取消','Cancel'), null);
    if (existing) {
      add(t('替换原主题','Replace existing'), 'replace', 'mod-warning');
      add(t('保留两者','Keep both'), 'copy', 'mod-cta');
    } else add(t('应用主题','Apply theme'), 'apply', 'mod-cta');
  }

  onClose(): void {
    this.resolve?.(null);
    this.resolve = undefined;
    this.contentEl.empty();
  }
}
