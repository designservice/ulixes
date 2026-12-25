import { localKey } from './storage-profile';
import type { App, TFile } from 'obsidian';
import { PROP_ID } from './constants';
import { sheetId } from './sheet-model';

export interface NoteDraft {
  key: string | null;
  index: number;
  text: string;
  // Keep the exact revision used by the existing compare-before-write check.
  base: string[];
}


// App local storage is vault-specific. An Ulixes ID follows renames. For
// external Markdown require both a path and a known creation time.
export function noteDraftKey(file: TFile, properties?: Record<string, unknown>): string | null {
  const id = sheetId(properties?.[PROP_ID]);
  if (id) return localKey('note-draft-v1:') + 'id:' + id;
  const created = file.stat.ctime;
  return Number.isFinite(created) && created > 0 ? localKey('note-draft-v1:') + 'file:' + created + ':' + file.path : null;
}

export function restoreDraft(app: App, key: string | null): NoteDraft | null {
  if (!key) return null;
  const raw: unknown = app.loadLocalStorage(key);
  if (!raw || typeof raw !== 'object') return null;
  const { index, text, base } = raw as Partial<NoteDraft>;
  if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0
    || typeof text !== 'string' || !Array.isArray(base) || index > base.length
    || !base.every(value => typeof value === 'string')) return null;
  return { key, index, text, base: [...base] };
}

export function storeDraft(app: App, draft: NoteDraft, clear = false): void {
  const { key, index, text, base } = draft;
  if (!key) return;
  // Synchronous even on mobile. A backgrounded WebView may never run a
  // scheduled flush. Do not put draft text in the synced settings or sheet.
  const matches = (saved: NoteDraft) => saved.index === index && saved.text === text
    && saved.base.length === base.length && saved.base.every((note, i) => note === base[i]);
  if (clear) {
    // A delayed save or cancel in another window must not erase a newer draft.
    const current = restoreDraft(app, key);
    if (current && !matches(current)) return;
  }
  app.saveLocalStorage(key, clear ? null : { index, text, base });
  const saved = restoreDraft(app, key);
  if (clear ? saved !== null : !saved || !matches(saved)) throw new Error('Draft storage verification failed');
}
