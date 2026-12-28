import { PrivateModal as Modal } from '../private-modal';
import { isCompositionKey } from '../ime';
import { userMessage } from '../user-message';
import { App, Notice, TFile } from 'obsidian';

export class ImagePreview extends Modal {
  private observer?: ResizeObserver;
  constructor(app: App, private anchor: HTMLElement | null, private file: TFile, private caption: string,
    private save: ((value: string) => Promise<void>) | null, private t: (zh:string,en:string)=>string) {
    super(app);
  }

  onOpen(): void {
    const {containerEl,modalEl,contentEl,t,anchor} = this;
    containerEl.addClass('ms-kw-overlay');
    this.setSheetClasses('ms-desktop-panel','ms-image-preview');
    contentEl.addClass('ms-panel-body');
    const title = t('图片预览', 'Image Preview');
    this.titleEl.setText(title);
    const frame = contentEl.createDiv({cls:'ms-image-frame'});
    const image = frame.createEl('img',{attr:{alt:this.caption || title}});
    image.onerror = () => frame.setText(t('无法预览这张图片','Image unavailable'));
    image.src = this.app.vault.getResourcePath(this.file);
    const controls = contentEl.createDiv({cls:'ms-caption-controls'});
    const label = t('添加图注','Add Caption');
    const input = controls.createEl('input',{type:'text',cls:'ms-caption-input',attr:{placeholder:label,'aria-label':label}});
    input.value = this.caption;
    input.readOnly = !this.save;
    if (!this.save) input.placeholder = '';
    const done = controls.createEl('button',{cls:'ms-kw-action',text:t('完成','Done'),attr:{type:'button'}});
    const commit = async () => {
      if (done.disabled) return;
      if (!this.save || input.value.trim() === this.caption) { this.close(); return; }
      input.readOnly = done.disabled = true;
      try { await this.save(input.value.trim()); this.close(); }
      catch (error) {
        new Notice(userMessage(error, t));
        input.readOnly = done.disabled = false;
        input.focus();
      }
    };
    input.onkeydown = event => {
      if (isCompositionKey(event)) return;
      if (event.key === 'Enter') { event.preventDefault(); void commit(); }
    };
    done.onclick = () => void commit();
    if (anchor?.isConnected) {
      anchor.classList.add('ms-image-selected');
      const place = () => {
        const rect = anchor.getBoundingClientRect();
        const {clientWidth:w,clientHeight:h} = containerEl;
        const {offsetWidth:width,offsetHeight:height} = modalEl;
        const above = rect.bottom + height + 20 > h && rect.top > h-rect.bottom;
        if (!rect.width || (!above && h-rect.bottom < height+16) || (above && rect.top < height+16)) {
          modalEl.classList.remove('ms-kw-pop');
          modalEl.style.removeProperty('left');
          modalEl.style.removeProperty('top');
          return;
        }
        modalEl.addClass('ms-kw-pop');
        modalEl.toggleClass('is-above',above);
        const x = rect.left + rect.width/2;
        const left = Math.max(8,Math.min(x-width/2,w-width-8));
        modalEl.style.left = left+'px';
        modalEl.style.top = (above ? rect.top-height-12 : rect.bottom+12)+'px';
        modalEl.style.setProperty('--tip',Math.max(22,Math.min(width-22,x-left))+'px');
      };
      this.observer = new ResizeObserver(place);
      this.observer.observe(containerEl);
      this.observer.observe(modalEl);
      place();
    }
    input.focus();
  }

  onClose(): void {
    this.observer?.disconnect();
    this.anchor?.classList.remove('ms-image-selected');
  }
}
