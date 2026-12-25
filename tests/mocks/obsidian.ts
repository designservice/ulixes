// Match Obsidian's focused-window globals in tests that supply a single document.
Object.defineProperty(globalThis, 'activeDocument', {
  configurable: true,
  get: () => globalThis.document,
});

// Test workspaces keep a mutable selection while panes are being moved.
export function getActiveViewOfType(this: { activeLeaf: unknown }) {
  return this.activeLeaf ? { leaf: this.activeLeaf } : null;
}

export interface MockEvent {
  type: string;
  target: MockElement;
  currentTarget: MockElement;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation(): void;
}

export class MockElement {
  hidden = false;
  isConnected = true;
  focus(): void {}
  remove(): void { this.isConnected=false; }
  hasAttribute(key:string):boolean {return this.attributes.has(key);}
  children: MockElement[] = [];
  classes = new Set<string>();
  attributes = new Map<string, string>();
  listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  textContent = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};

  constructor(public tagName = 'div') {}

  get firstChild(): MockElement | null {
    return this.children[0] ?? null;
  }

  empty(): void {
    this.children = [];
    this.textContent = '';
  }

  createDiv(options?: { cls?: string; text?: string; attr?: Record<string, string> }): MockElement {
    return this.createEl('div', options);
  }

  createSpan(options?: { cls?: string; text?: string; attr?: Record<string, string> }): MockElement {
    return this.createEl('span', options);
  }

  createEl(_tag: string, options?: { cls?: string; text?: string; attr?: Record<string, string> }): MockElement {
    const child = new MockElement(_tag);
    if (options?.cls) child.addClass(...options.cls.split(/\s+/).filter(Boolean));
    if (options?.text) child.textContent = options.text;
    for (const [key, value] of Object.entries(options?.attr ?? {})) child.setAttribute(key, value);
    this.children.push(child);
    return child;
  }

  append(...children: MockElement[]): void {
    this.children.push(...children);
  }

  insertBefore(child: MockElement, reference: MockElement | null): MockElement {
    if (reference === null) {
      this.children.push(child);
      return child;
    }
    const index = this.children.indexOf(reference);
    if (index < 0) throw new Error('Reference child is not mounted');
    this.children.splice(index, 0, child);
    return child;
  }

  addClass(...classes: string[]): void {
    for (const name of classes) this.classes.add(name);
  }

  removeClass(...classes: string[]): void {
    for (const name of classes) this.classes.delete(name);
  }

  toggleClass(name: string, force?: boolean): void {
    const enabled = force ?? !this.classes.has(name);
    if (enabled) this.classes.add(name);
    else this.classes.delete(name);
  }

  hasClass(name: string): boolean {
    return this.classes.has(name);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name.startsWith('data-')) {
      const dataName = name.slice(5).replace(/-([a-z])/g, (_whole, character: string) => character.toUpperCase());
      this.dataset[dataName] = value;
    }
  }

  /**
   * Enough of a selector engine for what the views ask of it: a direct child
   * carrying a class. Anything more expressive returns null rather than
   * pretending — a stub that always answered null would let a renderer stop
   * finding the element it depends on without a test noticing.
   */
  querySelector(selector: string): MockElement | null {
    const direct = /^:scope\s*>\s*\.([\w-]+)$/.exec(selector);
    if (direct) return this.children.find((child) => child.classes.has(direct[1])) ?? null;
    const bare = /^\.([\w-]+)$/.exec(selector);
    if (!bare) return null;
    const walk = (node: MockElement): MockElement | null => {
      for (const child of node.children) {
        if (child.classes.has(bare[1])) return child;
        const found = walk(child);
        if (found) return found;
      }
      return null;
    };
    return walk(this);
  }

  addEventListener(name: string, callback: (...args: unknown[]) => void): void {
    const listeners = this.listeners.get(name) ?? [];
    listeners.push(callback);
    this.listeners.set(name, listeners);
  }

  /**
   * The real DOM always hands the listener an Event. Handlers that guard a
   * navigation transaction call preventDefault/stopPropagation on it, so the
   * mock has to supply one or those handlers throw instead of running. The
   * returned event records what the handler did, which is how tests assert that
   * a press is stopped from reaching Obsidian's own leaf activation.
   */
  trigger(name: string): MockEvent {
    const event: MockEvent = {
      type: name,
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { event.defaultPrevented = true; },
      stopPropagation() { event.propagationStopped = true; },
      stopImmediatePropagation() { event.propagationStopped = true; },
    };
    for (const callback of this.listeners.get(name) ?? []) callback(event);
    return event;
  }

  click(): MockEvent {
    return this.trigger('click');
  }
}

export class TAbstractFile {
  name: string;

  constructor(public path: string) {
    this.name = path.split('/').pop() ?? path;
  }
}

export class TFile extends TAbstractFile {
  extension: string;
  basename: string;
  stat = { ctime: 0, mtime: 0, size: 0 };
  parent: TFolder | null = null;

  constructor(path: string) {
    super(path);
    const dot = this.name.lastIndexOf('.');
    this.extension = dot === -1 ? '' : this.name.slice(dot + 1);
    this.basename = dot === -1 ? this.name : this.name.slice(0, dot);
  }
}

export class TFolder extends TAbstractFile {
  children: TAbstractFile[] = [];
  parent: TFolder | null = null;
}

export class Plugin {
  app: unknown;
  manifest = {id:'ulixes'};

  constructor(app: unknown = {}) {
    this.app = app;
  }

  registerEvent<T>(event: T): T {
    return event;
  }
}

export class View {}
export class Component {}
export class FileView extends View {
  file: TFile | null = null;
  containerEl = new MockElement();
}

export class MarkdownView extends FileView {}

export class WorkspaceLeaf {}

export class ItemView {
  contentEl = new MockElement();
  containerEl = new MockElement();

  constructor(public leaf: WorkspaceLeaf) {}
}

export class PluginSettingTab {
  containerEl = new MockElement();

  constructor(public app: unknown, public plugin: unknown) {}
}

export class Setting {
  constructor(_container: unknown) {}
}

export class Modal {
  open():void {}
  // A phone can finish its exit animation later and call onClose then.
  close():void {}
  app: unknown;
  containerEl = Object.assign(new MockElement(), {ownerDocument:{defaultView:null}});
  modalEl = new MockElement();
  titleEl = new MockElement();
  contentEl = new MockElement();

  constructor(app: unknown) {
    this.app = app;
  }
}

export class SuggestModal<T> extends Modal {
  setPlaceholder(_text: string): void {}
  open(): void {}
}

export class Notice {
  constructor(_message?: string) {}
}

export class MenuItem {
  title = '';
  icon = '';
  disabled = false;
  checked = false;
  clickHandler: (() => void) | null = null;

  setTitle(title: string): this {
    this.title = title;
    return this;
  }

  setIcon(icon: string): this {
    this.icon = icon;
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    return this;
  }

  setChecked(checked: boolean): this {
    this.checked = checked;
    return this;
  }

  onClick(handler: () => void): this {
    this.clickHandler = handler;
    return this;
  }
}

export class Menu {
  static lastShown: Menu | null = null;
  nativeMenu?: boolean;
  setUseNativeMenu(native: boolean): this { this.nativeMenu = native; return this; }
  items: Array<MenuItem | 'separator'> = [];

  addItem(builder: (item: MenuItem) => void): this {
    const item = new MenuItem();
    builder(item);
    this.items.push(item);
    return this;
  }

  addSeparator(): this {
    this.items.push('separator');
    return this;
  }

  showAtMouseEvent(_event: unknown): void {
    Menu.lastShown = this;
  }

  showAtPosition(_position: unknown): void {
    Menu.lastShown = this;
  }
}

// CPU-only fixtures model the legacy UI. Native menu tests explicitly
// opt into the 1.16 capabilities for the duration of the test.
export function requireApiVersion(_version: string): boolean { return false; }

export const Platform = { isMobile: false, isDesktopApp: true };

export function setIcon(): void {}

export function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\//, '').replace(/\/$/, '');
}

export function getFrontMatterInfo(content: string): { frontmatter: string; contentStart: number } {
  return { frontmatter: '', contentStart: content.startsWith('---') ? content.indexOf('\n---', 3) + 4 : 0 };
}

export function parseYaml(): Record<string, unknown> {
  return {};
}

export function getLanguage(): string {
  return 'en';
}

export function stringifyYaml(value: unknown): string {
  return JSON.stringify(value);
}

export function parseLinktext(linktext: string): { path: string; subpath: string } {
  const index = linktext.search(/[#^]/u);
  return index < 0
    ? { path: linktext, subpath: '' }
    : { path: linktext.slice(0, index), subpath: linktext.slice(index) };
}

export function getIconIds(): string[] { return []; }
export function removeIcon(_id:string):void {}
export function addIcon(_id: string, _svg: string): void {}

// The browser host exposes this factory in every Obsidian window.
Object.defineProperty(globalThis, 'createEl', {
  configurable: true,
  value(tag: string) {
    const doc = globalThis.document;
    const node = doc?.createElement?.(tag) ?? new MockElement(tag);
    return 'ownerDocument' in node ? node : Object.assign(node, { ownerDocument: doc });
  },
});
