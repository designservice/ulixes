export function isNativeFile(file: { extension: string }): boolean {
  return /^(base|canvas)$/i.test(file.extension);
}

export function isLibraryDocument(file: { extension: string }): boolean {
  return file.extension.toLowerCase() === 'md' || isNativeFile(file);
}

// Keep the closing delimiter identical in previews, exports and search.
// The optional header body is lazy so an empty header ends on line two.
export const FRONTMATTER_RE = /^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)??(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/u;
const CJK_RUN_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const WORD_RE = /\p{N}+(?:[.,]\p{N}+)+|[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu;

export function stripFrontmatter(markdown: string): string {
  const header = FRONTMATTER_RE.exec(markdown);
  return header ? markdown.slice(header[0].length).replace(/^(?:[ \t]*\r?\n)+/, '') : markdown;
}

/** Shared by the Sheet list and filename tracking. Call only on the first nonblank body line. */
export function isSheetHeading(line: string): boolean {
  return /^ {0,3}#[ \t]+\S/u.test(line) && !/^ *#[ \t]+#+[ \t]*$/u.test(line);
}

export function combineMarkdownBodies(bodies: string[]): string {
  return bodies
    .filter((body) => body.trim().length > 0)
    .map((body) => body
      .replace(/^(?:[\t ]*\r?\n)+/, '')
      .replace(/(?:\r?\n[\t ]*)+$/, ''))
    .join('\n\n');
}

export function countWords(markdown: string): number {
  return countBodyWords(stripFrontmatter(markdown));
}

// Sheet snapshots already hold the body. Never strip a second apparent
// frontmatter block from the user's prose when counting on demand.
export function countBodyWords(body: string): number {
  let text = body
    .replace(/<!--[^]*?-->/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, '$2')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_match, target: string, alias?: string) => alias ?? target)
    .replace(/https?:\/\/\S+/g, ' ')
    .normalize('NFKC');

  // Replace a whole CJK run at once, counting Unicode code points (including
  // supplementary Han). Avoid a match array per character or per word.
  let cjk = 0;
  text = text.replace(CJK_RUN_RE, run => {
    cjk += run.length;
    // Only supplementary characters occupy two UTF-16 code units.
    if (/[\uD800-\uDBFF]/.test(run)) {
      for (let i = 0; i < run.length; i++) {
        const unit = run.charCodeAt(i);
        if (unit >= 0xd800 && unit <= 0xdbff) cjk--;
      }
    }
    return ' ';
  });
  let words = 0;
  while (WORD_RE.test(text)) words++;
  return cjk + words;
}

const counts = new Intl.NumberFormat('zh-CN');

export function formatCount(value: number): string {
  return counts.format(Math.max(0, Math.round(value)));
}

export function sanitizeName(value: string, fallback = '未命名'): string {
  const sanitized = value
    .normalize('NFC')
    .replace(/[\\/:：*?"<>|]|[^\u0020-\uffff]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, 120)
    .trim();
  return sanitized || fallback;
}

export function joinPath(...parts: string[]): string {
  const joined = parts
    .filter(Boolean)
    .join('/')
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/');
  return joined.replace(/^\//, '').replace(/\/$/, '');
}

export function dirname(path: string): string {
  const normalized = joinPath(path);
  const index = normalized.lastIndexOf('/');
  return index === -1 ? '' : normalized.slice(0, index);
}

export function basename(path: string): string {
  const normalized = joinPath(path);
  return normalized.slice(normalized.lastIndexOf('/') + 1);
}

export function extension(path: string): string {
  const name = basename(path);
  const index = name.lastIndexOf('.');
  return index <= 0 ? '' : name.slice(index + 1).toLowerCase();
}

export function withoutExtension(path: string): string {
  const name = basename(path);
  const ext = extension(name);
  return ext ? name.slice(0, -(ext.length + 1)) : name;
}

export function isWithinPath(path: string, parent: string): boolean {
  const child = joinPath(path);
  const root = joinPath(parent);
  return child === root || child.startsWith(`${root}/`);
}

export function relativePath(fromFolder: string, toPath: string): string {
  const from = joinPath(fromFolder).split('/').filter(Boolean);
  const to = joinPath(toPath).split('/').filter(Boolean);
  let shared = 0;
  while (shared < from.length && shared < to.length && from[shared] === to[shared]) {
    shared += 1;
  }
  const up = new Array<string>(from.length - shared).fill('..');
  return [...up, ...to.slice(shared)].join('/') || '.';
}

export function rewriteRelativeMarkdownLinks(
  markdown: string,
  sourceFolder: string,
  destinationFolder: string,
): string {
  return mapMarkdownProse(markdown, text => rewriteLinksInText(text, sourceFolder, destinationFolder));
}

// Share the same code-span and fence boundaries across export and relocation.
export function mapMarkdownProse(markdown: string, map: (text: string) => string): string {
  const parts = markdown.split(/(\r?\n)/);
  const state: MarkdownRewriteState = {
    fenceCharacter: null,
    fenceLength: 0,
    inlineCodeTicks: null,
  };
  for (let index = 0; index < parts.length; index += 2) {
    parts[index] = rewriteMarkdownLine(parts[index] ?? '', map, state);
  }
  return parts.join('');
}

interface MarkdownRewriteState {
  fenceCharacter: '`' | '~' | null;
  fenceLength: number;
  inlineCodeTicks: number | null;
}

const INLINE_MARKDOWN_LINK_RE = /(!?\[(?:\\.|[^\]\\])*\]\()(<(?:\\.|[^>\\])*>|(?:\\.|[^\s()\\])+)([ \t]+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^)\\])*\)))?(\))/g;

function rewriteMarkdownLine(
  line: string,
  map: (text: string) => string,
  state: MarkdownRewriteState,
): string {
  if (state.fenceCharacter) {
    const closing = state.fenceCharacter === '`'
      ? line.match(/^ {0,3}(`{3,})[ \t]*$/)
      : line.match(/^ {0,3}(~{3,})[ \t]*$/);
    if ((closing?.[1]?.length ?? 0) >= state.fenceLength) {
      state.fenceCharacter = null;
      state.fenceLength = 0;
    }
    return line;
  }

  if (state.inlineCodeTicks === null) {
    const opening = line.match(/^ {0,3}(`{3,}|~{3,})/);
    const run = opening?.[1];
    if (run) {
      state.fenceCharacter = run[0] as '`' | '~';
      state.fenceLength = run.length;
      return line;
    }
  }

  let result = '';
  let cursor = 0;
  let searchFrom = 0;
  while (searchFrom < line.length) {
    const run = nextBacktickRun(line, searchFrom);
    if (!run) break;

    if (state.inlineCodeTicks === null) {
      result += map(line.slice(cursor, run.index));
      result += line.slice(run.index, run.end);
      state.inlineCodeTicks = run.length;
    } else {
      result += line.slice(cursor, run.end);
      if (run.length === state.inlineCodeTicks) state.inlineCodeTicks = null;
    }
    cursor = run.end;
    searchFrom = run.end;
  }
  result += state.inlineCodeTicks === null
    ? map(line.slice(cursor))
    : line.slice(cursor);
  return result;
}

function nextBacktickRun(line: string, start: number): { index: number; end: number; length: number } | null {
  let index = line.indexOf('`', start);
  while (index >= 0 && isEscaped(line, index)) index = line.indexOf('`', index + 1);
  if (index < 0) return null;
  let end = index + 1;
  while (line[end] === '`') end += 1;
  return { index, end, length: end - index };
}

function rewriteLinksInText(text: string, sourceFolder: string, destinationFolder: string): string {
  INLINE_MARKDOWN_LINK_RE.lastIndex = 0;
  let result = '';
  let cursor = 0;
  for (let match = INLINE_MARKDOWN_LINK_RE.exec(text); match; match = INLINE_MARKDOWN_LINK_RE.exec(text)) {
    const whole = match[0];
    const index = match.index;
    result += text.slice(cursor, index);
    if (isEscaped(text, index)) {
      result += whole;
    } else {
      const prefix = match[1] ?? '';
      const target = match[2] ?? '';
      const title = match[3] ?? '';
      const close = match[4] ?? ')';
      result += `${prefix}${rewriteLinkTarget(target, sourceFolder, destinationFolder)}${title}${close}`;
    }
    cursor = index + whole.length;
  }
  return result + text.slice(cursor);
}

function rewriteLinkTarget(targetToken: string, sourceFolder: string, destinationFolder: string): string {
  const angled = targetToken.startsWith('<') && targetToken.endsWith('>');
  const target = angled ? targetToken.slice(1, -1) : targetToken;
  if (!target || /^(?:[a-z][a-z0-9+.-]*:|#|\?|\/)/i.test(target)) return targetToken;

  const queryIndex = target.indexOf('?');
  const fragmentIndex = target.indexOf('#');
  const suffixIndex = queryIndex < 0
    ? fragmentIndex
    : fragmentIndex < 0
      ? queryIndex
      : Math.min(queryIndex, fragmentIndex);
  const path = suffixIndex < 0 ? target : target.slice(0, suffixIndex);
  const suffix = suffixIndex < 0 ? '' : target.slice(suffixIndex);
  if (!path) return targetToken;

  const decoded = safeDecodeUri(path);
  const absoluteTarget = resolvePath(sourceFolder, decoded);
  const rewritten = `${encodeURI(relativePath(destinationFolder, absoluteTarget))}${suffix}`;
  return angled ? `<${rewritten}>` : rewritten;
}

export function isEscaped(value: string, index: number): boolean {
  let slashCount = 0;
  for (let cursor = index - 1; cursor >= 0 && value[cursor] === '\\'; cursor -= 1) slashCount += 1;
  return slashCount % 2 === 1;
}

function resolvePath(base: string, relative: string): string {
  const parts = [...joinPath(base).split('/').filter(Boolean)];
  for (const part of relative.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

function safeDecodeUri(value: string): string {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}

export function yamlValue(value: string | number | boolean): string {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

export function frontmatter(entries: Record<string, string | number | boolean | undefined>): string {
  const lines = Object.entries(entries)
    .filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined)
    .map(([key, value]) => `${key}: ${yamlValue(value)}`);
  return `---\n${lines.join('\n')}\n---\n`;
}

export function createWriterId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `writer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function timestampForPath(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

// Invalid edits must never silently clear a previously saved goal.
export function parseGoalInput(input: string): number | null {
  const text = input.trim().replace(/[０-９]/g, c => String(c.charCodeAt(0) - 0xff10)).replace(/，/g, ',');
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text)) return null;
  const value = Number(text.replace(/,/g, ''));
  return Number.isSafeInteger(value) ? value : null;
}

export function clampGoal(value: unknown): number {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.round(number)) : 0;
}

export function orderBetween(previous?: number, next?: number): number | null {
  if (previous === undefined && next === undefined) return 1000;
  if (previous !== undefined && !isPositiveSafeInteger(previous)) return null;
  if (next !== undefined && !isPositiveSafeInteger(next)) return null;
  if (previous === undefined && next !== undefined) {
    const candidate = next - 1000;
    return isPositiveSafeInteger(candidate) ? candidate : null;
  }
  if (previous !== undefined && next === undefined) {
    const candidate = previous + 1000;
    return isPositiveSafeInteger(candidate) ? candidate : null;
  }
  if (previous === undefined || next === undefined || next - previous <= 1) return null;
  const candidate = previous + Math.floor((next - previous) / 2);
  return isPositiveSafeInteger(candidate) ? candidate : null;
}

function isPositiveSafeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

export function needsPortableOrderBackfill(values: unknown[]): boolean {
  const seen = new Set<number>();
  for (const value of values) {
    const number = typeof value === 'number' ? value : Number(value);
    if ((typeof value !== 'number' && !(typeof value === 'string' && value.trim()))
      || !Number.isSafeInteger(number) || seen.has(number)) return true;
    seen.add(number);
  }
  return false;
}
