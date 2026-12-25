import { yieldToHost } from './yield';
import type { TFile } from 'obsidian';
import { matchSearch, normalizeSearch, parseSearch } from './sheet-search';
import type { LibraryDocumentRecord } from './types';

export interface QuickGroup { path: string; label: string; project?: string; section?: string }
export interface QuickSource { groups: QuickGroup[]; documents: LibraryDocumentRecord[] }
export interface QuickHit extends QuickGroup { document?: LibraryDocumentRecord; recentFile?: TFile; preview?: string }

export type RecentHit = QuickHit & { recentFile: TFile; preview: string };

type SearchBody = (doc: LibraryDocumentRecord) => string;
function* scan(source: QuickSource, query: string, body: SearchBody, imageLabel?: string): Generator<void,QuickHit[]> {
  if (!query.trim()) return [];
  const terms = parseSearch(query);
  const groups = source.groups.filter(group => terms.every(term => {
    if (term.field && term.field !== 'path') return term.exclude;
    return normalizeSearch(term.field ? group.path : group.label).includes(term.value) !== term.exclude;
  }));
  const byPath = new Map(source.groups.map(group => [group.path,group]));
  const results: QuickHit[] = [...groups];
  let batch = 0;
  for (const doc of source.documents) {
    if (++batch % 32 === 0) yield;
    const snippet = matchSearch(doc,terms,'anywhere',() => body(doc),imageLabel);
    if (snippet === false) continue;
    const group = byPath.get(doc.groupPath) ?? {path:doc.groupPath,label:doc.groupPath.split('/').join(' › ')};
    const title = doc.title.trim();
    const excerpt = (snippet || doc.excerpt || '').trim();
    // With no Markdown heading the first line is stored in title, not excerpt.
    const preview = doc.sheet?.hasExplicitTitle === false
      ? (snippet || [title, excerpt !== title ? excerpt : ''].filter(Boolean).join(' '))
      : excerpt;
    results.push({...group,document:doc,preview});
  }
  return results;
}

export function quickMatches(source: QuickSource, query: string, body: SearchBody, imageLabel?: string): QuickHit[] {
  const cursor = scan(source, query, body, imageLabel);
  let step = cursor.next();
  while (!step.done) step = cursor.next();
  return step.value;
}

// Yield to typing and lock events even after the source list is cached.
// A superseded scan cannot publish partial results or run to completion.
export async function searchWhileCurrent(source: QuickSource, query: string, body: SearchBody,
  imageLabel: string, current: () => boolean): Promise<QuickHit[] | null> {
  const cursor = scan(source, query, body, imageLabel);
  let start = performance.now();
  while (current()) {
    const step = cursor.next();
    if (step.done) return current() ? step.value : null;
    if (performance.now() - start >= 8) {
      await yieldToHost();
      start = performance.now();
    }
  }
  return null;
}

// Both search surfaces keep the same order within the already selected scope.
// Never reorder the source list, which also owns the user's manual sort.
export function searchOrder(rows: LibraryDocumentRecord[], opened: TFile[], recentOnly: boolean): LibraryDocumentRecord[] {
  const rank = new Map(opened.map((file, index) => [file.path, index]));
  const result = recentOnly ? rows.filter(row => rank.has(row.file.path)) : rows.slice();
  return result.sort((a,b) =>
    (rank.get(a.file.path) ?? rank.size) - (rank.get(b.file.path) ?? rank.size)
    || b.file.stat.mtime - a.file.stat.mtime || a.file.path.localeCompare(b.file.path));
}

// Keep the parent folder visible when a long breadcrumb has to shrink.
export function sheetResultCopy(hit: QuickHit, doc: LibraryDocumentRecord, values: readonly string[], emptyLabel = 'Empty Sheet') {
  const empty = doc.sheet?.hasPreviewText === false;
  const title = empty ? emptyLabel : doc.title.trim() || emptyLabel;
  const location = hit.section ? hit.section + ' › ' + hit.label : hit.label;
  const split = location.lastIndexOf(' › ');
  const parent = split < 0 ? location : location.slice(split + 3);
  const ancestors = split < 0 ? '' : location.slice(0,split);
  let preview = hit.preview?.trim() ?? '';
  if (empty || preview === title) preview = '';
  else if (doc.sheet?.hasExplicitTitle === false && preview.startsWith(title + ' ')) {
    preview = preview.slice(title.length + 1);
  }
  // An excerpt match may be on the third line, outside the two visible lines.
  if (preview.length > 36) {
    const normalized = normalizeSearch(preview);
    let offset = -1;
    for (const value of values) {
      const index = normalized.indexOf(value);
      if (index >= 0 && (offset < 0 || index < offset)) offset = index;
    }
    if (normalized.length === preview.length && offset > 16) {
      let start = offset - 12;
      if (/[\uDC00-\uDFFF]/u.test(preview[start]!)) start--;
      preview = '…' + preview.slice(start);
    }
  }
  return { title, preview, ancestors, parent };
}
