import { PrivateModal as Modal } from '../private-modal';
import { startPhoneSheet } from './phone-sheet';
import { type App, Platform } from 'obsidian';
import type { FilterLocation } from '../filters';

export type LocationChoice = { label: string; location: FilterLocation };

export class FilterLocationModal extends Modal {
  constructor(app: App, private t: (zh: string, en: string) => string, private choices: LocationChoice[],
    private move: (location: FilterLocation) => void) { super(app); }

  onOpen(): void {
    const { t, contentEl } = this;
    this.titleEl.setText(t('移动过滤器', 'Move Filter'));
    this.modalEl.addClass('ms-writer-dialog');
    contentEl.addClass('ms-filter-locations');
    contentEl.createEl('p', {text:t('筛选范围将跟随新位置，文稿保持原位。',
      'The filter will search its new location. Sheets stay where they are.')});
    const label = t('查找位置', 'Find location');
    const search = contentEl.createEl('input', {type:'search', attr:{placeholder:label,'aria-label':label}});
    const list = contentEl.createDiv();
    const render = () => {
      list.empty();
      const term = search.value.trim().toLocaleLowerCase();
      for (const {label, location} of this.choices) {
        if (!label.toLocaleLowerCase().includes(term)) continue;
        list.createEl('button', {text:label}).onclick = () => { this.close(); this.move(location); };
      }
      if (!list.childElementCount) list.createEl('p', {text:t('没有匹配的位置', 'No matching locations')});
    };
    search.oninput = render;
    render();
    if (Platform.isPhone) startPhoneSheet(this.modalEl,contentEl);
    else search.focus();
  }

  onClose(): void { this.contentEl.empty(); }
}
