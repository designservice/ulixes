import { PrivateModal as Modal } from '../private-modal';
import { userMessage } from '../user-message';
import { Notice } from 'obsidian';
import { applyNames, nameBackups, previewNameRestore, previewNames, type NamePlan } from '../legacy-names';
import type Plugin from '../main';
import type { UpgradeScope } from '../importer/library-upgrade';

export class SheetNamesModal extends Modal {
  private readonly roots: UpgradeScope;
  private busy = false;
  private closed = false;
  private readonly t: (zh: string, en: string) => string;

  constructor(private readonly plugin: Plugin) {
    super(plugin.app);
    this.roots = { notes: plugin.settings.notesFolder, projects: plugin.repository.rootPath };
    this.t = (zh, en) => plugin.t(zh, en);
  }

  onOpen(): void {
    const t = this.t;
    this.modalEl.addClass('ms-writer-dialog', 'ms-library-review');
    this.titleEl.setText(t('整理未命名文稿', 'Name untitled sheets'));
    this.contentEl.empty();
    this.contentEl.createEl('p', { text: t(
      '根据正文给未命名文稿起名。先看看效果，再决定是否改名。',
      'Preview names based on the text, then choose which sheets to rename.',
    ) });
    this.button(t('预览文件名', 'Preview names'), async () => this.review(await previewNames(this.app, this.roots)));
    for (const file of nameBackups(this.app, this.roots)) {
      this.contentEl.createEl('p', { text: new Date(file.stat.ctime).toLocaleString() });
      this.button(t('预览恢复原名', 'Preview restoring names'), async () =>
        this.review(await previewNameRestore(this.app, this.roots, file)));
    }
  }

  onClose(): void { this.closed = true; this.contentEl.empty(); }

  private button(label: string, action: () => Promise<void>): void {
    const btn = this.contentEl.createEl('button', { text: label, attr: { type: 'button' } });
    const handleClick = async (): Promise<void> => {
      if (this.closed || this.busy) return;
      this.busy = btn.disabled = true;
      try { await action(); }
      catch (error) { new Notice(userMessage(error, this.t)); }
      finally { this.busy = btn.disabled = false; }
    };
    btn.addEventListener('click', () => void handleClick());
  }

  private review(plan: NamePlan): void {
    if (this.closed) return;
    const el = this.contentEl;
    const t = this.t;
    el.empty();
    el.createEl('p', { text: t(
      `可处理 ${plan.changes.length} 篇，跳过 ${plan.skipped.length} 篇。请勾选要处理的文稿。`,
      `${plan.changes.length} available, ${plan.skipped.length} skipped. Select sheets to rename.`,
    ) });
    const selected = new Set<number>();
    plan.changes.forEach(({ from, to }, index) => {
      const label = el.createEl('p').createEl('label');
      const input = label.createEl('input', { attr: { type: 'checkbox' } });
      label.createSpan({ text: ' ' + from + ' → ' + to });
      input.addEventListener('change', () => {
        if (input.checked) selected.add(index);
        else selected.delete(index);
      });
    });
    if (plan.changes.length) {
      el.createEl('p', { text: plan.restoring
        ? t('只恢复文件名，保留当前正文。', 'Restore filenames only. Keep current text.')
        : t('先备份所选文稿的全文、原名和位置，确认备份完整后再改名。备份可能随文库同步。',
          'Ulixes backs up the full text, names and locations before renaming. The backup is verified first and may sync with your vault.') });
      this.button(plan.restoring ? t('确认恢复原名', 'Restore selected names') : t('确认备份并改名', 'Back up and rename'), async () => {
        if (!selected.size) { new Notice(t('请先选择文稿。', 'Select sheets first.')); return; }
        if (this.roots.notes !== this.plugin.settings.notesFolder || this.roots.projects !== this.plugin.repository.rootPath) {
          throw new Error(t('文库位置有变，请重新预览。', 'Library paths changed. Preview again.'));
        }
        const changes = plan.changes.filter((_, i) => selected.has(i));
        const result = await this.plugin.runSheetUpgrade(() => applyNames(this.app, this.plugin.repository, { ...plan, changes }));
        const text = plan.restoring ? t(`已恢复 ${result.applied.length} 篇文稿的原名。`,`Restored ${result.applied.length} original name${result.applied.length===1?'':'s'}.`) + (result.skipped.length ? t(` 跳过 ${result.skipped.length} 篇。`,` ${result.skipped.length} skipped.`) : '') :
          !result.skipped.length ? t(`已改名 ${result.applied.length} 篇。`,`Renamed ${result.applied.length}.`) :
          t(`已改名 ${result.applied.length} 篇，跳过 ${result.skipped.length} 篇。`,
          `Renamed ${result.applied.length}, skipped ${result.skipped.length}.`);
        if (this.closed) { if (!this.plugin.lock?.isLocked()) new Notice(text);return; }
        el.empty();
        el.createEl('p', { text });
        if (result.backup) {
          if (!plan.restoring) el.createEl('p', { text: t('已备份原稿。', 'Originals backed up.') });
          const location = el.createEl('details');
          location.createEl('summary', { text: plan.restoring
            ? t('查看原备份位置', 'Show original backup location')
            : t('查看备份位置', 'Show backup location') });
          location.createEl('pre', { cls: 'ms-upgrade-details', text: result.backup });
        }
        if (result.skipped.length) {
          const skipped = el.createEl('details');
          skipped.createEl('summary', { text: t('查看跳过的文稿', 'Show skipped sheets') });
          skipped.createEl('pre', { cls: 'ms-upgrade-details', text: result.skipped.join('\n') });
        }
      });
    }
    this.button(t('返回', 'Back'), async () => this.onOpen());
  }
}
