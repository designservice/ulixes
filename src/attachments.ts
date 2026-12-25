import {
  type App,
  type EmbedCache,
  type LinkCache,
  parseLinktext,
  TFile,
} from 'obsidian';
import { dirname, FRONTMATTER_RE, joinPath } from './utils';
import { mediaPaths, propertiesOf, resolveMedia } from './sheet-model';
import { PROP_ATTACHMENTS } from './constants';

export type AttachmentKind = 'image' | 'pdf' | 'audio' | 'video' | 'file';

export interface AttachmentRecord {
  file: TFile;
  sourcePath?: string;
  mediaPath?: string;
  kind: AttachmentKind;
  link: string;
  label: string;
  embedded: boolean;
  managed: boolean;
  position: number;
  occurrences: number;
  copies?: AttachmentRecord[];
  ranges: Array<{ start: number; end: number; original: string }>;
}

export function localAttachmentPath(source: TFile, path: string): string | null {
  const parts = path.startsWith('/') ? [] : dirname(source.path).split('/').filter(Boolean);
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.pop()) return null;
    } else parts.push(part);
  }
  return parts.join('/');
}

const DOCUMENT_EXTENSIONS = new Set(['md', 'canvas', 'base']);
const IMAGE_EXTENSIONS = new Set(['avif', 'bmp', 'gif', 'heic', 'heif', 'jpeg', 'jpg', 'png', 'svg', 'webp']);
const AUDIO_EXTENSIONS = new Set(['aac', 'flac', 'm4a', 'mp3', 'oga', 'ogg', 'wav', 'weba']);
const VIDEO_EXTENSIONS = new Set(['m4v', 'mkv', 'mov', 'mp4', 'ogv', 'webm']);

/**
 * Resolves the files referenced by one Markdown document without making any
 * assumption about where Obsidian or the Ulysses importer stores attachments.
 */
export class AttachmentRepository {
  constructor(private readonly app: App) {}

  // Project ZIP links are explicitly relative even at the top level.
  // A basename match from another project cannot stand in for missing media.
  private sharedFile(source: TFile, path: string) {
    const target = localAttachmentPath(source, path);
    if (!target) return null;
    const direct = this.app.vault.getAbstractFileByPath(target);
    if (direct || !target.includes('%')) return direct;
    try {
      const name = decodeURIComponent(target.slice(target.lastIndexOf('/')+1));
      if (/[\\/]/.test(name) || name === '.' || name === '..') return null;
      return this.app.vault.getAbstractFileByPath(joinPath(dirname(target),name));
    } catch { return null; }
  }

  listFor(source: TFile | null): AttachmentRecord[] {
    if (!source || source.extension.toLocaleLowerCase('en-US') !== 'md') return [];
    const cache = this.app.metadataCache.getFileCache(source);
    if (!cache) return [];

    const records = new Map<string, AttachmentRecord>();
    const references: Array<{ reference: EmbedCache | LinkCache; embedded: boolean }> = [
      ...(cache.embeds ?? []).map((reference) => ({ reference, embedded: true })),
      ...(cache.links ?? []).map((reference) => ({ reference, embedded: false })),
    ];

    for (const { reference, embedded } of references) {
      const linkPath = safeLinkPath(reference.link);
      if (!linkPath) continue;
      const shared = /^(?:\.{1,2}\/)*_assets\/shared\/[^/]+$/.test(linkPath);
      const file = shared ? this.sharedFile(source, linkPath)
        : this.app.metadataCache.getFirstLinkpathDest(linkPath, source.path);
      if (!(file instanceof TFile)) continue;
      const extension = file.extension.toLocaleLowerCase('en-US');
      if (DOCUMENT_EXTENSIONS.has(extension)) continue;

      const position = safePosition(reference);
      const range = safeRange(reference);
      const existing = records.get(file.path);
      if (existing) {
        existing.embedded ||= embedded;
        existing.position = Math.min(existing.position, position);
        existing.occurrences += 1;
        if (range) existing.ranges.push(range);
        if (existing.label === existing.file.name && reference.displayText?.trim()) {
          existing.label = reference.displayText.trim();
        }
        continue;
      }

      records.set(file.path, {
        file,
        kind: attachmentKind(extension),
        link: reference.link,
        label: reference.displayText?.trim() || file.name,
        embedded,
        managed: false,
        position,
        occurrences: 1,
        ranges: range ? [range] : [],
      });
    }

    const attached: unknown = cache.frontmatter?.[PROP_ATTACHMENTS];
    const attachmentPaths = Array.isArray(attached)
      ? attached.filter((value): value is string => typeof value === 'string')
      : typeof attached === 'string'
        ? [attached]
        : [];
    for (const path of attachmentPaths) {
      const file = resolveMedia(this.app, source, path);
      if (!(file instanceof TFile) || DOCUMENT_EXTENSIONS.has(file.extension.toLocaleLowerCase('en-US'))) continue;
      const existing = records.get(file.path);
      if (existing) {
        existing.managed = true;
        continue;
      }
      records.set(file.path, {
        file,
        kind: attachmentKind(file.extension.toLocaleLowerCase('en-US')),
        link: file.path,
        label: file.name,
        embedded: false,
        managed: true,
        position: Number.MAX_SAFE_INTEGER,
        occurrences: 1,
        ranges: [],
      });
    }

    // TFile paths are mutable, including while a context menu is open.
    for (const record of records.values()) {
      record.sourcePath = source.path;
      record.mediaPath = record.file.path;
    }
    return [...records.values()].sort((left, right) => (
      left.position - right.position || left.file.path.localeCompare(right.file.path)
    ));
  }
}

function safeRange(reference: EmbedCache | LinkCache): { start: number; end: number; original: string } | null {
  const start = reference.position?.start?.offset;
  const end = reference.position?.end?.offset;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) return null;
  return { start, end, original: reference.original };
}

function safeLinkPath(link: string): string {
  try {
    return parseLinktext(link).path.trim();
  } catch {
    return '';
  }
}

function safePosition(reference: EmbedCache | LinkCache): number {
  const position = reference.position?.start?.offset;
  return Number.isSafeInteger(position) && position >= 0 ? position : Number.MAX_SAFE_INTEGER;
}

export function attachmentKind(extension: string): AttachmentKind {
  if (IMAGE_EXTENSIONS.has(extension)) return 'image';
  if (extension === 'pdf') return 'pdf';
  if (AUDIO_EXTENSIONS.has(extension)) return 'audio';
  if (VIDEO_EXTENSIONS.has(extension)) return 'video';
  return 'file';
}

/** Metadata offsets may predate an edit. Validate every reference before
 * removing any, including duplicates with different Markdown syntax. */
export function withoutAttachmentLinks(text: string, attachment: AttachmentRecord): string | null {
  const { ranges, occurrences } = attachment;
  if (!ranges.length || ranges.length !== occurrences) return null;
  const parts: string[] = [];
  let cursor = 0;
  for (const { start, end, original } of [...ranges].sort((a, b) => a.start - b.start)) {
    if (!original || start < cursor || end > text.length || text.slice(start, end) !== original) return null;
    parts.push(text.slice(cursor, start));
    cursor = end;
  }
  parts.push(text.slice(cursor));
  return parts.join('');
}

/** Build one edit so a stale property cannot leave half the links removed.
 * Only rewrite the plugin's own simple list. Preserve unrelated YAML verbatim. */
export function unlinkAttachment(app: App, source: TFile, text: string, item: AttachmentRecord): string | null {
  const header = FRONTMATTER_RE.exec(text)?.[0] ?? '';
  if (item.ranges.some(r => r.start < header.length)) return null;
  const managedOnly = item.managed && !item.ranges.length && item.position === Number.MAX_SAFE_INTEGER;
  const next = managedOnly ? text : withoutAttachmentLinks(text, item);
  if (next === null || !item.managed) return next;

  const properties = propertiesOf(header.replace(/^\uFEFF/u, ''));
  if (!properties) return null;
  const paths = mediaPaths(properties[PROP_ATTACHMENTS]);
  const remaining = paths.filter(path => resolveMedia(app, source, path) !== item.file);
  if (remaining.length === paths.length) return null;

  const field = /^odyssey-attachments:[^\r\n]*(?:\r?\n[ \t]*-[ \t]+[^\r\n]*)*\r?\n/gm;
  const matches = header.match(field);
  if (matches?.length !== 1 || /[ \t]#/.test(matches[0])) return null;
  const eol = matches[0].endsWith('\r\n') ? '\r\n' : '\n';
  const line = remaining.length ? PROP_ATTACHMENTS + ': ' + JSON.stringify(remaining) + eol : '';
  const updated = header.replace(field, () => line);
  if (remaining.length) properties[PROP_ATTACHMENTS] = remaining;
  else delete properties[PROP_ATTACHMENTS];
  const parsed = propertiesOf(updated.replace(/^\uFEFF/u, '')) ?? {};
  if (JSON.stringify(parsed) !== JSON.stringify(properties)) return null;
  return updated + next.slice(header.length);
}

/** Some Ulysses backups contain separate files for the inline image and
 * the file attachment. Group only verified identical images in the UI.
 * Each original keeps its own file, frontmatter flag and removal ranges. */
export async function groupMediaImages(
  app: App,
  records: AttachmentRecord[],
  current: () => boolean = () => true,
): Promise<AttachmentRecord[]> {
  const sizes = new Map<number, number>();
  for (const { kind, file } of records) {
    if (kind === 'image' && file.stat.size > 0) sizes.set(file.stat.size, (sizes.get(file.stat.size) ?? 0) + 1);
  }
  const seen = new Map<string, AttachmentRecord>();
  const result: AttachmentRecord[] = [];
  for (const item of records) {
    if (!current()) return records;
    const { file } = item;
    if (item.kind !== 'image' || (sizes.get(file.stat.size) ?? 0) < 2) {
      result.push(item);
      continue;
    }
    let key: string;
    try {
      const { size, mtime } = file.stat;
      const bytes = await app.vault.readBinary(file);
      if (!current()) return records;
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      if (bytes.byteLength !== size || size !== file.stat.size || mtime !== file.stat.mtime) {
        result.push(item);
        continue;
      }
      key = new Uint8Array(digest).join('.');
    } catch {
      // A cloud placeholder or unreadable file must not hide any row.
      result.push(item);
      continue;
    }
    const primary = seen.get(key);
    if (primary) {
      (primary.copies ??= []).push(item);
    } else {
      const row = { ...item };
      seen.set(key, row);
      result.push(row);
    }
  }
  return result;
}

/** Only the converter's standalone list items in the final generated
 * section qualify. Check both references against the current editor text. */
export function redundantUlyssesLines(
  text: string,
  records: AttachmentRecord[],
): Array<{ start: number; end: number }> {
  const heading = /^## Ulysses Attachments\r?$/gm;
  const sections = [...text.matchAll(heading)];
  if (sections.length !== 1) return [];
  const start = sections[0]!.index;
  const body = start + sections[0]![0].length + 1;
  if (body >= text.length || /^#{1,6}\s/m.test(text.slice(body))) return [];
  const drops: Array<{ start: number; end: number }> = [];
  for (const record of records) {
    if (record.kind !== 'image' || !record.embedded || record.ranges.length !== record.occurrences) continue;
    if (!record.ranges.every(r => r.original && text.slice(r.start, r.end) === r.original)) continue;
    if (!record.ranges.some(r => r.end <= start && r.original.startsWith('!['))) continue;
    for (const r of record.ranges) {
      const line = r.start - 2;
      if (line < body || text[line - 1] !== '\n' || text.slice(line, r.start) !== '- ') continue;
      const label = record.file.name.replace(/\]/g, '\\]');
      if (!r.original.startsWith('[' + label + '](') || !r.original.endsWith(')') || r.original.includes('\n')) continue;
      const end = text.indexOf('\n', r.end);
      if (text.slice(r.end, end < 0 ? undefined : end).trim()) continue;
      drops.push({ start: line, end: end < 0 ? text.length : end + 1 });
    }
  }
  if (!drops.length) return [];
  drops.sort((a, b) => a.start - b.start);
  let cursor = body;
  let empty = true;
  for (const drop of drops) {
    if (drop.start < cursor) return [];
    if (text.slice(cursor, drop.start).trim()) empty = false;
    cursor = drop.end;
  }
  if (empty && !text.slice(cursor).trim()) return [{ start, end: text.length }];
  return drops;
}
