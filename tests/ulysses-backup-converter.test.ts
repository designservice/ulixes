import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BlobReader, ZipReader } from '@zip.js/zip.js';
import { describe, expect, it } from 'vitest';
import {
  appendFileAttachmentLinks,
  parseContentXml,
  planUlyssesBackup,
  readPlist,
  renderManifestJson,
  renderManifestMarkdown,
  writeMigrationBatches,
} from '../scripts/ulysses-backup-converter.mjs';

type PlistValue = string | number | boolean | PlistValue[] | { [key: string]: PlistValue };

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function plistNode(value: PlistValue): string {
  if (Array.isArray(value)) return '<array>' + value.map(plistNode).join('') + '</array>';
  if (typeof value === 'object') {
    return '<dict>' + Object.entries(value).map(function(entry) {
      return '<key>' + escapeXml(entry[0]) + '</key>' + plistNode(entry[1]);
    }).join('') + '</dict>';
  }
  if (typeof value === 'boolean') return value ? '<true/>' : '<false/>';
  if (typeof value === 'number') return '<real>' + String(value) + '</real>';
  return '<string>' + escapeXml(value) + '</string>';
}

function plist(value: PlistValue): string {
  return '<?xml version="1.0" encoding="UTF-8"?>'
    + '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
    + '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">'
    + '<plist version="1.0">' + plistNode(value) + '</plist>';
}

async function writePlist(filePath: string, value: PlistValue, binary = false): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, plist(value));
  if (!binary) return;
  if (process.platform === 'darwin') {
    execFileSync('/usr/bin/plutil', ['-convert', 'binary1', filePath]);
  } else {
    execFileSync('python3', ['-I', '-c', [
      'import pathlib, plistlib, sys',
      'p = pathlib.Path(sys.argv[1])',
      'p.write_bytes(plistlib.dumps(plistlib.loads(p.read_bytes()), fmt=plistlib.FMT_BINARY))',
    ].join('\n'), filePath]);
  }
  expect((await readFile(filePath)).subarray(0, 8).toString()).toBe('bplist00');
}

async function writeSheet(
  groupPath: string,
  id: string,
  xml: string,
  media: Record<string, Uint8Array | string> = {},
): Promise<string> {
  const sheetPath = path.join(groupPath, id + '.ulysses');
  await mkdir(path.join(sheetPath, 'Media'), { recursive: true });
  await writeFile(path.join(sheetPath, 'Content.xml'), xml);
  await writePlist(path.join(sheetPath, 'Metadata.plist'), { lastEditingDate: 0 }, true);
  for (const [name, data] of Object.entries(media)) {
    await writeFile(path.join(sheetPath, 'Media', name), data);
  }
  return sheetPath;
}

function sheetXml(content: string, extras = ''): string {
  return '<?xml version="1.0" encoding="UTF-8"?>'
    + '<sheet><markup/>' + extras
    + '<string xml:space="preserve">' + content + '</string></sheet>';
}

async function makeGroup(
  groupPath: string,
  metadata: Record<string, PlistValue>,
  trash = false,
): Promise<void> {
  await mkdir(groupPath, { recursive: true });
  await writePlist(path.join(groupPath, trash ? 'Info.ultrash' : 'Info.ulgroup'), metadata, true);
}

async function createFixture(): Promise<string> {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'odyssey-ulbackup-'));
  const root = path.join(parent, 'Synthetic.ulbackup');
  await mkdir(root);
  await writePlist(path.join(root, 'Info.plist'), {
    orderedStorages: ['Ubiquitous Library', 'project-one'],
    isManualBackup: true,
    timestamp: '2026-07-15T00:00:00Z',
    version: 31,
  }, true);

  const notes = path.join(root, 'Ubiquitous Library');
  await writePlist(path.join(notes, 'Info.plist'), {
    storageIdentifier: 'Ubiquitous Library',
    storageType: 'ubiquitous',
    wasActive: true,
    version: 31,
  }, true);
  const groups = path.join(notes, 'Content', 'Groups-ulgroup');
  await makeGroup(groups, {
    displayName: 'Notes',
    childOrder: ['personal-ulgroup'],
    sheetClusters: [],
  });
  const personal = path.join(groups, 'personal-ulgroup');
  await makeGroup(personal, {
    displayName: 'SPECIMENS',
    userIconName: 'scribble',
    collapsed: true,
    childOrder: ['deep-ulgroup'],
    sheetClusters: [
      ['1111111111111111.ulysses', '2222222222222222.ulysses'],
    ],
  });
  const mediaId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  await writeSheet(
    personal,
    '1111111111111111',
    sheetXml(
      '<p><tags><tag kind="heading1"># </tag></tags>First / Scene: A</p>'
      + '<p>Bold <element kind="strong">word</element> '
      + '<element kind="image"><attribute identifier="image">' + mediaId + '</attribute>'
      + '<attribute identifier="title">Photo</attribute></element></p>',
      '<setting name="material" value="YES"/>'
      + '<attachment type="keywords">alpha, beta</attachment>'
      + '<attachment type="goal" counterIdentifier="words" targetResult="750" goalType="atLeast"/>'
      + '<attachment type="note"><string><p>Private note</p></string></attachment>'
      + '<attachment type="file">' + mediaId + '</attachment>',
    ),
    {
      ['Photo.' + mediaId + '.png']: new Uint8Array([1, 2, 3]),
      'orphan.bin': new Uint8Array([9, 8]),
    },
  );
  await writeSheet(
    personal,
    '2222222222222222',
    sheetXml(
      '<p>' + '长'.repeat(120) + ' <element kind="mystery">kept</element></p>'
      + '<p></p><p></p>'
      + '<p><element kind="strong" closed="no">visible</element></p>',
    ),
  );
  const deep = path.join(personal, 'deep-ulgroup');
  await makeGroup(deep, {
    displayName: 'Deep',
    childOrder: [],
    sheetClusters: [['3333333333333333.ulysses']],
  });
  await writeSheet(
    deep,
    '3333333333333333',
    sheetXml(
      '<p>Annotated <element kind="annotation">visible'
      + '<attribute identifier="text"><string><p>foot note</p></string></attribute>'
      + '</element></p>',
    ),
  );

  const inbox = path.join(notes, 'Content', 'Unfiled-ulgroup');
  await makeGroup(inbox, {
    displayName: 'Unfiled',
    childOrder: [],
    sheetClusters: [['4444444444444444.ulysses']],
  });
  await writeSheet(inbox, '4444444444444444', sheetXml('<p>Inbox item</p>'));
  const trash = path.join(notes, 'Content', 'Trash-ultrash');
  await makeGroup(trash, {
    displayName: 'Trash',
    childOrder: [],
    sheetClusters: [['5555555555555555.ulysses']],
  }, true);
  await writeSheet(trash, '5555555555555555', sheetXml('<p>Deleted item</p>'));
  await writePlist(path.join(notes, 'Favorites.plist'), {
    order: [
      'Content/Groups-ulgroup/personal-ulgroup/1111111111111111.ulysses',
      'Content/Old-ulgroup/2222222222222222.ulysses',
    ],
  }, true);

  const project = path.join(root, 'project-one');
  await writePlist(path.join(project, 'Info.plist'), {
    storageIdentifier: 'project-one',
    storageType: 'ubiquitousProject',
    wasActive: true,
    version: 31,
  }, true);
  await writePlist(path.join(project, 'Content', 'Info.ulgroup'), {
    displayName: 'Book: One',
  }, true);
  const main = path.join(project, 'Content', 'Main-ulgroup');
  await makeGroup(main, {
    displayName: 'Content',
    userIconName: 'book',
    childOrder: ['chapters-ulgroup', 'development-ulgroup'],
    sheetClusters: [],
  });
  const chapters = path.join(main, 'chapters-ulgroup');
  await makeGroup(chapters, {
    displayName: 'Chapters',
    childOrder: [],
    sheetClusters: [['6666666666666666.ulysses']],
  });
  await writeSheet(chapters, '6666666666666666', sheetXml('<p>Chapter One</p>'));
  await makeGroup(path.join(main, 'development-ulgroup'), {
    displayName: 'Working Draft',
    childOrder: [],
    sheetClusters: [],
  });
  const extras = path.join(project, 'Content', 'Extras-ulgroup');
  await makeGroup(extras, {
    displayName: 'Extras',
    childOrder: ['research-ulgroup'],
    sheetClusters: [['7777777777777777.ulysses']],
  });
  await writeSheet(
    extras,
    '7777777777777777',
    sheetXml('<p>Research</p>', '<setting name="material" value="YES"/>'),
  );
  const projectResearch = path.join(extras, 'research-ulgroup');
  await makeGroup(projectResearch, {
    displayName: 'Research Notes',
    childOrder: [],
    sheetClusters: [['9999999999999999.ulysses']],
  });
  await writeSheet(projectResearch, '9999999999999999', sheetXml('<p>Child Research</p>'));
  for (const name of ['Templates-ulgroup', 'Imported-ulgroup']) {
    await makeGroup(path.join(project, 'Content', name), {
      displayName: name,
      childOrder: [],
      sheetClusters: [],
    });
  }
  await makeGroup(path.join(project, 'Content', 'Trash-ultrash'), {
    displayName: 'Trash',
    childOrder: [],
    sheetClusters: [],
  }, true);

  const local = path.join(root, 'Local Library');
  await writePlist(path.join(local, 'Info.plist'), {
    storageIdentifier: 'Local Library',
    storageType: 'local',
    wasActive: false,
    version: 31,
  }, true);
  const old = path.join(local, 'Content', 'Unfiled-ulgroup');
  await makeGroup(old, {
    displayName: 'Old',
    childOrder: [],
    sheetClusters: [['8888888888888888.ulysses']],
  });
  await writeSheet(old, '8888888888888888', sheetXml('<p>Old duplicate</p>'));
  return root;
}

describe('Ulysses backup converter', () => {
  it('emits native PDF embeds for Ulixes preview while keeping other files as links', () => {
    const markdown = appendFileAttachmentLinks('Body', ['pdf-id', 'doc-id'], [
      { sourceName: 'Reference.pdf', bundleName: 'Reference.pdf', referenceIds: ['pdf-id'] },
      { sourceName: 'Outline.docx', bundleName: 'Outline.docx', referenceIds: ['doc-id'] },
    ], []);

    expect(markdown).toContain('![[assets/Reference.pdf]]');
    expect(markdown).toContain('- [Outline.docx](<assets/Outline.docx>)');
  });

  it('escapes characters that have structural meaning in PDF wikilinks', () => {
    const markdown = appendFileAttachmentLinks('Body', ['pdf-id'], [
      {
        sourceName: 'Research #1 [final].pdf',
        bundleName: 'Research #1 [final].pdf',
        referenceIds: ['pdf-id'],
      },
    ], []);

    expect(markdown).toContain('![[assets/Research %231 %5Bfinal%5D.pdf]]');
  });

  it('converts Markdown XL nodes without losing visible text or empty paragraphs', () => {
    const warnings: string[] = [];
    const parsed = parseContentXml(
      sheetXml(
        '<p><tags><tag kind="heading2">## </tag></tags>Heading</p>'
        + '<p></p><p></p>'
        + '<p><tags><tag kind="blockquote">&gt; </tag><tag kind="heading1"># </tag></tags>Nested</p>'
        + '<p><tags><tag kind="orderedList">1.</tag></tags>One</p>'
        + '<p><tags><tag kind="orderedList">2.</tag></tags>Two</p>'
        + '<p><tags><tag>\t</tag></tags>Plain, not code</p>'
        + '<p><tags><tag kind="orderedList">3.</tag><tag kind="orderedList">1.</tag></tags>Nested item</p>'
        + '<p><escape>escaped text</escape> <element kind="video">'
        + '<attribute identifier="URL">https://example.com/video</attribute>'
        + '<attribute identifier="title">Linked video</attribute></element></p>'
        + '<p><element kind="annotation">visible'
        + '<attribute identifier="text"><string><p>note</p></string></attribute>'
        + '</element> <element kind="unknown">kept</element></p>',
        '<setting name="material" value="YES"/>'
        + '<attachment type="keywords">one, two</attachment>',
      ),
      warnings,
    );

    expect(parsed.material).toBe(true);
    expect(parsed.keywords).toEqual(['one', 'two']);
    expect(parsed.markdown).toContain(
      '## Heading\n\n\n> # Nested\n1. One\n2. Two\nPlain, not code\n    1. Nested item',
    );
    expect(parsed.markdown).toContain('escaped text [Linked video](<https://example.com/video>)');
    expect(parsed.markdown).toContain('visible^[note] kept');
    expect(warnings.some(function(warning) { return warning.includes('escape'); })).toBe(false);
    expect(warnings.some(function(warning) { return warning.includes('Empty video'); })).toBe(false);
    expect(parsed.markdown.split('\n').some(function(line) {
      return line.startsWith('\t') || line.startsWith('    Plain');
    })).toBe(false);
    expect(warnings).toContain('Unknown inline element kind retained as visible text: unknown');

    const entityHeavy = parseContentXml(sheetXml('<p>' + '&amp;'.repeat(1500) + '</p>'));
    expect(entityHeavy.markdown).toHaveLength(1500);
  });

  it('plans only ordered storages and preserves hierarchy, order, metadata, Trash, and all Media', async () => {
    const source = await createFixture();
    const rootInfo = await readPlist(path.join(source, 'Info.plist'));
    expect(rootInfo.orderedStorages).toEqual(['Ubiquitous Library', 'project-one']);

    const plan = await planUlyssesBackup(source);
    expect(plan.manifest.counts).toMatchObject({
      sheets: 8,
      visibleSheets: 7,
      trashSheets: 1,
      projects: 1,
      materialSheets: 2,
      mediaFiles: 2,
      orphanMedia: 1,
      excludedInactiveSheets: 1,
      excluded_inactive: 1,
      favoritesCurrent: 1,
      favoritesStale: 1,
    });
    expect(plan.manifest.storages.map(function(storage: { reference: string }) {
      return storage.reference;
    })).toEqual(['Ubiquitous Library', 'project-one']);

    const personalGroup = plan.manifest.groups.find(function(group: { destinationPath: string }) {
      return group.destinationPath === 'Notes/SPECIMENS';
    });
    expect(personalGroup).toMatchObject({
      userIconName: 'scribble',
      collapsed: true,
      childOrder: ['deep-ulgroup'],
      effectiveChildOrder: ['deep-ulgroup'],
    });

    const notes = plan.manifest.sheets.filter(function(sheet: { project: string | null }) {
      return sheet.project === null;
    });
    expect(notes.map(function(sheet: { order: number }) { return sheet.order; })).toEqual([
      1000, 2000, 3000, 4000, 5000,
    ]);
    expect(new Set(notes.map(function(sheet: { order: number }) { return sheet.order; })).size).toBe(5);
    const projectSheets = plan.manifest.sheets.filter(function(sheet: { project: string | null }) {
      return sheet.project !== null;
    });
    expect(projectSheets.map(function(sheet: { order: number }) { return sheet.order; })).toEqual([1000, 2000, 3000]);
    expect(projectSheets.map(function(sheet: { batchBundlePath: string }) {
      return sheet.batchBundlePath;
    })).toEqual([
      'Chapter One - 66666666.textbundle',
      'Extras/Research Notes/Research - 77777777.textbundle',
      'Extras/Research Notes/Child Research - 99999999.textbundle',
    ]);
    expect(projectSheets.some(function(sheet: { batchBundlePath: string }) {
      return sheet.batchBundlePath.includes('Research Notes/Research Notes/');
    })).toBe(false);
    // Ulysses gives the Main group no row, so its display name (here
    // "Chapters") must not appear as a folder at all.
    expect(projectSheets.some(function(sheet: { batchBundlePath: string }) {
      return sheet.batchBundlePath.startsWith('Chapters/');
    })).toBe(false);
    expect(plan.manifest.groups.some(function(group: { destinationPath: string }) {
      return group.destinationPath === 'Projects/Book One/Working Draft';
    })).toBe(true);
    expect(plan.manifest.sheets.every(function(sheet: { batchBundlePath: string }) {
      return Buffer.byteLength(path.posix.basename(sheet.batchBundlePath), 'utf8') <= 240;
    })).toBe(true);
    const plannedPaths = [
      ...plan.manifest.sheets.flatMap(function(sheet: { destinationPath: string; batchBundlePath: string; media: Array<{ bundlePath: string }> }) {
        return [sheet.destinationPath, sheet.batchBundlePath, ...sheet.media.map(function(media) { return media.bundlePath; })];
      }),
      ...plan.manifest.groups.map(function(group: { destinationPath: string }) { return group.destinationPath; }),
      ...plan.manifest.batches.flatMap(function(batch: { directoryPath: string; zipPath: string }) {
        return [batch.directoryPath, batch.zipPath];
      }),
    ];
    expect(plannedPaths.every(function(value: string) {
      return value.split('/').every(function(component) {
        return Buffer.byteLength(component, 'utf8') <= 240;
      });
    })).toBe(true);
    const longTitle = plan.manifest.sheets.find(function(sheet: { writerId: string }) {
      return sheet.writerId === '2222222222222222';
    });
    expect(longTitle.title).toContain('长'.repeat(120));
    expect(longTitle.fileStem).toMatch(/ - 22222222$/);

    const first = plan.manifest.sheets.find(function(sheet: { writerId: string }) {
      return sheet.writerId === '1111111111111111';
    });
    expect(first).toMatchObject({
      destinationPath: 'Notes/SPECIMENS/First Scene A - 11111111.md',
      kind: 'material',
      goalWords: 750,
      keywords: ['alpha', 'beta'],
      notes: ['Private note'],
      favorite: true,
      orphanMediaCount: 1,
    });
    expect(first.media).toHaveLength(2);

    const artifact = plan.artifacts.find(function(item: { manifestSheet: unknown }) {
      return item.manifestSheet === first;
    });
    expect(Object.keys(artifact.info.odyssey).sort()).toEqual([
      'contentHash',
      'creationDate',
      'favorite',
      'goalWords',
      'keywords',
      'kind',
      'modificationDate',
      'note',
      'order',
      'sourceId',
      'sourcePath',
      'title',
    ]);
    expect(artifact.info.odyssey).toMatchObject({
      sourceId: '1111111111111111',
      kind: 'material',
      order: 1000,
      favorite: true,
      goalWords: 750,
      note: 'Private note',
    });
    expect(artifact.markdown).toContain('![Photo](<assets/Photo.aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.png>)');
    expect(artifact.markdown).not.toContain('## Ulysses Attachments');
    expect(artifact.markdown.split('Photo.aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.png')).toHaveLength(2);

    const annotated = plan.artifacts.find(function(item: { manifestSheet: { writerId: string } }) {
      return item.manifestSheet.writerId === '3333333333333333';
    });
    expect(annotated.markdown).toContain('Annotated visible^[foot note]');
    expect(renderManifestJson(plan.manifest)).toContain('"excluded_inactive": 1');
    expect(renderManifestMarkdown(plan.manifest)).toContain('Notes/SPECIMENS');
  });

  it('writes only to an explicit empty directory and emits selectable TextBundle ZIP roots', async () => {
    const source = await createFixture();
    const plan = await planUlyssesBackup(source);
    const destination = await mkdtemp(path.join(os.tmpdir(), 'odyssey-write-'));
    const manifest = await writeMigrationBatches(plan, destination);
    expect(manifest.mode).toBe('write');

    const output = await readdir(destination);
    expect(output.sort()).toEqual([
      'batches',
      'ulysses-migration-manifest.json',
      'ulysses-migration-manifest.md',
    ]);
    const projectBatch = manifest.batches.find(function(batch: { kind: string }) {
      return batch.kind === 'project';
    });
    const zipBytes = await readFile(path.join(destination, projectBatch.zipPath));
    const reader = new ZipReader(new BlobReader(new Blob([zipBytes])), { useWebWorkers: false });
    const entries = await reader.getEntries();
    await reader.close();
    const names = entries.filter(function(entry) { return !entry.directory; }).map(function(entry) {
      return entry.filename;
    });
    expect(names.some(function(name) { return name.startsWith('Chapter One'); })).toBe(true);
    expect(names.some(function(name) { return name.startsWith('Chapters/'); })).toBe(false);
    expect(names.some(function(name) { return name.startsWith('Extras/Research Notes/'); })).toBe(true);
    expect(names.some(function(name) { return name.startsWith('Projects/'); })).toBe(false);
    expect(names.some(function(name) { return name.includes('_project.md'); })).toBe(false);
    expect(projectBatch.actualMobileBudgetBytes).toBeLessThan(64 * 1024 * 1024);
    await expect(writeMigrationBatches(plan, destination)).rejects.toThrow(/non-empty directory/);

    const realEmpty = await mkdtemp(path.join(os.tmpdir(), 'odyssey-real-empty-'));
    const linkParent = await mkdtemp(path.join(os.tmpdir(), 'odyssey-link-parent-'));
    const linkedDestination = path.join(linkParent, 'linked-output');
    await symlink(realEmpty, linkedDestination);
    await expect(writeMigrationBatches(plan, linkedDestination)).rejects.toThrow(/symlink/);
  });
});

it('keeps mixed visible text in order, without repeating inline notes or exposing metadata',async()=>{
  const browser=await import('../src/importer/ulysses-backup');
  const xml=sheetXml('<p>开头</p>散文<unknownBlock>段落</unknownBlock><setting>秘密</setting>'
    +'<p>结尾<element kind="footnote">脚注</element></p>'
    +'<p><element kind="annotation">标注<attribute identifier="text"><string>注解</string></attribute></element></p>');
  for (const parse of [browser.parseContentXml, parseContentXml]) {
    const warnings:string[]=[];
    expect(parse(xml,warnings).markdown).toBe('开头\n散文\n段落\n结尾^[脚注]\n标注^[注解]');
    expect(warnings.join(' ')).toContain('Non-paragraph');
  }
});
