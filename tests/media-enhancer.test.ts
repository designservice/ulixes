import { describe, expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import { enhanceOdysseyMedia } from '../src/media-enhancer';

type Listener = () => void;

class FakeDocument {
  importNode(node: FakeElement): FakeElement {
    return this.createElement(node.tagName);
  }

  createElement(tagName: string): FakeElement {
    return new FakeElement(tagName, this);
  }
}

class FakeClassList {
  constructor(private readonly element: FakeElement) {}

  add(...names: string[]): void {
    const classes = new Set(this.element.className.split(/\s+/u).filter(Boolean));
    for (const name of names) classes.add(name);
    this.element.className = [...classes].join(' ');
  }
}

class FakeElement {
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  open = false;
  src = '';
  loading = '';
  title = '';
  readonly classList = new FakeClassList(this);
  private readonly listeners = new Map<string, Listener[]>();
  private readonly selections = new Map<string, FakeElement[]>();

  constructor(public readonly tagName: string, public readonly ownerDocument: FakeDocument) {}

  select(selector: string, elements: FakeElement[]): void {
    this.selections.set(selector, elements);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.selections.get(selector) ?? [];
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  append(...elements: FakeElement[]): void {
    for (const element of elements) {
      element.parentElement?.remove(element);
      element.parentElement = this;
      this.children.push(element);
    }
  }

  prepend(element: FakeElement): void {
    element.parentElement?.remove(element);
    element.parentElement = this;
    this.children.unshift(element);
  }

  remove(element: FakeElement): void {
    const index = this.children.indexOf(element);
    if (index >= 0) this.children.splice(index, 1);
    element.parentElement = null;
  }

  replaceWith(replacement: FakeElement): void {
    const parent = this.parentElement;
    if (!parent) return;
    const index = parent.children.indexOf(this);
    if (index < 0) return;
    parent.children[index] = replacement;
    replacement.parentElement = parent;
    this.parentElement = null;
  }

  closest(selector: string): FakeElement | null {
    if (selector !== '.ms-attachment-shell') return null;
    let current: FakeElement | null = this.parentElement;
    while (current) {
      if (current.className.split(/\s+/u).includes('ms-attachment-shell')) return current;
      current = current.parentElement;
    }
    return null;
  }

  cloneNode(deep: boolean): FakeElement {
    const clone = new FakeElement(this.tagName, this.ownerDocument);
    clone.className = this.className;
    clone.textContent = this.textContent;
    clone.dataset = { ...this.dataset };
    clone.attributes = new Map(this.attributes);
    if (deep) clone.append(...this.children.map((child) => child.cloneNode(true)));
    return clone;
  }

  addEventListener(name: string, listener: Listener): void {
    const listeners = this.listeners.get(name) ?? [];
    listeners.push(listener);
    this.listeners.set(name, listeners);
  }

  dispatch(name: string): void {
    for (const listener of this.listeners.get(name) ?? []) listener();
  }
}

const EMBED_SELECTOR = '.pdf-embed, .internal-embed[src], .image-embed[src]';
const LINK_SELECTOR = 'a[data-href], a[href]';

function harness() {
  const document = new FakeDocument();
  const root = new FakeElement('div', document);
  const source = new TFile('Notes/Essay.md');
  const pdf = new TFile('Media/Paper.pdf');
  const image = new TFile('Media/Cover.png');
  const getFirstLinkpathDest = vi.fn((path: string) => path.endsWith('.pdf') ? pdf : image);
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => path === source.path ? source : null,
      getResourcePath: (file: TFile) => `app://${file.path}`,
    },
    metadataCache: { getFirstLinkpathDest },
  };
  return { app, document, getFirstLinkpathDest, image, pdf, root, source };
}

describe('enhanceOdysseyMedia', () => {
  it('replaces a PDF link with one folded shell and creates its iframe only on first open', () => {
    const test = harness();
    const paragraph = test.document.createElement('p');
    const anchor = test.document.createElement('a');
    anchor.dataset.href = 'Media/Paper.pdf#page=2';
    anchor.textContent = 'Paper';
    test.root.append(paragraph);
    paragraph.append(anchor);
    test.root.select(EMBED_SELECTOR, []);
    test.root.select(LINK_SELECTOR, [anchor]);

    enhanceOdysseyMedia(test.app as never, test.root as never, test.source.path, () => true);

    const shell = paragraph.children[0];
    expect(shell?.tagName).toBe('details');
    expect(shell?.className).toContain('ms-attachment-shell');
    expect(shell?.className).toContain('ms-pdf-shell');
    expect(shell?.open).toBe(false);
    expect(shell?.children[0]?.textContent).toBe('Paper.pdf');
    const preview = shell?.children[1];
    expect(preview?.children.some((child) => child.tagName === 'iframe')).toBe(false);

    if (!shell) throw new Error('Expected PDF shell');
    shell.open = true;
    shell.dispatch('toggle');
    shell.dispatch('toggle');
    const frames = preview?.children.filter((child) => child.tagName === 'iframe') ?? [];
    expect(frames).toHaveLength(1);
    expect(frames[0]?.src).toBe('app://Media/Paper.pdf');

    enhanceOdysseyMedia(test.app as never, test.root as never, test.source.path, () => true);
    expect(paragraph.children).toHaveLength(1);
    expect(paragraph.children[0]).toBe(shell);
  });

  it('wraps a native PDF embed without replacing or eagerly loading it', () => {
    const test = harness();
    const paragraph = test.document.createElement('p');
    const embed = test.document.createElement('div');
    embed.className = 'pdf-embed';
    embed.setAttribute('src', 'Media/Paper.pdf');
    test.root.append(paragraph);
    paragraph.append(embed);
    test.root.select(EMBED_SELECTOR, [embed]);
    test.root.select(LINK_SELECTOR, []);

    enhanceOdysseyMedia(test.app as never, test.root as never, test.source.path, () => true);

    const shell = paragraph.children[0];
    expect(shell?.tagName).toBe('details');
    expect(shell?.open).toBe(false);
    expect(shell?.children[1]).toBe(embed);
    expect(embed.closest('.ms-attachment-shell')).toBe(shell);

    enhanceOdysseyMedia(test.app as never, test.root as never, test.source.path, () => true);
    expect(paragraph.children).toHaveLength(1);
  });

  it('does nothing for non-Ulixes sources, non-Markdown sources, and non-PDF links', () => {
    const test = harness();
    const paragraph = test.document.createElement('p');
    const imageLink = test.document.createElement('a');
    imageLink.dataset.href = 'Media/Cover.png';
    test.root.append(paragraph);
    paragraph.append(imageLink);
    test.root.select(EMBED_SELECTOR, []);
    test.root.select(LINK_SELECTOR, [imageLink]);

    enhanceOdysseyMedia(test.app as never, test.root as never, test.source.path, () => false);
    expect(paragraph.children[0]).toBe(imageLink);
    expect(test.getFirstLinkpathDest).not.toHaveBeenCalled();

    enhanceOdysseyMedia(test.app as never, test.root as never, test.source.path, () => true);
    expect(paragraph.children[0]).toBe(imageLink);
    expect(test.getFirstLinkpathDest).not.toHaveBeenCalled();

    const canvas = new TFile('Notes/Map.canvas');
    test.app.vault.getAbstractFileByPath = () => canvas;
    imageLink.dataset.href = 'Media/Paper.pdf';
    enhanceOdysseyMedia(test.app as never, test.root as never, canvas.path, () => true);
    expect(paragraph.children[0]).toBe(imageLink);
  });
});
