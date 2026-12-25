import path from 'node:path';

type PlistFixture = string | number | boolean | PlistFixture[] | { [key: string]: PlistFixture };

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function plistNode(value: PlistFixture): string {
  if (Array.isArray(value)) return `<array>${value.map(plistNode).join('')}</array>`;
  if (typeof value === 'object') {
    return `<dict>${Object.entries(value).map(([key, child]) => (
      `<key>${escapeXml(key)}</key>${plistNode(child)}`
    )).join('')}</dict>`;
  }
  if (typeof value === 'boolean') return value ? '<true/>' : '<false/>';
  if (typeof value === 'number') return `<integer>${value}</integer>`;
  return `<string>${escapeXml(value)}</string>`;
}

function plist(value: PlistFixture): string {
  return '<?xml version="1.0" encoding="UTF-8"?>'
    + '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
    + '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">'
    + `<plist version="1.0">${plistNode(value)}</plist>`;
}

export function sheetXml(body: string, extras = ''): string {
  return '<?xml version="1.0" encoding="UTF-8"?>'
    + `<sheet><markup/>${extras}<string xml:space="preserve">${body}</string></sheet>`;
}

export function selectedFile(relativePath: string, data: BlobPart): File {
  const file = new File([data], path.basename(relativePath));
  Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
  return file;
}

function addPlist(files: File[], relativePath: string, value: PlistFixture): void {
  files.push(selectedFile(relativePath, plist(value)));
}

export function addSheet(
  files: File[],
  root: string,
  id: string,
  xml: string,
  media: Record<string, BlobPart> = {},
  metadata: PlistFixture = { lastEditingDate: 0 },
): void {
  files.push(selectedFile(`${root}/${id}.ulysses/Content.xml`, xml));
  addPlist(files, `${root}/${id}.ulysses/Metadata.plist`, metadata);
  for (const [name, data] of Object.entries(media)) {
    files.push(selectedFile(`${root}/${id}.ulysses/Media/${name}`, data));
  }
}

export function createVirtualBackup(root = 'Browser Fixture.ulbackup'): File[] {
  const files: File[] = [];
  addPlist(files, `${root}/Info.plist`, {
    orderedStorages: ['Notes Library', 'project-1'],
    isManualBackup: true,
    timestamp: '2026-07-16T00:00:00Z',
    version: 31,
  });

  const notes = `${root}/Notes Library.ulstoragebackup`;
  addPlist(files, `${notes}/Info.plist`, {
    storageIdentifier: 'Notes Library',
    storageType: 'ubiquitous',
    wasActive: true,
  });
  const groups = `${notes}/Content/Groups-ulgroup`;
  addPlist(files, `${groups}/Info.ulgroup`, {
    displayName: 'Notes',
    userIconName: 'All',
    childOrder: ['personal-ulgroup'],
    sheetClusters: [],
  });
  const personal = `${groups}/personal-ulgroup`;
  addPlist(files, `${personal}/Info.ulgroup`, {
    displayName: 'SPECIMENS',
    userIconName: 'Scribble',
    childOrder: ['deep-ulgroup'],
    sheetClusters: [['sheet-b.ulysses', 'sheet-a.ulysses']],
  });
  addSheet(files, personal, 'sheet-a', sheetXml('<p>Second ordered sheet</p>'), {}, {
    lastEditingDate: 725_760_000,
    activityHistory: [
      { date: '2023-12-02' },
      { date: '2023-12-01' },
    ],
  });
  addSheet(files, personal, 'sheet-b', sheetXml(
    '<p><tags><tag kind="heading1">#</tag></tags>First ordered sheet</p>'
      + '<p><element kind="image"><attribute identifier="image">image-id</attribute>'
      + '<attribute identifier="title">Reference</attribute></element></p>',
    '<setting name="material" value="YES"/>'
      + '<attachment type="keywords">alpha, beta</attachment>'
      + '<attachment type="goal" counterIdentifier="words" targetResult="750" goalType="atLeast"/>'
      + '<attachment type="note"><string><p>Private note</p></string></attachment>'
      + '<attachment type="file">image-id</attachment>'
      + '<attachment type="file">pdf-id</attachment>'.repeat(2),
  ), {
    'Reference.image-id.png': new Uint8Array([1, 2, 3]),
    'Research.pdf-id.pdf': new Uint8Array([4, 5, 6]),
    'orphan.bin': new Uint8Array([7]),
  });
  const deep = `${personal}/deep-ulgroup`;
  addPlist(files, `${deep}/Info.ulgroup`, {
    displayName: 'Deep',
    childOrder: [],
    sheetClusters: [['sheet-c.ulysses']],
  });
  addSheet(files, deep, 'sheet-c', sheetXml('<p>Deep note</p>'));

  const unfiled = `${notes}/Content/Unfiled-ulgroup`;
  addPlist(files, `${unfiled}/Info.ulgroup`, {
    displayName: 'Unfiled',
    userIconName: 'Inbox',
    childOrder: [],
    sheetClusters: [['inbox.ulysses']],
  });
  addSheet(files, unfiled, 'inbox', sheetXml('<p>Inbox note</p>'));
  const notesTrash = `${notes}/Content/Trash-ultrash`;
  addPlist(files, `${notesTrash}/Info.ultrash`, {
    displayName: 'Trash', childOrder: [], sheetClusters: [['deleted.ulysses']],
  });
  addSheet(files, notesTrash, 'deleted', sheetXml('<p>Deleted note</p>'));

  const project = `${root}/project-1.ulstoragebackup`;
  addPlist(files, `${project}/Info.plist`, {
    storageIdentifier: 'project-1', storageType: 'ubiquitousProject', wasActive: true,
  });
  addPlist(files, `${project}/Content/Info.ulgroup`, {
    displayName: 'Book One',
    userIconName: 'BookClosed',
    goal: { counterIdentifier: 'words', targetResult: 50_000 },
  });
  const main = `${project}/Content/Main-ulgroup`;
  addPlist(files, `${main}/Info.ulgroup`, {
    displayName: 'BatchGreen',
    userIconName: 'Sheets',
    childOrder: ['stories-ulgroup'],
    sheetClusters: [],
  });
  const stories = `${main}/stories-ulgroup`;
  addPlist(files, `${stories}/Info.ulgroup`, {
    displayName: 'Stories', childOrder: [], sheetClusters: [['chapter.ulysses']],
  });
  addSheet(files, stories, 'chapter', sheetXml('<p>Chapter one</p>'));
  const extras = `${project}/Content/Extras-ulgroup`;
  addPlist(files, `${extras}/Info.ulgroup`, {
    displayName: 'Extras', childOrder: [], sheetClusters: [['research.ulysses']],
  });
  addSheet(files, extras, 'research', sheetXml('<p>Research</p>'));
  for (const [sourceName, title] of [
    ['Templates-ulgroup', 'Template'],
    ['Trash-ultrash', 'Project trash'],
    ['Imported-ulgroup', 'Pending sheet'],
  ] as const) {
    const packagePath = `${project}/Content/${sourceName}`;
    addPlist(files, `${packagePath}/${sourceName.endsWith('ultrash') ? 'Info.ultrash' : 'Info.ulgroup'}`, {
      displayName: title, childOrder: [], sheetClusters: [[`${title}.ulysses`]],
    });
    addSheet(files, packagePath, title, sheetXml(`<p>${title}</p>`));
  }

  const inactive = `${root}/inactive.ulstoragebackup`;
  addPlist(files, `${inactive}/Info.plist`, {
    storageIdentifier: 'inactive', storageType: 'ubiquitous', wasActive: false,
  });
  const inactiveInbox = `${inactive}/Content/Unfiled-ulgroup`;
  addPlist(files, `${inactiveInbox}/Info.ulgroup`, {
    displayName: 'Unfiled', childOrder: [], sheetClusters: [['must-not-import.ulysses']],
  });
  addSheet(files, inactiveInbox, 'must-not-import', sheetXml('<p>Must not import</p>'));
  return files;
}
