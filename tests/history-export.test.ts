import { expect, it } from 'vitest';
import { historyMarkdown } from '../src/history-export';
import type { Version } from '../src/sheet-history';

it('exports newest first, keeps multiline text literal and protects metadata boundaries', () => {
  const row: Version = { name:'草稿\n## fake', time:1, kind:'manual', id:'private-id', digest:'private-digest',
    origin:'iPhone',body:'第一段\r\n```\n![[test]]\n```\n',source:'private-source' };
  const rows: Version[] = [row, {...row, name:'',time:2,kind:'auto',body:''},
    {...row, name:'',time:3,kind:'before',body:'末尾',origin:undefined}];
  const md=historyMarkdown('a',rows,z=>z,'Mac');
  expect(md.match(/^## /gm)).toHaveLength(3);
  expect(md).toContain('共 3 个版本');
  expect(md.indexOf('恢复前保存')).toBeLessThan(md.indexOf('自动保存'));
  expect(md).toContain('````\n'+row.body+'````');
  expect(md).toContain('Mac');
  expect(md).toContain('iPhone');
  expect(md).not.toContain('private-');
  expect(rows[0]).toBe(row);
});
