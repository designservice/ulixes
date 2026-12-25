import { userMessage } from '../user-message';
import { type App, Platform, setIcon } from 'obsidian';
import { type SmartFolder, searchScopes, validFolder } from '../library-shortcuts';
import { conditionsOf, compileFilter, requestsMaterial, filterScopeLabels, type Condition } from '../filters';
import type { FolderAppearance, LibraryDocumentRecord } from '../types';
import { startPhoneSheet } from './phone-sheet';
import { AppearanceBand } from './appearance-picker';
import { FolderAppearanceModal } from './folder-appearance-modal';
import { createWriterId } from '../utils';

type Translate = (zh: string, en: string) => string;
type Choice = [string, string];

export class FilterModal extends FolderAppearanceModal {
  private draft: SmartFolder & {conditions: Condition[]};
  private total!: HTMLElement;
  private rows!: HTMLElement;
  private submit!: HTMLButtonElement;
  private error!: HTMLElement;
  private docs?: LibraryDocumentRecord[];
  private loadingFailed = false;
  private closed = false;
  private timer?: number;
  private request = 0;
  private keywords!: HTMLDataListElement;

  constructor(app: App, t: Translate, seed: SmartFolder, private editing: boolean,
    private locationName: string, private showMaterials: boolean,
    private load: (rule: SmartFolder, current: () => boolean) => Promise<LibraryDocumentRecord[]>,
    private saveRule: (rule: SmartFolder) => Promise<void>) {
    const title: [string,string] = editing ? ['编辑过滤器','Edit Filter'] : ['新建过滤器','New Filter'];
    super(app, seed.name, {icon:seed.icon ?? null, color:seed.color ?? null},
      (name,appearance) => this.persist(name,appearance), t, true, {title, name:['过滤器名称','Filter name'], filter:true});
    const conditions = conditionsOf(seed);
    this.draft = {...seed, query:'', keyword:null, filter:'all', scope:'anywhere',
      match:seed.match ?? 'all', conditions:conditions.length ? conditions : [{field:'keyword',value:''}]};
  }

  private choose(host: HTMLElement, label: string, options: Choice[], current: string, onChange: (v: string) => void) {
    const select = host.createEl('select', {cls:'dropdown', attr:{'aria-label':label}});
    for (const [value,text] of options) select.createEl('option', {text,attr:{value}});
    select.value = current;
    select.addEventListener('change', () => { onChange(select.value); this.count(); });
  }

  private async persist(name: string, appearance: FolderAppearance): Promise<void> {
    const next = {...this.draft, name:name.trim(), icon:appearance.icon ?? undefined, color:appearance.color ?? undefined};
    if (!validFolder(next)) throw new Error(this.t('请填写名称并补全条件','Enter a name and complete the conditions'));
    try {
      await this.saveRule({...next, conditions:conditionsOf(next)});
    } catch {
      throw new Error(this.t('无法保存。请检查组和同步状态后重新打开过滤器。',
        'Could not save. Check the group and sync status, then reopen the filter.'));
    }
  }

  private mountLocation(host: HTMLElement): void {
    host.createDiv({cls:'ms-fe-scope', text:this.t('位置 · ','Location · ') + this.locationName});
  }

  protected renderMain(): void {
    super.renderMain();
    const container = this.contentEl.createDiv({cls:'ms-filter-editor'});
    this.contentEl.querySelector('input.ms-group-name-input')?.addEventListener('input', () => {
      this.draft.name = this.editedName;
      this.count();
    });
    this.mountLocation(container);
    this.mountConditions(container.createDiv({cls:'ms-fe-criteria'}));
  }

  protected renderFooter(): void {
    super.renderFooter();
    const footer = this.modalEl.querySelector<HTMLElement>('.ms-icon-picker-footer')!;
    this.submit = footer.querySelector<HTMLButtonElement>('.mod-cta')!;
    if (this.mode === 'catalogue') {
      this.submit.hidden = true;
      return;
    }
    this.total = footer.createSpan({cls:'ms-filter-count',attr:{'aria-live':'polite'}});
    footer.prepend(this.total);
    this.count();
  }

  onOpen(): void {
    if (!Platform.isPhone) {
      this.modalEl.addClass('ms-desktop-filter');
      super.onOpen();
      this.loadPreview();
      return;
    }
    const { t, draft, contentEl: root } = this;
    this.modalEl.addClass('ms-filter-editor','ms-has-phone-commit');
    this.titleEl.setText(this.editing ? t('编辑过滤器','Edit Filter') : t('新建过滤器','New Filter'));
    root.empty();
    root.addClass('ms-fe-content');
    const tabs = root.createDiv({cls:'ms-fe-tabs'});
    const scroll = root.createDiv({cls:'ms-fe-scroll'});
    const general = scroll.createDiv({cls:'ms-fe-general'});
    const criteria = scroll.createDiv({cls:'ms-fe-criteria'});
    const buttons = [t('常规','General'), t('条件','Conditions')].map((text,i) => {
      const button = tabs.createEl('button',{text});
      button.onclick = () => show(i);
      return button;
    });
    const show = (i: number) => {
      buttons.forEach((b,j) => b.setAttribute('aria-pressed', String(i === j)));
      general.hidden = i === 1;
      criteria.hidden = i === 0;
      scroll.scrollTop = 0;
    };
    show(0);
    const nameRow = general.createDiv({cls:'ms-fe-line'});
    const name = nameRow.createEl('input',{type:'text',attr:{placeholder:t('过滤器名称','Filter name'),'aria-label':t('名称','Name')}});
    name.value = draft.name;
    name.oninput = () => { draft.name = name.value; this.count(); };
    this.mountLocation(general);
    general.addClass('ms-create-with-appearance');
    const band = new AppearanceBand(t,{icon:draft.icon ?? null, color:draft.color ?? null});
    band.mount(general, this.app);
    this.mountConditions(criteria);
    this.error = root.createDiv({cls:'ms-fe-error',attr:{role:'alert'}});
    const footer = root.createDiv({cls:'ms-fe-footer'});
    this.total = footer.createSpan({attr:{'aria-live':'polite'}});
    this.submit = this.modalEl.createEl('button',{cls:'ms-modal-commit clickable-icon',
      attr:{type:'button','aria-label':t('完成','Done')}});
    setIcon(this.submit,'f7-check');
    this.submit.onclick = async () => {
      if (this.saving || !validFolder(draft)) return;
      this.saving = this.submit.disabled = true;
      this.error.setText('');
      try {
        await this.persist(draft.name, band.value);
        this.close();
      } catch (error) {
        this.error.setText(userMessage(error, this.t));
        this.saving = false;
        this.count();
      }
    };
    startPhoneSheet(this.modalEl,root,scroll);
    this.loadPreview();
  }

  private mountConditions(criteria: HTMLElement): void {
    const {t,draft} = this;
    const match = criteria.createDiv({cls:'ms-fe-line'});
    match.createSpan({text:t('匹配','Match')});
    this.choose(match,t('匹配方式','Match'),[['all',t('所有条件','All conditions')],['any',t('任一条件','Any condition')]],
      draft.match!, v => { draft.match = v as 'all'|'any'; });
    this.keywords = criteria.createEl('datalist',{attr:{id:'ms-fe-'+createWriterId()}});
    this.rows = criteria.createDiv({cls:'ms-fe-rows'});
    this.renderRows();
    const add = criteria.createEl('button',{cls:'ms-fe-add',text:t('＋ 添加条件','＋ Add Condition')});
    add.onclick = () => {
      draft.conditions.push({field:'keyword',value:''});
      this.renderRows();
      this.count();
      this.rows.lastElementChild?.scrollIntoView({block:'nearest'});
    };
    this.fillKeywords();
  }

  private fillKeywords(): void {
    this.keywords.empty();
    for (const value of [...new Set(this.docs?.flatMap(d => d.sheet?.keywords ?? []) ?? [])].sort()) {
      this.keywords.createEl('option',{attr:{value}});
    }
  }

  private loadPreview(): void {
    const request = ++this.request;
    const current = () => !this.closed && request === this.request;
    this.docs = undefined;
    this.loadingFailed = false;
    this.fillKeywords();
    this.count();
    void this.load({...this.draft},current).then(docs => {
      if (!current()) return;
      this.docs = docs;
      this.fillKeywords();
      this.count();
    }).catch(() => {
      if (!current()) return;
      this.loadingFailed = true;
      this.count();
    });
  }

  private renderRows(): void {
    const { t, draft } = this;
    this.rows.empty();
    draft.conditions.forEach((c,i) => {
      const row = this.rows.createDiv({cls:'ms-fe-row'});
      const fields: Choice[] = [['keyword', t('关键字','Keyword')],['text',t('正文','Text')],['title',t('标题','Title')],
        ['status',t('状态','Status')],['created',t('创建日期', 'Created')],['modified',t('修改日期', 'Modified')],['query',t('搜索式','Query')]];
      this.choose(row,t('字段','Field'),fields,c.field,v => {
        draft.conditions[i] = {field:v as Condition['field'], value:v === 'status' ? 'unfinished' :
          (v === 'created' || v === 'modified') ? '30' : ''};
        this.renderRows();
      });
      const date = c.field === 'modified' || c.field === 'created';
      const literal = c.field === 'text' || c.field === 'title';
      this.choose(row,t('关系','Operator'),[['yes',date ? t('最近','Within') : literal ? t('包含','Contains') : t('是','Is')],
        ['no',date ? t('早于','Older than') : literal ? t('不包含','Excludes') : t('不是','Is not')]],
        c.exclude ? 'no' : 'yes',v => { c.exclude = v === 'no'; });
      const value = row.createDiv({cls:'ms-fe-value'});
      if (c.field === 'status') {
        this.choose(value,t('状态','Status'),[['unfinished',t('未完成','Unfinished')],['done',t('已完成','Completed')],
          ['favorite',t('最爱','Favorite')],['material',t('素材','Material')],['draft',t('普通文稿','Regular Sheet')]],
          c.value,v => { c.value = v; this.renderRows(); });
      } else {
        const placeholder = date ? t('天数','Days') : c.field === 'keyword' ? t('选择或输入关键字','Enter keyword') : t('输入文字','Enter text');
        const input = value.createEl('input',{type:date ? 'number':'text',attr:{placeholder,'aria-label':placeholder}});
        input.value = c.value;
        if (date) {
          input.min='1'; input.max='99999'; input.step='1';
          value.createSpan({text:t('天','days')});
        }
        if (c.field === 'keyword') input.setAttribute('list',this.keywords.id);
        input.oninput = () => { c.value = input.value; this.count(); };
      }
      const remove = row.createEl('button',{cls:'ms-fe-remove',attr:{'aria-label':t('移除条件','Remove condition')}});
      setIcon(remove,'minus-circle');
      remove.disabled = draft.conditions.length === 1;
      remove.onclick = () => { draft.conditions.splice(i,1); this.renderRows(); this.count(); };
      if (c.field === 'query') {
        const scope = row.createDiv({cls:'ms-fe-extra'});
        const labels = filterScopeLabels(t);
        this.choose(scope,t('搜索范围','Search in'), searchScopes.map(s => [s,labels[s]] as Choice),
          c.scope ?? 'anywhere',v => { c.scope = v as Condition['scope']; });
      }
      if (c.field === 'status' && ['done','unfinished'].includes(c.value)) {
        row.createSpan({cls:'ms-fe-extra',text:t('完成度仅适用于设有字数目标的文稿。','Progress requires a word goal.')});
      }
    });
  }

  private count(): void {
    if (this.closed || this.mode === 'catalogue') return;
    window.clearTimeout(this.timer);
    this.submit.disabled = this.saving || !validFolder(this.draft);
    if (!validFolder({...this.draft,name:'Preview'})) {
      this.total.setText(this.t('请补全条件','Complete conditions')); return;
    }
    if (!this.docs) {
      this.total.setText(this.loadingFailed ? this.t('篇数不可用','Count unavailable') : this.t('正在统计…', 'Calculating…')); return;
    }
    this.timer = window.setTimeout(() => {
      const matches = compileFilter(this.draft);
      const show = this.showMaterials || requestsMaterial(this.draft);
      const count = this.docs!.filter(d => (show || d.sheet?.kind !== 'material') && matches(d)).length;
      const caption = this.t(count+' 篇文稿', count + (count === 1 ? ' sheet' : ' sheets'));
      this.total.setText(this.draft.name.trim() ? caption : caption + this.t(' · 请填写名称',' · Name required'));
    },120);
  }
  onClose(): void { this.closed = true; window.clearTimeout(this.timer); super.onClose(); }
}
