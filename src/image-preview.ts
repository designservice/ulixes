import { attachmentKind } from './attachments';

// Interpret the entire embed before clipping an excerpt. Imported destinations
// can contain spaces, parentheses and a hash longer than the excerpt itself.
const embeds = /!\[\[([^\]|\n]+)(?:\|([^\]\n]*))?\]\]|!\[((?:\\.|[^\]\\\n])*)\]\((?:[ \t]*<([^>\n]*)>[^)\n]*|((?:\\.|[^()\\\n]|\([^()\n]*\))*))\)/gu;

export function imagePreview(source: string, preserveOffsets = false): string {
  if (!source.includes('![')) return source;
  return source.replace(embeds, (whole: string, wiki?: string, alias?: string, alt?: string, angle?: string, bare?: string) => {
    const path = (wiki ?? angle ?? bare ?? '').split(/[?#]/u, 1)[0]!.trim();
    const extension = /\.([a-z0-9]+)$/iu.exec(path)?.[1]?.toLowerCase();
    if (wiki && (!extension || attachmentKind(extension) !== 'image')) return whole;
    const label = (alias ?? alt ?? '').trim();
    // Imported copies may add a content hash before the extension while
    // leaving the original file name in the alt text.
    const filename = path.slice(path.lastIndexOf('/') + 1).replace(/%20/giu, ' ');
    const original = filename.replace(/\.[a-f0-9]{16,64}(?=\.[a-z0-9]+$)/iu, '');
    const caption = label && !/^\d+(?:x\d+)?$/iu.test(label)
      && label !== path && label !== filename && label !== original ? label : '';
    if (!preserveOffsets) return caption || '(img)';
    // Keep the visible caption at its original UTF-16 position in the editor.
    const start = caption ? whole.indexOf(caption, wiki ? whole.indexOf('|') + 1 : 2) : 0;
    return '\0'.repeat(start) + caption + '\0'.repeat(whole.length - start - caption.length);
  });
}
