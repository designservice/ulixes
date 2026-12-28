import { TFile, TFolder, type Vault } from 'obsidian';
import { joinPath } from './utils';

// Visit only the requested branches of the live index. Callers that need a
// snapshot must collect it before their first await. No file bodies are read.
export function* libraryEntries(
  vault: Vault, roots: Iterable<string>, skip?: (folder: TFolder) => boolean,
  mode: 'entries' | 'folders' = 'entries',
): Generator<TFolder | TFile> {
  const seen = new Set<TFolder>();
  for (const path of roots) {
    if (!path) continue;
    const root = vault.getAbstractFileByPath(path);
    if (!(root instanceof TFolder)) continue;
    const stack = [root];
    while (stack.length) {
      const folder = stack.pop()!;
      if (seen.has(folder) || skip?.(folder)) continue;
      seen.add(folder);
      yield folder;
      for (const child of folder.children) {
        if (child instanceof TFolder) stack.push(child);
        else if (mode === 'entries' && child instanceof TFile && child.extension.toLowerCase() === 'md') yield child;
      }
    }
  }
}

// Cleanup previews, backups and interrupted repairs use the host's file order.
// A scoped tree walk cannot reproduce that order across directories. Stop the
// probe at the second candidate and only request the ordered list if needed.
export function orderedLibraryMarkdown(
  vault: Vault, roots: readonly string[], include: (path: string) => boolean,
  skip?: (folder: TFolder) => boolean,
): TFile[] {
  const paths = roots.map(root => joinPath(root)).filter(Boolean);
  let first: TFile | undefined;
  for (const entry of libraryEntries(vault, paths, skip)) {
    if (!(entry instanceof TFile) || !include(entry.path)) continue;
    if (first && first !== entry) {
      const prefixes = paths.map(path => path + '/');
      // Only normalize and classify paths in the requested branches.
      return vault.getMarkdownFiles().filter(file =>
        prefixes.some(prefix => file.path.startsWith(prefix)) && include(file.path));
    }
    first = entry;
  }
  return first ? [first] : [];
}
