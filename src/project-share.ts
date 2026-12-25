import { type App, TFile, TFolder } from 'obsidian';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { ASSETS_FOLDER } from './constants';
import { projectCopyLimit, projectMedia, readProjectCopy } from './project-import';
import { stamp } from './removal-plan';
import { MarkdownBundle, privateProjectFolder } from './markdown-bundle';
import type { Translator } from './modals/prompts';
import { joinPath } from './utils';

// Share an editable folder, never a recursive dump of the vault. Only include
// attachments referenced by the included sheets, even inside _assets.
export async function buildProjectZip(app: App, root: TFolder, live: (file: TFile) => string | undefined,
  allowed: () => boolean, t: Translator): Promise<{data: ArrayBuffer; missing: number; native: number; omitted: number; checkCurrent: () => void} | null> {
  const trash = joinPath(root.path, 'Extras', 'Trash');
  let native = 0, omitted = 0, bytes = 0, count = 0;
  const reserve = (size:number) => {
    if (++count > 10000 || (bytes += size) > projectCopyLimit()) throw new Error(t(
      '项目过大，无法在此设备生成可导入的副本。','This project is too large to create an importable copy on this device.'));
  };
  const bundle = new MarkdownBundle(app, t);
  const zip = new ZipWriter(new BlobWriter('application/zip'), {level:0});
  const changed = () => new Error(t('项目内容已移动或更改，请重新共享。', 'Project files moved or changed. Please share again.'));
  const original = root.path;
  const packed = new Map<string, {entry: TFile | TFolder; version: string; draft?: string}>();
  const members = new Map<TFolder, Set<unknown>>();
  const checkCurrent = () => {
    for (const [path, {entry, version, draft}] of packed) {
      if (entry.path !== path || app.vault.getAbstractFileByPath(path) !== entry || stamp(entry) !== version) throw changed();
      if (entry instanceof TFile && entry.extension === 'md' && live(entry) !== draft) throw changed();
    }
    for (const [folder, children] of members) {
      if (folder.children.length !== children.size || folder.children.some(child => !children.has(child))) throw changed();
    }
    bundle.checkAssets();
  };
  // Capture the whole tree synchronously before the first ZIP write. A sync
  // edit to the last chapter while reading the first must invalidate the ZIP.
  const capture = (folder: TFolder): void => {
    if (!folder.name || folder.name.startsWith('.') || /[\\/:]/.test(folder.name) || packed.has(folder.path)) throw changed();
    packed.set(folder.path, {entry: folder, version: stamp(folder)});
    reserve(0);
    if (folder.path === trash) return;
    if (folder.path.toLowerCase() === trash.toLowerCase()) throw changed();
    members.set(folder, new Set(folder.children));
    for (const child of folder.children) {
      if (child.name.toLowerCase() === ASSETS_FOLDER) continue;
      if (child.path !== trash && privateProjectFolder(child.name)) { omitted++; continue; }
      const source = joinPath(folder.path, child.name);
      if (!child.name || /[\\/:]/.test(child.name) || child.path !== source ||
        app.vault.getAbstractFileByPath(source) !== child) throw changed();
      if (child instanceof TFolder) capture(child);
      else if (child instanceof TFile && ['md','canvas','base'].includes(child.extension.toLowerCase())) {
        if (child.extension !== child.extension.toLowerCase()) throw new Error(t(
          '文档扩展名含大写字母，当前导入器无法读取，已停止共享。','The importer requires lowercase document extensions. Sharing stopped.'));
        if (child.extension !== 'md') native++;
        const draft = child.extension === 'md' ? live(child) : undefined;
        packed.set(source, {entry: child, version: stamp(child), draft});
      }
    }
  };
  if (!allowed()) return null;
  capture(root);
  let result: Blob;
  try {
    for (const [source, {entry, version, draft}] of packed) {
      if (!allowed()) return null;
      if (entry.path !== source || app.vault.getAbstractFileByPath(source) !== entry || stamp(entry) !== version) throw changed();
      const path = root.name + source.slice(original.length);
      if (entry instanceof TFolder) {
        await zip.add(path + '/', undefined, {directory:true, useWebWorkers:false});
      } else {
        const raw = draft ?? await app.vault.read(entry);
        if (!allowed()) return null;
        if (entry.path !== source || stamp(entry) !== version || root.path !== original) throw changed();
        const content = entry.extension === 'md' ? bundle.sheet(entry, raw, original) : raw;
        reserve(new TextEncoder().encode(content).length);
        await zip.add(path, new TextReader(content), {useWebWorkers:false});
      }
    }
    if (!allowed()) return null;
    checkCurrent();
    if (root.path !== original || app.vault.getAbstractFileByPath(original) !== root) throw changed();
    if (!await bundle.appendAssets(zip, root.name + '/' + ASSETS_FOLDER + '/shared/', allowed, (name,size) => {
      if (!projectMedia(name)) throw new Error(t('有附件无法随项目导入，未共享副本。','One or more attachments can’t be imported with the project. No copy was shared.'));
      reserve(size);
    })) return null;
  } finally {
    result = await zip.close();
  }
  if (!allowed()) return null;
  // Exercise the importer against the actual archive without retaining a
  // second copy of all attachment bytes or touching the destination vault.
  if (!await readProjectCopy(result, allowed, t, true)) return null;
  const data = await result.arrayBuffer();
  if (!allowed()) return null;
  // A sheet may have moved into Trash while a later image was read.
  checkCurrent();
  return {data, native, omitted, missing:bundle.missing.size, checkCurrent};
}
