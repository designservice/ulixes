import { yieldToHost } from './yield';
import { type App, TFile, TFolder } from 'obsidian';
import { PROJECT_FILE, PROP_ORDER, PROP_SORT_INDEX } from './constants';
import { propertiesOf } from './sheet-model';
import { readSheetText } from './sheet-read-cache';

export function sheetOrder(properties: Record<string, unknown>): number {
  // Zero and negative positions are valid. Unordered sheets sort last.
  for (const key of [PROP_SORT_INDEX, PROP_ORDER]) {
    const raw = properties[key];
    if (typeof raw !== 'number' && !(typeof raw === 'string' && raw.trim())) continue;
    const value = Number(raw);
    if (Number.isSafeInteger(value)) return value;
  }
  return Number.MAX_SAFE_INTEGER;
}

export function checkDestination(app: App, folder: TFolder, path: string): void {
  if (folder.path !== path || app.vault.getAbstractFileByPath(path) !== folder) {
    throw new Error('目标组已移动，请重新打开。');
  }
}

// Creating a sheet needs the minimum position, not sorted previews or word counts.
// Never retain unindexed bodies beyond the current batch.
export async function scanSheetOrders(
  app: App, root: string, internal: (name: string) => boolean,
  visit: (file: TFile, properties: Record<string, unknown>) => void,
): Promise<void> {
  const folder = app.vault.getAbstractFileByPath(root);
  if (!(folder instanceof TFolder)) throw new Error('未找到目标文库。');
  const stack = [folder];
  let count = 0;
  const missing: TFile[] = [];
  let lastYield = performance.now();
  while (stack.length) {
    const group = stack.pop()!;
    for (const child of group.children) {
      if (child instanceof TFolder) {
        if (!internal(child.name)) stack.push(child);
      } else if (child instanceof TFile && child.name !== PROJECT_FILE && child.extension.toLowerCase() === 'md') {
        count++;
        const cache = app.metadataCache.getFileCache(child);
        if (!cache) missing.push(child);
        else visit(child, cache.frontmatter ?? {});
        if (count % 512 === 0 && performance.now() - lastYield >= 8) {
          await yieldToHost();
          lastYield = performance.now();
        }
      }
    }
  }
  for (let i = 0; i < missing.length; i += 12) {
    await Promise.all(missing.slice(i, i + 12).map(async file => {
      const props = propertiesOf(await readSheetText(app.vault, file));
      visit(file, props ?? {});
    }));
    if (performance.now() - lastYield >= 8) {
      await yieldToHost();
      lastYield = performance.now();
    }
  }
  checkDestination(app, folder, root);
}

export async function nextCreationOrder(app: App, root: string, internal: (name: string) => boolean): Promise<number> {
  let minimum = Number.MAX_SAFE_INTEGER;
  await scanSheetOrders(app, root, internal, (_, props) => {
    minimum = Math.min(minimum, sheetOrder(props));
  });
  if (minimum === Number.MAX_SAFE_INTEGER) return 1000;
  const order = minimum - 1000;
  if (!Number.isSafeInteger(order)) throw new Error('排序值已超出安全范围，请先重新整理文稿顺序。');
  return order;
}
