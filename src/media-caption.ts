import { isObjectRecord } from './record';
import type { AttachmentRecord } from './attachments';

const key = 'odyssey-image-captions';
type Props = Record<string, unknown>;

export function imageCaption(properties: Props | undefined, path: string): string {
  const rows = properties?.[key];
  const row: unknown = Array.isArray(rows) ? rows.find((item: unknown) => isObjectRecord(item) && item.path === path) : undefined;
  const value = isObjectRecord(row) ? row.caption : undefined;
  return typeof value === 'string' ? value : '';
}

// Only modify the named entry, preserving other images and other sheet metadata.
export function updateCaption(properties: Props, path: string, expected: string, caption: string): boolean {
  const entries = properties[key] ?? [];
  if (!Array.isArray(entries) || !entries.every(isObjectRecord)) return false;
  const rows: Props[] = entries;
  if (rows.some(row => row.path === path && typeof row.caption !== 'string')
    || imageCaption(properties, path) !== expected) return false;
  const next = rows.filter(row => row?.path !== path);
  if (rows.length - next.length > 1) return false;
  const previous = rows.find(row => row?.path === path);
  if (caption.trim()) next.push({...previous, path, caption: caption.trim()});
  if (next.length) properties[key] = next;
  else delete properties[key];
  return true;
}

export function referenceOnly(record: AttachmentRecord): boolean {
  return record.managed && !record.embedded && !record.ranges.length && record.position === Number.MAX_SAFE_INTEGER;
}

// A path in the properties or a passing mention of the filename is not an embed.
export function mediaLine(markdown: string, record: AttachmentRecord): number | null {
  if (referenceOnly(record)) return null;
  const start = /^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)??(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/u.exec(markdown)?.[0].length ?? 0;
  const ranges = record.ranges.filter(r => record.embedded ? r.original?.startsWith('![') : r.original?.startsWith('['));
  const match = ranges.find(r => r.start >= start && markdown.slice(r.start,r.end) === r.original);
  if (match) return markdown.slice(0,match.start).split('\n').length - 1;
  // The editor may have inserted lines before MetadataCache updates offsets.
  // Prefer the original embed even when an earlier paragraph names the file.
  const first = ranges[0];
  if (first) {
    const offset = markdown.indexOf(first.original, start);
    if (offset >= 0) return markdown.slice(0, offset).split('\n').length - 1;
  }
  const names = new Set([record.link, record.file.path, record.file.name].filter(Boolean));
  const links = /(!?)(?:\[\[([^\]|\n]+)(?:\|[^\]\n]*)?\]\]|\[[^\]\n]*\]\((?:<([^>\n]+)>|([^)\n]+))\))/gu;
  for (const link of markdown.slice(start).matchAll(links)) {
    if (record.embedded && !link[1]) continue;
    const target = (link[2] ?? link[3] ?? link[4]!).trim();
    if (names.has(target)) return markdown.slice(0, start + link.index).split('\n').length - 1;
  }
  return null;
}
