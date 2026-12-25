import type { Version } from './sheet-history';

type Translate = (zh: string, en: string) => string;

// Labels come from filenames and user input. Keep them literal even if they
// contain Markdown delimiters. Use a longer fence than anything in the text
// so old embeds, links and plugin queries stay inert when opened in Obsidian.
function literal(text: string): string {
  let size = 3;
  for (const run of text.matchAll(/`+/g)) size = Math.max(size, run[0].length + 1);
  return '`'.repeat(size);
}

function label(value: string): string {
  const mark = value.includes('`') ? literal(value) : '`';
  return mark + ' ' + value.replace(/[\r\n]+/g, ' ') + ' ' + mark;
}

export function historyMarkdown(title: string, rows: Version[], t: Translate, device: string): string {
  const parts = ['# ' + t('历史版本', 'Version History') + ' · ' + label(title),
    t('共 ' + rows.length + ' 个版本', rows.length + (rows.length === 1 ? ' version' : ' versions'))];
  for (const row of [...rows].sort((a,b) => b.time - a.time)) {
    const d = new Date(row.time);
    const two = (n: number) => String(n).padStart(2,'0');
    const when = d.getFullYear() + '-' + two(d.getMonth()+1) + '-' + two(d.getDate()) + ' '
      + two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds());
    const kind = row.kind === 'before' ? t('恢复前保存','Saved Before Restore')
      : row.kind === 'auto' ? t('自动保存','Automatic') : t('手动保存','Manual');
    const info = [row.name && label(row.name),row.conflict && t('冲突稿','Conflict'),kind,label(row.origin || device)];
    const fence = literal(row.body);
    parts.push('## ' + when, '- ' + info.filter(Boolean).join(' · '),
      fence + '\n' + row.body + (row.body.endsWith('\n') ? '' : '\n') + fence);
  }
  return parts.join('\n\n') + '\n';
}
