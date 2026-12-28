import { copyText } from '../clipboard';
import { Platform, type App } from 'obsidian';
import { PrivateModal } from '../private-modal';
import { workspaceDocument } from '../windows';
import type { Translator } from './prompts';

// Only ask the desktop host for its shell when a verified export is ready.
// Mobile and embedded hosts need no Electron module to load this plugin.
type DesktopHost = Window & {
  require?: (name: 'electron') => {
    shell?: { showItemInFolder?: (path: string) => void | boolean | Promise<void | boolean> };
  };
};

export async function presentHistoryExport(
  app: App, path: string, t: Translator, allowed: () => boolean,
): Promise<void> {
  if (!allowed()) return;
  let location = path;
  if (Platform.isDesktopApp && !Platform.isMobile) {
    try {
      const adapter = app.vault.adapter as { getFullPath?: (relative: string) => string };
      const full = adapter?.getFullPath?.(path);
      if (full) location = full;
      if (Platform.isMacOS && full?.startsWith('/')) {
        const host = workspaceDocument(app.workspace).defaultView as DesktopHost | null;
        const shell = host?.require?.('electron')?.shell;
        if (shell?.showItemInFolder && allowed() && await shell.showItemInFolder(full) !== false) return;
      }
    } catch {
      // The file was already verified. A missing host bridge is not a failed export.
    }
  }
  if (!allowed()) return;
  const dialog = new PrivateModal(app);
  dialog.setSheetClasses('ms-writer-dialog','ms-confirm-dialog','ms-history-export-result');
  dialog.titleEl.textContent=t('历史版本已导出','Version history exported');
  const text = dialog.contentEl.createEl('textarea', {
    cls:'ms-history-export-path',attr:{readonly:'',rows:'4',spellcheck:'false',
      'aria-label':t('导出文件路径','Exported file path')},
  });
  text.value = location;
  const actions = dialog.contentEl.createDiv({cls:'ms-confirm-actions'});
  const copy = actions.createEl('button',{text:t('复制路径','Copy Path'),attr:{type:'button'}});
  const done = actions.createEl('button',{cls:'mod-cta',text:t('完成','Done'),attr:{type:'button'}});
  const status = dialog.contentEl.createDiv({attr:{role:'status'}});
  done.addEventListener('click',()=>dialog.close());
  const copyPath = async () => {
    if (!allowed() || !copy.isConnected || copy.disabled) return;
    copy.disabled=true;
    try {
      await copyText(location, copy);
      if (allowed() && copy.isConnected) status.textContent=t('已复制路径。','Path copied.');
    } catch {
      if (!allowed() || !text.isConnected) return;
      text.focus();
      text.select();
      status.textContent=t('已选中路径，请手动复制。','Path selected. Copy the selected text.');
    } finally { copy.disabled=false; }
  };
  copy.addEventListener('click',()=>void copyPath());
  dialog.open();
}
