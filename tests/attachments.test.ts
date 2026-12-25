import { describe, expect, it, vi } from 'vitest';
import { Menu, TFile, WorkspaceLeaf, type MockElement } from 'obsidian';
import { AttachmentRepository } from '../src/attachments';
import { extractNotes, WriterDashboardView } from '../src/views/dashboard-view';

function reference(link: string, offset: number, displayText?: string) {
  return {
    link,
    original: link,
    displayText,
    position: {
      start: { line: 0, col: offset, offset },
      end: { line: 0, col: offset + link.length, offset: offset + link.length },
    },
  };
}

function descendants(root: MockElement): MockElement[] {
  return root.children.flatMap((child) => [child, ...descendants(child)]);
}

describe('AttachmentRepository', () => {
  it('resolves embeds and links, excludes document formats, de-duplicates, and keeps source order', () => {
    const source = new TFile('Notes/Essay.md');
    const image = new TFile('Media/Cover.png');
    const pdf = new TFile('References/Paper.pdf');
    const markdown = new TFile('Notes/Other.md');
    const canvas = new TFile('Notes/Map.canvas');
    const base = new TFile('Notes/Index.base');
    const destinations = new Map([
      ['Media/Cover.png', image],
      ['References/Paper.pdf', pdf],
      ['Notes/Other.md', markdown],
      ['Notes/Map.canvas', canvas],
      ['Notes/Index.base', base],
    ]);
    const app = {
      metadataCache: {
        getFileCache: () => ({
          embeds: [
            reference('Media/Cover.png#hero', 40, 'Cover'),
            reference('Notes/Map.canvas', 5),
          ],
          links: [
            reference('References/Paper.pdf', 10, 'Research paper'),
            reference('Media/Cover.png', 80),
            reference('Notes/Other.md', 2),
            reference('Notes/Index.base', 3),
            reference('https://example.com/file.pdf', 1),
          ],
        }),
        getFirstLinkpathDest: (link: string) => destinations.get(link) ?? null,
      },
    };

    const attachments = new AttachmentRepository(app as never).listFor(source);

    expect(attachments).toHaveLength(2);
    expect(attachments.map((item) => item.file.path)).toEqual([
      'References/Paper.pdf',
      'Media/Cover.png',
    ]);
    expect(attachments[0]).toMatchObject({
      kind: 'pdf',
      label: 'Research paper',
      embedded: false,
      position: 10,
      occurrences: 1,
    });
    expect(attachments[1]).toMatchObject({
      kind: 'image',
      label: 'Cover',
      embedded: true,
      position: 40,
      occurrences: 2,
    });
  });

  it('returns no attachments for non-Markdown sources or unavailable metadata', () => {
    const app = { metadataCache: { getFileCache: vi.fn(() => null) } };
    const repository = new AttachmentRepository(app as never);

    expect(repository.listFor(null)).toEqual([]);
    expect(repository.listFor(new TFile('Notes/Map.canvas'))).toEqual([]);
    expect(repository.listFor(new TFile('Notes/Empty.md'))).toEqual([]);
  });

  it('includes files explicitly attached through Ulixes frontmatter', () => {
    const source = new TFile('Notes/Essay.md');
    const image = new TFile('Notes/_assets/Cover.png');
    const pdf = new TFile('Notes/_assets/Research.pdf');
    const app = {
      metadataCache: {
        getFileCache: () => ({
          frontmatter: {
            'odyssey-attachments': [image.path, pdf.path],
          },
        }),
      },
      vault: {
        getAbstractFileByPath: (path: string) => (
          path === image.path ? image : path === pdf.path ? pdf : null
        ),
      },
    };

    const attachments = new AttachmentRepository(app as never).listFor(source);

    expect(attachments.map((item) => [item.file.path, item.kind])).toEqual([
      [image.path, 'image'],
      [pdf.path, 'pdf'],
    ]);
  });
});

describe('WriterDashboardView', () => {
  it('keeps every imported and locally edited note as a separate item', async () => {
    expect(extractNotes({
      'ulysses-note': 'Legacy joined copy',
      'ulysses-notes': ['First imported note', 'Second imported note'],
    })).toEqual(['First imported note', 'Second imported note']);
    expect(extractNotes({
      'odyssey-notes': ['First local note', 'Second local note', 'Third local note'],
      'ulysses-notes': ['Old imported note'],
    })).toEqual(['First local note', 'Second local note', 'Third local note']);

    const source = new TFile('Notes/Essay.md');
    const setWritingFileNotes = vi.fn(async () => true);
    const plugin = {
      app: {
        metadataCache: {
          getFileCache: () => ({
            headings: [],
            frontmatter: { 'ulysses-notes': ['First imported note', 'Second imported note'] },
          }),
          getFirstLinkpathDest: () => null,
        },
        vault: {
          cachedRead: async () => '# Essay\n\nBody',
          getResourcePath: () => '',
        },
      },
      t: (_zh: string, en: string) => en,
      closeDashboard: vi.fn(),
      openFile: vi.fn(async () => undefined),
      setWritingFileGoal: vi.fn(async () => undefined),
      setWritingFileCreationDate: vi.fn(async () => undefined),
      editWritingFileKeywords: vi.fn(async () => undefined),
      setWritingFileNotes,
      addWritingFileAttachments: vi.fn(async () => undefined),
      removeWritingFileAttachment: vi.fn(async () => undefined),
      revealWritingHeading: vi.fn(async () => undefined),
    };
    const view = new WriterDashboardView(new WorkspaceLeaf(), plugin as never);
    await view.setSource(source);
    view.showTab('notes');

    let noteItems = descendants(view.contentEl as unknown as MockElement)
      .filter((element) => element.hasClass('ms-dashboard-source-note'));
    expect(noteItems.map((element) => element.textContent)).toEqual([
      'First imported note',
      'Second imported note',
    ]);

    const mutable = view['panel'] as unknown as {
      snapshot: { source: TFile; notes: string[] };
      beginNoteEditing(index: number): void;
      noteDraft: string;
      saveNote(): Promise<void>;
      removeNote(index: number): Promise<void>;
    };
    mutable.snapshot = { ...mutable.snapshot, source, notes: ['One', 'Two'] };
    mutable.beginNoteEditing(2);
    mutable.noteDraft = 'Three';
    await mutable.saveNote();
    expect(setWritingFileNotes).toHaveBeenLastCalledWith(source, ['One', 'Two', 'Three'], ['One', 'Two'], null);

    mutable.snapshot = { ...mutable.snapshot, source, notes: ['One', 'Two', 'Three'] };
    await mutable.removeNote(1);
    expect(setWritingFileNotes).toHaveBeenLastCalledWith(source, ['One', 'Three'], ['One', 'Two', 'Three']);

    noteItems = descendants(view.contentEl as unknown as MockElement)
      .filter((element) => element.hasClass('ms-dashboard-source-note'));
    expect(noteItems).toBeDefined();
  });

  it('exposes five tabs and opens an attachment through the host plugin', async () => {
    const source = new TFile('Notes/Essay.md');
    source.stat.ctime = Date.parse('2025-02-14T19:54:00Z');
    source.stat.mtime = Date.now();
    const image = new TFile('Media/Cover.png');
    const backlink = new TFile('Notes/Backlink.md');
    const openFile = vi.fn(async () => undefined);
    const revealWritingHeading = vi.fn(async () => undefined);
    const closeDashboard = vi.fn();
    const plugin = {
      app: {
        metadataCache: {
          getFileCache: (file:TFile) => file === backlink
            ? {headings: [{ heading: 'Related sheet', level: 1, position: reference('', 0).position }]}
            : ({
            embeds: [reference('Media/Cover.png', 5, 'Cover')],
            links: [reference('https://www.youtube.com/watch?v=2', 20)],
            headings: [{ heading: 'Opening', level: 1, position: reference('', 0).position }],
            frontmatter: { 'ulysses-note': 'Source note' },
          }),
          getFirstLinkpathDest: () => image,
          resolvedLinks: {
            [backlink.path]: { [source.path]: 2 },
          },
        },
        vault: {
          cachedRead: async () => '# Opening\n\nBody https://www.youtube.com/watch?v=2',
          getResourcePath: () => 'app://cover.png',
          getAbstractFileByPath: (path: string) => path === backlink.path ? backlink : null,
        },
      },
      t: (_zh: string, en: string) => en,
      closeDashboard,
      openFile,
      setWritingFileGoal: vi.fn(async () => undefined),
      setWritingFileCreationDate: vi.fn(async () => undefined),
      editWritingFileKeywords: vi.fn(async () => undefined),
      setWritingFileNotes: vi.fn(async () => undefined),
      addWritingFileAttachments: vi.fn(async () => undefined),
      removeWritingFileAttachment: vi.fn(async () => undefined),
      revealWritingHeading,
    };
    const view = new WriterDashboardView(new WorkspaceLeaf(), plugin as never);

    await view.setSource(source);

    const root = view.contentEl as unknown as MockElement;
    const toolbar = descendants(root).find((element) => element.hasClass('ms-dashboard-toolbar'));
    const tablist = descendants(root).find((element) => element.hasClass('ms-dashboard-tabs'));
    const close = descendants(root).find((element) => element.hasClass('ms-dashboard-close'));
    expect(toolbar).toBeDefined();
    expect(tablist).toBeDefined();
    expect(toolbar && descendants(toolbar).includes(close as MockElement)).toBe(true);
    expect(tablist && descendants(tablist).includes(close as MockElement)).toBe(false);
    close?.click();
    expect(closeDashboard).toHaveBeenCalledOnce();

    const tabs = descendants(root).filter((element) => element.hasClass('ms-dashboard-tab'));
    expect(tabs).toHaveLength(5);
    expect(tabs.map((element) => element.attributes.get('aria-label'))).toEqual([
      'Overview',
      'Statistics',
      'Outline',
      'Media',
      'Notes',
    ]);
    expect(tabs.map((element) => element.attributes.get('aria-selected'))).toEqual([
      'true',
      'false',
      'false',
      'false',
      'false',
    ]);
    const overviewText = descendants(root).map((element) => element.textContent);
    expect(overviewText).toEqual(expect.arrayContaining([
      'Progress',
      'Keywords',
      'Outline',
      'Links',
      'Incoming Links',
      'Notes',
      'Media',
    ]));
    expect(overviewText).not.toContain('Created');
    expect(overviewText).not.toContain('Modified');
    const outgoingLink = descendants(root)
      .find((element) => element.hasClass('ms-dashboard-link'));
    // The Inspector points back into the manuscript: a link is a button that
    // moves the editor to the line carrying it, not an anchor to a new page.
    expect(outgoingLink?.tagName).toBe('button');
    expect(outgoingLink?.attributes.get('href')).toBeUndefined();
    expect(outgoingLink?.attributes.get('aria-label')).toBe('https://www.youtube.com/watch?v=2');
    outgoingLink?.click();
    expect(revealWritingHeading).toHaveBeenCalledWith(source, 2);
    expect(outgoingLink?.children[1]?.textContent).toBe('youtube.com/watch?v=2');
    expect(descendants(root).some((element) => element.hasClass('ms-dashboard-dates'))).toBe(false);
    const incomingLink = descendants(root)
      .find((element) => element.hasClass('ms-dashboard-incoming-link'));
    expect(incomingLink?.textContent).toBe('');
    expect(incomingLink?.children.map((child) => child.textContent)).toEqual(['Related sheet', '2']);
    expect(incomingLink?.attributes.get('aria-label')).toBe('Related sheet');
    incomingLink?.click();
    expect(openFile).toHaveBeenCalledWith(backlink);

    tabs[1]?.click();
    const statsText = descendants(root).map((element) => element.textContent);
    expect(statsText).toEqual(expect.arrayContaining([
      'Counter',
      'Reading Time',
      'Without Spaces',
      'Words/Sentence',
    ]));

    tabs[2]?.click();
    const outlineJump = descendants(root).find((element) => element.hasClass('ms-dashboard-outline-jump'));
    expect(outlineJump?.children[0]?.hasClass('ms-dashboard-outline-bullet')).toBe(true);
    expect(outlineJump?.children[1]?.hasClass('ms-dashboard-outline-label')).toBe(true);
    expect(outlineJump?.children[1]?.textContent).toBe('Opening');
    outlineJump?.click();
    expect(revealWritingHeading).toHaveBeenCalledWith(source, 0);

    tabs[3]?.click();
    const attachment = descendants(root).find((element) => element.dataset.attachmentPath === image.path);
    expect(attachment).toBeDefined();
    attachment?.click();
    expect(openFile).toHaveBeenCalledWith(image);

    const removeWritingFileAttachment = plugin.removeWritingFileAttachment;
    for (const listener of attachment?.listeners.get('contextmenu') ?? []) {
      listener({ preventDefault: vi.fn() });
    }
    const removeItem = Menu.lastShown?.items.find(
      (item) => item !== 'separator' && item.title === 'Remove from sheet',
    );
    expect(removeItem).not.toBeUndefined();
    if (removeItem !== 'separator') removeItem?.clickHandler?.();
    await vi.waitFor(() => {
      expect(removeWritingFileAttachment).toHaveBeenCalledWith(
        source,
        expect.objectContaining({ file: image }),
      );
    });
  });
});

it.each(['_assets/shared/图%201.pdf','../_assets/shared/图%201.pdf'])('ignores a cached namesake for a shared link %s',path=>{
  const source=new TFile(path.startsWith('.')?'Projects/Book/Chapters/A.md':'Projects/Book/A.md');
  const wrong=new TFile('_assets/shared/图 1.pdf');
  const right=new TFile('Projects/Book/_assets/shared/图 1.pdf');
  let present=false;
  const app={
    vault:{getAbstractFileByPath:(key:string)=>present && key===right.path?right:null},
    metadataCache:{getFileCache:()=>({links:[reference(path,0)]}),getFirstLinkpathDest:()=>wrong},
  };
  const repo=new AttachmentRepository(app as never);
  expect(repo.listFor(source)).toEqual([]);
  present=true;
  expect(repo.listFor(source).map(row=>row.file)).toEqual([right]);
});
