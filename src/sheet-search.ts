import { FRONTMATTER_RE } from './utils';
import { imagePreview } from './image-preview';
import type { LibraryDocumentRecord } from './types';

type Field = 'title' | 'body' | 'tag' | 'path' | 'is';
const fields = new Map<string, Field>([
  ['is','is'], ['状态','is'], ['title','title'], ['标题','title'], ['body','body'], ['正文','body'],
  ['tag','tag'], ['标签','tag'], ['关键词','tag'], ['关键字','tag'], ['path','path'], ['路径','path'],
]);

type Term = { value: string; exclude: boolean; field?: Field };

export const normalizeSearch = (value: string) => value.normalize('NFKC').toLowerCase();

// Literal substrings only. Quotes also let the reader search for a literal
// #, minus sign or field name. Accept Chinese keyboard punctuation.
export function parseSearch(query: string): Term[] {
  const input = normalizeSearch(query).replace(/[“”]/gu, '"');
  const terms: Term[] = [];
  for (let i = 0; i < input.length;) {
    if (/\s/u.test(input[i]!)) { i++; continue; }
    const start = i;
    const exclude = input[i] === '-' && i + 1 < input.length && !/\s/u.test(input[i + 1]!);
    if (exclude) i++;
    let field: Field | undefined;
    if (input[i] === '#' && input[i + 1] && !/[#\s]/u.test(input[i + 1]!)) {
      field = 'tag';
      i++;
    } else {
      const prefix = /^([^":\s]{1,8}):(?=\S)/u.exec(input.slice(i, i + 10));
      if (prefix && (field = fields.get(prefix[1]!))) i += prefix[0].length;
    }
    const quoted = input[i] === '"';
    if (quoted) i++;
    const from = i;
    while (i < input.length && (quoted ? input[i] !== '"' : !/\s/u.test(input[i]!))) i++;
    const value = input.slice(from, i);
    if (quoted && input[i] === '"') i++;
    if (value) terms.push({ value, field, exclude });
    else if (!quoted) terms.push({ value: input.slice(start, i), exclude: false });
  }
  return terms;
}

// Use text nodes for both the original copy and highlighted matches.
// Normalization can change offsets, in which case keep the text untouched.
export function appendHighlightedText(host: HTMLElement, text: string, values: readonly string[]): void {
  if (!values.length) { host.textContent = text; return; }
  const normalized = normalizeSearch(text);
  if (normalized.length !== text.length) { host.append(text); return; }
  let start = 0;
  while (start < text.length) {
    let next = text.length, size = 0;
    for (const value of values) {
      if (!value) continue;
      const index = normalized.indexOf(value, start);
      if (index >= 0 && index < next) { next = index; size = value.length; }
    }
    host.append(text.slice(start, next));
    if (!size) break;
    host.createEl('mark', {text:text.slice(next, next + size)});
    start = next + size;
  }
}

// Keep short, bounded excerpts. Do not render Markdown/HTML from the query.
function context(source: string, text: string, value: string): string {
  const index = text.indexOf(value);
  let start = Math.max(0, index - 24);
  let end = index + Math.min(100, value.length) + 56;
  // Do not split a UTF-16 surrogate pair at either edge.
  const low = (i: number) => text.charCodeAt(i) >= 0xdc00 && text.charCodeAt(i) <= 0xdfff;
  if (start && low(start)) start--;
  if (low(end)) end++;
  const original = source.slice(start, end);
  const excerpt = source.length === text.length && normalizeSearch(original).includes(value) ? original : text.slice(start, end);
  return (start ? '…' : '') + excerpt.replace(/\s+/gu, ' ').trim() + (end < text.length ? '…' : '');
}

// The quick-search source survives successive keystrokes. Keep only short
// labels, never the body. Compare inputs because renames can mutate a TFile
// in place and tag edits can reuse the same array.
interface SearchLabels {
  title: string; basename: string; excerpt: string;
  foldedTitle: string; foldedName: string; foldedExcerpt: string;
  tags: string[]; foldedTags: string[];
}
const labels = new WeakMap<LibraryDocumentRecord, SearchLabels>();
function searchLabels(doc: LibraryDocumentRecord) {
  const title = doc.title ?? '';
  const excerpt = doc.excerpt ?? '';
  const basename = doc.file.basename ?? '';
  const tags = doc.sheet?.keywords ?? [];
  const cached = labels.get(doc);
  if (cached && cached.title === title && cached.basename === basename && cached.excerpt === excerpt
    && tags.length === cached.tags.length && tags.every((tag, i) => tag === cached.tags[i])) return cached;
  const entry = {title, basename, excerpt, foldedTitle: normalizeSearch(title),
    foldedName: normalizeSearch(basename), foldedExcerpt: normalizeSearch(excerpt),
    tags: tags.slice(), foldedTags: tags.map(normalizeSearch)};
  if (title.length + basename.length + excerpt.length <= 1024 && tags.length <= 32
    && tags.every(tag => tag.length <= 128)) labels.set(doc, entry);
  else labels.delete(doc);
  return entry;
}

export function matchSearch(
  doc: LibraryDocumentRecord, terms: Term[], scope: string, body: (scope: string) => string,
  imageLabel = 'Image filename',
): string | false {
  const sheet = doc.sheet;
  let indexed: SearchLabels | undefined;
  let snippet = '';
  let imageSnippet = '';
  const matches = ({ field, value, exclude }: Term): boolean => {
    const where = field ?? scope;
    if (where === 'is') {
      if (!sheet) return false;
      if (value === 'unfinished' || value === '未完成') return sheet.goalWords > 0 && sheet.words < sheet.goalWords;
      if (value === 'done' || value === '已完成') return sheet.goalWords > 0 && sheet.words >= sheet.goalWords;
      if (value === 'favorite' || value === '收藏' || value === '最爱') return !!sheet.favorite;
      if (value === 'material' || value === '素材') return sheet.kind === 'material';
      if (value === 'draft' || value === '正文') return sheet.kind === 'draft';
      return false;
    }
    if (where === 'path') return normalizeSearch(doc.file.path).includes(value);
    if (where === 'tag') return sheet?.keywords?.some(k =>
      normalizeSearch(k).replace(/^#/u, '') === value.replace(/^#/u, '')) ?? false;
    if (where === 'title') return (!sheet || !!sheet.hasExplicitTitle) && normalizeSearch(doc.title).includes(value);
    if (where === 'anywhere') {
      indexed ??= searchLabels(doc);
      if (indexed.foldedTitle.includes(value) || indexed.foldedName.includes(value)
        || indexed.foldedTags.some(k => k.includes(value)) || indexed.foldedExcerpt.includes(value)) return true;
    }
    if (where === 'keywords') return sheet?.keywords?.some(k => normalizeSearch(k).includes(value)) ?? false;
    if (!sheet) return false;
    const text = body(where === 'body' ? 'anywhere' : where);
    if (!text.includes(value)) return false;
    if (!exclude && !snippet && (where === 'body' || where === 'anywhere')) {
      const source = sheet.sourceMarkdown ?? '';
      const visible = imagePreview(source);
      if (visible === source) snippet = context(source, text, value);
      else {
        const clean = normalizeSearch(visible);
        if (clean.includes(value)) snippet = context(visible, clean, value);
        else {
          // Keep filename searches useful without copying the path or hash.
          const at = text.indexOf(value);
          const original = source.slice(at, at + value.length);
          const match = normalizeSearch(original) === value ? original : value;
          imageSnippet ||= imageLabel + ' · ' + Array.from(match).slice(0, 36).join('');
        }
      }
    }
    return true;
  };
  for (const term of terms) if (matches(term) === term.exclude) return false;
  return snippet || imageSnippet;
}

function markupPattern(scope: string): RegExp | null {
  switch (scope) {
    case 'headings':
      return /^#{1,6}\s+(.+)$/gmu;
    case 'heading-1':
    case 'heading-2':
    case 'heading-3':
    case 'heading-4':
    case 'heading-5':
    case 'heading-6': {
      const level = Number(scope.slice(-1));
      return new RegExp(`^#{${level}}(?!#)\\s+(.+)$`, 'gmu');
    }
    case 'divider':
      return /^((?:\s*[-*_]){3,}\s*)$/gmu;
    case 'strong':
      return /(?:\*\*|__)(.+?)(?:\*\*|__)/gu;
    case 'emphasis':
      return /(?:^|[^*_])(?:\*|_)([^*_\n]+)(?:\*|_)(?![*_])/gmu;
    case 'highlight':
      return /==(.+?)==/gu;
    case 'quote':
      return /^>(?!\s*\[!)\s?(.+)$/gmu;
    case 'dashed-list':
      return /^\s*[-+*]\s+(?:\[[ xX-]\]\s+)?(.+)$/gmu;
    case 'numbered-list':
      return /^\s*\d+[.)]\s+(.+)$/gmu;
    case 'link':
      return /\[([^\]]+)\]\(([^)]+)\)|\[\[([^\]]+)\]\]/gu;
    case 'image':
      return /!\[([^\]]*)\]\(([^)]+)\)|!\[\[([^\]]+)\]\]/gu;
    case 'footnote':
      return /\[\^([^\]]+)\](?::\s*(.*))?/gu;
    case 'equation':
      return /\$\$([\s\S]*?)\$\$|\$([^$\n]+)\$/gu;
    case 'table':
      return /^(\|.+\|)\s*$/gmu;
    case 'annotation':
      return /^>\s*\[!([^\]]+)\]\s*(.*)$/gmu;
    case 'comment':
      return /%%([\s\S]*?)%%|<!--([\s\S]*?)-->/gu;
    case 'code':
      return /```[^\n]*\n([\s\S]*?)```|~~~[^\n]*\n([\s\S]*?)~~~|`([^`\n]+)`/gu;
    case 'anywhere':
    default:
      return null;
  }
}

export function markdownSearchText(markdown: string, scope: string): string {
  const pattern = markupPattern(scope);
  if (!pattern) return markdown;
  return Array.from(markdown.matchAll(pattern))
    .filter(match => scope !== 'link' || markdown[match.index - 1] !== '!')
    .flatMap(match => match.slice(1).filter((value): value is string => typeof value === 'string'))
    .join('\n');
}

export type SearchRequest = { query: string; scope: string };
export type SearchHit = { from: number; to: number; line: number; text: string };

// Recover the original UTF-16 offsets even when NFKC expands a glyph or
// composes an accent. Only the opened document needs this extra work.
export function literalHit(source: string, value: string): [number, number] | null {
  const text = normalizeSearch(source);
  const start = text.indexOf(value);
  if (start < 0 || !value) return null;
  const end = start + value.length;
  if (text.length === source.length && normalizeSearch(source.slice(start, end)) === value) return [start, end];
  let offset = 0, from = -1;
  for (const match of source.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    const next = offset + normalizeSearch(match[0]).length;
    if (from < 0 && next > start) from = match.index!;
    if (next >= end && from >= 0) return [from, match.index + match[0].length];
    offset = next;
  }
  return null;
}

export function searchHit(source: string, request: SearchRequest): SearchHit | null {
  const header = FRONTMATTER_RE.exec(source)?.[0].length ?? 0;
  const body = source.slice(header);
  let visibleBody: string | undefined;
  const terms = parseSearch(request.query).filter(term => !term.exclude);
  terms.sort((a,b) => Number(b.field === 'body') - Number(a.field === 'body'));
  for (const term of terms) {
    const scope = term.field ?? request.scope;
    if (['path','tag','keywords','is'].includes(scope)) continue;
    const result = (part: string, position: number): SearchHit | null => {
      const range = literalHit(part, term.value);
      if (!range) return null;
      const from = header + position + range[0], to = header + position + range[1];
      return { from, to, line: source.slice(0, from).split('\n').length - 1, text: source.slice(from, to) };
    };
    const pattern = scope === 'title' ? /^\s*#\s+([^\r\n]+)/u : markupPattern(scope);
    if (!pattern) {
      // Follow the same priority as the snippet, falling back to the actual
      // destination only when the file reference was the sole match.
      visibleBody ??= imagePreview(body, true);
      const hit = result(visibleBody, 0) ?? (visibleBody !== body ? result(body, 0) : null);
      if (hit) return hit;
    } else {
      const matches = pattern.global ? body.matchAll(pattern) : [pattern.exec(body)];
      for (const match of matches) {
        if (!match || (scope === 'link' && body[match.index - 1] === '!')) continue;
        let offset = 0;
        for (const captured of match.slice(1)) {
          if (!captured) continue;
          const at = match[0].indexOf(captured, offset);
          offset = at + captured.length;
          const hit = result(captured, match.index + at);
          if (hit) return hit;
        }
      }
    }
  }
  return null;
}
