import type { SmartFolder, SearchScope } from './library-shortcuts';
import { matchSearch, markdownSearchText, normalizeSearch, parseSearch } from './sheet-search';
import type { LibraryDocumentRecord } from './types';

export type Condition = {
  field: 'text' | 'title' | 'keyword' | 'status' | 'created' | 'modified' | 'query';
  value: string;
  exclude?: boolean;
  scope?: SearchScope;
};
export type FilterOptions = {
  // Root filters saved before 1.5.8 were always Library-wide.
  notesOnly?: boolean;
  conditions?: Condition[];
  match?: 'all' | 'any';
  icon?: string;
  color?: string;
};

export type FilterLocation = Pick<SmartFolder, 'project' | 'group' | 'projectWide' | 'notesOnly'>;

export function filterLocation(project: string | null, group: string, notesRoot: string, library = false): FilterLocation {
  return { project, group, projectWide: project === group,
    notesOnly: (!project && group === notesRoot && !library) || undefined };
}

export function validCondition(c: Condition, scopes: readonly string[]): boolean {
  if (!c || typeof c.value !== 'string' || !c.value.trim()
    || (c.exclude !== undefined && typeof c.exclude !== 'boolean')
    || (c.scope !== undefined && !scopes.includes(c.scope))) return false;
  switch (c.field) {
    case 'created': case 'modified': return /^\d{1,5}$/.test(c.value) && Number(c.value) > 0;
    case 'status': return ['unfinished','done','favorite','material','draft'].includes(c.value);
    case 'keyword': return !!c.value.trim().replace(/^#/, '').trim();
    case 'title': case 'text': case 'query': return true;
    default: return false;
  }
}

export function conditionsOf(rule: SmartFolder): Condition[] {
  if (rule.conditions) return rule.conditions.map(c => ({...c}));
  // Preserve the old search parser, including quoted phrases, exclusions and markup scopes.
  const rows: Condition[] = [];
  if (rule.query.trim()) rows.push({field:'query', value:rule.query, scope:rule.scope});
  if (rule.keyword) rows.push({field:'keyword', value:rule.keyword});
  if (rule.filter === 'favorite' || rule.filter === 'material') rows.push({field:'status',value:rule.filter});
  return rows;
}

export function requestsMaterial(rule?: SmartFolder): boolean {
  return rule?.filter === 'material' || !!rule?.conditions?.some(c =>
    c.field === 'status' && !c.exclude && c.value === 'material');
}

// Compile once per render. Both the dialog count and the list use these predicates.
export function compileFilter(rule: SmartFolder, now = Date.now()) {
  const checks = conditionsOf(rule).map(c => {
    const value = normalizeSearch(c.value.trim());
    const terms = c.field === 'query' ? parseSearch(c.value) : [];
    return (doc: LibraryDocumentRecord): boolean => {
      const sheet = doc.sheet;
      let yes = false;
      switch (c.field) {
        case 'created': case 'modified': {
          const date = c.field === 'created' ? doc.file.stat.ctime : doc.file.stat.mtime;
          yes = date > 0 && date <= now && date >= now - Number(value) * 86400000;
          break;
        }
        case 'keyword':
          yes = !!sheet?.keywords?.some(k => normalizeSearch(k).replace(/^#/u,'') === value.replace(/^#/u,''));
          break;
        case 'title': yes = !!sheet?.hasExplicitTitle && normalizeSearch(doc.title).includes(value); break;
        case 'text': yes = normalizeSearch(sheet?.sourceMarkdown ?? '').includes(value); break;
        case 'status': yes = matchSearch(doc, [{field:'is',value,exclude:false}], 'anywhere', () => '') !== false; break;
        case 'query': yes = matchSearch(doc, terms, c.scope ?? 'anywhere',
          scope => normalizeSearch(markdownSearchText(sheet?.sourceMarkdown ?? '', scope))) !== false; break;
      }
      return c.exclude ? !yes : yes;
    };
  });
  return (doc: LibraryDocumentRecord) => doc.documentType === 'markdown' && checks.length > 0 &&
    (rule.match === 'any' ? checks.some(check => check(doc)) : checks.every(check => check(doc)));
}

export function filterScopeLabels(t: (zh:string,en:string) => string): Record<SearchScope,string> {
  return {
      anywhere: t('全部字段', 'All fields'),
      title: t('标题', 'Title'),
      keywords: t('关键字', 'Keywords'),
      headings: t('所有标题', 'All headings'),
      'heading-1': t('一级标题', 'Heading 1'),
      'heading-2': t('二级标题', 'Heading 2'),
      'heading-3': t('三级标题', 'Heading 3'),
      'heading-4': t('四级标题', 'Heading 4'),
      'heading-5': t('五级标题', 'Heading 5'),
      'heading-6': t('六级标题', 'Heading 6'),
      divider: t('分隔线', 'Divider'),
      strong: t('粗体', 'Bold'),
      emphasis: t('斜体', 'Italic'),
      highlight: t('高亮', 'Highlight'),
      quote: t('引用', 'Blockquote'),
      'dashed-list': t('无序列表', 'Bulleted list'),
      'numbered-list': t('有序列表', 'Numbered list'),
      link: t('链接', 'Link'),
      image: t('图片', 'Image'),
      footnote: t('脚注', 'Footnote'),
      equation: t('公式', 'Equation'),
      table: t('表格', 'Table'),
      annotation: t('标注', 'Annotation'),
      comment: t('评论', 'Comment'),
      code: t('代码', 'Code'),
    };
}
