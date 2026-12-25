import { PrivateModal as Modal } from '../private-modal';
import { userMessage } from '../user-message';
import { Notice } from 'obsidian';
import type Plugin from '../main';
import {
  applyUpgrade, listBackups, previewUpgrade, rollbackUpgrade,
  type UpgradeResult, type UpgradeScope,
} from '../importer/library-upgrade';

// The backup name also contains a checksum, which is not a user identifier.
function backupTime(name: string): string {
  return name.slice(8, 18) + ' ' + name.slice(19, 21) + ':' + name.slice(21, 23) + ':' + name.slice(23, 25);
}

export class LibraryUpgradeModal extends Modal {
  private closed = false;
  private readonly libraryScope: UpgradeScope;
  private readonly tr: (zh: string, en: string) => string;

  constructor(private readonly plugin: Plugin) {
    super(plugin.app);
    this.libraryScope = { notes: plugin.settings.notesFolder, projects: plugin.repository.rootPath };
    this.tr = (zh, en) => plugin.t(zh, en);
  }

  onClose(): void { this.closed = true; this.contentEl.empty(); }

  onOpen(): void {
    const t = this.tr;
    this.modalEl.addClass('ms-writer-dialog', 'ms-library-review');
    this.titleEl.setText(t('整理旧稿中的附件链接', 'Organize attachment links in older sheets'));
    const el = this.contentEl;
    el.empty();
    el.createEl('p', { text: t(
      '把旧稿文末的附件列表移到操作面板。附件文件留在原处。',
      'Move attachment lists from the ends of sheets to the Dashboard. Files stay in place.',
    ) });
    this.details(t('查看包含的文件夹', 'Show folders'), [this.libraryScope.notes, this.libraryScope.projects]);
    this.button(t('预览更改', 'Preview changes'), () => this.preview(), true);
    const backups = listBackups(this.app, this.libraryScope);
    if (backups.length) {
      el.createEl('h3', { text: t('撤销之前的整理', 'Undo a previous cleanup') });
      for (const backup of backups) {
        const row = el.createEl('p');
        row.createSpan({ text: backupTime(backup.name) + '　' });
        const button = row.createEl('button', { text: t('查看恢复选项', 'Review restore') });
        button.addEventListener('click', () => {
          el.empty();
          el.createEl('p', { text: t('将跳过整理后改过或移动过的文稿。', 'Sheets edited or moved since cleanup will be skipped.') });
          this.backupDetails(backup.path);
          this.button(t('撤销这次整理', 'Undo this cleanup'), () => this.write(() => rollbackUpgrade(this.app, this.libraryScope, backup)), true);
          this.cancel();
        });
      }
    }
  }

  private async preview(): Promise<void> {
    const el = this.contentEl;
    const t = this.tr;
    el.empty();
    el.createEl('p', { text: t('正在准备预览…', 'Preparing preview…') });
    const plan = await previewUpgrade(this.app, this.libraryScope);
    if (this.closed) return;
    el.empty();
    const count = plan.changes.length;
    const links = plan.changes.reduce((n, item) => n + item.removed, 0);
    el.createEl('h3', { text: t(`待整理 ${count} · 已整理 ${plan.current} · 跳过 ${plan.skipped.length}`,
      `${count} eligible · ${plan.current} current · ${plan.skipped.length} skipped`) });
    el.createEl('p', { text: t(`将整理 ${links} 条文末附件链接。开始前会备份原稿全文，备份可能随文库同步。`,
      `Move ${links} attachment links from the ends of sheets. Full originals will be backed up first and may sync with your vault.`) });
    this.details(t('逐篇查看', 'Changes by sheet'), plan.changes.map(row => row.path + ' · ' + t(
      `${row.removed} 条文末链接，${row.media.length} 个独立附件`, `${row.removed} links, ${row.media.length} standalone files`)));
    this.details(t('跳过原因', 'Skipped'), this.reviewLines(plan.skipped));
    if (count) this.button(t('备份并整理', 'Back up and organize'), () =>
      this.write(() => applyUpgrade(this.app, this.plugin.repository, plan)), true);
    this.cancel();
  }

  private async write(work: () => Promise<UpgradeResult>): Promise<void> {
    const el = this.contentEl;
    const t = this.tr;
    if (this.libraryScope.notes !== this.plugin.settings.notesFolder || this.libraryScope.projects !== this.plugin.repository.rootPath) {
      throw new Error(t('文库位置已变化，请重新预览。', 'Library location changed. Preview again.'));
    }
    el.empty();
    el.createEl('p', { text: t('正在保存并检查文稿。关闭窗口后仍会继续。', 'Saving and checking sheets. Closing this window will not stop the operation.') });
    const result = await this.plugin.runSheetUpgrade(work);
    const summary = t(`已处理 ${result.applied.length} 篇，跳过或需核对 ${result.skipped.length} 篇`,
      `${result.applied.length} verified · ${result.skipped.length} skipped or need review`);
    if (this.closed) { new Notice(summary); return; }
    el.empty();
    el.createEl('h3', { text: summary });
    if (result.backup) this.backupDetails(result.backup);
    this.details(t('已处理', 'Verified'), result.applied);
    this.details(t('需核对', 'Needs review'), this.reviewLines(result.skipped));
    this.cancel();
  }

  private backupDetails(path: string): void {
    const file = path.split('/').pop() ?? '';
    this.contentEl.createEl('p', { text: this.tr('备份时间 ', 'Backup time ') + backupTime(file) });
    this.details(this.tr('查看备份路径', 'Show backup location'), [path]);
  }

  private reviewLines(lines: string[]): string[] {
    return lines.map(line => {
      const index = line.lastIndexOf(' · ');
      if (index < 0) return line;
      return line.slice(0, index) + ' · ' + userMessage(line.slice(index + 3), this.tr);
    });
  }

  private details(title: string, lines: string[]): void {
    if (!lines.length) return;
    const details = this.contentEl.createEl('details');
    details.createEl('summary', { text: title });
    const pre = details.createEl('pre', { text: lines.join('\n') });
    pre.addClass('ms-upgrade-details');
  }

  private cancel(): void {
    this.button(this.tr('返回', 'Back'), async () => this.onOpen());
  }

  private button(text: string, action: () => Promise<void>, primary = false): void {
    const button = this.contentEl.createEl('button', { text, cls: primary ? 'mod-cta' : '' });
    button.addClass('ms-upgrade-action');
    button.addEventListener('click', () => {
      button.disabled = true;
      void action().catch(error => {
        const message = userMessage(error, this.tr);
        if (this.closed) new Notice(message);
        if (!this.closed) { this.contentEl.empty(); this.contentEl.createEl('p', { text: message }); this.cancel(); }
      });
    });
  }
}
