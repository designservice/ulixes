import { expect, it, vi } from 'vitest';
import { MarkdownView, TFile } from 'obsidian';
import { AttachmentRepository } from '../src/attachments';
import Plugin from '../src/main';

function fixture() {
  const file = new TFile('Notes/Essay.md');
  const image = new TFile('Media/a.png');
  const originals = ['![[a.png]]', '[cover](a.png)'];
  const text = '新稿🙂' + originals[0] + '段落' + originals[1] + '结尾';
  let stored = text;
  const processFrontMatter = vi.fn();
  const editor = Object.assign(new MarkdownView(), { file, getViewData: () => stored });
  const app = {
    workspace: { getLeavesOfType: () => [{ view: editor }] },
    metadataCache: {
      getFileCache: () => ({
        links: originals.map(original => ({
          original, link: 'a.png', position: {
            start: { offset: text.indexOf(original) },
            end: { offset: text.indexOf(original) + original.length },
          },
        })),
      }),
      getFirstLinkpathDest: () => image,
    },
    fileManager: { processFrontMatter },
    vault: {
      getAbstractFileByPath: (path: string) => path === file.path ? file : image,
      process: async (_file: unknown, transform: (s: string) => string) => { stored = transform(stored); },
    },
  };
  const plugin = new Plugin(app as never);
  Object.assign(plugin, { repository: {findProjectRoot: () => null}, isOdysseyWritingFile: () => true, refreshDashboards: vi.fn(), t: (zh: string) => zh });
  const record = new AttachmentRepository(app as never).listFor(file)[0]!;
  return { editor, text, processFrontMatter, async remove(current: string) {
    stored = current;
    await plugin.removeWritingFileAttachment(file, record);
    return stored;
  } };
}

it('removes only the two original links and keeps concurrent edits after them', async () => {
  const f = fixture();
  expect(await f.remove(f.text + '新增')).toBe('新稿🙂段落结尾新增');
  expect(f.processFrontMatter).not.toHaveBeenCalled();
});

it('aborts all removals including frontmatter on a single stale reference', async () => {
  const f = fixture();
  const changed = f.text.replace('段落', '这里已经修改过了');
  expect(await f.remove(changed)).toBe(changed);
  expect(f.processFrontMatter).not.toHaveBeenCalled();
});

it('protects an unsaved manuscript even when the Inspector owns focus', async () => {
  const f = fixture();
  f.editor.getViewData = () => '新增' + f.text;
  expect(await f.remove(f.text)).toBe(f.text);
  expect(f.processFrontMatter).not.toHaveBeenCalled();
});
