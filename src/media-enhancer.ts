import { createDetachedEl } from './windows';
import { type App, parseLinktext, TFile } from 'obsidian';

export type OdysseyMarkdownPredicate = (file: TFile) => boolean;

const EMBED_SELECTOR = '.pdf-embed, .internal-embed[src], .image-embed[src]';
const LINK_SELECTOR = 'a[data-href], a[href]';
const ENHANCED_ATTRIBUTE = 'data-ms-attachment-enhanced';

/**
 * Adds a collapsible Reading-view presentation to PDF references without
 * changing the source Markdown. Link previews are created only when opened.
 */
export function enhanceOdysseyMedia(
  app: App,
  element: HTMLElement,
  sourcePath: string,
  isOdysseyMarkdown: OdysseyMarkdownPredicate,
): void {
  const source = app.vault.getAbstractFileByPath(sourcePath);
  if (!(source instanceof TFile)
    || source.extension.toLocaleLowerCase('en-US') !== 'md'
    || !isOdysseyMarkdown(source)) return;

  for (const embed of Array.from(element.querySelectorAll<HTMLElement>(EMBED_SELECTOR))) {
    if (alreadyEnhanced(embed)) continue;
    const linktext = embed.getAttribute('src') ?? embed.dataset.src ?? '';
    const pdf = resolvePdf(app, linktext, sourcePath);
    if (!pdf) continue;
    wrapNativePdf(embed, pdf);
  }

  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>(LINK_SELECTOR))) {
    if (alreadyEnhanced(anchor)) continue;
    const linktext = anchor.dataset.href ?? anchor.getAttribute('href') ?? '';
    const pdf = resolvePdf(app, linktext, sourcePath);
    if (!pdf) continue;
    replacePdfLink(app, anchor, pdf);
  }
}

function alreadyEnhanced(element: HTMLElement): boolean {
  return element.getAttribute(ENHANCED_ATTRIBUTE) === 'true'
    || element.closest('.ms-attachment-shell') !== null;
}

function resolvePdf(app: App, linktext: string, sourcePath: string): TFile | null {
  if (!/\.pdf(?:$|[?#])/iu.test(linktext)) return null;
  let path = '';
  try {
    path = parseLinktext(linktext).path.replace(/\?.*$/u, '').trim();
  } catch {
    return null;
  }
  if (!path) return null;
  const file = app.metadataCache.getFirstLinkpathDest(path, sourcePath);
  return file instanceof TFile && file.extension.toLocaleLowerCase('en-US') === 'pdf' ? file : null;
}

function wrapNativePdf(target: HTMLElement, file: TFile): void {
  const document = target.ownerDocument;
  const shell = attachmentShell(document, file, 'ms-pdf-shell');
  target.setAttribute(ENHANCED_ATTRIBUTE, 'true');
  target.replaceWith(shell);
  shell.append(target);
  // Obsidian's PDF.js view can be measured while the <details> element is
  // closed, leaving a correctly sized toolbar above a blank canvas. Trigger a
  // host resize after the attachment becomes visible so PDF.js lays out the
  // actual page instead of keeping its zero-width first measurement.
  shell.addEventListener('toggle', () => {
    if (!shell.open) return;
    const view = document.defaultView;
    view?.requestAnimationFrame(() => view.dispatchEvent(new Event('resize')));
  });
}

function replacePdfLink(app: App, anchor: HTMLAnchorElement, file: TFile): void {
  const document = anchor.ownerDocument;
  const shell = attachmentShell(document, file, 'ms-pdf-shell ms-pdf-link-shell');
  const preview = createDetachedEl(document, 'div');
  preview.className = 'ms-attachment-preview';
  const retainedLink = anchor.cloneNode(true) as HTMLAnchorElement;
  retainedLink.setAttribute(ENHANCED_ATTRIBUTE, 'true');
  retainedLink.classList.add('ms-attachment-open-link');
  preview.append(retainedLink);
  shell.append(preview);

  let frame: HTMLIFrameElement | null = null;
  shell.addEventListener('toggle', () => {
    if (!shell.open || frame) return;
    frame = createDetachedEl(document, 'iframe');
    frame.className = 'ms-pdf-frame';
    frame.src = app.vault.getResourcePath(file);
    frame.loading = 'lazy';
    frame.title = file.basename;
    preview.prepend(frame);
  });

  anchor.setAttribute(ENHANCED_ATTRIBUTE, 'true');
  anchor.replaceWith(shell);
}

function attachmentShell(document: Document, file: TFile, classes: string): HTMLDetailsElement {
  const shell = createDetachedEl(document, 'details');
  shell.className = `ms-attachment-shell ${classes}`;
  shell.dataset.attachmentPath = file.path;
  const summary = createDetachedEl(document, 'summary');
  summary.textContent = file.name;
  shell.append(summary);
  // Do not set `open`: PDF attachments start folded and remain user-controlled.
  return shell;
}
