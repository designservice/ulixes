import { Notice } from 'obsidian';
import type Plugin from '../main';
import { PrivateModal } from '../private-modal';

// Keep the location out of transient notifications. Never allow an old
// notification to reveal a path or open a file after locking or unloading.
export function resultNotice(plugin: Plugin, message: string, label: string, run: () => Promise<void> | void, duration = 10000): Notice | undefined {
  if (plugin.lock?.isLocked()) return;
  const epoch = plugin.privacyEpoch;
  const notice = new Notice(message, duration);
  const el = notice.messageEl;
  if (!el) return notice;
  el.createEl('br');
  const button = el.createEl('button', { text: label, cls: 'ms-export-reveal', attr: { type: 'button' } });
  button.addEventListener('click', event => {
    event.stopPropagation();
    if (button.disabled || !button.isConnected) return;
    button.disabled = true;
    notice.hide();
    if (plugin.privacyEpoch !== epoch || plugin.lock?.isLocked()) return;
    void (async () => {
      try { await run(); }
      catch { new Notice(plugin.t('无法打开，请检查文件是否已移动。', 'Could not open the file. Check whether it moved.')); }
    })();
  });
  return notice;
}

export function locationNotice(plugin: Plugin, message: string, path: string): Notice | undefined {
  return resultNotice(plugin, message, plugin.t('查看位置', 'Show location'), () => {
    const dialog = new PrivateModal(plugin.app);
    dialog.titleEl.setText(plugin.t('保存位置', 'Saved location'));
    dialog.contentEl.createEl('pre', { cls: 'ms-upgrade-details', text: path });
    dialog.open();
  });
}

export class AttachmentSaveError extends Error {
  constructor(message: string, readonly savedPath?: string) { super(message); }
}
