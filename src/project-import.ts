import { clearImportValue } from './import-properties';
import { BlobReader, ZipReader, Uint8ArrayWriter } from '@zip.js/zip.js';
import { Platform, TFolder, stringifyYaml, type Vault } from 'obsidian';
import { ASSETS_FOLDER, PROJECT_ARCHIVE_FOLDER, PROP_PROJECT_SOURCE_ID, PROP_PINNED } from './constants';
import { privateProjectFolder } from './markdown-bundle';
import type { Translator } from './modals/prompts';
import { propertiesOf, identifyCopy } from './sheet-model';
import { dirname, FRONTMATTER_RE, joinPath } from './utils';

interface ProjectEntry { path: string; data?: ArrayBuffer }
interface ProjectCopy { name: string; entries: ProjectEntry[]; sheets: number; assets: number }

const media = /\.(?:png|jpe?g|gif|webp|avif|heic|bmp|tiff?|pdf|mp3|m4a|aac|wav|ogg|flac|mp4|mov|webm|mkv|m4v|docx|xlsx|pptx|txt|csv|rtf)$/i;
const invalid = (name: string) => !name || name.startsWith('.') || name.trim() !== name || name.endsWith('.')
  || /[\\:*?"<>|\u202a-\u202e\u2066-\u2069]/.test(name) || /[^\u0020-\u007e\u0080-\uffff]/.test(name)
  || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name);

function copySheet(bytes: Uint8Array): Uint8Array {
  const text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const header = FRONTMATTER_RE.exec(text)?.[0];
  if (!header) return bytes;
  if (!/(?:writer-id|ulysses-|ulixes-|odyssey-naming)/i.test(header)) return bytes;
  const props = propertiesOf(text);
  if (!props) throw new Error('Invalid sheet metadata');
  const pin = props[PROP_PINNED];
  identifyCopy(props);
  clearImportValue(props, PROP_PROJECT_SOURCE_ID);
  if (pin !== undefined) props[PROP_PINNED] = pin;
  return new TextEncoder().encode('---\n'+stringifyYaml(props).trimEnd()+'\n---\n'+text.slice(header.length));
}

// Accept the stored, single-root layout emitted by Share Project. Validate
// all paths and CRCs before asking to create a single vault entry.
export const projectCopyLimit = () => (Platform.isMobile ? 64 : 256) * 1024 * 1024;
export const projectMedia = (path:string) => media.test(path);
export async function readProjectCopy(blob: Blob, allowed: () => boolean, t: Translator, validateOnly = false): Promise<ProjectCopy | null> {
  const limit = projectCopyLimit();
  const tooLarge = () => new Error(t('项目包过大，请在电脑上手动解压。','Project ZIP too large. Extract it manually on desktop.'));
  const bad = () => new Error(t('项目包损坏或不符合 Ulixes 共享格式。未写入文件。',
    'Invalid or unsupported Ulixes project ZIP. No files were written.'));
  if (blob.size > limit) throw tooLarge();
  if (!allowed()) return null;
  const reader = new ZipReader(new BlobReader(blob), {useWebWorkers:false});
  const entries: ProjectEntry[] = [];
  const seen = new Set<string>(), folders = new Set<string>();
  let name = '', total = 0, sheets = 0, assets = 0;
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      if (!allowed()) return null;
      if (seen.size >= 10000 || (total += entry.uncompressedSize) > limit) throw tooLarge();
      if (entry.encrypted || entry.compressionMethod !== 0 || entry.compressedSize !== entry.uncompressedSize
        || (entry.externalFileAttributes >>> 16 & 0xf000) === 0xa000) throw bad();
      const path = entry.filename.replace(/\/$/, '');
      const parts = path.split('/');
      const key = path.normalize('NFC').toLowerCase();
      if (entry.directory !== entry.filename.endsWith('/') || parts.some(invalid) || parts.length > 64
        || seen.has(key) || path.length > 1024 || entry.directory && entry.uncompressedSize !== 0) throw bad();
      seen.add(key);
      if (!name) {
        if (!entry.directory || parts.length !== 1 || key === PROJECT_ARCHIVE_FOLDER.toLowerCase()
          || privateProjectFolder(path) || key === ASSETS_FOLDER) throw bad();
        name = path;
      } else if (parts[0] !== name || parts.length < 2) throw bad();
      const asset = parts[1] === ASSETS_FOLDER;
      const trash = entry.directory && path === name + '/Extras/Trash';
      if (!trash && parts[1]?.toLowerCase() === 'extras' && parts[2]?.toLowerCase() === 'trash') throw bad();
      if (asset) {
        if (entry.directory || parts.length !== 4 || parts[2] !== 'shared' || !media.test(path)) {
          throw new Error(t('包内有不支持的附件，请在电脑上手动解压。','Unsupported attachment. Extract manually on desktop.'));
        }
        folders.add(name+'/'+ASSETS_FOLDER);
        folders.add(dirname(path));
        assets++;
      } else {
        if (!trash && parts.slice(1).some(p => privateProjectFolder(p) || p.toLowerCase() === ASSETS_FOLDER)) throw bad();
        if (parts.length > 1 && !folders.has(dirname(path))) throw bad();
        if (entry.directory) folders.add(path);
        else if (!/\.(?:md|base|canvas)$/.test(path)) throw bad();
      }
      if (entry.directory) continue;
      if (!entry.getData) throw bad();
      let bytes: Uint8Array;
      try {
        bytes = await entry.getData(new Uint8ArrayWriter(),{checkSignature:true,useWebWorkers:false});
        if (bytes.length !== entry.uncompressedSize) throw bad();
        if (path.endsWith('.md')) { bytes = copySheet(bytes); sheets++; }
      } catch { throw bad(); }
      entries.push(validateOnly ? {path} : {path,data:bytes.slice().buffer});
    }
  } finally {
    await reader.close();
  }
  if (!name || entries.length + folders.size > 10000) throw bad();
  return allowed() ? {name,entries:[...Array.from(folders,path=>({path})),...entries],sheets,assets} : null;
}

// Never merge, overwrite, or recursively clean up after an interrupted import.
// A device may have added its own work to a newly created folder.
export async function createProjectCopy(vault: Vault, parent: TFolder, copy: ProjectCopy,
  allowed: () => boolean, t: Translator): Promise<void> {
  const root = parent.path;
  const created = new Map<string,TFolder>([[root,parent]]);
  const destination = joinPath(root,copy.name);
  const conflict = () => new Error(t('目标已存在或已变化，请检查项目文件夹。','Destination exists or changed. Check the project folder.'));
  try {
    for (const {path,data} of copy.entries) {
      const target = joinPath(root,path);
      const check = () => {
        if (!allowed() || parent.path !== root || vault.getAbstractFileByPath(root) !== parent
          || vault.getAbstractFileByPath(target) || !created.has(dirname(target))
          || vault.getAbstractFileByPath(dirname(target)) !== created.get(dirname(target))
          || (target !== destination && vault.getAbstractFileByPath(destination) !== created.get(destination))) throw conflict();
      };
      check();
      if (await vault.adapter.exists(target)) throw conflict();
      check();
      if (data) await vault.createBinary(target,data);
      else created.set(target,await vault.createFolder(target));
    }
  } catch (error) {
    if (created.size === 1) throw error;
    throw new Error(t('导入中断，已保留部分副本，请检查 '+destination,'Import interrupted. Check the partial copy at '+destination));
  }
}
