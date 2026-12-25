import { clearImportValue } from './import-properties';
import { isObjectRecord } from './record';
import { type App, getFrontMatterInfo, parseYaml, stringifyYaml, TFile } from 'obsidian';
import {
  ASSETS_FOLDER, PROP_ATTACHMENTS, PROP_ID, PROP_IMPORT_HASH, PROP_IMPORT_SOURCE, PROP_IMPORTED_AT, PROP_PINNED,
  PROP_SOURCE_CONTENT_HASH, PROP_SOURCE_ID, PROP_SOURCE_PATH,
} from './constants';
import { FRONTMATTER_RE, createWriterId, dirname, joinPath, relativePath, stripFrontmatter } from './utils';

export const SHEET_VERSION = 'odyssey-sheet-version';
export const SHEET_NAMING = 'odyssey-naming';
export const MODEL_VERSION = 1;
export const BODY_HASH = 'odyssey-import-body-sha256';
export type Properties = Record<string, unknown>;

export function propertiesOf(text: string): Properties | null {
  const info = getFrontMatterInfo(text);
  if (!info.exists) return null;
  const data: unknown = parseYaml(info.frontmatter);
  return data && typeof data === 'object' && !Array.isArray(data) ? data as Properties : null;
}

export function sheetId(value: unknown): string | null {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : null;
}

export function newIdentity(id = createWriterId()): Record<string, string | number> {
  if (!sheetId(id)) throw new Error('Invalid sheet ID');
  return { [PROP_ID]: id, [SHEET_VERSION]: MODEL_VERSION };
}

// Copies share the immutable originals. Their membership lists are independent,
// and a copy must never compete with the original for a Ulysses source ID.
export function identifyCopy(properties: Properties): void {
  Object.assign(properties, newIdentity());
  for (const key of [PROP_SOURCE_ID, PROP_SOURCE_CONTENT_HASH, PROP_SOURCE_PATH,
    PROP_IMPORT_HASH, PROP_IMPORT_SOURCE, PROP_IMPORTED_AT]) clearImportValue(properties, key);
  for (const key of [BODY_HASH, SHEET_NAMING, PROP_PINNED]) delete properties[key];
}

// Publish only a finished copy. Sync must never see the original ID or
// race a second metadata write. Keep blank lines and indentation in the body.
export function copyMarkdown(text: string, prepare: (properties: Properties, body: string) => string): string {
  const header = FRONTMATTER_RE.exec(text)?.[0];
  let properties: Properties = {};
  if (header) {
    const yaml = header.split(/\r?\n/);
    if (yaml[yaml.length - 1] === '') yaml.pop();
    const metadata = yaml.slice(1, -1).join('\n');
    const parsed: unknown = parseYaml(metadata);
    if (isObjectRecord(parsed)) properties = parsed;
    else if (metadata.split('\n').some(line => !/^\s*(?:#.*)?$/.test(line))) {
      throw new Error('无法解析文稿属性，已停止复制。');
    }
  }
  identifyCopy(properties);
  const body = prepare(properties, header ? text.slice(header.length) : text.replace(/^\uFEFF/u, ''));
  return '---\n' + stringifyYaml(properties).trimEnd() + '\n---\n' + body;
}

export function mediaPaths(value: unknown): string[] {
  if (value == null) return [];
  const paths = Array.isArray(value) ? value : [value];
  if (!paths.every(path => typeof path === 'string' && path.trim())) throw new Error('Invalid odyssey-attachments');
  return [...new Set(paths as string[])];
}

export function attachPaths(properties: Properties, paths: string[]): void {
  if (paths.length) properties[PROP_ATTACHMENTS] = [...new Set([...mediaPaths(properties[PROP_ATTACHMENTS]), ...paths])];
}

export function mediaFolder(root: string, id: string): string {
  if (!sheetId(id)) throw new Error('Invalid sheet ID');
  return joinPath(root, ASSETS_FOLDER, id);
}

// Store a relative destination, never the current library or project name.
export function mediaReference(sourceFolder: string, target: string): string {
  const ref = relativePath(sourceFolder, target);
  return ref.startsWith('_assets/') ? './' + ref : ref;
}

// A sheet may move to a deeper group. Look for the complete managed asset
// suffix at an ancestor, never a filename match in a different project.
function relativeMedia(app: App, source: TFile, path: string): TFile | null {
  const match = /^(\.\/|(?:\.\.\/)+)(_assets\/.+)$/.exec(path);
  if (!match) return null;
  const suffix = match[2]!;
  const parts = suffix.split('/');
  if (parts.some(p => !p || p === '..' || p === '.' || p.includes('\\'))) return null;
  let expected = dirname(source.path);
  for (const step of match[1]!.split('/')) if (step === '..') expected = dirname(expected);
  let candidate: TFile | null = null;
  for (let folder = dirname(source.path); folder; folder = dirname(folder)) {
    if (folder !== expected && (parts.length < 3 || !sheetId(parts[1]) || parts[1] === 'shared')) continue;
    const file = app.vault.getAbstractFileByPath(joinPath(folder, suffix));
    if (!(file instanceof TFile)) continue;
    if (candidate && candidate !== file) return null;
    candidate = file;
  }
  return candidate;
}

export function resolveMedia(app: App, source: TFile, path: string): TFile | null {
  if (path.startsWith('./') || path.startsWith('../')) return relativeMedia(app, source, path);
  const direct = app.vault.getAbstractFileByPath(path);
  // Prefer the unpacked ZIP's own media over a same-named vault-root project.
  const portable = /^[^/]+\/_assets\/shared\/[^/]+$/.test(path);
  if (direct instanceof TFile && !portable) return direct;
  const offset = path.lastIndexOf('/_assets/');
  if (offset < 0) return null;
  const suffix = path.slice(offset + 1);
  const parts = suffix.split('/');
  if (parts.length < 3 || !sheetId(parts[1]) || parts.some(p => !p || p === '..' || p === '.')) return null;
  for (let folder = dirname(source.path); folder; folder = dirname(folder)) {
    const moved = app.vault.getAbstractFileByPath(joinPath(folder, suffix));
    if (moved instanceof TFile) return moved;
  }
  // A portable reference only belongs to the source project. If its
  // copy is unavailable, a vault-root namesake can be somebody else's file.
  return null;
}

export async function sha256Text(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function bodyFingerprint(text: string): Promise<string> {
  return sha256Text(stripFrontmatter(text).replace(/\r\n/g, '\n'));
}
