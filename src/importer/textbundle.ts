import { yieldToHost } from '../yield';
import { BlobReader, Entry, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';

export interface ImportSource {
	name: string;
	relativePath: string;
	data: ArrayBuffer;
}

export interface ImportAsset {
	standalone?: boolean;
	name: string;
	originalPath: string;
	data: ArrayBuffer;
}

export interface ImportCandidate {
	title: string;
	sourcePath: string;
	originalSourcePath?: string;
	sourceId?: string;
	contentHash?: string;
	groupPath: string;
	/**
	 * Which zone of the source Project this sheet came from, when the scan knows.
	 * A zone-aware scan tags every sheet, so an absent value means the source had
	 * no zones at all (a plain folder import) and the destination may fall back to
	 * reading the group name. Without this, a user group of their own called
	 * "Extras" is silently merged into the reserved system folder.
	 */
	zone?: 'extras' | 'main';
	markdown: string;
	assets: ImportAsset[];
	kind: 'draft' | 'material';
	order: number;
	sourceOrder?: number;
	favorite?: boolean;
	goalWords?: number;
	keywords?: string[];
	note?: string;
	notes?: string[];
	creationDate?: string;
	modificationDate?: string;
	hash: string;
	warnings: string[];
}

export interface ImportScan {
	candidates: ImportCandidate[];
	warnings: string[];
	skipped: string[];
}

export interface CandidateSelectionSummary {
	selectedCandidates: ImportCandidate[];
	actionableCount: number;
	skippedCount: number;
}

export interface ScanLimits {
	maxInputBytes: number;
	maxArchiveEntryBytes: number;
	maxEntries: number;
}

interface IndexedSource extends ImportSource {
	index: number;
	path: string;
}

interface VirtualEntry {
	index: number;
	path: string;
	data: ArrayBuffer;
}

interface BundleTask {
	type: 'bundle';
	index: number;
	entries: VirtualEntry[];
	root: string;
	sourcePath: string;
	groupPath: string;
	title: string;
}

interface ArchiveTask {
	type: 'archive';
	index: number;
	source: IndexedSource;
}

interface TextTask {
	type: 'text';
	index: number;
	source: IndexedSource;
}

type ScanTask = BundleTask | ArchiveTask | TextTask;

interface ScanState extends ImportScan {
	nextOrder: number;
	maxCandidates: number;
}

interface ScanBudget {
	expandedBytes: number;
	archiveEntries: number;
}

type CancellationCheck = () => boolean;

interface ReadableZipEntry extends Entry {
	directory: false;
	getData: NonNullable<Entry['getData']>;
}

interface OdysseyMetadata {
	title?: string;
	sourceId?: string;
	kind?: 'draft' | 'material';
	order?: number;
	favorite?: boolean;
	goalWords?: number;
	originalSourcePath?: string;
	contentHash?: string;
	keywords?: string[];
	note?: string;
	notes?: string[];
	creationDate?: string;
	modificationDate?: string;
}

const textExtensions = new Set(['md', 'markdown', 'txt']);
const archiveExtensions = new Set(['textpack', 'zip']);
const markdownTypes = new Set([
	'net.daringfireball.markdown',
	'public.markdown',
	'text/markdown'
]);
const utf8Encoder = new TextEncoder();
const maxOdysseyInteger = 2_147_483_647;
const maxSourceIdLength = 256;
const maxTitleLength = 4096;
const maxSourcePathLength = 4096;
const maxKeywordCount = 100;
const maxKeywordLength = 128;
const maxKeywordsLength = 8192;
const maxNoteLength = 64 * 1024;
const defaultScanLimits: ScanLimits = {
	maxInputBytes: 128 * 1024 * 1024,
	maxArchiveEntryBytes: 64 * 1024 * 1024,
	maxEntries: 5000
};

export function summarizeCandidateSelection(
	candidates: ImportCandidate[],
	selected: ReadonlySet<ImportCandidate>,
	existingHashes: ReadonlySet<string>
): CandidateSelectionSummary {
	const selectedCandidates = candidates.filter(candidate => selected.has(candidate));
	const actionableHashes = new Set(
		selectedCandidates
			.filter(candidate => !existingHashes.has(candidate.hash))
			.map(candidate => candidate.hash)
	);
	return {
		selectedCandidates,
		actionableCount: actionableHashes.size,
		skippedCount: selectedCandidates.length - actionableHashes.size
	};
}

class NativeUlyssesPackageError extends Error {}
class ScanCancelledError extends Error {}

/**
 * Convert browser File objects into the serializable, platform-neutral input
 * consumed by scanUlyssesSources(). Directory pickers expose their hierarchy
 * through webkitRelativePath; ordinary file pickers fall back to File.name.
 */
export async function sourceFiles(
	files: File[],
	limits: ScanLimits = defaultScanLimits,
	isCancelled?: CancellationCheck
): Promise<ImportSource[]> {
	if (files.length > limits.maxEntries) {
		throw new Error(`Too many selected files (${files.length}). Import them in smaller batches.`);
	}
	const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
	if (totalBytes > limits.maxInputBytes) {
		throw new Error(`The selected export is larger than ${formatMegabytes(limits.maxInputBytes)} MB. Import it in smaller batches.`);
	}
	const sources: ImportSource[] = [];
	for (const file of files) {
		throwIfCancelled(isCancelled);
		const data = await file.arrayBuffer();
		throwIfCancelled(isCancelled);
		sources.push({
			name: file.name,
			relativePath: normalizeSlashes(file.webkitRelativePath || file.name),
			data
		});
	}
	assertNoNativeUlyssesPaths(sources.map(source => source.relativePath || source.name));
	return sources;
}

/**
 * Scan Markdown files and Ulysses TextBundle exports without touching the
 * filesystem. ZIP and TextPack contents are read entirely through zip.js.
 */
export async function scanUlyssesSources(
	sources: ImportSource[],
	limits: ScanLimits = defaultScanLimits,
	isCancelled?: CancellationCheck,
	signal?: AbortSignal
): Promise<ImportScan> {
	throwIfCancelled(isCancelled);
	if (sources.length > limits.maxEntries) {
		throw new Error(`Too many selected files (${sources.length}). Import them in smaller batches.`);
	}
	const inputBytes = sources.reduce((sum, source) => sum + source.data.byteLength, 0);
	if (inputBytes > limits.maxInputBytes) {
		throw new Error(`The selected export is larger than ${formatMegabytes(limits.maxInputBytes)} MB. Import it in smaller batches.`);
	}
	assertNoNativeUlyssesPaths(sources.map(source => source.relativePath || source.name));
	const budget: ScanBudget = { expandedBytes: inputBytes, archiveEntries: 0 };
	const state: ScanState = {
		candidates: [],
		warnings: [],
		skipped: [],
		nextOrder: 0,
		maxCandidates: limits.maxEntries
	};
	const indexedSources: IndexedSource[] = [];

	for (const [index, source] of sources.entries()) {
		throwIfCancelled(isCancelled);
		const rawPath = normalizeSlashes(source.relativePath || source.name);
		if (isIgnoredPath(rawPath)) {
			continue;
		}

		const path = normalizeRelativePath(rawPath);
		if (path === null || path.length === 0) {
			state.skipped.push(rawPath || source.name);
			state.warnings.push(`Skipped unsafe or empty source path: ${rawPath || source.name}`);
			continue;
		}

		indexedSources.push({ ...source, index, path });
	}

	const tasks: ScanTask[] = [];
	const consumed = new Set<number>();
	const bundles = new Map<string, IndexedSource[]>();

	for (const source of indexedSources) {
		const root = findTextbundleRoot(source.path);
		if (root !== null) {
			const entries = bundles.get(root) ?? [];
			entries.push(source);
			bundles.set(root, entries);
			consumed.add(source.index);
		}
	}

	for (const [root, entries] of bundles) {
		const virtualEntries = entries.map(source => ({
			index: source.index,
			path: source.path,
			data: source.data
		}));
		tasks.push({
			type: 'bundle',
			index: Math.min(...entries.map(entry => entry.index)),
			entries: virtualEntries,
			root,
			sourcePath: root,
			groupPath: parentPath(root),
			title: stripExtension(baseName(root))
		});
	}

	// A directory picker may expose the contents of a TextBundle without its
	// package directory. Recognize that shape only at the selected root.
	const rootSources = indexedSources.filter(source => !consumed.has(source.index) && !source.path.includes('/'));
	if (hasRootTextBundle(rootSources.map(source => ({
		index: source.index,
		path: source.path,
		data: source.data
	})))) {
		const rootBundleSources = indexedSources.filter(source =>
			!consumed.has(source.index)
			&& (!source.path.includes('/') || source.path.toLowerCase().startsWith('assets/'))
		);
		for (const source of rootBundleSources) {
			consumed.add(source.index);
		}
		const first = Math.min(...rootBundleSources.map(source => source.index));
		tasks.push({
			type: 'bundle',
			index: first,
			entries: rootBundleSources.map(source => ({ index: source.index, path: source.path, data: source.data })),
			root: '',
			sourcePath: 'TextBundle',
			groupPath: '',
			title: 'TextBundle'
		});
	}

	for (const source of indexedSources) {
		if (consumed.has(source.index)) {
			continue;
		}

		const extension = extensionOf(source.path);
		if (archiveExtensions.has(extension)) {
			tasks.push({ type: 'archive', index: source.index, source });
		}
		else if (textExtensions.has(extension)) {
			tasks.push({ type: 'text', index: source.index, source });
		}
		else {
			state.skipped.push(source.path);
		}
	}

	tasks.sort((left, right) => left.index - right.index);
	for (const task of tasks) {
		throwIfCancelled(isCancelled);
		if (task.type === 'bundle') {
			await scanBundle(task, state, isCancelled);
		}
		else if (task.type === 'archive') {
			await scanArchive(task.source, state, limits, budget, isCancelled, signal);
		}
		else {
			await scanText(task.source, state, isCancelled);
		}
	}

	return {
		candidates: state.candidates,
		warnings: state.warnings,
		skipped: state.skipped
	};
}

async function scanText(
	source: IndexedSource,
	state: ScanState,
	isCancelled?: CancellationCheck
): Promise<void> {
	await scanTextContent(source.path, source.path, source.data, state, isCancelled);
}

async function scanTextContent(
	sourcePath: string,
	logicalPath: string,
	data: ArrayBuffer,
	state: ScanState,
	isCancelled?: CancellationCheck
): Promise<void> {
	throwIfCancelled(isCancelled);
	assertCandidateCapacity(state);
	const warnings: string[] = [];
	const markdown = normalizeUlyssesMarkdown(decodeUtf8(data, sourcePath, warnings));
	state.candidates.push({
		title: stripExtension(baseName(logicalPath)),
		sourcePath,
		groupPath: parentPath(logicalPath),
		markdown,
		assets: [],
		kind: 'draft',
		order: state.nextOrder++,
		hash: await candidateHash(logicalPath, data, [], isCancelled),
		warnings
	});
}

async function scanArchive(
	source: IndexedSource,
	state: ScanState,
	limits: ScanLimits,
	budget: ScanBudget,
	isCancelled?: CancellationCheck,
	signal?: AbortSignal
): Promise<void> {
	let entries: VirtualEntry[];
	try {
		entries = await readArchiveEntries(source, state, limits, budget, isCancelled, signal);
	}
	catch (error) {
		if (signal?.aborted || isCancelled?.()) throw new ScanCancelledError('Migration preview was cancelled.');
		if (error instanceof NativeUlyssesPackageError || error instanceof ScanCancelledError) throw error;
		state.skipped.push(source.path);
		state.warnings.push(`Could not read ${source.path}: ${errorMessage(error)}`);
		return;
	}

	const roots = new Map<string, VirtualEntry[]>();
	const consumed = new Set<number>();
	for (const entry of entries) {
		const root = findTextbundleRoot(entry.path);
		if (root === null) {
			continue;
		}
		const bundleEntries = roots.get(root) ?? [];
		bundleEntries.push(entry);
		roots.set(root, bundleEntries);
		consumed.add(entry.index);
	}

	const bundles: BundleTask[] = [];
	for (const [root, bundleEntries] of roots) {
		bundles.push({
			type: 'bundle',
			index: Math.min(...bundleEntries.map(entry => entry.index)),
			entries: bundleEntries,
			root,
			sourcePath: `${source.path}!/${root}`,
			groupPath: joinPath(parentPath(source.path), parentPath(root)),
			title: stripExtension(baseName(root))
		});
	}

	if (hasRootTextBundle(entries)) {
		const rootEntries = entries.filter(entry => !entry.path.includes('/') || entry.path.toLowerCase().startsWith('assets/'));
		for (const entry of rootEntries) consumed.add(entry.index);
		bundles.push({
			type: 'bundle',
			index: -1,
			entries: rootEntries,
			root: '',
			sourcePath: source.path,
			groupPath: parentPath(source.path),
			title: stripExtension(baseName(source.path))
		});
	}

	const markdownEntries = entries.filter(entry => !consumed.has(entry.index) && textExtensions.has(extensionOf(entry.path)));
	if (bundles.length === 0 && markdownEntries.length === 0) {
		state.skipped.push(source.path);
		state.warnings.push(`${source.path} does not contain a TextBundle.`);
		return;
	}

	const archiveTasks: Array<BundleTask | { type: 'archive-text'; index: number; entry: VirtualEntry }> = [
		...bundles,
		...markdownEntries.map(entry => ({ type: 'archive-text' as const, index: entry.index, entry }))
	];
	archiveTasks.sort((left, right) => left.index - right.index);
	for (const task of archiveTasks) {
		throwIfCancelled(isCancelled);
		if (task.type === 'bundle') {
			await scanBundle(task, state, isCancelled);
		} else {
			const sourcePath = `${source.path}!/${task.entry.path}`;
			const logicalPath = joinPath(parentPath(source.path), task.entry.path);
			await scanTextContent(sourcePath, logicalPath, task.entry.data, state, isCancelled);
		}
	}
}

async function readArchiveEntries(
	source: IndexedSource,
	state: ScanState,
	limits: ScanLimits,
	budget: ScanBudget,
	isCancelled?: CancellationCheck,
	signal?: AbortSignal
): Promise<VirtualEntry[]> {
	const reader = new ZipReader(
		new BlobReader(new Blob([source.data])),
		{
			useWebWorkers: false,
			// Ulysses' macOS ZIP exports contain UTF-8 names without always
			// setting ZIP's UTF-8 filename flag. Decode unflagged names as UTF-8
			// rather than zip.js' CP437 default.
			filenameEncoding: 'utf-8'
		}
	);

	try {
		throwIfCancelled(isCancelled);
		const zipEntries = await reader.getEntries();
		if (zipEntries.length > limits.maxEntries) {
			throw new Error(`Archive contains more than ${limits.maxEntries} entries.`);
		}
		budget.archiveEntries += zipEntries.length;
		if (budget.archiveEntries > limits.maxEntries) {
			throw new Error(`Selected archives contain more than ${limits.maxEntries} entries in total.`);
		}
		const descriptors: Array<{ index: number; path: string; entry: ReadableZipEntry }> = [];
		for (const [index, entry] of zipEntries.entries()) {
			if (entry.directory || !entry.getData || isIgnoredPath(entry.filename)) continue;
			const path = normalizeRelativePath(entry.filename);
			if (path === null || path.length === 0) {
				const displayPath = `${source.path}!/${normalizeSlashes(entry.filename)}`;
				state.skipped.push(displayPath);
				state.warnings.push(`Skipped unsafe archive entry: ${displayPath}`);
				continue;
			}
			descriptors.push({ index, path, entry: entry as ReadableZipEntry });
		}
		assertNoNativeUlyssesPaths(descriptors.map(item => item.path));
		const rootTextBundle = hasRootTextBundle(descriptors);
		const relevant = descriptors.filter(item => isRelevantArchivePath(item.path, rootTextBundle));
		const result: VirtualEntry[] = [];
		let totalUncompressedBytes = 0;
		for (const [position, item] of relevant.entries()) {
			throwIfCancelled(isCancelled);
			const { entry, index, path } = item;
			if (entry.uncompressedSize > limits.maxArchiveEntryBytes) {
				const displayPath = `${source.path}!/${path}`;
				state.skipped.push(displayPath);
				state.warnings.push(`Skipped archive entry larger than ${formatMegabytes(limits.maxArchiveEntryBytes)} MB: ${displayPath}`);
				continue;
			}
			if (entry.uncompressedSize > 10 * 1024 * 1024
				&& entry.compressedSize > 0
				&& entry.uncompressedSize / entry.compressedSize > 500) {
				throw new Error(`Suspicious compression ratio in ${path}.`);
			}
			totalUncompressedBytes += entry.uncompressedSize;
			if (totalUncompressedBytes > limits.maxInputBytes) {
				throw new Error(`Archive expands beyond ${formatMegabytes(limits.maxInputBytes)} MB. Import it in smaller batches.`);
			}
			budget.expandedBytes += entry.uncompressedSize;
			if (budget.expandedBytes > limits.maxInputBytes) {
				throw new Error(`Selected sources and expanded archives exceed ${formatMegabytes(limits.maxInputBytes)} MB in memory. Import them in smaller batches.`);
			}
			const bytes = await entry.getData(new Uint8ArrayWriter(), { signal });
			throwIfCancelled(isCancelled);
			const data = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
				? bytes.buffer as ArrayBuffer
				: bytes.slice().buffer;
			result.push({ index, path, data });
			if (position > 0 && position % 24 === 0) await yieldToUi();
		}
		return result;
	}
	finally {
		await reader.close();
	}
}

async function scanBundle(
	task: BundleTask,
	state: ScanState,
	isCancelled?: CancellationCheck
): Promise<void> {
	throwIfCancelled(isCancelled);
	const relativeEntries = task.entries.map(entry => ({
		...entry,
		path: relativeBundlePath(entry.path, task.root)
	})).filter(entry => entry.path !== null) as VirtualEntry[];
	const infoEntry = relativeEntries.find(entry => entry.path.toLowerCase() === 'info.json');

	if (!infoEntry) {
		state.skipped.push(task.sourcePath);
		state.warnings.push(`${task.sourcePath} is missing info.json.`);
		return;
	}

	let info: unknown;
	try {
		info = JSON.parse(new TextDecoder().decode(infoEntry.data));
	}
	catch (error) {
		state.skipped.push(task.sourcePath);
		state.warnings.push(`${task.sourcePath} has invalid info.json: ${errorMessage(error)}`);
		return;
	}

	if (!isMarkdownInfo(info)) {
		state.skipped.push(task.sourcePath);
		state.warnings.push(`${task.sourcePath} does not declare Markdown content.`);
		return;
	}

	const textEntries = relativeEntries
		.filter(entry => /^text\.[^/]+$/i.test(entry.path))
		.sort(compareTextEntries);
	if (textEntries.length === 0) {
		state.skipped.push(task.sourcePath);
		state.warnings.push(`${task.sourcePath} does not contain text.* content.`);
		return;
	}

	const textEntry = textEntries[0];
	if (!textEntry) return;
	assertCandidateCapacity(state);
	const candidateWarnings: string[] = [];
	if (textEntries.length > 1) {
		candidateWarnings.push(`${task.sourcePath} contains multiple text.* files; ${textEntry.path} was used.`);
	}

	const markdown = normalizeUlyssesMarkdown(decodeUtf8(textEntry.data, task.sourcePath, candidateWarnings));
	const odyssey = readOdysseyMetadata(info, task.sourcePath, candidateWarnings);
	const assets = relativeEntries
		.filter(entry => entry.path.toLowerCase().startsWith('assets/') && entry.path.length > 'assets/'.length)
		.map(entry => ({
			name: baseName(entry.path),
			originalPath: entry.path,
			data: entry.data
		}))
		.sort((left, right) => comparePath(left.originalPath, right.originalPath));

	const fallbackOrder = state.nextOrder++;
	state.candidates.push({
		title: odyssey.title ?? task.title,
		sourcePath: task.sourcePath,
		...(odyssey.originalSourcePath === undefined ? {} : { originalSourcePath: odyssey.originalSourcePath }),
		...(odyssey.sourceId === undefined ? {} : { sourceId: odyssey.sourceId }),
		...(odyssey.contentHash === undefined ? {} : { contentHash: odyssey.contentHash }),
		groupPath: task.groupPath,
		markdown,
		assets,
		kind: odyssey.kind ?? 'draft',
		order: odyssey.order ?? fallbackOrder,
		...(odyssey.order === undefined ? {} : { sourceOrder: odyssey.order }),
		...(odyssey.favorite === undefined ? {} : { favorite: odyssey.favorite }),
		...(odyssey.goalWords === undefined ? {} : { goalWords: odyssey.goalWords }),
		...(odyssey.keywords === undefined ? {} : { keywords: odyssey.keywords }),
		...(odyssey.note === undefined ? {} : { note: odyssey.note }),
		...(odyssey.notes === undefined ? {} : { notes: odyssey.notes }),
		...(odyssey.creationDate === undefined ? {} : { creationDate: odyssey.creationDate }),
		...(odyssey.modificationDate === undefined ? {} : { modificationDate: odyssey.modificationDate }),
		hash: await candidateHash(
			joinPath(task.groupPath, `${task.title}.textbundle`),
			textEntry.data,
			assets,
			isCancelled
		),
		warnings: candidateWarnings
	});
}

function readOdysseyMetadata(
	info: unknown,
	sourcePath: string,
	warnings: string[]
): OdysseyMetadata {
	if (!isRecord(info) || !hasOwn(info, 'odyssey')) return {};
	const raw = info.odyssey;
	if (!isRecord(raw)) {
		warnings.push(`${sourcePath} contains invalid Ulixes metadata; odyssey was ignored.`);
		return {};
	}

	const metadata: OdysseyMetadata = {};
	const invalid: string[] = [];
	const accept = <K extends keyof OdysseyMetadata>(
		field: K,
		value: OdysseyMetadata[K] | undefined
	): void => {
		if (!hasOwn(raw, field)) return;
		if (value === undefined) invalid.push(field);
		else metadata[field] = value;
	};

	accept('title', validTitle(raw.title));
	accept('sourceId', validSourceId(raw.sourceId));
	accept('kind', raw.kind === 'draft' || raw.kind === 'material' ? raw.kind : undefined);
	accept('order', validOdysseyOrder(raw.order));
	accept('favorite', typeof raw.favorite === 'boolean' ? raw.favorite : undefined);
	accept('goalWords', validOdysseyInteger(raw.goalWords));
	if (hasOwn(raw, 'sourcePath')) {
		const path = validOriginalSourcePath(raw.sourcePath);
		if (path === undefined) invalid.push('sourcePath');
		else metadata.originalSourcePath = path;
	}
	accept('contentHash', validContentHash(raw.contentHash));
	accept('keywords', validKeywords(raw.keywords));
	accept('note', validNote(raw.note));
	accept('notes', validNotes(raw.notes));
	accept('creationDate', validIsoDateTime(raw.creationDate));
	accept('modificationDate', validIsoDateTime(raw.modificationDate));

	if (invalid.length > 0) {
		warnings.push(`${sourcePath} contains invalid Ulixes metadata; ignored: ${invalid.join(', ')}.`);
	}
	return metadata;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
	return Object.prototype.hasOwnProperty.call(value, key);
}

function validTitle(value: unknown): string | undefined {
	if (typeof value !== 'string' || value.length === 0 || value.length > maxTitleLength) return undefined;
	if (value.trim() !== value || /[^\u0020-\u007e\u0080-\uffff]/.test(value)) return undefined;
	return value;
}

function validSourceId(value: unknown): string | undefined {
	if (typeof value !== 'string' || value.length === 0 || value.length > maxSourceIdLength) return undefined;
	if (value.trim() !== value || /[^\u0020-\u007e\u0080-\uffff]/.test(value)) return undefined;
	return /^[\p{L}\p{N}._:-]+$/u.test(value) ? value : undefined;
}

function validOdysseyInteger(value: unknown): number | undefined {
	return typeof value === 'number'
		&& Number.isSafeInteger(value)
		&& value >= 0
		&& value <= maxOdysseyInteger
		? value
		: undefined;
}

function validOdysseyOrder(value: unknown): number | undefined {
	const order = validOdysseyInteger(value);
	return order !== undefined && order > 0 ? order : undefined;
}

function validOriginalSourcePath(value: unknown): string | undefined {
	if (typeof value !== 'string' || value.length === 0 || value.length > maxSourcePathLength) return undefined;
	if (/[^\u0020-\u007e\u0080-\uffff]/.test(value)) return undefined;
	const normalized = normalizeSlashes(value);
	if (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) return undefined;
	const segments = normalized.split('/');
	if (segments.some(segment => segment.length === 0 || segment === '.' || segment === '..' || segment.length > 255)) {
		return undefined;
	}
	return normalized;
}

function validContentHash(value: unknown): string | undefined {
	return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value)
		? value.toLowerCase()
		: undefined;
}

function validKeywords(value: unknown): string[] | undefined {
	if (!Array.isArray(value) || value.length > maxKeywordCount) return undefined;
	const keywords: string[] = [];
	let totalLength = 0;
	for (const item of value) {
		if (typeof item !== 'string'
			|| item.length === 0
			|| item.length > maxKeywordLength
			|| item.trim() !== item
			|| /[^\u0020-\u007e\u0080-\uffff]/.test(item)) {
			return undefined;
		}
		totalLength += item.length;
		if (totalLength > maxKeywordsLength) return undefined;
		keywords.push(item);
	}
	return keywords;
}

function validNote(value: unknown): string | undefined {
	if (typeof value !== 'string' || value.length > maxNoteLength) return undefined;
	return /[^\t\r\n\u0020-\u007e\u0080-\uffff]/.test(value) ? undefined : value;
}

function validNotes(value: unknown): string[] | undefined {
	if (!Array.isArray(value) || value.length > 100) return undefined;
	const notes = value.map(validNote);
	return notes.every((note): note is string => note !== undefined)
		? notes
		: undefined;
}

function validIsoDateTime(value: unknown): string | undefined {
	if (typeof value !== 'string' || value.length > 40) return undefined;
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
	if (!match) return undefined;
	const [, yearText, monthText, dayText, hourText, minuteText, secondText, , offsetHourText, offsetMinuteText] = match;
	const year = Number(yearText);
	const month = Number(monthText);
	const day = Number(dayText);
	const hour = Number(hourText);
	const minute = Number(minuteText);
	const second = Number(secondText);
	const offsetHour = offsetHourText === undefined ? 0 : Number(offsetHourText);
	const offsetMinute = offsetMinuteText === undefined ? 0 : Number(offsetMinuteText);
	const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
	if (month < 1 || month > 12 || day < 1 || day > daysInMonth
		|| hour > 23 || minute > 59 || second > 59
		|| offsetHour > 23 || offsetMinute > 59
		|| !Number.isFinite(Date.parse(value))) {
		return undefined;
	}
	return value;
}

function isMarkdownInfo(info: unknown): boolean {
	if (typeof info !== 'object' || info === null || Array.isArray(info)) {
		return false;
	}

	const type = (info as Record<string, unknown>).type;
	if (type === undefined) {
		// TextBundle v1 defines Markdown as the default when type is absent.
		return true;
	}
	return typeof type === 'string' && markdownTypes.has(type.toLowerCase());
}

function compareTextEntries(left: VirtualEntry, right: VirtualEntry): number {
	const priority = (path: string): number => {
		switch (extensionOf(path)) {
			case 'md': return 0;
			case 'markdown': return 1;
			case 'txt': return 2;
			default: return 3;
		}
	};
	return priority(left.path) - priority(right.path) || left.index - right.index;
}

function decodeUtf8(data: ArrayBuffer, sourcePath: string, warnings: string[]): string {
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(data);
	}
	catch {
		warnings.push(`${sourcePath} contains invalid UTF-8; replacement characters were inserted.`);
		return new TextDecoder('utf-8').decode(data);
	}
}

async function candidateHash(
	sourcePath: string,
	content: ArrayBuffer,
	assets: ImportAsset[],
	isCancelled?: CancellationCheck
): Promise<string> {
	throwIfCancelled(isCancelled);
	const fields: Uint8Array[] = [];
	appendString(fields, 'source-path');
	appendString(fields, sourcePath);
	appendString(fields, 'content');
	appendBytes(fields, await digestBytes(content));

	const sortedAssets = [...assets].sort((left, right) => comparePath(left.originalPath, right.originalPath));
	appendString(fields, 'asset-count');
	appendString(fields, String(sortedAssets.length));
	for (const asset of sortedAssets) {
		throwIfCancelled(isCancelled);
		appendString(fields, 'asset-name');
		appendString(fields, asset.name);
		appendString(fields, 'asset-path');
		appendString(fields, asset.originalPath);
		appendString(fields, 'asset-content');
		appendBytes(fields, await digestBytes(asset.data));
		throwIfCancelled(isCancelled);
	}

	const totalLength = fields.reduce((total, field) => total + field.byteLength, 0);
	const canonical = new Uint8Array(totalLength);
	let offset = 0;
	for (const field of fields) {
		canonical.set(field, offset);
		offset += field.byteLength;
	}

	const digest = await crypto.subtle.digest('SHA-256', canonical);
	throwIfCancelled(isCancelled);
	return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function digestBytes(data: ArrayBuffer): Promise<Uint8Array> {
	return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
}

function appendString(fields: Uint8Array[], value: string): void {
	appendBytes(fields, utf8Encoder.encode(value));
}

function appendBytes(fields: Uint8Array[], value: Uint8Array): void {
	const length = new Uint8Array(4);
	new DataView(length.buffer).setUint32(0, value.byteLength, false);
	fields.push(length, value);
}

function hasRootTextBundle(entries: Array<{ path: string }>): boolean {
	let hasInfo = false;
	let hasText = false;
	for (const entry of entries) {
		const lowerPath = entry.path.toLowerCase();
		if (lowerPath === 'info.json') {
			hasInfo = true;
		}
		else if (/^text\.[^/]+$/i.test(entry.path)) {
			hasText = true;
		}
	}
	return hasInfo && hasText;
}

function relativeBundlePath(path: string, root: string): string | null {
	if (root.length === 0) {
		return path;
	}
	const prefix = `${root}/`;
	return path.startsWith(prefix) ? path.slice(prefix.length) : null;
}

function findTextbundleRoot(path: string): string | null {
	const parts = path.split('/');
	const index = parts.findIndex(part => part.toLowerCase().endsWith('.textbundle'));
	return index === -1 ? null : parts.slice(0, index + 1).join('/');
}

function isIgnoredPath(path: string): boolean {
	const parts = normalizeSlashes(path).split('/');
	return parts.some(part => part === '__MACOSX' || part.startsWith('._'));
}

function isRelevantArchivePath(path: string, rootTextBundle: boolean): boolean {
	const bundleRoot = findTextbundleRoot(path);
	if (bundleRoot !== null) {
		const relative = relativeBundlePath(path, bundleRoot)?.toLowerCase() ?? '';
		return relative === 'info.json' || /^text\.[^/]+$/i.test(relative) || relative.startsWith('assets/');
	}
	if (rootTextBundle && (!path.includes('/') || path.toLowerCase().startsWith('assets/'))) {
		const lower = path.toLowerCase();
		return lower === 'info.json' || /^text\.[^/]+$/i.test(path) || lower.startsWith('assets/');
	}
	return textExtensions.has(extensionOf(path));
}

function assertNoNativeUlyssesPaths(paths: string[]): void {
	const normalized = paths.map(path => normalizeSlashes(path));
	const privatePackage = normalized.find(path => path.split('/').some(part =>
		/\.(?:ulysses|ulyz|ulproject|ulproj|ulbackup|ulstoragebackup)$/i.test(part)
	));
	const lowerPaths = new Set(normalized.map(path => path.toLowerCase()));
	const packagePair = normalized.find(path => {
		if (baseName(path).toLowerCase() !== 'text.txt') return false;
		return lowerPaths.has(joinPath(parentPath(path), 'Content.xml').toLowerCase());
	});
	const orphanedPrivateText = normalized.find(path => {
		if (baseName(path).toLowerCase() !== 'text.txt') return false;
		if (findTextbundleRoot(path) !== null) return false;
		return !lowerPaths.has(joinPath(parentPath(path), 'info.json').toLowerCase());
	});
	if (privatePackage || packagePair || orphanedPrivateText) {
		throw new NativeUlyssesPackageError(
			'检测到私有文稿包。请先在原应用中导出为 Markdown、TextBundle 或 TextPack；不能直接导入 Text.txt。'
		);
	}
}

function formatMegabytes(bytes: number): number {
	return Math.max(1, Math.round(bytes / (1024 * 1024)));
}

async function yieldToUi(): Promise<void> {
	await yieldToHost();
}

function normalizeSlashes(path: string): string {
	return path.replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * Ulysses exports comments as HTML comments. They remain visually noisy in
 * Obsidian's editable source surface, whereas Obsidian's native %% comment
 * syntax stays hidden in both Live Preview and Reading view.
 */
export function normalizeUlyssesMarkdown(markdown: string): string {
	return markdown.replace(/<!--\s*([\s\S]*?)\s*-->/gu, (_match, content: string) => {
		const safe = content.replace(/%%/gu, '% %').trim();
		return safe ? `%% ${safe} %%` : '';
	});
}

function normalizeRelativePath(path: string): string | null {
	const parts = normalizeSlashes(path).split('/');
	const normalized: string[] = [];
	for (const part of parts) {
		if (part.length === 0 || part === '.') {
			continue;
		}
		if (part === '..') {
			if (normalized.length === 0) {
				return null;
			}
			normalized.pop();
			continue;
		}
		normalized.push(part);
	}
	return normalized.join('/');
}

function extensionOf(path: string): string {
	const name = baseName(path);
	const dot = name.lastIndexOf('.');
	return dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
}

function stripExtension(name: string): string {
	const dot = name.lastIndexOf('.');
	return dot <= 0 ? name : name.slice(0, dot);
}

function baseName(path: string): string {
	const slash = path.lastIndexOf('/');
	return slash === -1 ? path : path.slice(slash + 1);
}

function parentPath(path: string): string {
	const slash = path.lastIndexOf('/');
	return slash === -1 ? '' : path.slice(0, slash);
}

function joinPath(...parts: string[]): string {
	return parts.filter(part => part.length > 0).join('/');
}

function comparePath(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function throwIfCancelled(isCancelled?: CancellationCheck): void {
	if (isCancelled?.()) throw new ScanCancelledError('Migration preview was cancelled.');
}

function assertCandidateCapacity(state: ScanState): void {
	if (state.candidates.length >= state.maxCandidates) {
		throw new Error(`The selected export contains more than ${state.maxCandidates} sheets. Import it in smaller batches.`);
	}
}
