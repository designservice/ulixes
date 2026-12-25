import { describe, expect, it } from 'vitest';
import { TFile, TFolder, WorkspaceLeaf } from 'obsidian';
import { WritingRepository, deriveSheetDisplay } from '../src/repository';
import { NotesRepository } from '../src/notes/notes-repository';
import { WriterLibraryView } from '../src/views/library-view';

function preview() {
  return new WriterLibraryView(new WorkspaceLeaf(), {
    settings: { showMaterialsInLibrary: true }, t: (_zh: string, en: string) => en,
  } as never) as any;
}

describe('Sheet titles come from content', () => {
  it.each(['正文', '## 第二节', '###### 注释', '**整行加粗**', '__强调__', '#标签',
    '    # code', '> # 引用', '开头\n# 后面的标题', '~~~md\n# 示例\n~~~', '#', '# ###'])(
    'keeps %s out of the title style', (body) => {
      expect(deriveSheetDisplay(body, 'secret').hasExplicitTitle).toBe(false);
    },
  );

  it('recognizes one leading H1 after metadata and blank lines and removes optional closing hashes', () => {
    expect(deriveSheetDisplay('\uFEFF---\r\nulysses-source-id: X\r\n---\r\n\r\n# **海风** ##\r\n正文', 'secret'))
      .toEqual({ title: '海风', excerpt: '正文', hasExplicitTitle: true, hasPreviewText: true });
  });

  it('keeps image paths and dimensions out of both lists while preserving captions and source search', () => {
    const sourceMarkdown = '# 旅行\n![[pics/DSC_0178.JPG|280x360]] ![[photo.heic]]\n![[sky.png|晚霞]]\n![[Plans#Map]]';
    const display = deriveSheetDisplay(sourceMarkdown, 'secret');
    expect(display.excerpt).toBe('(img) (img)\n晚霞\nPlans#Map');
    expect(deriveSheetDisplay('![[photo.webp|320]]', 'secret').title).toBe('(img)');
    const row = { ...display, documentType: 'markdown', file: { path: 'notes.md' }, sheet: { ...display, sourceMarkdown } };
    const view = preview();
    view.searchScope = 'anywhere';
    view.searchTerm = 'dsc_0178';
    expect(view.filteredDocuments([row])).toEqual([row]);
    expect(view.snippets.get(row)).toContain('DSC_0178');
  });

  it.each(['Notes/New', 'Notes/Imported', 'External/Archive', 'Projects/Book/Chapters'])(
    'uses identical previews and searches in %s', async (folder) => {
      const file = new TFile(folder + '/UniqueFilename.md');
      const metadata = folder.includes('Imported') ? { 'ulysses-source-id': 'a' } : {};
      const root = new TFolder('');
      const external = new TFolder('External');
      external.parent = root;
      root.children.push(external);
      const app = {
        vault: { getRoot: () => root, getAbstractFileByPath: (path: string) => path === external.path ? external : null },
        metadataCache: { getFileCache: () => ({ frontmatter: metadata }) },
      } as never;
      const projects = new WritingRepository(app, () => ({} as never));
      const notes = new NotesRepository(app, () => 'Notes', () => 'Projects');
      const view = preview();
      for (const [markdown, expected, heading] of [
        ['', 'Empty Sheet', false], ['首段\n下一行', '首段\n下一行', false],
        ['## 首段', '首段', false], ['**首段**', '首段', false],
        ['# 首段\n正文', '首段', true], ['UniqueFilename', 'UniqueFilename', false],
      ] as const) {
        const sheet = folder.startsWith('Projects/')
          ? await projects.getSheet(file, markdown) : await notes.getNote(file, markdown);
        const row = { ...sheet, sheet, documentType: 'markdown' };
        expect(sheet?.hasExplicitTitle).toBe(heading);
        expect(view.sheetPreviewLabel(row, !heading)).toBe(expected);
        view.searchScope = 'title';
        view.searchTerm = '首段';
        expect(view.filteredDocuments([row])).toHaveLength(heading ? 1 : 0);
        view.searchTerm = 'uniquefilename';
        expect(view.filteredDocuments([row])).toHaveLength(0);
        view.searchScope = 'anywhere';
        expect(view.filteredDocuments([row])).toHaveLength(1);
      }
    },
  );
});
