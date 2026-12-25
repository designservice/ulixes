import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { XMLParser } from 'fast-xml-parser';
import { SyntaxValidator } from 'fast-xml-validator';

export type UlyssesThemeModeName = 'light' | 'dark';

export interface UlyssesThemeTones {
	tag: number | null;
	text: number | null;
	highlight: number | null;
}

/**
 * A resolved Ulysses markup style.
 *
 * Ulysses stores three colour slots for every markup definition: the markup
 * tag, the tagged text, and the current-line highlight. A missing text colour
 * means "use the editor foreground", so `text` is always a usable CSS colour.
 * The proprietary tone offsets are retained separately for round-tripping;
 * the colour fields contain the referenced palette colour itself.
 */
export interface UlyssesMarkupStyle {
	tag: string | null;
	text: string;
	highlight: string | null;
	traits: string[];
	size: string | null;
	tones: UlyssesThemeTones;
}

export interface UlyssesHeadingStyles {
	h1: UlyssesMarkupStyle;
	h2: UlyssesMarkupStyle;
	h3: UlyssesMarkupStyle;
	h4: UlyssesMarkupStyle;
	h5: UlyssesMarkupStyle;
	h6: UlyssesMarkupStyle;
}

export interface UlyssesThemeMode {
	background: string;
	foreground: string;
	heading: UlyssesMarkupStyle;
	headings: UlyssesHeadingStyles;
	list: UlyssesMarkupStyle;
	orderedList: UlyssesMarkupStyle;
	blockquote: UlyssesMarkupStyle;
	divider: UlyssesMarkupStyle;
	strong: UlyssesMarkupStyle;
	emphasis: UlyssesMarkupStyle;
	highlight: UlyssesMarkupStyle;
	redact: UlyssesMarkupStyle;
	link: UlyssesMarkupStyle;
	image: UlyssesMarkupStyle;
	video: UlyssesMarkupStyle;
	footnote: UlyssesMarkupStyle;
	annotation: UlyssesMarkupStyle;
	citation: UlyssesMarkupStyle;
	comment: UlyssesMarkupStyle;
	commentBlock: UlyssesMarkupStyle;
	code: UlyssesMarkupStyle;
	codeBlock: UlyssesMarkupStyle;
	rawSource: UlyssesMarkupStyle;
	rawSourceBlock: UlyssesMarkupStyle;
	filename: UlyssesMarkupStyle;
	table: UlyssesMarkupStyle;
	tableOfContents: UlyssesMarkupStyle;
}

export interface UlyssesThemePreset {
	id: string;
	displayName: string;
	sourceVersion: string;
	light: UlyssesThemeMode;
	dark: UlyssesThemeMode;
}

interface XmlNode {
	[key: string]: unknown;
}

interface ResolvedPalette {
	background: string;
	foreground: string;
	accents: string[];
}

interface ResolvedSlot {
	color: string | null;
	tone: number | null;
}

const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 128;
const MAX_THEME_XML_BYTES = 1024 * 1024;

const FALLBACK_PALETTES: Record<UlyssesThemeModeName, ResolvedPalette> = {
	light: {
		background: '#ffffff',
		foreground: '#333333',
		accents: []
	},
	dark: {
		background: '#1e1e1e',
		foreground: '#dddddd',
		accents: []
	}
};

const parser = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: '@_',
	parseAttributeValue: false,
	trimValues: true,
	processEntities: false
});

function asNode(value: unknown): XmlNode | null {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		return null;
	}
	return value as XmlNode;
}

function asNodes(value: unknown): XmlNode[] {
	if (Array.isArray(value)) {
		return value.map(asNode).filter((node): node is XmlNode => node !== null);
	}
	const node = asNode(value);
	return node ? [node] : [];
}

function attribute(node: XmlNode, name: string): string | null {
	const value = node[`@_${name}`];
	if (typeof value === 'string') {
		return value.trim();
	}
	if (typeof value === 'number' || typeof value === 'boolean') {
		return String(value);
	}
	return null;
}

function rgbaValueToCss(value: string | null): string | null {
	if (!value) {
		return null;
	}
	const normalized = value.trim().replace(/^#/, '').toLowerCase();
	if (/^[0-9a-f]{6}$/.test(normalized)) {
		return `#${normalized}`;
	}
	if (!/^[0-9a-f]{8}$/.test(normalized)) {
		return null;
	}

	const red = Number.parseInt(normalized.slice(0, 2), 16);
	const green = Number.parseInt(normalized.slice(2, 4), 16);
	const blue = Number.parseInt(normalized.slice(4, 6), 16);
	const alpha = Number.parseInt(normalized.slice(6, 8), 16);
	if (alpha === 255) {
		return `#${normalized.slice(0, 6)}`;
	}
	const cssAlpha = Number((alpha / 255).toFixed(3));
	return `rgba(${red}, ${green}, ${blue}, ${cssAlpha})`;
}

function parsePalette(node: XmlNode | undefined, mode: UlyssesThemeModeName): ResolvedPalette {
	const fallback = FALLBACK_PALETTES[mode];
	let background = fallback.background;
	let foreground = fallback.foreground;
	const accents: string[] = [];

	for (const colorNode of asNodes(node?.color)) {
		const identifier = attribute(colorNode, 'identifier')?.toLowerCase() ?? null;
		const css = rgbaValueToCss(attribute(colorNode, 'value'));
		if (identifier === 'foreground') {
			foreground = css ?? foreground;
			continue;
		}
		if (identifier === 'background') {
			background = css ?? background;
			continue;
		}
		// Invalid anonymous colours still occupy their 0-based palette position.
		accents.push(css ?? foreground);
	}

	return { background, foreground, accents };
}

function resolveSlot(raw: string | undefined, palette: ResolvedPalette): ResolvedSlot {
	if (!raw?.trim()) {
		return { color: null, tone: null };
	}
	const [rawIndex, rawTone] = raw.split(',', 2).map(value => value.trim());
	const index = Number.parseInt(rawIndex ?? '', 10);
	const parsedTone = Number.parseInt(rawTone ?? '', 10);
	const tone = Number.isFinite(parsedTone) ? parsedTone : null;
	if (!Number.isFinite(index)) {
		return { color: null, tone };
	}
	if (index === 4097) {
		return { color: palette.foreground, tone };
	}
	if (index === 4096) {
		return { color: palette.background, tone };
	}
	if (index < 0 || index >= palette.accents.length) {
		return { color: null, tone };
	}
	return { color: palette.accents[index] ?? null, tone };
}

function parseTraits(raw: string | null): string[] {
	if (!raw) {
		return [];
	}
	return [...new Set(raw
		.split(',')
		.map(trait => trait.trim().toLowerCase())
		.filter(Boolean))];
}

function resolveStyle(
	item: XmlNode | undefined,
	mode: UlyssesThemeModeName,
	palette: ResolvedPalette
): UlyssesMarkupStyle {
	const rawSlots = attribute(item ?? {}, mode === 'light' ? 'colorsLight' : 'colorsDark') ?? '';
	const slots = rawSlots.split(';');
	const tag = resolveSlot(slots[0], palette);
	const text = resolveSlot(slots[1], palette);
	const highlight = resolveSlot(slots[2], palette);
	return {
		tag: tag.color,
		text: text.color ?? palette.foreground,
		highlight: highlight.color,
		traits: parseTraits(attribute(item ?? {}, 'traits')),
		size: attribute(item ?? {}, 'size'),
		tones: {
			tag: tag.tone,
			text: text.tone,
			highlight: highlight.tone
		}
	};
}

function buildMode(
	mode: UlyssesThemeModeName,
	palette: ResolvedPalette,
	items: Map<string, XmlNode>
): UlyssesThemeMode {
	const style = (definition: string): UlyssesMarkupStyle =>
		resolveStyle(items.get(definition), mode, palette);
	const headings: UlyssesHeadingStyles = {
		h1: style('heading1'),
		h2: style('heading2'),
		h3: style('heading3'),
		h4: style('heading4'),
		h5: style('heading5'),
		h6: style('heading6')
	};

	return {
		background: palette.background,
		foreground: palette.foreground,
		heading: headings.h1,
		headings,
		list: style('unorderedList'),
		orderedList: style(items.has('orderedList') ? 'orderedList' : 'unorderedList'),
		blockquote: style('blockquote'),
		divider: style('divider'),
		strong: style('strong'),
		emphasis: style('emph'),
		highlight: style('mark'),
		redact: style('delete'),
		link: style('link'),
		image: style('image'),
		video: style('video'),
		footnote: style('footnote'),
		annotation: style('annotation'),
		citation: style('cite'),
		comment: style('inlineComment'),
		commentBlock: style('comment'),
		code: style('code'),
		codeBlock: style('codeblock'),
		rawSource: style('inlineNative'),
		rawSourceBlock: style('nativeblock'),
		filename: style('filename'),
		table: style('table'),
		tableOfContents: style('tableOfContents')
	};
}

function slugify(value: string): string {
	const slug = value
		.normalize('NFKD')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, '-')
		.replace(/^-+|-+$/g, '');
	return slug || 'imported-theme';
}

function sourceBaseName(file: Blob & { name?: string }): string {
	const name = typeof file.name === 'string' ? file.name.trim() : '';
	return name.replace(/\.ultheme$/i, '') || 'Imported Theme';
}

function parseThemeXml(xml: string, file: Blob & { name?: string }): UlyssesThemePreset {
	if (/<!DOCTYPE/i.test(xml)) throw new Error('Unsupported Theme.xml declaration.');
	try {
		SyntaxValidator.validate(xml);
	} catch {
		throw new Error('The theme contains invalid Theme.xml markup.');
	}

	const parsed = asNode(parser.parse(xml));
	const theme = parsed ? asNode(parsed.theme) : null;
	if (!theme) {
		throw new Error('The theme does not contain a <theme> root element.');
	}

	const palettes = asNodes(theme.palette);
	const paletteFor = (mode: UlyssesThemeModeName): XmlNode | undefined =>
		palettes.find(palette => attribute(palette, 'mode')?.toLowerCase() === mode);
	const lightPalette = parsePalette(paletteFor('light'), 'light');
	const darkPalette = parsePalette(paletteFor('dark'), 'dark');

	if (!(['light','dark'] as const).some(mode => asNodes(paletteFor(mode)?.color)
		.some(node => rgbaValueToCss(attribute(node, 'value'))))) {
		throw new Error('Theme.xml has no usable colors.');
	}
	const items = new Map<string, XmlNode>();
	for (const item of asNodes(theme.item)) {
		const definition = attribute(item, 'definition');
		if (definition) {
			items.set(definition, item);
		}
	}

	const displayName = attribute(theme, 'displayName') || sourceBaseName(file);
	return {
		id: `ulysses-${fit(slugify(displayName),'')}`,
		displayName,
		sourceVersion: attribute(theme, 'version') || 'unknown',
		light: buildMode('light', lightPalette, items),
		dark: buildMode('dark', darkPalette, items)
	};
}

/** Parse a Ulysses `.ultheme` archive into a persistable Ulixes preset. */
export async function parseUlyssesTheme(
	file: Blob & { name?: string }
): Promise<UlyssesThemePreset> {
	// A File selected in a separate Settings window has a different Blob prototype.
	if (!file || typeof file.arrayBuffer !== 'function' || !Number.isFinite(file.size)) {
		throw new TypeError('A Blob or File is required to import a theme.');
	}
	if (file.size > MAX_ARCHIVE_BYTES) {
		throw new Error('The theme archive is larger than the supported 20 MB limit.');
	}

	const archive = file instanceof Blob ? file : new Blob([await (file as Blob).arrayBuffer()]);
	const reader = new ZipReader(new BlobReader(archive), { useWebWorkers: false });
	try {
		const entries = await reader.getEntries();
		if (entries.length > MAX_ARCHIVE_ENTRIES) {
			throw new Error('The theme archive contains too many files.');
		}
		const themeEntry = entries.find(entry =>
			!entry.directory && /(^|\/)Theme\.xml$/i.test(entry.filename)
		);
		if (!themeEntry?.getData) {
			throw new Error('Theme.xml was not found in the theme archive.');
		}
		if (themeEntry.uncompressedSize > MAX_THEME_XML_BYTES) {
			throw new Error('Theme.xml is larger than the supported 1 MB limit.');
		}
		const xml = await themeEntry.getData(new TextWriter(), { checkSignature: true });
		if (new TextEncoder().encode(xml).byteLength > MAX_THEME_XML_BYTES) {
			throw new Error('Theme.xml is larger than the supported 1 MB limit.');
		}
		return parseThemeXml(xml, file);
	} catch (error) {
		if (error instanceof Error && /The theme|Theme\.xml/.test(error.message)) {
			throw error;
		}
		const detail = error instanceof Error && error.message ? ` ${error.message}` : '';
		throw new Error(`The selected file is not a readable theme archive.${detail}`);
	} finally {
		await reader.close();
	}
}

export const themeNameLimit = 512;
export const themeNameKey = (name:string) => name.trim().normalize('NFC').toLowerCase();

function fit(value:string,suffix:string) {
  return value.slice(0,themeNameLimit-suffix.length).replace(/[\uD800-\uDBFF]$/, '').trimEnd()+suffix;
}

export function numberedName(name:string,n:number) {
  return fit(name.trim(),' ('+n+')');
}

// Stable across devices, even if the local arrays arrived in opposite order.
// Reserve literal names such as “Ocean (2)” before assigning any suffixes.
export function distinctThemeNames(themes:UlyssesThemePreset[]) {
  const used = new Set(['simple','freestraction']);
  const reserved = new Set(themes.map(theme=>themeNameKey(theme.displayName)));
  const names = new Map<string,string>();
  for (const theme of [...themes].sort((a,b)=>a.id<b.id ? -1 : a.id>b.id ? 1 : 0)) {
    let name = theme.displayName;
    if (used.has(themeNameKey(name))) {
      let i=2;
      do { name = numberedName(theme.displayName,i++); }
      while (used.has(themeNameKey(name)) || reserved.has(themeNameKey(name)));
      names.set(theme.id,name);
    }
    used.add(themeNameKey(name));
  }
  return themes.map(theme=>names.has(theme.id) ? {...theme,displayName:names.get(theme.id)!} : theme);
}

/** Keep both the settings key and the visible name distinct, including after a restart. */
export function themeCopy(theme: UlyssesThemePreset, saved: UlyssesThemePreset[]): UlyssesThemePreset {
  const ids = new Set(saved.map(item => item.id));
  const names = new Set(saved.map(item => themeNameKey(item.displayName)));
  for (let i = 2; ; i++) {
    const id = fit(theme.id,'-' + i);
    const displayName = numberedName(theme.displayName,i);
    if (!ids.has(id) && !names.has(themeNameKey(displayName))) return {...theme, id, displayName};
  }
}

// Match the built-in paper's actual CSS tokens. No workspace sheet or
// active window theme is needed to build the other appearance.
export function builtinMode(mode: UlyssesThemeModeName, css: CSSStyleDeclaration): UlyssesThemeMode {
  const read = (name: string) => {
    const color = css.getPropertyValue('--ms-' + name).trim();
    if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error('Missing theme color');
    return color;
  };
  const result = buildMode(mode, {background:read('paper'),foreground:read('writing-text'),accents:[]}, new Map());
  for (const key of ['h1','h2','h3','h4','h5','h6'] as const) {
    const heading = result.headings[key];
    heading.text = read('editor-accent');
    heading.traits = ['bold'];
  }
  result.strong.text = read('editor-strong');
  result.strong.traits = ['bold'];
  result.emphasis.text = read('editor-emphasis');
  result.emphasis.traits = ['italic'];
  result.link.text = read('editor-link');
  result.link.traits = ['underline'];
  result.list.text = result.orderedList.text = read('editor-accent');
  return result;
}

export function editableTheme(theme: UlyssesThemePreset, saved: UlyssesThemePreset[]): UlyssesThemePreset {
  const draft = JSON.parse(JSON.stringify(theme)) as UlyssesThemePreset;
  if (theme.id.startsWith('ulixes-custom-')) return draft;
  return themeCopy({...draft,id:'ulixes-custom-' + theme.id}, saved);
}
