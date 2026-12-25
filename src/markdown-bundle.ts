import { type App, TFile, stringifyYaml } from 'obsidian';
import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js';
import { historyFolder } from './storage-profile';
import { changeBoundary, stamp } from './removal-plan';
import { attachmentKind, localAttachmentPath } from './attachments';
import { ASSETS_FOLDER, EXPORTS_FOLDER, MIGRATION_FOLDER, PROP_ATTACHMENTS } from './constants';
import type { Translator } from './modals/prompts';
import { mediaPaths, propertiesOf, resolveMedia } from './sheet-model';
import { basename, dirname, extension, joinPath, relativePath, isEscaped, mapMarkdownProse, sanitizeName, stripFrontmatter, withoutExtension } from './utils';

const privateFolders = new Set([EXPORTS_FOLDER, MIGRATION_FOLDER, '_backups', '_ulixes import', '_odyssey import', '_trash']);
export function privateProjectFolder(name: string): boolean {
  return name.startsWith('.') || privateFolders.has(name.toLowerCase());
}

const documents = new Set(['md', 'canvas', 'base']);
const remote = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\?)/i;
const label = (text: string) => text.replace(/[\\[\]]/g, '\\$&');
const uri = (name: string) => encodeURIComponent(name).replace(/\(/g, '%28').replace(/\)/g, '%29');

// A component, never a path supplied by the document. Avoid collisions on
// case-insensitive volumes and names that cannot be extracted on Windows.
function portableName(name: string): string {
  let clean = Array.from(sanitizeName(name, 'file')).slice(0, 55).join('');
  if (/^(?:con|aux|prn|nul|com\d|lpt\d)(?:\.|$)/i.test(clean)) clean = '_' + clean;
  return clean;
}

function decode(path: string): string {
  try { return decodeURIComponent(path); } catch { return path; }
}

// Markdown destinations (including Obsidian's <filenames with spaces>),
// Wiki embeds/links, reference definitions and image tags. Never recurse
// through linked notes, metadata, or unrelated files in an attachment folder.
const references = new RegExp([
  /(?<embed>!?)\[\[(?<wiki>[^\]\n]+)\]\]/.source,
  /(?<bang>!?)\[(?<alt>(?:\\.|[^\]\\])*)\]\(\s*(?<md><[^>]+>|(?:\\.|[^()\s\\]|\((?:\\.|[^()\\])*\))+)(?<title>[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/.source,
  /(?<bareBang>!?)\[(?<bareAlt>[^\]]*)\]\((?<bare>[^()\s]+[ \t][^()\n]+?\.\w{1,12})\)/.source,
  /(?<definition>^ {0,3}\[[^\]]+\]:\s*)(?<ref><[^>]+>|\S+)/.source,
  /(?<html><img\b[^>]*?\ssrc\s*=\s*)(?<quote>["'])(?<src>[^"']+)\k<quote>/.source,
].join('|'), 'gi');

function eligible(file: TFile): boolean {
  return !documents.has(file.extension.toLowerCase()) && !file.path.split('/').some(p => p.startsWith('.'));
}

export class MarkdownBundle {
  private readonly changedSinceStart = changeBoundary();
  private readonly assets = new Map<string, {file: TFile; name: string; version: string}>();
  private readonly names = new Set<string>();
  readonly missing = new Set<string>();

  constructor(private readonly app: App, private readonly t: Translator) {}

  get hasAssets(): boolean { return this.assets.size > 0; }

  private add(file: TFile): string {
    if (this.changedSinceStart(file)) {
      throw new Error(this.t('附件已移动或更改，请重新导出。', 'An attachment moved or changed. Please export again.'));
    }
    const known = this.assets.get(file.path);
    if (known) return 'assets/' + uri(known.name);
    const base = portableName(withoutExtension(file.name));
    const ext = file.extension ? '.' + portableName(file.extension) : '';
    let name = base + ext;
    for (let i = 2; this.names.has(name.toLowerCase()); i++) name = base + '-' + i + ext;
    this.names.add(name.toLowerCase());
    this.assets.set(file.path, {file, name, version: stamp(file)});
    return 'assets/' + uri(name);
  }

  private resolve(source: TFile, target: string, wiki: boolean): TFile | null {
    if (!target || remote.test(target) || target.includes('\\')) return null;
    const path = localAttachmentPath(source, target);
    if (!path || documents.has(extension(target))) return null;
    const lookup = () => this.app.metadataCache.getFirstLinkpathDest(target, source.path);
    const exact = () => this.app.vault.getAbstractFileByPath(path);
    // A cached basename match must never replace an explicit relative path.
    // A top-level sheet in an editable project has no ../ prefix.
    const explicit = /^(?:\.{1,2}\/|\/)/.test(target) || target.startsWith(ASSETS_FOLDER + '/shared/');
    const file = explicit ? exact() : target.includes('/')
      ? (wiki ? this.app.vault.getAbstractFileByPath(target) ?? exact() : exact() ?? this.app.vault.getAbstractFileByPath(target))
      : wiki ? lookup() ?? exact() : exact() ?? lookup();
    if (!(file instanceof TFile)) {
      if (extension(target)) this.missing.add(target);
      return null;
    }
    return eligible(file) ? file : null;
  }

  // Project sharing preserves each sheet's frontmatter and Obsidian embeds.
  // A portable _assets ID lets resolveMedia find the files after a project move.
  sheet(source: TFile, raw: string, editableRoot?: string): string {
    const portable = (file: TFile): string => {
      const link = this.add(file);
      if (!editableRoot) return link;
      const name = this.assets.get(file.path)!.name;
      return relativePath(dirname(source.path), joinPath(editableRoot, ASSETS_FOLDER, 'shared', name));
    };
    const permitted = (file: TFile) => {
      const parts = file.path.split('/');
      if (parts[0]?.toLowerCase() === historyFolder.toLowerCase() || parts.some(privateProjectFolder)) return false;
      // An ordinary chapter can be named Trash. Never follow a reference
      // through an unrelated trash location, or into the project bin.
      const local = editableRoot && file.path.startsWith(editableRoot + '/');
      return local ? !file.path.slice(editableRoot.length + 1).toLowerCase().startsWith('extras/trash/')
        : !parts.some(p => p.toLowerCase() === 'trash');
    };
    const original = stripFrontmatter(raw);
    const linked = new Set<string>();
    const body = mapMarkdownProse(original, text => text.replace(references,
      (whole, ...args) => {
        const {embed, wiki, bang, alt, md, bare, bareBang, bareAlt, title, definition, ref, html, quote, src} =
          args[args.length - 1] as Record<string, string>;
        const offset: unknown = args[args.length - 3];
        if (typeof offset !== 'number' || isEscaped(text, offset)) return whole;
        const [path, alias] = wiki !== undefined ? wiki.split('|', 2) : [md ?? bare ?? ref ?? src];
        const target = (path ?? '').trim().replace(/^<|>$/g, '');
        if (remote.test(target)) return whole;
        const suffix = target.match(/[?#].*$/)?.[0] ?? '';
        const file = this.resolve(source, decode(target.slice(0, target.length - suffix.length)
          .replace(/\\([() ])/g, '$1')), wiki !== undefined);
        if (!file) return whole;
        if (!permitted(file)) { this.missing.add(file.path); return whole; }
        linked.add(file.path);
        const pathInPackage = portable(file);
        if (editableRoot && wiki !== undefined) {
          return (embed ?? '') + '[[' + pathInPackage + suffix + (alias === undefined ? '' : '|' + alias) + ']]';
        }
        const link = (editableRoot ? pathInPackage.split('/').map(uri).join('/') : pathInPackage) + suffix;
        if (html) return html + quote + link + quote;
        if (definition) return definition + link;
        const image = (embed || bang || bareBang) && attachmentKind(file.extension.toLowerCase()) === 'image';
        const caption = alias && !/^\d+(?:x\d+)?$/.test(alias) ? alias : file.name;
        const titleText = wiki !== undefined ? label(caption) : alt || bareAlt || (image ? '' : label(file.name));
        return (image ? '!' : '') + '[' + titleText + '](' + link + (title ?? '') + ')';
      }));
    const extra: string[] = [];
    const props = raw.includes(PROP_ATTACHMENTS) ? propertiesOf(raw) : null;
    const attachments = mediaPaths(props?.[PROP_ATTACHMENTS]);
    if (editableRoot) {
      let header = raw.slice(0, raw.length - original.length);
      if (props && attachments.length) {
        const paths = attachments.map(path => {
          const file = resolveMedia(this.app, source, path);
          if (!file || !eligible(file) || !permitted(file)) { this.missing.add(path); return path; }
          this.add(file);
          return joinPath(basename(editableRoot), ASSETS_FOLDER, 'shared', this.assets.get(file.path)!.name);
        });
        header = '---\n' + stringifyYaml({...props, [PROP_ATTACHMENTS]: paths}).trimEnd() + '\n---\n';
      }
      return header + body;
    }
    for (const path of attachments) {
      const file = resolveMedia(this.app, source, path);
      if (!file || !permitted(file)) { this.missing.add(path); continue; }
      if (linked.has(file.path) || !eligible(file)) continue;
      linked.add(file.path);
      extra.push('- [' + label(file.name) + '](' + this.add(file) + ')');
    }
    if (!extra.length) return body;
    return [body.trimEnd(), '## ' + this.t('附件', 'Attachments'), extra.join('\n')].filter(Boolean).join('\n\n');
  }

  // Read binaries only after the save dialog. Store already-compressed media
  // without recompression or worker requirements in the mobile WebView.
  async archive(filename: string, body: string, allowed: () => boolean): Promise<Uint8Array | null> {
    if (!allowed()) return null;
    // Uint8ArrayWriter copies the entire accumulated ZIP on every chunk.
    const zip = new ZipWriter(new BlobWriter('application/zip'), {level: 0});
    let result: Blob;
    try {
      await zip.add(portableName(withoutExtension(filename)) + '.md', new TextReader(body), {useWebWorkers: false});
      if (!await this.appendAssets(zip, 'assets/', allowed)) return null;
    } finally {
      result = await zip.close();
    }
    if (!allowed()) return null;
    const bytes = new Uint8Array(await result.arrayBuffer());
    if (!allowed()) return null;
    this.checkAssets();
    return bytes;
  }

  private checkAsset(path: string, file: TFile, version: string): void {
    if (file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file || stamp(file) !== version) {
      throw new Error(this.t('附件已移动或更改，请重新导出。', 'An attachment moved or changed. Please export again.'));
    }
  }

  checkAssets(): void {
    for (const [path, {file, version}] of this.assets) this.checkAsset(path, file, version);
  }

  async appendAssets(zip: ZipWriter<Blob>, prefix: string, allowed: () => boolean,
    preflight?: (name:string, size:number) => void): Promise<boolean> {
    for (const [path, {file, name, version}] of this.assets) {
      if (!allowed()) return false;
      this.checkAsset(path, file, version);
      preflight?.(name,file.stat.size);
      const data = await this.app.vault.readBinary(file);
      if (!allowed()) return false;
      this.checkAsset(path, file, version);
      await zip.add(prefix + name, new Uint8ArrayReader(new Uint8Array(data)), {useWebWorkers: false});
    }
    return allowed();
  }
}
