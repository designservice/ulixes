import { type App, TFile, TFolder } from 'obsidian';
import type { RemovalPlan } from './removal-plan';

// A review never changes the device's binding. It covers only the exact
// provider entries, bytes and destination pinned by one RemovalPlan.
export function reviewTrashOnce(app: App, folder: TFolder, plan: RemovalPlan,
  current: () => boolean, checkSettings: (afterFile: boolean) => Promise<void>, item?: TFile) {
  const { vault } = app;
  const { adapter } = vault;
  const path = folder.path;
  const target = item?.path ?? path;
  const valid = () => current() && vault.adapter === adapter && folder.path === path
    && !/[\r\n]/u.test(path)
    && vault.getAbstractFileByPath(path) === folder && (!item || item.path === target);
  const stop = () => { throw new Error('废纸篓内容已变更，请重新确认。'); };
  let created: number | undefined;

  const verifyRoot = async (afterFile: boolean) => {
    if (afterFile && created === undefined) stop();
    await checkSettings(afterFile);
    if (!valid() || !plan.captureDestination(app)) stop();
    const stat = await adapter.stat(path);
    if (!valid() || stat?.type !== 'folder' || !Number.isFinite(stat.ctime)
      || (created !== undefined && created !== stat.ctime)) return stop();
    created = stat.ctime;
  };

  // Only inspect the selected file's ancestors for a single deletion. Empty
  // Trash checks every directory, including the bin itself (outside the plan).
  const verify = async () => {
    if (!valid()) stop();
    await verifyRoot(false);
    plan.checkRoots(app, item ? [item] : folder.children);
    const pending = [folder];
    while (pending.length) {
      const parent = pending.pop()!;
      const listing = await adapter.list(parent.path);
      if (!valid() || vault.getAbstractFileByPath(parent.path) !== parent) stop();
      const files = new Set(listing.files);
      const folders = new Set(listing.folders);
      if (files.size !== listing.files.length || folders.size !== listing.folders.length
        || files.size + folders.size !== parent.children.length) stop();
      let found = false;
      for (const child of parent.children) {
        if (child.path !== parent.path + '/' + child.name || /^(?:\.{1,2})$|[\\/\r\n]/u.test(child.name)
          || vault.getAbstractFileByPath(child.path) !== child) stop();
        if (child instanceof TFolder) {
          if (!folders.delete(child.path)) stop();
          if (!item || target.startsWith(child.path + '/')) {
            pending.push(child);
            found = true;
          }
        } else {
          if (!(child instanceof TFile) || !files.delete(child.path)) stop();
          if (child === item) found = true;
        }
      }
      if (files.size || folders.size || (item && !found)) stop();
    }
    plan.checkRoots(app, item ? [item] : folder.children);
    if (!valid() || !plan.captureDestination(app)) stop();
  };
  return { valid, verify, target, afterFile: () => verifyRoot(true) };
}

export type TrashReview = ReturnType<typeof reviewTrashOnce>;
