import { importValue, oldImportKey } from '../import-properties';
import { type App, MarkdownView, TFile, TFolder } from 'obsidian';
import { PROP_IMPORT_HASH, PROP_SOURCE_ID, PROJECT_FILE } from '../constants';
import { BODY_HASH, bodyFingerprint, propertiesOf } from '../sheet-model';
import type { ImportCandidate } from './textbundle';

export interface SourceEntry {
  file: TFile;
  hash: string;
  body?: string;
}
export type SourceIndex = Map<string, SourceEntry[]>;
export type ReimportDecision = 'new' | 'same' | 'updated' | 'conflict' | 'unknown' | 'ambiguous';

// Scope source IDs to one destination library, never to a title or filename.
export async function sourceIndex(app: App, roots: string[]): Promise<SourceIndex> {
  const index: SourceIndex = new Map();
  const visited = new Set<string>();
  const visit = async (folder: TFolder): Promise<void> => {
    if (visited.has(folder.path)) return;
    visited.add(folder.path);
    for (const child of folder.children) {
      if (child instanceof TFolder) {
        if (!['_assets', '_exports', '_migration', '_ulixes import', '_odyssey import'].includes(child.name.toLowerCase())) await visit(child);
        continue;
      }
      if (!(child instanceof TFile) || child.extension !== 'md' || child.name === PROJECT_FILE) continue;
      let meta = app.metadataCache.getFileCache(child)?.frontmatter as Record<string, unknown> | null | undefined;
      if (!importValue(meta, PROP_IMPORT_HASH)) {
        const raw = await app.vault.cachedRead(child);
        try { meta = propertiesOf(raw); }
        catch {
          // Unrelated damaged YAML must not stop an entire library scan.
          // If a sheet could be an import, fail closed instead of duplicating it.
          if (raw.includes(PROP_SOURCE_ID) || raw.includes(oldImportKey(PROP_SOURCE_ID))) throw new Error('无法核对导入来源 · ' + child.path);
          continue;
        }
      }
      const id = importValue(meta, PROP_SOURCE_ID);
      const hash = importValue(meta, PROP_IMPORT_HASH);
      // Old local duplicates lost their import hash, but sometimes kept their source ID.
      if (typeof id !== 'string' || !id || typeof hash !== 'string' || !hash) continue;
      const group = index.get(id) ?? [];
      const body = meta?.[BODY_HASH];
      group.push({ file: child, hash, body: typeof body === 'string' ? body : undefined });
      index.set(id, group);
    }
  };
  for (const root of roots) {
    const folder = app.vault.getAbstractFileByPath(root);
    if (folder instanceof TFolder) await visit(folder);
  }
  return index;
}

export async function decideImport(
  app: App, index: SourceIndex, candidate: ImportCandidate,
): Promise<{ kind: ReimportDecision; paths: string[] }> {
  const matches = candidate.sourceId ? index.get(candidate.sourceId) ?? [] : [];
  const paths = matches.map(entry => entry.file.path);
  if (!matches.length) return { kind: 'new', paths };
  const first = matches[0]!;
  if (matches.length > 1) return { kind: 'ambiguous', paths };
  if (first.hash === candidate.hash) return { kind: 'same', paths };
  if (!first.body) return { kind: 'unknown', paths };
  try {
    const disk = await app.vault.read(first.file);
    const diverged = app.workspace?.getLeavesOfType('markdown').some(({ view }) =>
      view instanceof MarkdownView && view.file === first.file && view.getViewData() !== disk);
    const local = diverged || await bodyFingerprint(disk) !== first.body;
    return { kind: local ? 'conflict' : 'updated', paths };
  } catch {
    return { kind: 'unknown', paths };
  }
}

export function decisionText(kind: ReimportDecision, t: (zh: string, en: string) => string): string {
  switch (kind) {
    case 'new': return t('新增', 'New');
    case 'same': return t('这个版本已导入', 'Already imported');
    case 'updated': return t('来源有更新，本地正文与导入时相同', 'Source changed, local body unchanged');
    case 'conflict': return t('冲突：来源和本地正文均有变化', 'Conflict: both source and local body changed');
    case 'unknown': return t('来源有更新，无法核实此前的本地正文', 'The source changed. The earlier local text could not be verified.');
    case 'ambiguous': return t('本地有多篇文稿来自同一篇原稿', 'Several local sheets came from the same original');
  }
}
