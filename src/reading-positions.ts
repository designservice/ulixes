import { workspaceDocument, elementTarget, watchPopouts } from './windows';
import { localKey } from './storage-profile';
import { type App, MarkdownView, type Component, type Plugin, type TFile, type WorkspaceLeaf } from 'obsidian';
import { PROP_ID, PROJECT_FILE } from './constants';
import { sheetId } from './sheet-model';

const capacity = 96;

// MarkdownSubView scroll values describe the source line including its fractional
// offset. Let Obsidian translate that position in either Reading or Live Preview.
// Do not save selections, the text itself or an absolute pixel coordinate.
export class ReadingPositions {
  private readonly saved = new Map<string, number>();
  private timer: number | null = null;
  private frame: number | null = null;
  private pending: TFile | null = null;
  private dirty = false;

  constructor(private readonly app: App, private readonly eligible: (file: TFile) => boolean) {
    try {
      const entries: unknown = app.loadLocalStorage(localKey('reading-positions-v1'));
      if (Array.isArray(entries)) {
        for (const entry of entries.slice(-capacity)) {
          if (!Array.isArray(entry)) continue;
          const [key, position] = entry as unknown[];
          if (typeof key === 'string' && typeof position === 'number' && Number.isFinite(position) && position > 0) this.saved.set(key, position);
        }
      }
    } catch { /* Session-only fallback. */ }
  }

  private key(file: TFile): string | null {
    if (file.extension !== 'md' || file.name === PROJECT_FILE || !this.eligible(file)) return null;
    const id = sheetId(this.app.metadataCache.getFileCache(file)?.frontmatter?.[PROP_ID]);
    if (id) return 'id:' + id;
    return file.stat.ctime > 0 ? 'file:' + file.stat.ctime + ':' + file.path : null;
  }

  mount(plugin: Plugin): void {
    this.bind(workspaceDocument(plugin.app?.workspace), plugin);
    watchPopouts(plugin, (doc, scope) => this.bind(doc, scope));
  }

  private bind(doc: Document, plugin: Component): void {
    plugin.registerDomEvent(doc, 'scroll', event => {
      const target = event.target;
      if (!elementTarget(target) || !target.matches('.cm-scroller, .markdown-preview-view')) return;
      const view = this.app.workspace.getLeavesOfType('markdown')
        .find(leaf => leaf.view.containerEl.contains(target))?.view;
      if (view instanceof MarkdownView && view.containerEl.isConnected && target.clientHeight) this.capture(view);
    }, { capture: true, passive: true });
    // Once the reader interacts, even a delayed layout pass must yield.
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const) {
      plugin.registerDomEvent(doc, type, () => this.cancel(), { capture: true, passive: true });
    }
    plugin.registerDomEvent(doc, 'visibilitychange', () => { if (doc.hidden) this.flush(); });
    plugin.registerDomEvent(doc.defaultView ?? window, 'pagehide', () => this.flush());
  }

  capture(view: MarkdownView): void {
    const file = view.file;
    if (!file || this.pending === file) return;
    try {
      const key = this.key(file);
      if (!key) return;
      const top = view.currentMode.getScroll();
      if (!Number.isFinite(top) || top < 0 || (this.saved.get(key) ?? 0) === top) return;
      this.saved.delete(key);
      if (top > 0) this.saved.set(key, top);
      if (this.saved.size > capacity) this.saved.delete(this.saved.keys().next().value!);
      this.dirty = true;
      if (this.timer === null) this.timer = window.setTimeout(() => this.flush(), 400);
    } catch { /* A detached or unmeasured subview must never block navigation. */ }
  }

  // During leaf.openFile a temporary scroll-to-zero can arrive before
  // revealLeaf resolves. Do not mistake that for the user returning to the top.
  begin(file: TFile): void {
    this.cancel();
    this.pending = file;
  }

  // Only Ulixes-initiated opens call this. Native links and explicit heading
  // jumps retain Obsidian's own destination. Never focus or move the caret.
  restore(leaf: WorkspaceLeaf, file: TFile, current: () => boolean): void {
    if (this.pending !== file) return;
    let top: number | undefined;
    try {
      const key = this.key(file);
      if (key) top = this.saved.get(key);
    } catch { /* Metadata may not be indexed yet. */ }
    if (!top) {
      this.pending = null;
      return;
    }
    const destination = top;
    let attempts = 0;
    let frames = 0;
    const apply = () => {
      this.frame = null;
      const view = leaf.view;
      if (!current() || !(view instanceof MarkdownView) || view.file !== file) {
        this.pending = null;
        return;
      }
      try {
        if (view.containerEl.isConnected && view.containerEl.clientHeight > 0) {
          const mode = view.currentMode;
          const position = mode.getScroll();
          if (position > 0) {
            this.pending = null;
            return;
          }
          // Give the native position one full frame. If a long document
          // was not measured yet, retry once without fighting user input.
          attempts++;
          if (attempts === 2 || attempts === 5) mode.applyScroll(destination);
          if (attempts >= 5) {
            this.pending = null;
            return;
          }
        }
      } catch { /* The native view may need another frame to measure. */ }
      if (++frames < 8) this.frame = window.requestAnimationFrame(apply);
      else this.pending = null;
    };
    this.frame = window.requestAnimationFrame(apply);
  }

  cancel(): void {
    if (this.frame !== null) window.cancelAnimationFrame(this.frame);
    this.frame = null;
    this.pending = null;
  }

  flush(): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    if (!this.dirty) return;
    try {
      this.app.saveLocalStorage(localKey('reading-positions-v1'), [...this.saved]);
      this.dirty = false;
    } catch { /* Retain in memory when local storage is full. */ }
  }
}
