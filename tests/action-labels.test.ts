import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

// Check both directions. Matching on English alone misses changes like
// "Manually" vs "Manual Order". Limit the vocabulary to unambiguous actions,
// not file names, icon names, nouns like "Notes", or sentences in notices.
const terms = new Map(Object.entries({
  '标记为素材':'Mark as Material', '从素材中移除':'Remove from Material',
  '操作面板':'Dashboard', '显示操作面板':'Show Dashboard', '隐藏操作面板':'Hide Dashboard',
  '新建文稿':'New Sheet', '新建项目':'New Project', '新建组':'New Group', '新建过滤器':'New Filter',
  '编辑项目':'Edit Project', '编辑组':'Edit Group', '编辑过滤器':'Edit Filter',
  '历史版本':'Version History', '历史版本…':'Versions…', '最近打开':'Recently Opened', '返回文库':'Back to Library',
  '添加目标':'Add Goal', '编辑目标':'Edit Goal', '只读':'Read-Only', '上移':'Move up', '下移':'Move down',
  '添加到最爱':'Add to Favorites', '从最爱中移除':'Remove from Favorites', '移动到废纸篓':'Move to Trash',
  '手动':'Manually', '按创建日期':'By Creation Date', '按修改日期':'By Modification Date', '按标题':'By Title', '排列方式':'Sort By', '显示日期':'Show Dates', '显示关键字':'Show Keywords',
  '从旧到新':'Oldest First', '从新到旧':'Newest First',
  '未找到匹配项':'No Matches Found', '没有文稿':'No Sheets', '整个项目':'Entire Project', '整个文库':'Entire Library',
  '移动到':'Move to', '共享正文':'Share Text', '在文稿中查找':'Find in Sheet',
  '显示已归档的项目':'Show archived projects', '自定义文稿列表':'Customize Sheet List', '文库':'Library', '通用设置':'General Settings',
  '导出历史版本':'Export Version History', '从本机移除此版本':'Remove from This Device', '保存当前版本':'Save Current Version', '恢复到此版本':'Restore This Version', '另存为新文稿':'Save as New Sheet',
  '在文件夹中定位':'Reveal in Folder', '打开文件':'Open File', '新建文件':'New File',
  '将文件夹移到废纸篓':'Move Folder to Trash',
  '共享项目':'Share Project', '导出 Markdown':'Export Markdown', '从归档恢复':'Restore from Archive',
  '从 Ulysses 导入':'Import from Ulysses', '导入文稿':'Import Documents', '恢复导入文稿的原始日期':'Restore original dates for imported sheets',
  '快速打开':'Quick Open', '清倒废纸篓':'Empty Trash', '删除':'Delete',
  '归档项目':'Archive Project', '项目菜单':'Project menu', '项目统计':'Project statistics',
  '一级标题':'Heading 1', '二级标题':'Heading 2', '三级标题':'Heading 3',
  '四级标题':'Heading 4', '五级标题':'Heading 5', '六级标题':'Heading 6',
  '粗体':'Bold', '斜体':'Italic', '引用':'Blockquote', '无序列表':'Bulleted list', '有序列表':'Numbered list',
}));

it('keeps bilingual commands, menu choices and empty states consistent across surfaces', () => {
  const seen = new Set<string>();
  const english = new Set(terms.values());
  const issues: string[] = [];
  const root = join(__dirname,'../src');
  for (const file of readdirSync(root,{ recursive:true, encoding:'utf8' })) {
    if (!file.endsWith('.ts') || file.endsWith('icon-catalogue.ts')) continue;
    const text = readFileSync(join(root,file),'utf8');
    if (!/[\u4e00-\u9fff]/u.test(text)) continue;
    const source = ts.createSourceFile(file,text,ts.ScriptTarget.Latest);
    const visit = (node:ts.Node) => {
      const args = ts.isCallExpression(node) ? node.arguments : ts.isArrayLiteralExpression(node) ? node.elements : [];
      for (let i=1; i<args.length; i++) {
        const left = args[i-1]!, right = args[i]!;
        if (!ts.isStringLiteral(left) || !ts.isStringLiteral(right)) continue;
        // Menu titles are deliberately shorter than page titles.
        if (left.text === '历史版本…' || right.text === 'Versions…') {
          if (terms.get(left.text) !== right.text) issues.push(file+' '+left.text+' / '+right.text);
          else seen.add(left.text);
          continue;
        }
        const zh = left.text.replace(/…$/, ''), en = right.text.replace(/…$/, '');
        // The search parser continues to accept legacy query aliases.
        if (file === 'sheet-search.ts' && zh === '关键词' && en === 'tag') continue;
        if (/[a-z]/i.test(en) && /稿片|稿件|分组|资料库|筛选器|检查栏|关键词|附注|快速搜索/.test(zh)) {
          issues.push(file+' '+zh+' / '+en);
        }
        if (!/[\u4e00-\u9fff]/u.test(zh) || (!terms.has(zh) && !english.has(en))) continue;
        if (terms.get(zh) !== en) issues.push(file+' '+zh+' / '+en);
        else seen.add(zh);
      }
      ts.forEachChild(node,visit);
    };
    visit(source);
  }
  expect(issues).toEqual([]);
  expect(seen).toEqual(new Set(terms.keys()));
});
