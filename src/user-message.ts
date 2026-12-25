type Translate = (zh: string, en: string) => string;

// At the UI boundary only. Keep the original errors for callers that check
// for cancellation, conflicts, failed verification or partial completion.
export function userMessage(error: unknown, t: Translate, unknownMessage?: string): string {
  const message = (error instanceof Error ? error.message : typeof error === 'string' ? error : '')
    .trim().replace(/^Error:\s*/, '');
  // Check partial outcomes before the underlying OS error. A generic "retry"
  // could be dangerous here, especially if some items have already gone.
  if (message.includes('删除设置已更改') && !/^已移出 [1-9]/.test(message))
    return t('删除设置已更改，请重新确认。', 'Deletion settings changed. Please confirm again.');
  const moved = /^已移出 (\d+) 个项目；清空在 /.exec(message);
  if (moved) return t('已移出 ' + moved[1] + ' 项。操作中断，请检查剩余文件。',
    'Removed ' + moved[1] + (moved[1] === '1' ? ' item.' : ' items.') + ' Check what remains before continuing.');
  const deleted = /^已永久删除 (\d+) 个项目；清空在 /.exec(message);
  if (deleted) return t('已永久删除 ' + deleted[1] + ' 项。操作中断，请检查剩余文件。',
    'Permanently deleted ' + deleted[1] + (deleted[1] === '1' ? ' item.' : ' items.') + ' Check the remaining files before continuing.');
  if (/排序回滚未能恢复/.test(message)) return t('排序中断，部分文稿未能恢复原顺序。请检查文稿列表。',
    'Reordering stopped. Some sheets could not be put back in order. Check the sheet list.');
  if (/排序未完成，已恢复原顺序/.test(message)) return t('未能完成排序，已恢复原顺序。', 'Could not reorder sheets. The original order was restored.');
  if (/Trash 元数据回滚失败|恢复位置未能回滚/.test(message)) return t('移动中断，部分文稿的恢复位置可能已改变。请核对原组和废纸篓。',
    'The move stopped. Some sheets may restore to a different group. Check the original group and trash.');
  if (/^(导入中断，已保留部分副本|Import interrupted\. Check the partial copy|备份校验失败，请勿使用|导出文件校验失败，请勿使用|Verification failed\. Do not use )/.test(message)) return unknownMessage ?? message;

  if (/^未能保存导入报告：|^Could not save the import report:/.test(message))
    return t('未能保存导入结果，请核对上方记录。', 'Could not save import results. Review the details above.');

  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  const name = error instanceof Error ? error.name : '';
  const cause = [code, name, message].join(' ');
  if (/\b(ENOSPC|EDQUOT|QuotaExceededError)\b/.test(cause))
    return t('可用空间不足。请先腾出空间，再检查保存结果。', 'Free up space on this device, then check what was saved.');
  if (/\b(EACCES|EPERM|EROFS|NotAllowedError|SecurityError)\b/.test(cause))
    return t('没有访问权限。请检查所选位置的权限后再试。', 'Check access to the selected location and try again.');
  if (/\b(ENOENT|NotFoundError)\b|Notes folder does not exist/.test(cause))
    return t('找不到文件或组。请等待同步完成，再重新打开。', 'File or group not found. Wait for sync to finish, then reopen it.');
  if (/\b(EEXIST|ENOTDIR|EISDIR)\b|Path is occupied|路径已被文件占用|已经存在同名|already exists/i.test(cause))
    return t('此位置已有同名文件或文件夹。请检查后换个名称。', 'That name is already in use. Check the folder and choose another name.');
  if (/ENAMETOOLONG/.test(cause)) return t('名称过长，请缩短后再试。', 'Choose a shorter name and try again.');

  for (const [pattern, zh, en] of messages) if (pattern.test(message)) return t(zh, en);

  // Do not show operating system paths, stack traces or parser excerpts.
  if (!message || ['TypeError','RangeError','SyntaxError','ReferenceError'].includes(name)
    || /\b(?:E[A-Z]{3,}|[A-Z]\w*Error)\b|(?:^|\s)at \w+\s*\(|\[object Object\]|(?:^|[\s'"])(?:\/|[a-zA-Z]:\\)|file:\/\/|\.obsidian\/|\.js:\d+|IndexedDB|^Failed to execute|^Cannot read |^Unexpected token/.test(message))
    return t('操作未完成。请先检查当前内容和同步状态，再重试。', 'The operation did not finish. Check the current contents and sync status before retrying.');
  return unknownMessage ?? message;
}

const messages: [RegExp, string, string][] = [
  [/^Reserved Ulixes group name$/, '此名称由 Ulixes 保留，请换一个名称。', 'Ulixes reserves this name. Choose another name.'],
  [/^检测到 Ulysses 私有文稿包/, '请先在 Ulysses 中将文稿导出为 Markdown、TextBundle 或 TextPack，再导入。', 'First export the sheet from Ulysses as Markdown, TextBundle or TextPack, then import it.'],
  [/^The selected export contains more than .* sheets/, '文稿太多，请分批导入。', 'Too many sheets. Import smaller batches.'],
  [/^The theme archive is larger/, '请选择不超过 20 MB 的主题文件。', 'Choose a theme file of 20 MB or less.'],
  [/theme archive|Theme\.xml|<theme>/i, '无法读取主题，请重新选择完整的 .ultheme 文件。', 'Choose a complete .ultheme file and try again.'],
  [/^unsafe (?:path|archive entry)|suspicious compression/i, '为保护文库，已停止读取异常压缩包。请重新从可信来源导出。', 'This archive could not be read safely. Export a fresh copy from a trusted source.'],
  [/safety limit|backup .*has more than|backup exceeds|larger than .* MB/i, '备份过大，无法一次导入。请按组分别导出后再试。', 'The backup is too large to import at once. Try exporting smaller groups.'],
  [/^Skipped unsafe/, '已跳过无法安全读取的项目。', 'Skipped an item that could not be read safely.'],
  [/^Skipped archive entry larger/, '已跳过过大的文件。', 'Skipped an oversized file.'],
  [/^Storage was not listed/, '有一部分内容未列在备份中，已跳过。', 'Part of the backup was not listed and was skipped.'],
  [/^Notes storage has no/, '备份中找不到笔记组。', 'The backup has no Notes groups.'],
  [/^Unrecognized Project root group/, '未识别的组已保留在附加内容中。', 'An unrecognized group was kept in Extras.'],
  [/^(Sheet was not listed|Group was not listed)/, '无法确定原有顺序，已放到最后。', 'Original order unavailable. Placed at the end.'],
  [/^sheetClusters references/, '找不到一篇文稿，或无法安全读取它。', 'A sheet was missing or could not be read safely.'],
  [/^childOrder references/, '找不到一个组，或无法安全读取它。', 'A group was missing or could not be read safely.'],
  [/^Sheet package has no|^Content\.xml could not/, '无法读取文稿正文，已跳过。', 'Skipped a sheet whose text could not be read.'],
  [/^Could not parse (storage metadata|plist)|info\.json|invalid Ulixes metadata/, '部分文稿信息无法读取，请核对导入结果。', 'Some sheet details could not be read. Review the imported sheets.'],
  [/has no matching Media file/, '备份中缺少引用的附件。', 'A linked attachment is missing from the backup.'],
  [/^Unknown attachment type/, '有附件类型无法识别，请核对附件。', 'Check an attachment of an unrecognized type.'],
  [/^Deletion retained/, '已删除的文字仍以删除线显示，共享前请检查。', 'Deleted text is still visible with strikethrough. Review it before sharing.'],
  [/^Link without a URL/, '缺少网址的链接已保留为普通文字。', 'A link without an address was kept as text.'],
  [/retained as (visible )?text|kept as visible text/, '部分格式无法转换，已保留文字。', 'Some formatting could not be converted. The text was kept.'],
  [/invalid UTF-8/, '部分字符无法识别，请核对原稿。', 'Some characters were unreadable. Compare with the original.'],
  [/^Expected one \.ulbackup root/, '请选择一份完整的 .ulbackup 备份，确保压缩包内只有一份备份。', 'Select a single complete .ulbackup archive. Include only one backup in the ZIP.'],
  [/\.plist\b|\bplist\b|orderedStorages|property.list|\.xml\b|sheetClusters|childOrder|central directory|invalid zip|end of data/i, '无法读取备份内容。请重新导出一份完整的备份。', 'Could not read the backup. Export a fresh, complete backup and try again.'],
  [/^Invalid name backup path|^Invalid entry in name backup/, '改名备份不完整或位置有误，请重新选择。', 'Choose a complete name backup from this library.'],
  [/^文稿已变化，已保留新内容|升级后有新编辑/, '文稿已有新修改，已保留。', 'Later edits were kept.'],
  [/^文稿已移动(?:或删除)?$|^附件已变化/, '文稿或附件已改变，请重新检查。', 'The sheet or an attachment changed. Review it again.'],
  [/附件段落中含有其他文字|多个附件段落|非标准附件|空附件段落|附件标签已修改/, '文末附件列表含有自定义内容或格式，请手动检查。', 'Review the customized attachment list at the end of this sheet.'],
  [/附件路径或索引待核对/, '无法确认附件位置，请检查链接。', 'Check the links to these attachments.'],
  [/属性核验未通过|非标准属性格式|缺少属性结束符|附件属性含注释/, '无法安全读取文稿信息，请检查原稿。', 'The sheet details could not be read safely. Check the original.'],
  [/^Target path is outside Notes|目标路径不在写作项目内|目标组不属于指定写作项目/, '请在当前文库中重新选择组。', 'Choose another group in the current library.'],
  [/^排序值已超出|安全整数范围/, '请先重新排列组中的文稿，再重试。', 'Reorder the sheets in this group and try again.'],
  [/Duplicate sheet ID|相同文稿标识/, '无法区分这篇文稿与它的副本。为避免恢复错误，已暂停此篇的历史版本。请检查有无重复文稿。', 'More than one sheet matches this history. Versions are paused to prevent restoring the wrong sheet. Check for duplicate copies.'],
  [/Invalid history namespace|Invalid versions|Unreadable version history|History storage unavailable|History write aborted|Cannot save history preference/, '本机历史版本暂时不可用。请检查可用空间，重新打开「历史版本」。', 'Local version history is unavailable. Check device storage and reopen Version History.'],
  [/Invalid (sheet ID|sheet metadata|odyssey-attachments)|文稿 ID 已变化|未知 ID 或版本|属性或版本异常|无法解析文稿属性/, '无法确认文稿信息。请检查是否有同步冲突或重复副本。', 'Could not verify the sheet. Check for sync conflicts or duplicate copies.'],
  [/Name backup|Restore plan no longer matches|备份路径不正确|备份校验失败|备份与文库不匹配|备份回读失败/, '无法确认备份完整并属于此文库。请检查备份后再试。', 'Could not verify the backup for this vault. Check the backup before trying again.'],
  [/写入后内容不一致/, '保存的内容与预期不符，请核对当前文稿和备份。', 'The saved text differs from the expected version. Check the current sheet and backup.'],
  [/Filter changed|Invalid (smart folder|filter)|Filter storage|Filter write/, '无法保存过滤器。请检查组和同步状态，重新打开后再试。', 'Could not save the filter. Check the group and sync status, then reopen the filter.'],
  [/Group changed|目标组已移动|目标组已不存在|没有找到.*组/, '组已移动或找不到了，请重新选择。', 'This group moved or is unavailable. Select the group again.'],
  [/^请先关闭正在编辑的 Base/, '删除前请先关闭正在编辑的 Base 或 Canvas。', 'Close open Bases and Canvases before deleting.'],
  [/^文稿(?:已打开或)?尚未保存|^有未保存的编辑/, '请先保存并关闭正在编辑的文稿，再重试。', 'Save and close the open sheets before trying again.'],
  [/废纸篓内容已变更/, '废纸篓内容已变化，请重新确认。', 'Trash contents changed. Review the trash again.'],
  [/^(文件夹内容|文件|文稿|项目内容|文稿或恢复位置|恢复位置)已(移动|变更|更改|变化)|^Sheet changed$|Concurrent order edit|文稿排序已在其他地方更改/, '内容或位置已改变。请重新打开并核对后再试。', 'The content or location changed. Reopen and review it before trying again.'],
  [/文稿尚未完成索引/, '正在索引文稿，已停止删除。请稍后重试。', 'Still indexing sheets. Deletion stopped. Try again shortly.'],
  [/删除已停止/, '已停止删除。请重新确认要删除的内容。', 'Deletion stopped. Review your selection before trying again.'],
  [/归档项目为只读/, '此项目已归档，取消归档后才能编辑。', 'Unarchive the project before editing it.'],
  [/根目录不能|结构组不能|根目录需要|不能作为普通组/, '无法在这里更改内置组。可在设置中更改文库位置。', 'Built-in groups cannot be changed here. Change the library location in Settings.'],
  [/Project Trash|Project 元数据路径/, '请检查项目文件夹和废纸篓是否可用。', 'Check that the project folder and trash are available.'],
  [/^Only Markdown|^目标文件不是 Ulixes/, '此操作仅适用于文稿。', 'This action is only available for sheets.'],
  [/^Unable to create folder|^无法创建文件夹/, '无法新建文件夹，请检查名称和保存位置。', 'Check the name and location before creating this folder.'],
  [/Incomplete preview|Word count requires a complete preview/, '部分文稿还没加载完成，请稍后再试。', 'Some sheets are still loading. Try again shortly.'],
];
