import { TFile, TFolder, type Vault } from 'obsidian';

// Visit only the requested branches of the live index. Callers that need a
// snapshot must collect it before their first await. No file bodies are read.
export function* libraryEntries(
  vault: Vault, roots: Iterable<string>, skip?: (folder: TFolder) => boolean,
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
        else if (child instanceof TFile && child.extension.toLowerCase() === 'md') yield child;
      }
    }
  }
}
