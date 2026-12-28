import { canCopyText, copyText } from '../clipboard';
import { PrivateModal as Modal } from '../private-modal';
import { userMessage } from '../user-message';
import { type App, Notice, type TFile } from 'obsidian';
import type { Translator } from './prompts';

// WebKit requires a fresh user gesture after reading chapters and packing media.
// Probe the actual file. Text sharing alone does not imply file sharing.
export function mobileShareFile(name: string, data: string | ArrayBuffer): File | undefined {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function' || typeof File !== 'function') return;
  try {
    for (const type of typeof data === 'string' ? ['text/markdown', 'text/plain'] : ['application/zip']) {
      const file = new File([data], name, {type});
      if (!navigator.canShare || navigator.canShare({files:[file]})) return file;
    }
  } catch { /* A disabled share service must not hide the saved file. */ }
  return undefined;
}

export class MobileExportReceipt extends Modal {
  constructor(app: App, private readonly t: Translator, private readonly saved: TFile,
    private readonly data: string | ArrayBuffer, private readonly allowed: () => boolean,
    private readonly preview: (() => Promise<void>) | null, private readonly missing: number) {
    super(app);
  }

  onOpen(): void {
    const {t, saved, contentEl} = this;
    const zip = typeof this.data !== 'string';
    this.setSheetClasses('ms-writer-dialog', 'ms-export-dialog');
    this.setPromptContent('ms-export-format-modal', 'ms-export-receipt');
    this.titleEl.setText(!this.preview ? t('项目副本已保存','Project copy saved') : t('已保存到文库','Saved to vault'));
    contentEl.createEl('strong', {text: saved.name});
    const path=this.app.vault.getName()+'/'+saved.path;
    if (this.missing) contentEl.createDiv({cls:'mod-warning',text:t(
      `${this.missing} 个关联文件未包含在内。`, `${this.missing} linked file${this.missing===1?' wasn’t':'s weren’t'} included.`)});
    const location=contentEl.createEl('details',{cls:'ms-receipt-more'});
    location.createEl('summary',{text:t('查看位置','Show location')});
    location.createDiv({cls:'ms-saved-location', text:path});
    if (zip) {
      const guide=contentEl.createEl('details',{cls:'ms-receipt-more'});
      guide.createEl('summary',{text:t('如何在其他设备打开','Open on another device')});
      guide.createDiv({text:!this.preview ? t('在命令面板选择「导入项目副本」，直接选择这个 ZIP，无需解压。',
        'Choose Import Project Copy in the command palette and select the ZIP without unzipping it.')
        : t('解压后打开 Markdown，保留旁边的附件文件夹。','Unzip the file and keep the attachments folder beside the Markdown file.')});
    }
    const file = mobileShareFile(saved.name, this.data);
    const host = this.app as App & {openWithDefaultApp?(path: string): Promise<void> | void};
    const action = (label: string, run: () => Promise<void>, primary = false, parent: HTMLElement = contentEl) => {
      const button = parent.createEl('button', {text: label, cls: primary ? 'mod-cta' : '', attr:{type:'button'}});
      const handleClick = async (): Promise<void> => {
        if (!this.allowed() || !button.isConnected || button.disabled) return;
        button.disabled = true;
        try { await run(); }
        catch (error) {
          if (button.isConnected && this.allowed() && (error as Error)?.name !== 'AbortError') new Notice(userMessage(error, t));
        } finally { button.disabled = false; }
      };
      button.addEventListener('click', () => void handleClick());
    };
    if (file) action(t('存储或共享文件…', 'Save or Share File…'), () => navigator.share({files:[file]}), true);
    if (!file && typeof host.openWithDefaultApp === 'function') {
      action(t('用其他应用打开…', 'Open With…'), async () => { await host.openWithDefaultApp!(saved.path); }, true);
    }
    const preview = this.preview;
    if (!zip && preview) action(t('打开 Markdown', 'Open Markdown'), async () => { await preview(); this.close(); });
    if (canCopyText()) action(t('复制路径', 'Copy Path'), async () => {
      await copyText(path, location);
      if (location.isConnected && this.allowed()) new Notice(t('已复制路径。', 'Path copied.'));
    },false,location);
  }

  onClose(): void { this.contentEl.empty(); }
}
