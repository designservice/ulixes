import type { ManuscriptStudioSettings } from '../types';
import type { UlyssesMarkupStyle, UlyssesThemeMode } from './ulysses-theme';

// This module owns the CSS interface. The plugin owns the chosen preset,
// document lifecycle and persistence. No active-window lookup or layout read.
type WritingAppearance = Pick<ManuscriptStudioSettings,
  'focusLineWidth' | 'writingFont' | 'writingSpacing' | 'manuscriptLight' | 'editorTheme' | 'importedThemes'>;

const extraThemeStyles = ['highlight', 'redact', 'divider', 'footnote', 'comment', 'codeBlock', 'table'] as const;

// Preview and editor share typography. Their colour fallbacks differ.
export function markupAppearance({ traits }: UlyssesMarkupStyle) {
  return {
    weight: traits.includes('bold') ? '700' : 'inherit',
    style: traits.includes('italic') ? 'italic' : 'normal',
    decoration: traits.includes('underline') ? 'underline'
      : traits.some(value => value === 'strike' || value === 'strikethrough') ? 'line-through' : 'none',
  };
}

export function removeWritingTheme(body: HTMLElement): void {
  body.removeClass('manuscript-light', 'ms-theme-freestraction', 'ms-theme-simple', 'ms-theme-imported');
  body.style.removeProperty('--manuscript-focus-width');
  body.style.removeProperty('--ms-user-font');
  body.style.removeProperty('--ms-user-spacing');
  clearImportedThemeVariables(body);
}

export function applyWritingTheme(body: HTMLElement, settings: WritingAppearance): void {
  body.style.setProperty('--manuscript-focus-width', `${settings.focusLineWidth}px`);
  const font = settings.writingFont;
  const spacing = settings.writingSpacing;
  body.style.setProperty('--ms-user-font', font === 'serif' ? 'ui-serif, serif' : font === 'sans' ? 'system-ui, sans-serif'
    : font === 'mono' ? 'ui-monospace, monospace' : '');
  body.style.setProperty('--ms-user-spacing', spacing === 'compact' ? '1.4' : spacing === 'loose' ? '2' : '');
  body.toggleClass('manuscript-light', settings.manuscriptLight);
  body.removeClass('ms-theme-freestraction');
  body.removeClass('ms-theme-simple');
  body.removeClass('ms-theme-imported');
  clearImportedThemeVariables(body);
  if (!settings.manuscriptLight) return;

  if (settings.editorTheme === 'simple') {
    body.addClass('ms-theme-simple');
    return;
  }
  const imported = settings.importedThemes.find((theme) => theme.id === settings.editorTheme);
  if (!imported) {
    body.addClass('ms-theme-freestraction');
    return;
  }
  body.addClass('ms-theme-imported');
  applyImportedThemeMode(body, 'light', imported.light);
  applyImportedThemeMode(body, 'dark', imported.dark);
}

export function applyImportedThemeMode(body: HTMLElement, prefix: 'light' | 'dark', mode: UlyssesThemeMode): void {
  const styles: Array<[string, UlyssesMarkupStyle]> = [
    ['h1', mode.headings.h1],
    ['h2', mode.headings.h2],
    ['h3', mode.headings.h3],
    ['h4', mode.headings.h4],
    ['h5', mode.headings.h5],
    ['h6', mode.headings.h6],
    ['list', mode.list],
    ['ordered-list', mode.orderedList ?? mode.list],
    ['strong', mode.strong],
    ['emphasis', mode.emphasis],
    ['link', mode.link],
    ['blockquote', mode.blockquote],
    ['code', mode.code],
  ];
  // Older presets can omit these definitions. Leave the host's formatting intact.
  for (const name of extraThemeStyles) {
    const extra = mode[name];
    if (!extra || typeof extra.text !== 'string' || !Array.isArray(extra.traits)) continue;
    if (extra.text === mode.foreground && !extra.tag && !extra.traits.length) continue;
    const color = name === 'divider' ? extra.tag || extra.text : extra.text;
    if (typeof color !== 'string' || !/^(?:#[0-9a-f]{6}|rgba\([\d., ]+\))$/i.test(color)) continue;
    body.classList?.add('ms-import-' + prefix + '-' + name);
    styles.push([name, {...extra, text: color}]);
  }
  const bodyStyle = body.style;
  bodyStyle.setProperty(`--ms-import-${prefix}-background`, mode.background);
  bodyStyle.setProperty(`--ms-import-${prefix}-foreground`, mode.foreground);
  for (const [name, style] of styles) {
    bodyStyle.setProperty(`--ms-import-${prefix}-${name}`, style.text || style.tag || mode.foreground);
    const traits = markupAppearance(style);
    bodyStyle.setProperty(`--ms-import-${prefix}-${name}-weight`, traits.weight);
    bodyStyle.setProperty(`--ms-import-${prefix}-${name}-style`, traits.style);
    bodyStyle.setProperty(`--ms-import-${prefix}-${name}-decoration`, traits.decoration);
  }
}

export function clearImportedThemeVariables(body: HTMLElement): void {
  const style = body.style;
  for (const prefix of ['light', 'dark']) {
    for (const name of extraThemeStyles) body.classList?.remove('ms-import-' + prefix + '-' + name);
    style.removeProperty(`--ms-import-${prefix}-background`);
    style.removeProperty(`--ms-import-${prefix}-foreground`);
    for (const name of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'list', 'ordered-list', 'strong', 'emphasis', 'link', 'blockquote', 'code', ...extraThemeStyles]) {
      style.removeProperty(`--ms-import-${prefix}-${name}`);
      style.removeProperty(`--ms-import-${prefix}-${name}-weight`);
      style.removeProperty(`--ms-import-${prefix}-${name}-style`);
      style.removeProperty(`--ms-import-${prefix}-${name}-decoration`);
    }
  }
}

// On another device the new settings, directory and plugin can arrive in any order.
