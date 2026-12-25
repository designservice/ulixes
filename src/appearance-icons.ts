import { odysseyIcon as bundledIcon } from './icons';
import { WRITER_GLYPHS } from './writer-glyphs';

// The automatic Trash tint follows the current Extras theme, even inside
// a modal. This CSS value is for display only, never stored as a user colour.
export const extrasTint = 'var(--ms-extras-accent, var(--ms-project-accent, #6f5bd4))';

// Folder metadata keeps its portable names. Resolve only at paint time so that
// the picker, saved filters, navigator and move destinations share one drawing.
const drawings = new Map(Object.entries({
  'folder-search': 'odyssey-filter', 'book-closed': 'odyssey-project', 'notebook-tabs': 'odyssey-sheets',
  files: 'odyssey-sheets', 'f7-files': 'odyssey-sheets', copy: 'odyssey-templates',
  'x-tray_full': 'odyssey-all', 'f7-x-tray_full': 'odyssey-all',
  inbox: 'odyssey-inbox', archive: 'odyssey-archive', 'trash-2': 'odyssey-trash',
  drama: 'odyssey-theater', youtube: 'odyssey-scene', tv: 'odyssey-screen',
  podcast: 'f7-x-mic', 'calendar-days': 'odyssey-calendar', target: 'odyssey-goal',
  'pen-tool': 'odyssey-nib', pencil: 'odyssey-pencil',
  signature: 'odyssey-material', 'chart-no-axes-combined': 'odyssey-statistics',
  'file-text': 'f7-x-doc_text', 'f7-x-tv': 'odyssey-screen',
  'f7-x-archivebox': 'odyssey-archive',
  'f7-x-photo_on_rectangle': 'odyssey-photos',
}));

export function odysseyIcon(icon: string): string {
  return drawings.get(icon) ?? bundledIcon(icon);
}

// Older project prompts preselected book-open. Keep the open-book choice
// available explicitly as f7-book-open and keep Notes' book-open unchanged.
export function projectIcon(icon: string | null): string {
  return !icon || icon === 'book-open' ? 'book-closed' : icon;
}

export function availableIcons(available: Set<string>): (icon: string) => boolean {
  const seen = new Set<string>();
  return icon => {
    const glyph = odysseyIcon(icon);
    if (seen.has(glyph)) return false;
    if (available.size && !available.has(glyph) && !available.has(icon)
      && !Object.prototype.hasOwnProperty.call(WRITER_GLYPHS, glyph) && glyph !== 'odyssey-material') return false;
    seen.add(glyph);
    return true;
  };
}
