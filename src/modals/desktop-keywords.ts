import { copyText } from '../clipboard';
import { PrivateModal as Modal } from '../private-modal';
import { isCompositionKey, isComposingInput } from '../ime';
import { App, Menu, Notice } from 'obsidian';
import { appendKeywords } from '../desktop-keywords';

type Translate = (zh: string, en: string) => string;
interface Result { words: string[]; manage: boolean }

export class KeywordPopover extends Modal {
  private observer?: ResizeObserver;
  private result: Result | null = null;
  constructor(app: App, private anchor: HTMLElement, private words: string[], private tags: string[],
    private favorites: string[], private library: () => Promise<string[]>, private t: Translate,
    private done: (result: Result | null) => void) { super(app); }

  onOpen(): void {
    const { containerEl, modalEl, contentEl, t } = this;
    containerEl.addClass('ms-kw-overlay');
    this.setSheetClasses('ms-kw-pop','ms-desktop-panel');
    contentEl.addClass('ms-panel-body');
    this.titleEl.setText(t('关键字','Keywords'));
    this.anchor.addClass('ms-editing-words');
    const field = contentEl.createDiv({cls:'ms-kw-field'});
    const input = field.createEl('input',{type:'text',attr:{'aria-label':t('添加关键字','Add keyword')}});
    const suggestions = contentEl.createDiv({cls:'ms-kw-suggestions'});
    const manage = contentEl.createEl('button',{cls:'ms-kw-action ms-kw-manage',text:t('管理关键字…','Manage Keywords…')});
    let available = this.favorites;
    let requested = false;
    const suggest = () => {
      suggestions.empty();
      const query = input.value.trim().replace(/^#+/u,'').toLowerCase();
      if (query && !requested) {
        requested = true;
        void this.library().then(words => {
          if (!modalEl.isConnected) return;
          available = [...new Set([...this.favorites,...words])];
          suggest();
        });
      }
      const selected = new Set([...this.words,...this.tags].map(w => w.toLowerCase()));
      for (const word of query ? available : this.favorites) {
        if (!word.toLowerCase().includes(query) || selected.has(word.toLowerCase())) continue;
        const option = suggestions.createEl('button',{text:word,cls:'ms-kw-action ms-kw-chip'});
        option.onclick = () => { this.words.push(word); input.value = ''; draw(); };
        if (suggestions.childElementCount === 10) break;
      }
    };
    const draw = () => {
      field.replaceChildren();
      for (const word of new Set([...this.words,...this.tags])) {
        const locked = this.tags.includes(word);
        const label = locked ? t('来自 Obsidian 标签','From Obsidian tags') : t('移除','Remove');
        const chip = field.createEl('button',{text:word,cls:'ms-kw-action ms-kw-chip',attr:{title:label,'aria-label':label+' '+word}});
        chip.disabled = locked;
        chip.onclick = () => { this.words = this.words.filter(w => w !== word); draw(); };
      }
      field.append(input);
      input.focus();
      suggest();
    };
    const finish = (manage: boolean) => {
      this.result = {words: appendKeywords(this.words,input.value),manage};
      this.close();
    };
    manage.onclick = () => finish(true);
    field.onclick = () => input.focus();
    containerEl.addEventListener('pointerdown', e => {
      if (!modalEl.contains(e.target as Node)) { e.preventDefault(); e.stopPropagation(); finish(false); }
    },true);
    const accept = () => {
      this.words = appendKeywords(this.words,input.value);
      input.value = '';
      draw();
    };
    input.onkeydown = e => {
      if (isCompositionKey(e)) return;
      if (e.key === 'Escape') { e.preventDefault(); this.close(); return; }
      if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
        e.preventDefault();
        if (e.key === 'Enter' && (!input.value.trim() || e.metaKey || e.ctrlKey)) finish(false);
        else accept();
      } else if (e.key === 'Backspace' && !input.value && this.words.length) {
        this.words.pop();
        draw();
      }
    };
    const changed = () => {
      if (/[,，]/u.test(input.value)) accept();
      else suggest();
    };
    input.addEventListener('compositionend',changed);
    input.oninput = e => { if (!isComposingInput(e)) changed(); };
    input.onpaste = e => {
      const text = e.clipboardData?.getData('text/plain');
      if (!text || !text.includes('\n')) return;
      e.preventDefault();
      input.setRangeText(text,input.selectionStart ?? 0,input.selectionEnd ?? 0);
      accept();
    };
    draw();
    const place = () => {
      const rect = this.anchor.getBoundingClientRect();
      const {clientWidth:w,clientHeight:h} = containerEl;
      const {offsetWidth:width,offsetHeight:height} = modalEl;
      const x = rect.left + rect.width/2;
      const left = Math.max(8,Math.min(x-width/2,w-width-8));
      const above = rect.bottom + height + 20 > h && rect.top > h-rect.bottom;
      modalEl.toggleClass('is-above',above);
      modalEl.style.left = left+'px';
      modalEl.style.top = Math.max(8,Math.min(h-height-8,above ? rect.top-height-12 : rect.bottom+12))+'px';
      modalEl.style.setProperty('--tip', Math.max(22,Math.min(width-22,x-left))+'px');
    };
    this.observer = new ResizeObserver(place);
    this.observer.observe(modalEl);
    this.observer.observe(containerEl);
    place();
  }

  onClose(): void {
    this.observer?.disconnect();
    this.anchor.removeClass('ms-editing-words');
    this.done(this.result);
  }
}

export class KeywordManager extends Modal {
  private dragging?: string;
  private saving = false;
  constructor(app: App, private words: string[], private favorites: string[], private t: Translate,
    private persist: (next: string[]) => Promise<void>) { super(app); }

  onOpen(): void {
    this.titleEl.setText(this.t('关键字（文库）','Keywords (Library)'));
    this.modalEl.addClass('ms-kw-manager','ms-desktop-panel');
    this.titleEl.addClass('ms-kw-title');
    this.contentEl.addClass('ms-panel-body');
    this.draw();
  }

  onClose(): void { this.contentEl.empty(); }

  private async update(next: string[]): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      await this.persist(next);
      this.favorites = next;
      this.draw();
    } catch { new Notice(this.t('最爱未保存','Could not save favorites')); }
    finally { this.saving = false; }
  }

  private draw(): void {
    const {contentEl,t,favorites} = this;
    contentEl.empty();
    const other = this.words.filter(word => !favorites.includes(word));
    for (const pinned of [true,false]) {
      const title = pinned ? t('最爱','Favorites') : t('其他（在文稿中找到）','Other (found in sheets)');
      const words = pinned ? favorites : other;
      const header = contentEl.createDiv({cls:'ms-kw-heading',text:title});
      const more = header.createEl('button',{text:'…',cls:'ms-kw-action',attr:{'aria-label':title}});
      more.onclick = e => {
        const menu = new Menu();
        menu.addItem(item => item.setTitle(t('复制关键字','Copy Keywords')).setIcon('copy').setDisabled(!words.length)
          .onClick(() => {
            if (!more.isConnected) return;
            void copyText(words.join(', '), more).catch(() => {
              if (more.isConnected) new Notice(t('未能复制关键字，请重试。', 'Could not copy keywords. Try again.'));
            });
          }));
        if (pinned) menu.addItem(item => item.setTitle(t('按名称排序','Sort by Name')).setIcon('arrow-down-a-z')
          .onClick(() => void this.update([...favorites].sort((a,b)=>a.localeCompare(b)))));
        menu.showAtMouseEvent(e);
      };
      const zone = contentEl.createDiv({cls:'ms-kw-zone'});
      if (!words.length) zone.createSpan({text:pinned ? t('将常用关键字拖到这里','Drag your favorite keywords here')
        : t('暂无其他关键字','No other keywords')});
      const move = (word: string, toFavorites: boolean, before?: string) => {
        if (before === word) return;
        const next = favorites.filter(w => w !== word);
        if (toFavorites) next.splice(before ? next.indexOf(before) : next.length,0,word);
        void this.update(next);
      };
      zone.ondragover = e => { if (this.dragging) { e.preventDefault(); zone.addClass('is-over'); } };
      zone.ondragleave = e => { if (!zone.contains(e.relatedTarget as Node)) zone.removeClass('is-over'); };
      zone.ondrop = e => {
        if (!this.dragging) return;
        e.preventDefault();
        zone.removeClass('is-over');
        move(this.dragging,pinned,(e.target as HTMLElement).closest('button')?.textContent ?? undefined);
        this.dragging = undefined;
      };
      for (const word of words) {
        const label = pinned ? t('从最爱中移除', 'Remove from Favorites') : t('添加到最爱', 'Add to Favorites');
        const chip = zone.createEl('button',{cls:'ms-kw-action ms-kw-chip',text:word,attr:{title:label,'aria-label':label+' '+word}});
        chip.draggable = true;
        chip.ondragstart = e => { this.dragging = word; e.dataTransfer?.setData('text/plain',word); };
        chip.ondragend = () => { this.dragging = undefined; };
        chip.onclick = () => move(word,!pinned);
      }
    }
  }
}
