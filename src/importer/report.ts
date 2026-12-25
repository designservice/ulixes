import { formatCount } from '../utils';
import type { ImportResultRow } from '../types';
import { userMessage } from '../user-message';

type Translate = (zh: string, en: string) => string;

// Only localized descriptions can enter a report. In particular, an unknown
// scanner or storage error must not fall through to the original message.
export function importIssue(error: unknown, t: Translate, context: 'scan' | 'file' | 'attachment' = 'scan'): string {
  const raw = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  const cause = code + ' ' + raw;
  if (/\b(EACCES|EPERM|EROFS|NotAllowedError|SecurityError)\b|permission denied/i.test(cause))
    return context === 'attachment'
      ? t('没有权限保存附件，请检查保存位置。', 'Check permission to save attachments here.')
      : t('没有访问权限，请检查文件和保存位置。', 'Check permissions for the file and destination.');
  if (/\b(ENOSPC|EDQUOT|QuotaExceededError)\b|disk full|no space left/i.test(cause))
    return t('可用空间不足。请腾出空间后核对已保存的内容。', 'Free up space, then check what was saved.');
  if (/^offline$|NetworkError|network unavailable/i.test(raw))
    return t('连接中断，请检查网络后核对已保存的内容。', 'Connection lost. Check the network and what was saved.');
  if (/^Could not read |does not contain (a TextBundle|text[.][*] content)|does not declare Markdown/i.test(raw))
    return t('无法读取部分内容，请检查原文件。', 'Some content could not be read. Check the original files.');
  const fallback = context === 'scan'
    ? t('部分文稿信息无法读取，请核对导入结果。', 'Some sheet details could not be read. Review the import results.')
    : context === 'attachment'
      ? t('附件未能全部添加，请检查原文件和保存位置。', 'Check the original files and where attachments are saved.')
      : t('未能完成导入，请检查原文件和已导入的内容。', 'Import incomplete. Check the source and what was imported.');
  return userMessage(error, t, fallback);
}

// Names are for display only. Never change the path used for importing,
// matching, retaining or opening files.
export function reportName(value: string, t: Translate): string {
  const path = value.trim();
  if (/(?:^|[/!])[^/!]+[.](?:ulstoragebackup|ulysses|ulgroup)(?:[/!]|$)|(?:^|\/)Groups-ulgroup(?:\/|$)/i.test(path) || /(?:^|[/!])(?:info[.]json|content[.]xml|[^/]+[.]plist)$/i.test(path))
    return t('备份内容', 'Backup contents');
  if (!path || /[\\\r\n]|(?:^|\s)(?:\/|[a-z]:|~\/|[a-z]+:\/\/)|(?:^|\/)\.\.(?:\/|$)|^(?:file|data|content):/i.test(path))
    return t('未显示位置', 'Location hidden');
  return path;
}

// Protect generated Markdown from embedded links and formatting in filenames.
export function reportCell(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/[\\|`<>{}[\]*~]/g, ch => '\\' + ch);
}

export function localizedRow(row: ImportResultRow, t: Translate): ImportResultRow {
  return {
    ...row, localized: true,
    sourcePath: reportName(row.sourcePath, t),
    ...(row.destinationPath ? {destinationPath: reportName(row.destinationPath, t)} : {}),
  };
}

export function reportDetail(row: ImportResultRow, t: Translate): string {
  return row.localized ? row.detail : importIssue(row.detail, t, row.status === 'failed' ? 'file' : 'scan');
}

export function statusLabel(status: ImportResultRow['status'], t: Translate): string {
  if (status === 'imported') return t('已导入', 'Imported');
  if (status === 'skipped') return t('已跳过', 'Skipped');
  if (status === 'warning') return t('提示', 'Warning');
  return t('失败', 'Failed');
}

export function importReport(rows: ImportResultRow[], totals: {
  imported: number; skipped: number; warnings: number; failed: number;
}, context: string[], t: Translate): string {
  const time = new Date().toLocaleString(t('zh-CN','en-US'));
  const folders=rows.filter(row=>row.status==='skipped' && row.skippedFolder).length;
  const remaining=totals.skipped-folders;
  return [
    t('# 导入结果', '# Import Results'), '',
    t('- 时间：', '- Time: ') + time,
    ...context,
    t('- 已导入文稿：', '- Sheets imported: ') + formatCount(totals.imported),
    ...(folders ? [t('- 已跳过文件夹：','- Folders skipped: ')+formatCount(folders)] : []),
    ...(remaining ? [t('- 其他跳过项：','- Other items skipped: ')+formatCount(remaining)] : []),
    t('- 提示：', '- Warnings: ') + formatCount(totals.warnings),
    t('- 失败：', '- Failed: ') + formatCount(totals.failed),
    '', ...reportTable(rows,t), '',
  ].join('\n');
}

export function reportTable(rows: ImportResultRow[], t: Translate): string[] {
  return [
    t('| 状态 | 来源 | 目标 | 说明 |', '| Status | Source | Destination | Details |'),
    '| --- | --- | --- | --- |',
    ...rows.map(row => {
      const cells = [statusLabel(row.status,t), reportName(row.sourcePath,t),
        row.destinationPath ? reportName(row.destinationPath,t) : '', reportDetail(row,t)];
      return '| ' + cells.map(reportCell).join(' | ') + ' |';
    }),
  ];
}

// Collapse only a scanner's own skip diagnostic for that exact input.
// Unrelated warnings must survive even if the number of warnings matches.
export function scanDetails(skipped: string[], warnings: string[], t: Translate,
  unlisted: {path:string; name:string; packages:number}[] = []) {
  const folders=new Map(unlisted.map(item=>[item.path,item]));
  const reasons = new Map<string,string>();
  const inputs = new Set(skipped);
  const other = warnings.filter(warning => {
    const match = /^(?:Storage was not listed in root orderedStorages and was not read: |Sheet package has no Content[.]xml and was skipped: |Content[.]xml could not be parsed: |Skipped unsafe or empty source path: |Skipped unsafe archive entry: |Skipped archive entry larger than [^:]+: |Could not read )(.+)$/.exec(warning);
    const value = match?.[1];
    if (!value) return true;
    const path = /^(Content[.]xml could not be parsed|Could not read )/.test(warning)
      ? value.split(': ')[0]! : value;
    if (!inputs.has(path) || reasons.has(path)) return true;
    const reason = warning.startsWith('Storage was not listed')
      ? t('这部分内容未列在备份清单中。','This part is missing from the backup list.')
      : /^(Sheet package|Content[.]xml)/.test(warning)
        ? t('无法读取这篇文稿的正文。','The sheet text could not be read.')
        : importIssue(warning,t);
    reasons.set(path,reason);
    return false;
  });
  const rows = skipped.map((path,i):ImportResultRow => {
    const folder=folders.get(path);
    if (folder) {
      const name=reportName(folder.name.replace(/[.]ulstoragebackup$/iu,''),t);
      return localizedRow({status:'skipped',skippedFolder:true,sourcePath:name,
        detail:t('文件夹未列在备份清单中。','Folder not listed in the backup index.')},t);
    }
    const name=reportName(path,t);
    const masked=name!==path.trim();
    const label=masked ? t('第 '+(i+1)+' 项','Item '+(i+1)) : name;
    return localizedRow({sourcePath:label,status:'skipped',
      detail:reasons.get(path) ?? (masked ? t('未能读取这项内容。','This item could not be read.')
        : t('无法导入此文件，请检查格式和内容。','Check the file format and contents.'))},t);
  });
  return {rows,other};
}
