import type { App } from 'obsidian';

export type TrashDestination = 'system' | 'local' | 'none';
type Translate = (zh: string, en: string) => string;

// trashFile uses the effective option. A device without system trash may use
// local trash instead. The raw vault preference cannot tell those cases apart.
// This getter is not part of the typed API. If unavailable, do not guess.
export function trashDestination(app: App): TrashDestination | null {
  try {
    const manager = app.fileManager as typeof app.fileManager & { getTrashOption?: () => unknown };
    const value = manager.getTrashOption?.();
    return value === 'system' || value === 'local' || value === 'none' ? value : null;
  } catch {
    return null;
  }
}

// The two recoverable routes share wording, never authorization. RemovalPlan
// still pins and rechecks the exact host option for every deletion.
export function trashCopy(destination: TrashDestination, action: 'empty' | 'delete', t: Translate) {
  const empty = action === 'empty';
  const permanent = destination === 'none';
  const message = empty
    ? t('清倒后，无法在 Ulixes 中恢复。', 'You won’t be able to restore these items in Ulixes.')
    : t('删除后，无法在 Ulixes 中恢复。', 'You won’t be able to restore this in Ulixes.');
  if (permanent) {
    const warning = empty
      ? t('所有内容将被永久删除，无法撤销。', 'All items will be permanently deleted. This cannot be undone.')
      : t('将永久删除，无法撤销。', 'This will be permanently deleted. This cannot be undone.');
    return {
      message: message + '\n' + warning,
      button: t('永久删除', 'Delete Permanently'),
      done: t('已永久删除。', 'Permanently deleted.'),
    };
  }
  return {
    message,
    button: empty ? t('清倒废纸篓', 'Empty Trash') : t('删除', 'Delete'),
    done: empty ? t('废纸篓已清倒。', 'Trash emptied.') : t('已删除。', 'Deleted.'),
  };
}
