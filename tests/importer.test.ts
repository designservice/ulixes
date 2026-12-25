import { readFile } from 'node:fs/promises';
import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js';
import { describe, expect, it } from 'vitest';
import {
	normalizeUlyssesMarkdown,
	scanUlyssesSources,
	sourceFiles,
	type ScanLimits,
} from '../src/importer/textbundle';

async function makeZip(name: string, entries: Record<string, string>): Promise<File> {
	const writer = new BlobWriter('application/zip');
	const zip = new ZipWriter(writer, { useWebWorkers: false });
	for (const [path, content] of Object.entries(entries)) {
		await zip.add(path, new TextReader(content));
	}
	return new File([await zip.close()], name, { type: 'application/zip' });
}

describe('Ulysses export scanner', () => {
	it('converts exported HTML comments into hidden Obsidian comments', () => {
		expect(normalizeUlyssesMarkdown(
			'Visible\n\n<!-- private note -->\n\n<!-- multiline\\ncomment -->',
		)).toBe('Visible\n\n%% private note %%\n\n%% multiline\\ncomment %%');
	});

	it('converts a browser File into a nested Markdown candidate', async () => {
		const file = new File(['# Opening\n\n第一章。'], 'Opening.md', { type: 'text/markdown' });
		Object.defineProperty(file, 'webkitRelativePath', {
			value: 'Novel/Part One/Opening.md'
		});

		const sources = await sourceFiles([file]);
		expect(sources).toHaveLength(1);
		expect(sources[0].relativePath).toBe('Novel/Part One/Opening.md');

		const firstScan = await scanUlyssesSources(sources);
		const secondScan = await scanUlyssesSources(sources);
		expect(firstScan.warnings).toEqual([]);
		expect(firstScan.skipped).toEqual([]);
		expect(firstScan.candidates).toHaveLength(1);
		expect(firstScan.candidates[0]).toMatchObject({
			title: 'Opening',
			sourcePath: 'Novel/Part One/Opening.md',
			groupPath: 'Novel/Part One',
			markdown: '# Opening\n\n第一章。',
			assets: [],
			kind: 'draft',
			order: 0,
			warnings: []
		});
		expect(firstScan.candidates[0].hash).toMatch(/^[a-f0-9]{64}$/);
		expect(secondScan.candidates[0].hash).toBe(firstScan.candidates[0].hash);
		expect(firstScan.candidates[0]).not.toHaveProperty('sourceOrder');
		expect(firstScan.candidates[0]).not.toHaveProperty('sourceId');
		expect(firstScan.candidates[0]).not.toHaveProperty('originalSourcePath');
	});

	it('scans the public Ulysses ZIP fixture and ignores macOS metadata', async () => {
		const fixture = await readFile(new URL('./fixtures/Ulysses Export.zip', import.meta.url));
		const sources = await sourceFiles([
			new File([fixture], 'Ulysses Export.zip', { type: 'application/zip' })
		]);

		const scan = await scanUlyssesSources(sources);
		expect(scan.warnings).toEqual([]);
		expect(scan.skipped).toEqual([]);
		expect(scan.candidates).toHaveLength(2);
		expect(scan.candidates.map(candidate => candidate.title)).toEqual([
			'Search – and Find',
			'A Super-Quick Markup Primer'
		]);
		expect(scan.candidates.map(candidate => candidate.order)).toEqual([0, 1]);
		expect(scan.candidates.every(candidate => candidate.groupPath === '')).toBe(true);
		expect(scan.candidates.every(candidate => candidate.kind === 'draft')).toBe(true);
		expect(scan.candidates.every(candidate => candidate.assets.length === 0)).toBe(true);
		expect(scan.candidates[0].sourcePath).toBe(
			'Ulysses Export.zip!/Search – and Find.textbundle'
		);
		expect(scan.candidates[0].markdown).toContain('## Search – and Find');
		expect(scan.candidates[1].markdown).toContain('# A Super-Quick Markup Primer');
		expect(scan.candidates.every(candidate => /^[a-f0-9]{64}$/.test(candidate.hash))).toBe(true);
		expect(scan.candidates.some(candidate => candidate.sourcePath.includes('__MACOSX'))).toBe(false);
	});

	it('preserves nested TextPack groups and asset data in the candidate hash', async () => {
		const makeTextpack = async (assetByte: number): Promise<File> => {
			const writer = new BlobWriter('application/zip');
			const zip = new ZipWriter(writer, { useWebWorkers: false });
			const root = 'Novel/Part One/Scene.textbundle';
			await zip.add(`${root}/info.json`, new TextReader(JSON.stringify({
				version: 2,
				type: 'net.daringfireball.markdown'
			})));
			await zip.add(`${root}/text.markdown`, new TextReader('# Scene\n\n![](assets/image.png)'));
			await zip.add(`${root}/assets/image.png`, new Uint8ArrayReader(new Uint8Array([assetByte])));
			await zip.add('__MACOSX/._Scene.textbundle', new Uint8ArrayReader(new Uint8Array([0])));
			const blob = await zip.close();
			return new File([blob], 'Novel.textpack', { type: 'application/zip' });
		};

		const first = await scanUlyssesSources(await sourceFiles([await makeTextpack(1)]));
		const changed = await scanUlyssesSources(await sourceFiles([await makeTextpack(2)]));
		expect(first.warnings).toEqual([]);
		expect(first.skipped).toEqual([]);
		expect(first.candidates).toHaveLength(1);
		expect(first.candidates[0]).toMatchObject({
			title: 'Scene',
			sourcePath: 'Novel.textpack!/Novel/Part One/Scene.textbundle',
			groupPath: 'Novel/Part One',
			markdown: '# Scene\n\n![](assets/image.png)',
			kind: 'draft',
			order: 0,
			warnings: []
		});
		expect(first.candidates[0].assets).toHaveLength(1);
		expect(first.candidates[0].assets[0]).toMatchObject({
			name: 'image.png',
			originalPath: 'assets/image.png'
		});
		expect(new Uint8Array(first.candidates[0].assets[0].data)).toEqual(new Uint8Array([1]));
		expect(changed.candidates[0].hash).not.toBe(first.candidates[0].hash);
	});

	it('reads validated Ulixes metadata without changing archive source or input order', async () => {
		const contentHash = 'A'.repeat(64);
		const source = await makeZip('Converted.textpack', {
			'Projects/Novel/Chapters/Later--a1b2c3.textbundle/info.json': JSON.stringify({
				version: 2,
				type: 'net.daringfireball.markdown',
				odyssey: {
					title: 'Later',
					sourceId: 'sheet-1234',
					kind: 'material',
					order: 900,
					favorite: true,
					goalWords: 2400,
					sourcePath: 'Projects/Novel/Chapters/Later',
					contentHash,
					keywords: ['character', '第二幕'],
					note: 'Keep this private.\nSecond line.',
					creationDate: '2024-01-02T03:04:05.000Z',
					modificationDate: '2025-02-03T04:05:06+08:00'
				}
			}),
			'Projects/Novel/Chapters/Later--a1b2c3.textbundle/text.md': '# Later',
			'Projects/Novel/Chapters/Earlier--d4e5f6.textbundle/info.json': JSON.stringify({
				version: 2,
				type: 'net.daringfireball.markdown',
				odyssey: { title: 'Earlier', order: 10 }
			}),
			'Projects/Novel/Chapters/Earlier--d4e5f6.textbundle/text.md': '# Earlier'
		});

		const scan = await scanUlyssesSources(await sourceFiles([source]));

		expect(scan.warnings).toEqual([]);
		expect(scan.candidates.map(candidate => candidate.title)).toEqual(['Later', 'Earlier']);
		expect(scan.candidates.map(candidate => candidate.order)).toEqual([900, 10]);
		expect(scan.candidates[0]).toMatchObject({
			sourcePath: 'Converted.textpack!/Projects/Novel/Chapters/Later--a1b2c3.textbundle',
			originalSourcePath: 'Projects/Novel/Chapters/Later',
			sourceId: 'sheet-1234',
			contentHash: contentHash.toLowerCase(),
			kind: 'material',
			order: 900,
			sourceOrder: 900,
			favorite: true,
			goalWords: 2400,
			keywords: ['character', '第二幕'],
			note: 'Keep this private.\nSecond line.',
			creationDate: '2024-01-02T03:04:05.000Z',
			modificationDate: '2025-02-03T04:05:06+08:00',
			warnings: []
		});
	});

	it('ignores malformed Ulixes metadata with a warning and no path influence', async () => {
		const source = await makeZip('Hostile.zip', {
			'Safe/Scene.textbundle/info.json': JSON.stringify({
				version: 2,
				type: 'net.daringfireball.markdown',
				odyssey: {
					title: '\nUnsafe title',
					sourceId: '../escape',
					kind: 'project',
					order: 0,
					favorite: 'true',
					goalWords: -1,
					sourcePath: '../../outside-vault',
					contentHash: 'not-a-hash',
					keywords: ['valid', 'bad\nkeyword'],
					note: '\u0000',
					creationDate: '2026-02-30T00:00:00Z',
					modificationDate: { malicious: true }
				}
			}),
			'Safe/Scene.textbundle/text.md': '# Safe Scene'
		});

		const scan = await scanUlyssesSources(await sourceFiles([source]));
		const candidate = scan.candidates[0];

		expect(candidate).toMatchObject({
			title: 'Scene',
			sourcePath: 'Hostile.zip!/Safe/Scene.textbundle',
			groupPath: 'Safe',
			kind: 'draft',
			order: 0
		});
		expect(candidate).not.toHaveProperty('originalSourcePath');
		expect(candidate).not.toHaveProperty('sourceId');
		expect(candidate).not.toHaveProperty('sourceOrder');
		expect(candidate.warnings).toHaveLength(1);
		for (const field of [
			'title', 'sourceId', 'kind', 'order', 'favorite', 'goalWords', 'sourcePath',
			'contentHash', 'keywords', 'note', 'creationDate', 'modificationDate'
		]) {
			expect(candidate.warnings[0]).toContain(field);
		}
	});

	it('imports ordinary Markdown files from a ZIP while preserving their hierarchy', async () => {
		const source = await makeZip('Markdown Export.zip', {
			'Novel/Part One/Opening.md': '# Opening\n\nFirst scene.',
			'Novel/Research/Notes.txt': 'Research notes.'
		});

		const scan = await scanUlyssesSources(await sourceFiles([source]));

		expect(scan.warnings).toEqual([]);
		expect(scan.skipped).toEqual([]);
		expect(scan.candidates).toHaveLength(2);
		expect(scan.candidates.map(candidate => ({
			title: candidate.title,
			sourcePath: candidate.sourcePath,
			groupPath: candidate.groupPath
		}))).toEqual([
			{
				title: 'Opening',
				sourcePath: 'Markdown Export.zip!/Novel/Part One/Opening.md',
				groupPath: 'Novel/Part One'
			},
			{
				title: 'Notes',
				sourcePath: 'Markdown Export.zip!/Novel/Research/Notes.txt',
				groupPath: 'Novel/Research'
			}
		]);
	});

	it('hard-stops private Ulysses package paths and Text.txt plus Content.xml pairs', async () => {
		await expect(
			sourceFiles([new File(['# Detached Markdown XL'], 'Text.txt', { type: 'text/plain' })])
		).rejects.toThrow(/不能直接导入 Text\.txt/);

		const privateText = new File(['# Private Markdown XL'], 'Text.txt', { type: 'text/plain' });
		Object.defineProperty(privateText, 'webkitRelativePath', {
			value: 'Library/Sheet.ulysses/Text.txt'
		});
		await expect(sourceFiles([privateText])).rejects.toThrow(/私有文稿包/);

		const pairedPackage = await makeZip('Private Package.zip', {
			'Library/UUID/Text.txt': '# Private Markdown XL',
			'Library/UUID/Content.xml': '<sheet />'
		});
		await expect(
			scanUlyssesSources(await sourceFiles([pairedPackage]))
		).rejects.toThrow(/不能直接导入 Text\.txt/);
	});

	it('collects TextBundle assets when the Assets directory uses different casing', async () => {
		const source = await makeZip('Uppercase Assets.zip', {
			'Novel/Scene.textbundle/info.json': JSON.stringify({
				version: 2,
				type: 'net.daringfireball.markdown'
			}),
			'Novel/Scene.textbundle/text.markdown': '# Scene\n\n![](Assets/Cover.PNG)',
			'Novel/Scene.textbundle/Assets/Cover.PNG': 'image-bytes'
		});

		const scan = await scanUlyssesSources(await sourceFiles([source]));

		expect(scan.warnings).toEqual([]);
		expect(scan.skipped).toEqual([]);
		expect(scan.candidates).toHaveLength(1);
		expect(scan.candidates[0].assets).toHaveLength(1);
		expect(scan.candidates[0].assets[0]).toMatchObject({
			name: 'Cover.PNG',
			originalPath: 'Assets/Cover.PNG'
		});
	});

	it('rejects an archive that exceeds the configured entry-count limit', async () => {
		const source = await makeZip('Too Many Entries.zip', {
			'One.md': '# One',
			'Two.md': '# Two'
		});
		const limits: ScanLimits = {
			maxInputBytes: 1024 * 1024,
			maxArchiveEntryBytes: 1024 * 1024,
			maxEntries: 1
		};

		const scan = await scanUlyssesSources(await sourceFiles([source], limits), limits);

		expect(scan.candidates).toEqual([]);
		expect(scan.skipped).toEqual(['Too Many Entries.zip']);
		expect(scan.warnings).toEqual([
			'Could not read Too Many Entries.zip: Archive contains more than 1 entries.'
		]);
	});

	it('shares the expanded-byte budget across multiple archives', async () => {
		const first = await makeZip('First.zip', { 'One.md': 'A'.repeat(2000) });
		const second = await makeZip('Second.zip', { 'Two.md': 'B'.repeat(2000) });
		const limits: ScanLimits = {
			maxInputBytes: 2500,
			maxArchiveEntryBytes: 10_000,
			maxEntries: 10
		};

		const scan = await scanUlyssesSources(await sourceFiles([first, second], limits), limits);

		expect(scan.candidates.map(candidate => candidate.title)).toEqual(['One']);
		expect(scan.skipped).toEqual(['Second.zip']);
		expect(scan.warnings[0]).toMatch(/Selected sources and expanded archives exceed 1 MB in memory/);
	});

	it('caps candidates across loose files and archive entries together', async () => {
		const loose = new File(['# Loose'], 'Loose.md', { type: 'text/markdown' });
		const archive = await makeZip('Two More.zip', {
			'One.md': '# One',
			'Two.md': '# Two'
		});
		const limits: ScanLimits = {
			maxInputBytes: 1024 * 1024,
			maxArchiveEntryBytes: 1024 * 1024,
			maxEntries: 2
		};

		await expect(
			scanUlyssesSources(await sourceFiles([loose, archive], limits), limits)
		).rejects.toThrow(/more than 2 sheets/);
	});

	it('passes an AbortSignal into archive decompression', async () => {
		const archive = await makeZip('Cancelled.zip', { 'One.md': '# One' });
		const sources = await sourceFiles([archive]);
		const controller = new AbortController();
		controller.abort();

		await expect(
			scanUlyssesSources(sources, undefined, () => false, controller.signal)
		).rejects.toThrow(/preview was cancelled/);
	});

	it('rejects a root TextBundle whose info.json is not Markdown', async () => {
		const writer = new BlobWriter('application/zip');
		const zip = new ZipWriter(writer, { useWebWorkers: false });
		await zip.add('info.json', new TextReader(JSON.stringify({
			version: 2,
			type: 'public.plain-text'
		})));
		await zip.add('text.txt', new TextReader('Not Markdown'));
		const source = new File([await zip.close()], 'Plain.zip', { type: 'application/zip' });

		const scan = await scanUlyssesSources(await sourceFiles([source]));
		expect(scan.candidates).toEqual([]);
		expect(scan.skipped).toEqual(['Plain.zip']);
		expect(scan.warnings).toEqual(['Plain.zip does not declare Markdown content.']);
	});
});
