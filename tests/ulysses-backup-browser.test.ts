import { describe, expect, it } from 'vitest';
import {
  parseUlyssesPlist,
  scanUlyssesBackupFiles,
} from '../src/importer/ulysses-backup';

import { createVirtualBackup, selectedFile, sheetXml } from './mocks/virtual-backup';

describe('browser-safe Ulysses backup scanner', () => {
  it('preserves Notes and arbitrary Project group hierarchy and all Media files', async () => {
    const files = createVirtualBackup();
    const first = await scanUlyssesBackupFiles(files);
    const second = await scanUlyssesBackupFiles(files);

    expect(first.safety).toEqual({ sourceReadOnly: true, activeLibraryRead: false });
    expect(first.source.orderedStorages).toEqual(['Notes Library', 'project-1']);
    expect(first.notes.map((candidate) => candidate.groupPath)).toEqual([
      'Groups/SPECIMENS',
      'Groups/SPECIMENS',
      'Groups/SPECIMENS/Deep',
      'Unfiled',
      'Trash',
    ]);
    expect(first.notes.map((candidate) => candidate.title)).toEqual([
      'First ordered sheet',
      'Second ordered sheet',
      'Deep note',
      'Inbox note',
      'Deleted note',
    ]);
    expect(first.notes[1]).toMatchObject({
      creationDate: '2023-12-01T00:00:00.000Z',
      modificationDate: '2024-01-01T00:00:00.000Z',
    });
    const media = first.notes[0]!;
    expect(media.kind).toBe('material');
    expect(media.goalWords).toBe(750);
    expect(media.keywords).toEqual(['alpha', 'beta']);
    expect(media.note).toBe('Private note');
    expect(media.assets).toHaveLength(3);
    expect(media.warnings).toEqual([]);
    expect(media.assets.find(asset => asset.name === 'orphan.bin')?.standalone).toBe(true);
    expect(media.markdown).toContain('![Reference](<assets/Reference.image-id.png>)');
    expect(media.markdown).not.toContain('Ulysses Attachments');
    expect(media.assets.filter(asset => asset.standalone).map(asset => asset.name).sort())
      .toEqual(['Research.pdf-id.pdf', 'orphan.bin']);
    expect(media.markdown.split('Reference.image-id.png')).toHaveLength(2);
    expect(media.markdown).not.toContain('Research.pdf-id.pdf');
    expect(media.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(second.notes[0]!.hash).toBe(media.hash);

    expect(first.projects).toHaveLength(1);
    expect(first.projects[0]!.name).toBe('Book One');
    expect(first.projects[0]!.goalWords).toBe(50_000);
    expect(first.projects[0]!.candidates.map((candidate) => candidate.groupPath)).toEqual([
      'Stories',
      'Extras',
      'Extras/Templates',
      'Extras/Trash',
      'Extras/Pending',
    ]);
    expect(first.groupAppearances).toEqual(expect.arrayContaining([
      {
        scope: 'notes',
        groupPath: 'Groups/SPECIMENS',
        ulyssesIconName: 'Scribble',
      },
      {
        scope: 'notes',
        groupPath: 'Unfiled',
        ulyssesIconName: 'Inbox',
      },
      {
        scope: 'project',
        projectName: 'Book One',
        groupPath: '',
        ulyssesIconName: 'BookClosed',
      },
    ]));
    // The Main group is transparent — Ulysses gives it no row, so it has no
    // appearance of its own and must not overwrite the Project's own icon.
    expect(first.groupAppearances).not.toContainEqual(
      expect.objectContaining({ projectName: 'Book One', ulyssesIconName: 'Sheets' }),
    );
    expect(first.notes.some((candidate) => candidate.title === 'Must not import')).toBe(false);
    expect(first.skipped).toContain('Browser Fixture.ulbackup/inactive.ulstoragebackup');
    expect(first.unlistedStorages).toEqual([{path:first.skipped[0],name:'inactive.ulstoragebackup',packages:1}]);
  });

  it('keeps sheet hashes stable when a newer backup snapshot has a different root folder', async () => {
    const first = await scanUlyssesBackupFiles(createVirtualBackup('Snapshot 2026-07-15.ulbackup'));
    const renamed = await scanUlyssesBackupFiles(createVirtualBackup('Snapshot 2026-07-16.ulbackup'));

    expect(renamed.notes.map((candidate) => candidate.hash))
      .toEqual(first.notes.map((candidate) => candidate.hash));
    expect(renamed.projects.flatMap((project) => project.candidates.map((candidate) => candidate.hash)))
      .toEqual(first.projects.flatMap((project) => project.candidates.map((candidate) => candidate.hash)));
  });

  it('parses a synthetic binary Info.plist without plutil', async () => {
    // Python plistlib FMT_BINARY, no local library or backup required.
    const data = Buffer.from('YnBsaXN0MDDSAQIDBF5pc01hbnVhbEJhY2t1cF8QD29yZGVyZWRTdG9yYWdlcwmjBQYHXxASVWJpcXVpdG91cyBMaWJyYXJ5VWFscGhhVGJldGEIDRwuLzNITgAAAAAAAAEBAAAAAAAAAAgAAAAAAAAAAAAAAAAAAABT', 'base64');
    const file = selectedFile('Sample.ulbackup/Info.plist',new Uint8Array(data));
    expect(parseUlyssesPlist(await file.arrayBuffer())).toEqual({
      isManualBackup:true, orderedStorages:['Ubiquitous Library','alpha','beta']
    });
  });
});

it('converts paragraph styles and inline formatting independently of editor themes', async () => {
  const levels = [1,2,3,4,5,6];
  const paragraph = (kind:string, text:string) => '<p><tags><tag kind="'+kind+'"/></tags>'+text+'</p>';
  const xml = sheetXml('<p>正文</p>'+levels.map(n=>paragraph('heading'+n,'标题'+n)).join('')
    +paragraph('orderedList','编号')+paragraph('unorderedList','项目')+paragraph('blockquote','引用')
    +paragraph('divider','')+paragraph('codeblock','    x = 2'+String.fromCharCode(96).repeat(3))
    +'<p><element kind="delete">保留原文</element></p>'
    +'<p><element kind="mark">重点</element> <element kind="inlineComment">批注</element></p>'
    +'<p><element kind="strong">粗体</element> <element kind="emph">斜体</element>'
    +' <element kind="link"><attribute identifier="url">https://example.org</attribute>链接</element></p>');
  const files = createVirtualBackup().map(file=>file.webkitRelativePath.endsWith('/inbox.ulysses/Content.xml')
    ? selectedFile(file.webkitRelativePath,xml) : file);
  const {notes} = await scanUlyssesBackupFiles(files);
  const result = notes.find(n=>n.groupPath==='Unfiled')!.markdown;
  for (const text of ['正文',...levels.map(n=>'#'.repeat(n)+' 标题'+n),'1. 编号','- 项目','> 引用',
    '\n***\n','    x = 2','~~保留原文~~','==重点==','%% 批注 %%','**粗体**','*斜体*','[链接](<https://example.org>)']) expect(result).toContain(text);
});

it('identifies skipped storage by backup in combined previews without disclosing archive paths in results',async()=>{
  const {combineLibraries}=await import('../src/importer/combine-libraries');
  const {scanDetails,importReport}=await import('../src/importer/report');
  const t=(_cn:string,en:string)=>en;
  const one=await scanUlyssesBackupFiles(createVirtualBackup());
  const plan={...one,notes:[],projects:[],groupAppearances:[],warnings:one.warnings.filter(w=>w.startsWith('Storage was not listed'))};
  const both=combineLibraries([{name:'A.zip',plan},{name:'B.zip',plan}],{maxEntries:100,maxReadBytes:10000},t);
  const {rows,other}=scanDetails(both.skipped,both.warnings,t,both.unlistedStorages);
  expect(other).toEqual([]);
  expect(rows.map(row=>row.sourcePath)).toEqual(['A · inactive','B · inactive']);
  const text=importReport(rows,{imported:10,skipped:2,warnings:0,failed:0},[],t);
  expect(text).toContain('Folders skipped: 2');
  expect(text).toContain('Sheets imported: 10');
  expect(text).not.toMatch(/ulstoragebackup|ulbackup|Content.xml/);
});
