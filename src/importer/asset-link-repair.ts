import { orderedLibraryMarkdown } from '../library-index';
import { type App, TFile, TFolder } from 'obsidian';
import { hasDivergingBuffer } from '../metadata';
import { propertiesOf, sheetId } from '../sheet-model';
import { ASSETS_FOLDER, PROP_ID } from '../constants';
import { isWithinPath, joinPath } from '../utils';
import { rewriteAssetReferences } from './asset-links';

export interface AssetLinkRepairResult {
  repaired: number;
  unchanged: number;
  failed: number;
}

/**
 * Repair embeds that kept their textbundle-relative "assets/…" path.
 *
 * The importer copies every asset into `<root>/_assets/<writer-id>/` and
 * rewrites the note to point there. A destination wrapped in angle brackets
 * whose filename contained parentheses used to survive that rewrite untouched
 * (see asset-links.ts), leaving the note pointing at a folder that does not
 * exist. The files themselves were copied correctly, so the note text is the
 * only thing that needs fixing — nothing is re-imported and no asset is moved.
 */
export async function repairImportedAssetLinks(
  app: App,
  roots: string[],
  allowed: () => boolean = () => true,
): Promise<AssetLinkRepairResult> {
  const result: AssetLinkRepairResult = { repaired: 0, unchanged: 0, failed: 0 };
  const notes = orderedLibraryMarkdown(app.vault, roots,
    path => roots.some(root => root && isWithinPath(path, root)));

  for (const note of notes) {
    if (!allowed()) { result.failed++; break; }
    try {
      const path = note.path;
      const markdown = await app.vault.read(note);
      if (!hasUnresolvedAssetReference(markdown)) {
        result.unchanged += 1;
        continue;
      }
      // Percent-decoding is independent of the writer-id mapping below: an
      // `_assets` embed can fail purely on encoding while the note carries no
      // usable frontmatter id, so the decode must not sit behind those gates.
      let rewritten = markdown;
      const props = propertiesOf(markdown.replace(/^\uFEFF/u, ''));
      const writerId = sheetId(props ? props[PROP_ID] : app.metadataCache.getFileCache(note)?.frontmatter?.[PROP_ID]);
      const root = roots.find((candidate) => candidate && isWithinPath(path, candidate));
      const targets = new Map<string, TFile>();
      if (writerId && root) {
        // Restrict traversal to this sheet's assets, never a full vault scan per note.
        const assetsFolder = joinPath(root, ASSETS_FOLDER, writerId);
        const folder = app.vault.getAbstractFileByPath(assetsFolder);
        const stack = folder instanceof TFolder ? [folder] : [];
        while (stack.length) {
          for (const child of stack.pop()!.children) {
            if (child instanceof TFolder) stack.push(child);
            else if (child instanceof TFile && isWithinPath(child.path, assetsFolder)) targets.set(child.path, child);
          }
        }
        if (targets.size) {
          rewritten = rewriteAssetReferences(markdown, Array.from(targets.keys(), reference => ({
            originalPath: joinPath('assets', reference.slice(assetsFolder.length + 1)), reference,
          })));
        }
      }
      rewritten = decodeAngleDestinations(rewritten, app, note.parent?.path ?? '');
      if (rewritten === markdown) {
        result.unchanged += 1;
        continue;
      }
      await app.vault.process(note, (current) => {
        // A concurrent edit invalidates the mapping used for this repair.
        if (!allowed() || note.path !== path || app.vault.getAbstractFileByPath(path) !== note
          || current !== markdown || hasDivergingBuffer(app, note, current)) {
          throw new Error('Sheet changed during asset repair');
        }
        for (const [original, file] of targets) {
          if (file.path !== original || app.vault.getAbstractFileByPath(original) !== file) {
            throw new Error('Attachment changed during asset repair');
          }
        }
        return rewritten;
      });
      result.repaired += 1;
    } catch {
      result.failed += 1;
    }
  }
  return result;
}

/**
 * Angle-bracketed destinations and wikilink paths are literal: Obsidian does
 * not percent-decode either, so the importer's encoded paths pointed at names
 * that do not exist. Decode any such target whose decoded form resolves to a
 * real file — or whose relative shape marks it as an imported asset path.
 */
export function decodeAngleDestinations(
  markdown: string,
  app: App,
  fromFolder: string,
): string {
  const decodeTarget = (target: string): string | null => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(target);
    } catch {
      return null;
    }
    if (decoded === target || /^[a-z][a-z0-9+.-]*:/iu.test(decoded)) return null;
    const resolved = app.metadataCache.getFirstLinkpathDest?.(decoded.replace(/^(\.\.\/)+/, ''), fromFolder)
      ?? app.vault.getAbstractFileByPath?.(decoded);
    return resolved || decoded.startsWith('..') ? decoded : null;
  };
  return markdown
    .replace(/(\]\()<([^>\n]*%[0-9A-Fa-f]{2}[^>\n]*)>/g, (whole, prefix: string, target: string) => {
      const decoded = decodeTarget(target);
      return decoded === null ? whole : `${prefix}<${decoded}>`;
    })
    .replace(/(!?\[\[)([^\]|#^\n]*%[0-9A-Fa-f]{2}[^\]|#^\n]*)/g, (whole, prefix: string, target: string) => {
      const decoded = decodeTarget(target);
      return decoded === null ? whole : `${prefix}${decoded}`;
    });
}

/**
 * Every destination form the rewriter handles, so a note is not skipped just
 * because its broken embed happens to be a wikilink or an HTML attribute.
 */
export function hasUnresolvedAssetReference(markdown: string): boolean {
  return /\]\(<[^>\n]*%[0-9A-Fa-f]{2}[^>\n]*>/u.test(markdown)
    || /\[\[[^\]\n]*%[0-9A-Fa-f]{2}/u.test(markdown)
    || /\]\(\s*<?assets\//u.test(markdown)
    || /\[\[\s*assets\//u.test(markdown)
    || /\b(?:src|href)\s*=\s*["']?assets\//iu.test(markdown)
    || /^\s*\[[^\]]+\]:\s*<?assets\//mu.test(markdown);
}
