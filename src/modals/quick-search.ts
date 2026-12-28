import { PrivateModal as Modal } from '../private-modal';
import { isCompositionKey, isComposingInput } from '../ime';
import { App } from 'obsidian';
import { searchWhileCurrent, searchOrder, sheetResultCopy, type QuickHit, type RecentHit, type QuickSource } from '../quick-search';
import { appendHighlightedText, parseSearch } from '../sheet-search';
import type { LibraryDocumentRecord } from '../types';

export class QuickSearchModal extends Modal {
  private alive = true;
  private loaded?: QuickSource;
  private pending?: Promise<QuickSource>;
  private generation = 0;
  private revision = 0;
  private lastQuery?: string;
  private hits: QuickHit[] = [];
  private highlightValues: string[] = [];
  private index = 0;
  private input!: HTMLInputElement;
  private list!: HTMLElement;

  constructor(app: App, private label: string, private recent: RecentHit[],
    private load: (active: () => boolean) => Promise<QuickSource>,
    private body: (doc: LibraryDocumentRecord) => string,
    private choose: (hit: QuickHit,reveal: boolean,query: string) => void,
    private t: (zh:string,en:string) => string,
    private dismissed?: () => void) { super(app); }

  refocus(): boolean {
    if (!this.alive || !this.input?.isConnected) return false;
    this.input.focus();
    return true;
  }

  onOpen(): void {
    this.containerEl.addClass('ms-quick-overlay');
    this.modalEl.addClass('ms-quick','ms-desktop-panel');
    this.contentEl.addClass('ms-panel-body');
    this.titleEl.setText(this.t('快速打开','Quick Open'));
    const bar = this.contentEl.createDiv({cls:'ms-quick-bar'});
    this.input = bar.createEl('input',{type:'text',attr:{'aria-label':this.titleEl.textContent + ' · ' + this.label,
      autocomplete:'off',spellcheck:'false',role:'combobox','aria-controls':'ms-quick-results','aria-expanded':'true'}});
    bar.createSpan({text:this.label});
    this.list = this.contentEl.createDiv({cls:'ms-quick-list',attr:{id:'ms-quick-results',role:'listbox'}});
    let composing = false;
    this.input.addEventListener('compositionstart', () => { composing = true; });
    this.input.oninput = event => {
      if (!composing && !isComposingInput(event)) void this.search();
    };
    this.input.addEventListener('compositionend', () => {
      composing = false;
      void this.search();
    });
    this.input.onkeydown = event => {
      if (composing || isCompositionKey(event)) return;
      if (!['Escape','Enter','ArrowDown','ArrowUp'].includes(event.key)) return;
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); this.close(); return; }
      if (event.key === 'Enter') {
        event.preventDefault();
        this.pick(this.index,event.metaKey || event.ctrlKey);
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        this.select(this.index + (event.key === 'ArrowUp' ? -1 : 1));
      }
    };
    this.list.onscroll = () => {
      if (this.list.scrollHeight-this.list.scrollTop-this.list.clientHeight < 150) this.appendRows();
    };
    void this.search();
    this.input.focus();
  }

  private async search(): Promise<void> {
    if (!this.alive) return;
    const query = this.input.value.trim();
    // IME completion can dispatch both compositionend and input.
    if (query === this.lastQuery) return;
    this.lastQuery = query;
    const ticket = ++this.revision;
    this.hits = [];
    this.list.removeClass('ms-showing-hits');
    this.list.empty();
    if (!query && this.recent.length) this.list.setAttribute('data-recents',this.t('最近打开','Recently Opened'));
    else this.list.removeAttribute?.('data-recents');
    this.input.removeAttribute('aria-activedescendant');
    let source: QuickSource | undefined;
    if (!query) {
      // Clearing while the first scan is in progress cancels it, without
      // invalidating a completed snapshot or poisoning the next request.
      this.generation++;
      this.pending = undefined;
    } else if (this.loaded) {
      source = this.loaded;
    } else {
      this.list.setText(this.t('正在搜索…','Searching…'));
      const generation = this.generation;
      try {
        source = await (this.pending ??= this.load(() => this.alive && this.generation === generation));
      } catch {
        if (!this.alive || ticket !== this.revision) return;
        this.pending = undefined;
        this.lastQuery = undefined;
        this.list.setText(this.t('读取失败，请重试','Could not load results. Try again.'));
        return;
      }
      if (!this.alive || ticket !== this.revision) return;
      source = {...source, documents:searchOrder(source.documents,this.recent.map(hit => hit.recentFile),false)};
      this.loaded = source;
      this.pending = undefined;
    }
    this.list.empty();
    this.highlightValues = parseSearch(query).filter(term => !term.exclude && term.field !== 'is').map(term => term.value);
    const active = () => this.alive && ticket === this.revision;
    const hits = source ? await searchWhileCurrent(source,query,this.body,this.t('图片文件名','Image filename'),active) : this.recent;
    if (!hits || !active()) return;
    this.hits = hits;
    if (!this.hits.length) {
      this.list.setText(query ? this.t('未找到匹配项','No Matches Found') : this.t('还没有最近打开的文稿', 'No recently opened sheets'));
      return;
    }
    this.list.addClass('ms-showing-hits');
    this.list.scrollTop = 0;
    this.index = 0;
    this.appendRows();
    this.select(0);
  }

  private appendRows(): void {
    const start = this.list.childElementCount;
    for (const [i,hit] of this.hits.slice(start,start+40).entries()) {
      const index = start+i;
      const row = this.list.createDiv({cls:'ms-quick-hit',attr:{role:'option',id:'ms-hit-'+index,title:hit.label}});
      const text = row.createDiv({cls:'ms-quick-copy'});
      if (hit.recentFile) {
        row.addClass('is-recent');
        text.createEl('strong',{text:hit.preview});
        text.createSpan({cls:'ms-quick-recent-location',text:hit.label});
      } else if (hit.document) {
        row.addClass('is-sheet');
        const copy = sheetResultCopy(hit, hit.document, this.highlightValues, this.t('空白文稿', 'Empty Sheet'));
        appendHighlightedText(text.createEl('strong'), copy.title, this.highlightValues);
        if (copy.preview) appendHighlightedText(text.createSpan(), copy.preview, this.highlightValues);
        const location = text.createDiv({cls:'ms-quick-location'});
        if (copy.ancestors) {
          location.createEl('bdi',{cls:'ms-quick-ancestors', text:copy.ancestors});
          location.append(' › ');
        }
        location.createEl('bdi',{text:copy.parent});
      } else text.createSpan({text:hit.label});
      const reveal = row.createSpan({cls:'ms-quick-reveal',text:'⌘↩︎\n'+this.t('定位','Reveal')});
      row.onmousedown = e => e.preventDefault();
      row.onmousemove = () => { if (index !== this.index) this.select(index,false); };
      row.onclick = e => this.pick(index,e.target === reveal || e.metaKey || e.ctrlKey);
    }
  }

  private select(index:number,scroll = true): void {
    if (index < 0 || index >= this.hits.length) return;
    if (index >= this.list.childElementCount) this.appendRows();
    this.list.children[this.index]?.setAttribute('aria-selected','false');
    this.index = index;
    const row = this.list.children[index]!;
    row.setAttribute('aria-selected','true');
    this.input.setAttribute('aria-activedescendant',row.id);
    if (scroll) row.scrollIntoView({block:'nearest'});
  }

  private pick(index:number,reveal:boolean): void {
    const hit = this.hits[index];
    if (!hit || !this.alive) return;
    const query = this.input.value.trim();
    this.close();
    this.choose(hit,reveal,query);
  }

  onClose(): void {
    this.alive = false;
    this.dismissed?.();
    this.loaded = this.pending = undefined;
    this.hits = [];
  }
}
