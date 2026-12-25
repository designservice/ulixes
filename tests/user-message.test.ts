import { describe, expect, it } from 'vitest';
import { userMessage } from '../src/user-message';

const zh = (chinese: string, _english: string) => chinese;
const en = (_chinese: string, english: string) => english;

describe('user-facing notices', () => {
  it.each([
    ['Notes folder does not exist: /private/Notes', '找不到', 'not found'],
    ['Could not save the import report: EACCES', '导入结果', 'import results'],
    ['ENOENT: /demo/private.md', '找不到', 'not found'],
    ['EACCES: permission denied, open /private/file', '权限', 'access'],
    ['Invalid odyssey-attachments', '文稿', 'sheet'],
    ['Duplicate sheet ID. History paused for this sheet.', '暂停', 'paused'],
    ['History storage unavailable', '历史版本', 'version history'],
    ['The Ulysses theme contains invalid Theme.xml markup.', '.ultheme', '.ultheme'],
    ['Expected one .ulbackup root Info.plist; found 2.', '一份', 'single'],
    ['sheetClusters references a missing or unsafe sheet: Content/secret', '文稿', 'sheet'],
    ['Attachment or media UUID has no matching Media file: abc123', '附件', 'attachment'],
    ['Deletion retained as visible Markdown strikethrough. Review before sharing.', '删除线', 'strikethrough'],
    ['Error: 未知 ID 或版本', '文稿', 'sheet'],
    ['请先关闭正在编辑的 Base 或 Canvas。 Close open Bases and Canvases before deleting.', '关闭', 'Close'],
  ])('explains %s without internal details', (raw, chinese, english) => {
    const err = new Error(raw);
    expect(userMessage(err, zh)).toContain(chinese);
    expect(userMessage(err, en)).toContain(english);
    for (const t of [zh, en]) expect(userMessage(err,t)).not.toMatch(/ENOENT|EACCES|\/private|\/Users|ID\b|Theme\.xml|Info\.plist|abc123|sheetClusters|odyssey-/);
    expect(err.message).toBe(raw);
  });

  it('handles system errors and parser excerpts without showing the source text', () => {
    expect(userMessage(Object.assign(new Error('write'),{code:'ENOSPC'}), en)).toContain('space');
    expect(userMessage(new SyntaxError('Unexpected string "private note"'), zh)).not.toContain('private');
    expect(userMessage(new TypeError('x is not a function'), en)).not.toContain('function');
  });

  it('reports partial completion and keeps actionable recovery details', () => {
    const partial = new Error('已永久删除 3 个项目；清空在 Notes/secret.md 失败：ENOENT');
    expect(userMessage(partial, en)).toMatch(/deleted 3 items/);
    expect(userMessage(partial, zh)).toContain('3 项');
    expect(userMessage(new Error('EACCES；排序回滚未能恢复：A.md'), en)).toContain('Reordering stopped');
    for (const original of ['Verification failed. Do not use Notes/_exports/backup.json',
      'Import interrupted. Check the partial copy at Projects/Book',
      'Could not verify the restored text. Check the current sheet and its backup.']) {
      expect(userMessage(new Error(original),en)).toBe(original);
    }
  });
});
