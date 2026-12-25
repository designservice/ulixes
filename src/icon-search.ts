import { availableIcons, odysseyIcon } from './appearance-icons';
import { catalogue, portableChoices } from './icon-catalogue';
import { WRITER_GLYPHS } from './writer-glyphs';

export const APPEARANCE_ICON_GROUPS = catalogue.map(({label, englishLabel, entries}) => ({
  label, englishLabel, icons: entries.map(([id]) => id),
}));

const labels = new Map(catalogue.flatMap(group => group.entries.map(entry => [entry[0], entry] as const)));
const normalize = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const terms = new Map([...labels].map(([id, [,zh,en,words]]) =>
  [id, [zh,en,words,id.replace(/^ow-(symbol|letter|number)-/, '')].map(normalize)]));

// Only the presentation and search layers know about replacements. Original IDs
// are still registered exactly as before, and may be the current choice.
const variants = new Map([...portableChoices, ...Object.entries({
  camera: 'f7-x-camera', headphones: 'f7-x-headphones', film: 'f7-x-film',
  music: 'f7-x-music_note', paperclip: 'f7-x-paperclip',
})]);

export function iconAriaLabel(icon: string, t: (zh: string, en: string) => string): string {
  const entry = labels.get(icon) ?? labels.get(variants.get(icon) ?? '');
  return entry ? t(entry[1], entry[2]) : icon;
}

// A host extension may be absent on this device. Never save the placeholder.
export function iconForPicker(icon: string, available: Set<string>): string | undefined {
  const glyph = odysseyIcon(icon);
  if (!available.size || available.has(glyph.replace(/^lucide-/, '')) || Object.prototype.hasOwnProperty.call(WRITER_GLYPHS, glyph)
    || glyph === 'odyssey-material') return;
  return variants.get(icon) ?? 'ow-symbol-circle-question-mark';
}

function rank(icon: string, query: string): number {
  const fields = terms.get(icon) ?? [normalize(icon)];
  if (fields.includes(query) || icon === query) return 0;
  if (fields.some(s => s.split(' ').includes(query))) return 1;
  if (fields.some(s => s.startsWith(query))) return 2;
  return fields.some(s => s.includes(query)) ? 3 : -1;
}

export function pickerGroups(available: Set<string>, input: string, current: string | null) {
  const query = normalize(input);
  const usable = availableIcons(available);
  const groups = APPEARANCE_ICON_GROUPS.map(group => ({ ...group, icons: group.icons.filter(usable) }));
  if (current && !groups.some(g => g.icons.includes(current))) {
    groups.unshift({label:'当前图标', englishLabel:'Current icon', icons:[current]});
  }
  if (!query) return groups;
  const ordered: string[][] = [[], [], [], []];
  for (const id of groups.flatMap(group => group.icons)) {
    const score = rank(variants.get(id) ?? id, query);
    if (score >= 0) ordered[score]!.push(id);
  }
  const icons = ordered.flat();
  // Extra host icons remain searchable, without displacing catalogue results.
  for (const id of available) {
    if (icons.length >= 96) break;
    if (id.startsWith('ow-') || id.startsWith('odyssey-') || id === 'book-open'
      || variants.has(id) || id === current || !id.toLowerCase().includes(query)) continue;
    if (usable(id)) icons.push(id);
  }
  return [{label:'搜索结果', englishLabel:'Search results', icons:icons.slice(0,96)}];
}
