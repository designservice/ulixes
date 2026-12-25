import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { MarkdownView, type TFile, type WorkspaceLeaf } from 'obsidian';
import { normalizeSearch, searchHit, type SearchRequest } from './sheet-search';

const mark = StateEffect.define<{ from: number; to: number } | null>();
export const searchHighlight = StateField.define({
  create: () => Decoration.none,
  update(value, tx) {
    if (tx.docChanged) return Decoration.none;
    for (const effect of tx.effects) {
      if (effect.is(mark)) return effect.value
        ? Decoration.set([Decoration.mark({ class: 'ms-search-hit' }).range(effect.value.from, effect.value.to)])
        : Decoration.none;
    }
    return value;
  },
  provide: field => EditorView.decorations.from(field),
});

// Never select text or focus the editor. A keystroke immediately after
// navigating must not replace the matched phrase or open the phone keyboard.
export class SearchReveal {
  private cleanup?: () => void;

  cancel(): void {
    this.cleanup?.();
    this.cleanup = undefined;
  }

  show(leaf: WorkspaceLeaf, file: TFile, request: SearchRequest, current: () => boolean): boolean {
    this.cancel();
    const view = leaf.view;
    if (!current() || !(view instanceof MarkdownView) || view.file !== file) return false;
    const cm = (view.editor as { cm?: EditorView }).cm;
    const reading = view.getMode() === 'preview';
    const content = reading ? view.getViewData() : (cm?.state.doc.toString() ?? view.editor.getValue());
    const hit = searchHit(content, request);
    if (!hit) return false;
    const valid = () => current() && leaf.view === view && view.file === file;
    let frame: number | undefined;
    let block: HTMLElement | undefined;
    if (!reading && cm && cm.state.field(searchHighlight, false)) {
      cm.dispatch({ effects: [mark.of(hit), EditorView.scrollIntoView(hit.from, { y: 'center' })] });
    } else {
      view.setEphemeralState({ line: hit.line });
      if (!reading) {
        view.editor.scrollIntoView({ from: view.editor.offsetToPos(hit.from), to: view.editor.offsetToPos(hit.to) }, true);
      }
      // Reading mode mounts only a window of rendered blocks. Wait for that
      // window and prefer the visible occurrence closest to the requested line.
      const highlight = (attempts: number) => {
        if (!valid()) return;
        const root = view.containerEl;
        const center = root.getBoundingClientRect().top + root.clientHeight / 2;
        const selector = reading ? '.markdown-preview-view :is(p,li,h1,h2,h3,h4,h5,h6,pre,td)' : '.cm-line';
        const blocks = Array.from(root.querySelectorAll<HTMLElement>(selector));
        const needle = normalizeSearch(hit.text);
        const distance = (el: HTMLElement) => Math.abs(el.getBoundingClientRect().top - center);
        block = blocks.filter(el => el.offsetHeight && normalizeSearch(el.textContent ?? '').includes(needle))
          .sort((a,b) => distance(a) - distance(b))[0];
        if (block) block.classList.add('ms-search-hit');
        else if (attempts) frame = window.requestAnimationFrame(() => highlight(attempts - 1));
      };
      frame = window.requestAnimationFrame(() => highlight(8));
    }
    const timeout = window.setTimeout(() => this.cancel(), 4000);
    this.cleanup = () => {
      window.clearTimeout(timeout);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      block?.classList.remove('ms-search-hit');
      if (!reading && cm?.dom?.isConnected && cm.state.field(searchHighlight, false)?.size) {
        cm.dispatch({ effects: mark.of(null) });
      }
    };
    return true;
  }
}
