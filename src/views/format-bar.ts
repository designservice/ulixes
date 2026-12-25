import { createDetachedEl, focusedLeaf } from '../windows';
import { Menu, setIcon } from 'obsidian';
import type { MarkdownView } from 'obsidian';

type Translate = (zh: string, en: string) => string;
const inline = [
  ['toggle-bold', '粗体', 'Bold', 'B'],
  ['toggle-italics', '斜体', 'Italic', 'odyssey-italic'],
  ['insert-link', '插入链接', 'Insert link', 'f7-link'],
] as const;
const blocks = [
  ['set-heading-0', '正文', 'Paragraph', 'odyssey-paragraph'],
  ['set-heading-1', '一级标题', 'Heading 1', 'heading-1'],
  ['set-heading-2', '二级标题', 'Heading 2', 'heading-2'],
  ['set-heading-3', '三级标题', 'Heading 3', 'heading-3'],
  ['set-heading-4', '四级标题', 'Heading 4', 'heading-4'],
  ['set-heading-5', '五级标题', 'Heading 5', 'heading-5'],
  ['set-heading-6', '六级标题', 'Heading 6', 'heading-6'],
  ['toggle-blockquote', '引用', 'Blockquote', 'quote'],
  ['toggle-bullet-list', '无序列表', 'Bulleted list', 'list'],
  ['toggle-numbered-list', '有序列表', 'Numbered list', 'list-ordered'],
] as const;
const extras = [
  ['toggle-highlight', '高亮', 'Highlight', 'highlighter'],
  ['toggle-strikethrough', '删除线', 'Strikethrough', 'strikethrough'],
  ['toggle-code', '行内代码', 'Inline code', 'code'],
  ['toggle-comments', '注释', 'Comment', 'message-square'],
  ['insert-codeblock', '代码块', 'Code block', 'square-code'],
  ['insert-horizontal-rule', '分隔线', 'Horizontal rule', 'minus'],
  ['insert-footnote', '脚注', 'Footnote', 'superscript'],
  ['insert-table', '表格', 'Table', 'table'],
] as const;
type Format = (typeof inline | typeof blocks | typeof extras)[number][0];

// Let Obsidian handle selections, Markdown syntax, clipboard links and undo.
// A menu can outlive the sheet it was opened on.
export function syncFormatBar(actions: HTMLElement, view: MarkdownView | null, t: Translate,
  writable: () => boolean): void {
  const current = actions.querySelector<HTMLElement>('.ms-format-bar');
  if (!view || view.getMode?.() !== 'source') {
    current?.remove();
    return;
  }
  const label = t('格式', 'Formatting');
  if (current?.getAttribute('aria-label') === label) return;
  current?.remove();

  const group = createDetachedEl(actions.ownerDocument, 'div');
  group.className = 'ms-format-bar';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', label);
  const button = (caption: string, glyph: string) => {
    const control = group.createEl('button', { cls: 'clickable-icon', type: 'button',
      attr: { 'aria-label': caption } });
    if (glyph === 'B') control.textContent = glyph;
    else setIcon(control, glyph);
    control.addEventListener('mousedown', event => event.preventDefault());
    return control;
  };

  const run = (command: Format, file = view.file) => {
    const workspace = view.app.workspace;
    const canApply = () => group.isConnected && file && view.file === file && view.leaf.view === view
      && view.getMode() === 'source' && writable();
    if (!canApply()) return;
    if (focusedLeaf(workspace) !== view.leaf) workspace.setActiveLeaf(view.leaf, { focus: false });
    view.editor.focus();
    if (!canApply() || focusedLeaf(workspace) !== view.leaf) return;
    const app = view.app as typeof view.app & { commands?: { executeCommandById(id: string): boolean } };
    app.commands?.executeCommandById('editor:' + command);
  };
  for (const [command, zh, en, glyph] of inline) {
    button(t(zh, en), glyph).addEventListener('click', () => run(command));
  }
  const paragraph = button(t('段落格式', 'Paragraph styles'), 'odyssey-paragraph');
  paragraph.setAttribute('aria-haspopup', 'menu');
  paragraph.addEventListener('click', () => {
    const file = view.file;
    const menu = new Menu();
    const option = ([command, zh, en, icon]: readonly [Format, string, string, string]) =>
      menu.addItem(item => item.setTitle(t(zh, en)).setIcon(icon === 'B' ? 'bold' : icon).onClick(() => run(command, file)));
    if (!group.firstElementChild?.getClientRects().length) {
      inline.forEach(option);
      menu.addSeparator();
    }
    // Use the host's command registry so older hosts never get dead actions.
    const registry = (view.app as typeof view.app & {
      commands?: { commands?: Record<string, unknown> }
    }).commands?.commands;
    const available = ([id]: readonly [Format, ...string[]]) => !registry || !!registry['editor:' + id];
    blocks.filter(available).forEach(option);
    const more = registry ? extras.filter(available) : [];
    if (more.length) {
      menu.addSeparator();
      more.forEach(option);
    }
    const rect = paragraph.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
  });
  actions.prepend(group);
}
