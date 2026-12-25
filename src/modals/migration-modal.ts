import { odysseyIcon as appearanceIcon, projectIcon } from '../appearance-icons';
import { isOtherFolderPath, otherFolderBase } from '../library-paths';
import {combineLibraries,type LibrarySource} from '../importer/combine-libraries';
import {otherGroup,type OtherPlan} from '../importer/other-folders';
import { resultNotice } from './result-notice';
import { PrivateModal as Modal } from '../private-modal';
import { DEFAULT_NOTES_FOLDER } from '../constants';
import { scanDetails, importIssue, reportDetail, reportName, statusLabel } from '../importer/report';
import { stamp } from '../removal-plan';
import { Notice, Platform, setIcon, TFile, TFolder } from 'obsidian';
import type ManuscriptStudioPlugin from '../main';
import type { ImportRunResult, ProjectRecord } from '../types';
import { formatCount, relativePath, stripFrontmatter } from '../utils';
import {
  summarizeCandidateSelection,
  type ImportCandidate,
  type ImportScan,
  type ScanLimits,
} from '../importer/textbundle';
import {
  getNotesImportedHashes,
  planDestinationGroups,
  planNotesDestinationGroups,
} from '../importer/vault-importer';
import { findMissingAssetReferences } from '../importer/asset-links';
import { decideImport, decisionText, sourceIndex } from '../importer/source-index';
import { isBackupTrashGroup, type BackupImportPlan } from '../importer/ulysses-backup';

const PREVIEW_PAGE_SIZE = 200;
const NEW_PROJECT_TARGET='__ulixes_new_project__';
const OTHER_TARGET='__ulixes_other__';
const NOTES_TARGET = '__odyssey_notes__';

export interface ImportPage {
  container: HTMLElement;
  done: () => void;
  renderPickerFooter?: () => void;
}

// One preview and import session, hosted either in Settings or in a dialog.
export class MigrationFlow {
  private readonly dialog?: Modal;
  readonly containerEl: HTMLElement;
  readonly contentEl: HTMLElement;
  private get app() { return this.plugin.app; }
  private projects: ProjectRecord[] = [];
  private projectRoot = '';
  private other?: OtherPlan;
  private targetMode: 'notes' | 'other' | 'project' = 'notes';
  private scan: ImportScan | null = null;
  private libraries:LibrarySource[]=[];
  private backupPlan: BackupImportPlan | null = null;
  private comparisons: Array<{ candidate: ImportCandidate; paths: string[]; reason: string }> = [];
  private identical = new Set<ImportCandidate>();
  private selected = new Set<ImportCandidate>();
  private existingHashes = new Set<string>();
  private groupMap = new Map<string, string>();
  private sourceLabel = '';
  private busy = false;
  private busyLabel = '';
  private targetError = '';
  private materialsAcknowledged = false;
  private plainSheets = false;
  private plainFolder = false;
  private operationId = 0;
  private picker?: HTMLInputElement;
  private folderHelp():string {
    if (!Platform.isIosApp) return this.t('请先下载云端文件夹，再重新选择。','Download the folder first, then choose it again.');
    return this.t('请在「文件」中下载 iCloud 文件夹，再重新选择。',
      'In Files, download the iCloud folder and try again.');
  }
  private closed = false;
  private previewPage = 0;
  private scanAbortController: AbortController | null = null;
  private projectPromptOpen = false;

  constructor(
    private readonly plugin: ManuscriptStudioPlugin,
    private readonly preferredProjectRoot?: string,
    private readonly welcome = false,
    private readonly page?: ImportPage,
    private readonly documentsOnly=false,
  ) {
    if (page) {
      this.containerEl = this.contentEl = page.container;
    } else {
      const dialog = this.dialog = new Modal(plugin.app);
      this.containerEl = dialog.containerEl;
      this.contentEl = dialog.contentEl;
      dialog.modalEl.addClass('manuscript-studio-migration-modal');
      dialog.onOpen = () => this.onOpen();
      dialog.onClose = () => this.onClose();
    }
  }

  open(): void {
    if (this.dialog) this.dialog.open();
    else void this.onOpen();
  }

  close(): void {
    if (this.closed) return;
    if (this.dialog) this.dialog.close();
    else this.onClose();
  }

  private finish(destination: 'library' | 'report' = 'library'): void {
    if (this.closed) return;
    const owner = this.containerEl.ownerDocument;
    this.close();
    this.page?.done();
    // First enable can put the welcome dialog in a detached Settings window.
    // Only an explicit choice should take the user out of that window.
    if (this.welcome || (this.page && destination === 'report')) {
      const settings = (this.app as typeof this.app & {setting?: {close?(): void; containerEl?: HTMLElement}}).setting;
      if (this.page || owner?.defaultView?.opener || settings?.containerEl?.isConnected) settings?.close?.();
    }
    if (this.welcome && destination === 'library') {
      void this.plugin.activateLibrary().catch(() => {
        new Notice(this.t('无法打开文库。', 'Could not open Library.'));
      });
    }
  }

  async onOpen(): Promise<void> {
    if (this.closed) return;
    if (this.welcome) return this.renderWelcome();
    const operationId = ++this.operationId;
    this.busy = true;
    this.busyLabel = this.t('正在检查笔记和项目…', 'Checking Notes and Projects…');
    this.targetError = '';
    this.render();
    await this.checkDestination(operationId);
    if (!this.closed && operationId === this.operationId) {
      this.busy = false;
      this.render();
    }
  }

  private async checkDestination(operationId: number): Promise<void> {
    try {
      const projects = await this.plugin.repository.listProjects();
      if (this.closed || operationId !== this.operationId) return;
      this.projects = projects;
      const preferredProject = this.projects.find((project) => !project.archived && project.rootPath === this.preferredProjectRoot);
      this.targetMode = preferredProject ? 'project' : this.preferredProjectRoot ? 'notes' : 'other';
      this.projectRoot = preferredProject?.rootPath ?? '';
      await this.refreshExistingHashes();
      if (this.closed || operationId !== this.operationId) return;
    } catch (error) {
      if (this.closed || operationId !== this.operationId) return;
      this.targetError = this.t(
        `无法核对导入位置：${importIssue(error, this.t.bind(this), 'file')}`,
        `Could not check the import destination: ${importIssue(error, this.t.bind(this), 'file')}`,
      );
    }
  }

  onClose(): void {
    if (this.closed) return;
    this.closed = true;
    this.cancelIntro?.();
    this.cancelIntro = undefined;
    this.picker=undefined;
    this.projectPromptOpen = false;
    this.containerEl.hidden = false;
    this.operationId += 1;
    this.scanAbortController?.abort();
    this.scanAbortController = null;
    this.releasePreviewState();
    this.contentEl.empty();
    this.plugin.onMigrationFlowClosed(this);
  }

  isActive(): boolean {
    return !this.closed && this.containerEl.isConnected && !this.containerEl.ownerDocument?.defaultView?.closed;
  }

  bringToFront(): void {
    const owner = this.containerEl.ownerDocument;
    if (!this.isActive() || !owner) return;
    owner.defaultView?.focus();
    // The nested New Project prompt owns focus until it returns.
    if (this.containerEl.hidden || this.containerEl.contains(owner.activeElement)) return;
    const target = this.dialog?.modalEl ?? this.contentEl;
    target.tabIndex = -1;
    target.focus({preventScroll: true});
  }

  private sourceName(backup: boolean): string {
    if (backup) return this.welcome ? this.t('从 Ulysses 导入','Import from Ulysses') : this.t('Ulysses 文库备份','Ulysses Backup');
    return this.welcome ? this.t('导入文稿','Import Documents') : this.t('文稿','Documents');
  }

  // Both entry points must offer the same choices. Check the picker in
  // its own window, since Settings can be detached from the workspace.
  private renderSources(parent: HTMLElement): void {
    const list = parent.createDiv({cls:'ms-import-choices'});
    const entries: {toggle: HTMLButtonElement, group: HTMLElement}[] = [];
    const formats = this.t('Markdown、纯文本、TextPack、ZIP','Markdown, plain text, TextPack, ZIP');
    for (const backup of [true, false]) {
      if (backup && this.documentsOnly) continue;
      const row = list.createDiv({cls:'ms-import-entry'});
      const file = this.fileInput(row, backup, false);
      const folders = !Platform.isMobile || ('webkitdirectory' in file &&
        !!file.ownerDocument.defaultView?.File && 'webkitRelativePath' in file.ownerDocument.defaultView.File.prototype);
      const toggle = row.createEl('button',{cls:'ms-import-trigger',attr:{type:'button'}});
      const icon = toggle.createSpan({cls:'ms-entry-icon',attr:{'aria-hidden':'true'}});
      setIcon(icon, backup ? 'f7-file-archive' : 'f7-file-text');
      const copy = toggle.createSpan({cls:'ms-entry-copy'});
      copy.createSpan({cls:'ms-entry-label',text:this.sourceName(backup)});
      const detail = backup
        ? folders ? this.t('备份 ZIP 或 .ulbackup 文件夹','ZIP or .ulbackup folder')
          : this.t('请将 .ulbackup 文件夹压缩为 ZIP','Compress the .ulbackup folder to ZIP first')
        : folders ? this.t('Markdown、纯文本、TextPack 等','Markdown, TextPack and more') : formats;
      copy.createSpan({cls:'ms-entry-detail',text:detail});
      setIcon(toggle.createSpan({cls:'ms-entry-next',attr:{'aria-hidden':'true'}}),'f7-chevron-right');
      // WebKit can return from Files without either change or cancel.
      // Never reuse a pending picker, and ignore late events from old ones.
      const choose=(input:HTMLInputElement)=>{
        if (this.picker) {
          this.picker.remove();
          if (this.picker===input || !input.isConnected)
            input=this.fileInput(row,backup,input.hasAttribute('webkitdirectory'));
        }
        this.picker=input;
        input.click();
      };
      const valid = () => !this.closed && !this.busy && row.isConnected && !this.plugin.lock?.isLocked();
      if (!folders) {
        toggle.addEventListener('click', () => { if (valid()) choose(file); });
        continue;
      }
      const folder = this.fileInput(row, backup, true);
      const group = row.createDiv({cls:'ms-entry-options'});
      this.bindSection(entries,toggle,group,valid);
      const add = (input: HTMLInputElement, label: string, hint?: string) => {
        const button = group.createEl('button',{cls:'ms-import-pick',attr:{type:'button'}});
        button.createSpan({cls:'ms-pick-label',text:label});
        if (hint) button.createSpan({cls:'ms-pick-detail',text:hint});
        button.addEventListener('click', () => { if (valid() && !group.hidden) choose(input); });
      };
      if (backup) {
        add(file, this.t('选择备份 ZIP…','Choose Backup ZIP…'));
        add(folder, this.t('选择 .ulbackup 文件夹…','Choose .ulbackup Folder…'));
      } else {
        add(file, this.t('选择文件…','Choose Files…'), formats);
        add(folder, this.t('选择文件夹…','Choose Folder…'), Platform.isIosApp
          ? this.t('iCloud 文件夹请先下载到本机','Download iCloud folders first')
          : this.t('包含文稿或 TextBundle','Documents or TextBundles'));
      }
    }
    if (this.page && !this.welcome) this.renderReports(list,entries);
  }

  // Open the chooser synchronously in the tap handler. iOS may revoke
  // the user gesture if a library scan runs before input.click().
  private fileInput(parent: HTMLElement, backup: boolean, folder: boolean): HTMLInputElement {
    const input = parent.createEl('input', {type:'file', attr:{hidden:'',tabindex:'-1'}});
    input.multiple = folder || !backup;
    if (folder) input.setAttribute('webkitdirectory','');
    else input.accept = backup ? '.zip' : '.zip,.textpack,.md,.markdown,.txt';
    const ticket = this.operationId;
    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? []);
      input.value = '';
      if (ticket !== this.operationId || this.closed || !input.isConnected || this.plugin.lock?.isLocked()) return;
      if (this.picker && this.picker!==input) return;
      if (folder && files.some(f=>/^\..+\.icloud$/iu.test(f.name))) {
        this.sourceLabel=this.folderHelp();
        this.render();
        return;
      }
      if (folder && !files.length) {
        this.sourceLabel=this.t('未读取到文件。','No files received. ')+(Platform.isIosApp ? this.folderHelp() :
          this.t('请重新选择文件夹。','Choose the folder again.'));
        this.render();
        return;
      }
      // Some mobile pickers advertise directory support but strip the hierarchy.
      // Never interpret a flattened folder as a loose batch of documents.
      if (folder && files.some(file => !file.webkitRelativePath?.includes('/'))) {
        this.sourceLabel = this.t('未能读取文件夹结构。请将文件夹压缩为 ZIP，再选择 ZIP 文件。',
          'Folder paths are unavailable. Compress the folder to ZIP and choose the ZIP file instead.');
        this.render();
        return;
      }
      void this.handleFiles(files, backup);
    });
    return input;
  }

  private welcomeStep: 'intro' | 'choices' = 'intro';
  private introShown = false;
  private cancelIntro?: () => void;

  private playIntro(hero: HTMLElement, heading: HTMLElement): void {
    if (this.introShown) return;
    this.introShown = true;
    const win = this.contentEl.ownerDocument?.defaultView;
    if (!win || win.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    // The heading keeps its accessible name. Only the visible word changes.
    const keys: [number, string][] = [
      [240, 'U'], [145, 'Ul'], [155, 'Uly'], [620, 'Ul'],
      [230, 'Uli'], [145, 'Ulix'], [160, 'Ulixe'], [170, 'Ulixes'],
    ];
    heading.textContent = '';
    hero.addClass('ms-welcome-typing');
    let timer: number;
    const advance = (index: number) => {
      const [delay, text] = keys[index]!;
      timer = win.setTimeout(() => {
        if (this.closed || !hero.isConnected || this.welcomeStep !== 'intro') {
          this.cancelIntro = undefined;
          return;
        }
        heading.textContent = text;
        if (index + 1 < keys.length) advance(index + 1);
        else {
          this.cancelIntro = undefined;
          hero.removeClass('ms-welcome-typing');
        }
      }, delay);
    };
    this.cancelIntro = () => win.clearTimeout(timer);
    advance(0);
  }

  private renderWelcome(): void {
    if (!this.dialog || this.closed || this.busy) return;
    this.cancelIntro?.();
    this.cancelIntro = undefined;
    const intro = this.welcomeStep === 'intro';
    const title = intro ? this.t('欢迎使用 Ulixes', 'Welcome to Ulixes')
      : this.t('从哪里开始？', 'Where would you like to start?');
    this.dialog.modalEl.addClass('ms-welcome');
    this.contentEl.addClass('ms-welcome-content');
    this.dialog.titleEl.setText(title);
    this.contentEl.empty();
    this.contentEl.scrollTop = 0;
    const view = this.contentEl.createDiv({cls:'ms-welcome-view'});
    const valid = () => view.isConnected && !this.closed && !this.busy && !this.plugin.lock?.isLocked();
    const navigate = (step: 'intro' | 'choices') => {
      if (!valid()) return;
      this.welcomeStep = step;
      this.renderWelcome();
    };
    const bar = view.createDiv({cls:'ms-welcome-nav'});
    if (intro) bar.createSpan();
    else {
      const back = bar.createEl('button', {cls:'ms-welcome-back',attr:{type:'button','aria-label':this.t('返回','Back')}});
      setIcon(back, 'f7-chevron-left');
      back.addEventListener('click', () => navigate('intro'));
    }
    const dots = bar.createSpan({cls:'ms-welcome-dots',attr:{role:'img',
      'aria-label':intro ? this.t('第 1 步，共 2 步','Step 1 of 2') : this.t('第 2 步，共 2 步','Step 2 of 2')}});
    dots.createSpan().toggleClass('is-current', intro);
    dots.createSpan().toggleClass('is-current', !intro);
    const skip = bar.createEl('button',{cls:'ms-welcome-skip',text:this.t('跳过','Skip'),attr:{type:'button'}});
    skip.addEventListener('click', () => { if (valid()) this.finish(); });

    if (intro) {
      const hero = view.createDiv({cls:'ms-welcome-intro'});
      const line = hero.createDiv({cls:'ms-welcome-line',attr:{'data-word':'Ulixes'}});
      const heading = line.createEl('h1',{cls:'ms-welcome-wordmark',text:'Ulixes',attr:{'aria-label':title,tabindex:'-1'}});
      hero.createEl('p',{cls:'ms-welcome-tagline',text:this.t('在 Obsidian 里专注写作。','Focused writing in Obsidian.')});
      const next = view.createEl('button',{cls:'ms-welcome-next mod-cta',text:this.t('开始','Get started'),attr:{type:'button'}});
      next.addEventListener('click', () => navigate('choices'));
      // Obsidian can refocus the first button when the modal becomes active.
      // Put Get started first in the tab order, while keeping Skip at the top.
      view.append(bar);
      this.playIntro(hero, heading);
      (Platform.isMobile ? heading : next).focus({preventScroll:true});
      return;
    }

    const group = view.createDiv({cls:'ms-welcome-options'});
    const question = group.createEl('h2',{cls:'ms-welcome-question',text:title,attr:{tabindex:'-1'}});
    const problem = this.targetError || this.sourceLabel;
    if (problem) group.createEl('p', {cls:'ms-import-warning',text:problem,attr:{role:'alert'}});
    const actions = group.createDiv({cls:'ms-welcome-actions'});
    const start = actions.createEl('button',{cls:'ms-welcome-action ms-welcome-start',attr:{type:'button'}});
    setIcon(start.createSpan({cls:'ms-welcome-symbol',attr:{'aria-hidden':'true'}}),'f7-square-pen');
    const copy = start.createSpan({cls:'ms-welcome-copy'});
    copy.createSpan({cls:'ms-welcome-label',text:this.t('开始写作','Start Writing')});
    copy.createSpan({cls:'ms-welcome-detail',text:this.t('打开 Ulixes 文库','Open your Ulixes library')});
    setIcon(start.createSpan({cls:'ms-welcome-chevron',attr:{'aria-hidden':'true'}}),'f7-chevron-right');
    start.addEventListener('click', () => { if (valid()) this.finish(); });
    this.renderSources(actions);
    (Platform.isMobile ? question : start).focus({preventScroll:true});
  }

  private get singleSheet(): boolean {
    const scan=this.scan;
    return !!scan && !this.backupPlan && this.plainSheets && scan.candidates.length===1 &&
      !scan.skipped.length && !scan.warnings.length && this.selected.has(scan.candidates[0]!);
  }

  private render(): void {
    if (this.closed) return;
    const hasPreview = !!(this.scan || this.backupPlan);
    if (this.welcome && !this.busy && !hasPreview) return this.renderWelcome();
    this.contentEl.empty();
    if (this.welcome) {
      this.dialog?.modalEl.removeClass('ms-welcome');
      this.contentEl.removeClass('ms-welcome-content');
    }
    this.dialog?.titleEl.setText(this.backupPlan ? this.t('从 Ulysses 导入','Import from Ulysses') : hasPreview
      ? this.t('导入预览', 'Import preview')
      : this.t('导入到 Ulixes', 'Import into Ulixes'));
    const shell = this.contentEl.createDiv({ cls: 'ms-migration-shell' });

    if (this.busy) return this.renderBusy(shell);
    if (!this.scan && !this.backupPlan) {
      if (this.targetError) {
        shell.createEl('p', {cls: 'ms-import-warning', text: this.targetError});
        shell.createEl('button', {text: this.t('重试','Retry')}).addEventListener('click', () => void this.onOpen());
      } else {
        this.renderSourcePicker(shell);
        this.page?.renderPickerFooter?.();
      }
      return;
    }
    if (this.scan && !this.backupPlan) shell.addClass('ms-doc-preview');
    if (this.singleSheet) shell.addClass('ms-single-import');
    if (this.backupPlan) shell.addClass('ms-backup-flow');
    const source = shell.createDiv({cls:'ms-import-source'});
    if (this.backupPlan) source.addClass('ms-backup-source');
    const icon = source.createSpan({cls:this.backupPlan?'ms-source-icon ms-backup-icon':'ms-source-icon'});
    setIcon(icon,this.backupPlan?'f7-file-archive':this.singleSheet?'f7-file-text':'f7-folder');
    const label=this.backupPlan ? source.createDiv({cls:'ms-source-name'}) : source;
    label.createSpan({text:this.sourceLabel});
    if(this.backupPlan) label.createEl('small',{text:this.t('Ulysses 文库备份','Ulysses backup')});
    source.createEl('button', {text:this.t('更换','Change')}).addEventListener('click', () => {
      if (this.busy || this.closed) return;
      this.releasePreviewState();
      this.previewPage = 0;
      this.materialsAcknowledged = false;
      void this.onOpen();
    });
    if (this.backupPlan) this.renderBackupPreview(shell, this.backupPlan);
    else if (this.scan) {
      this.renderTarget(shell);
      this.renderPreview(shell, this.scan);
    }
  }

  private renderTarget(container: HTMLElement): void {
    const section = container.createEl('section', { cls: 'ms-migration-section' });
    section.createEl('h3', { text: this.t('导入到', 'Destination') });
    const row = section.createDiv({ cls: 'ms-migration-target' });
    const select = row.createEl('select', { attr: { 'aria-label': this.t('导入位置', 'Import destination') } });
    select.disabled = this.busy;
    const other=select.createEl('option',{text:this.t('其他文件夹','Other Folders')+(this.other?' › '+this.other.root.split('/').pop():''),value:OTHER_TARGET});
    other.selected=this.targetMode==='other';
    const notes = select.createEl('option', {
      text: this.singleSheet ? this.t('笔记 › 收件箱','Notes › Inbox') : this.t('笔记', 'Notes'),
      value: NOTES_TARGET,
    });
    notes.selected = this.targetMode === 'notes';
    for (const project of this.projects) {
      if (project.archived) continue;
      const option = select.createEl('option', { text: this.t('项目', 'Project') + ' · ' + project.name, value: project.rootPath });
      option.selected = this.targetMode === 'project' && project.rootPath === this.projectRoot;
    }
    select.createEl('option',{text:this.t('新建项目…','New Project…'),value:NEW_PROJECT_TARGET});
    setIcon(row.createSpan({cls:'ms-destination-chevron',attr:{'aria-hidden':'true'}}),'chevrons-up-down');
    select.addEventListener('change', () => {
      if (select.value === NEW_PROJECT_TARGET) {
        select.value = this.currentTargetValue;
        void this.createProject();
      } else void this.changeTarget(select.value);
    });
    if (this.targetError) {
      section.createEl('p', { text: this.targetError, cls: 'ms-import-warning' });
    }
  }

  private renderSourcePicker(container: HTMLElement): void {
    if (this.plugin.settings.notesFolder.startsWith('Ulixes/')) {
      const reports=this.app.vault.getAbstractFileByPath('Imports/_migration');
      if (reports instanceof TFolder && reports.children.some(item=>item instanceof TFile && /^import-report-.+[.]md$/.test(item.name))) {
        container.createEl('p',{cls:'ms-import-warning',text:this.t(
          '旧版导入的文稿仍在库顶层的 Imports。要在其他文件夹中显示，请在 Obsidian 中将该文件夹移入 Ulixes，无需重新导入。',
          'Earlier imports are still in the top-level Imports folder. Move it into Ulixes in Obsidian to show it in Other Folders. No need to import again.')});
      }
    }
    if (this.sourceLabel) container.createEl('p', {cls:'ms-import-warning',text:this.sourceLabel,attr:{role:'alert'}});
    this.renderSources(container);
  }

  private renderBusy(container: HTMLElement): void {
    const progress = container.createDiv({ cls: 'ms-migration-busy', attr: {role:'status'} });
    const icon = progress.createSpan();
    setIcon(icon, 'f7-loader-circle');
    progress.createSpan({ text: this.busyLabel });
  }

  private renderWarnings(list: HTMLElement, warnings: string[]): void {
    const counts = new Map<string, number>();
    for (const warning of warnings) {
      const label = importIssue(warning, this.t.bind(this));
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    for (const [label, count] of counts) list.createEl('li', {text: count === 1 ? label : label + ' × ' + count});
  }

  private renderBackupPreview(container: HTMLElement, plan: BackupImportPlan): void {
    const section = container.createEl('section', { cls: 'ms-migration-section ms-preview-section ms-backup-preview' });
    if (this.libraries.length) {
      if (this.libraries.length>1) {
        for (const lib of this.libraries) section.createDiv({cls:'ms-library-name',text:lib.name});
        section.createEl('p',{text:this.t('每个文库的笔记单独存放，项目名附文库名。','Notes are grouped by library. Project names include the library name.')});
      }
      const add=section.createEl('input',{type:'file',attr:{hidden:'',accept:'.zip'}});
      const ticket=this.operationId;
      const next=section.createEl('button',{cls:'ms-extra-source',attr:{type:'button'}});
      setIcon(next.createSpan({attr:{'aria-hidden':'true'}}),'plus');
      next.createSpan({text:this.t('添加另一份备份','Add another backup')});
      next.addEventListener('click',()=>add.click());
      add.addEventListener('change',()=>{
        const file=add.files?.[0];
        if (file && ticket===this.operationId && add.isConnected) void this.appendLibrary(file);
      });
    }
    const archived = new Set(plan.projects.filter(project => this.findProject(project)?.archived));
    // Count the same candidates the importer will actually send to each
    // destination, excluding archived, identical and modified local copies.
    const excluded=new Set([...this.identical,...this.comparisons.map(r=>r.candidate)]);
    const destinations=section.createDiv({cls:'ms-backup-destinations'});
    destinations.createEl('h3',{text:this.t('导入位置','Destinations')});
    const list=destinations.createDiv({cls:'ms-destination-list'});
    let added=0,attachments=0;
    const destination=(icon:string,name:string,items:ImportCandidate[])=>{
      const incoming=items.filter(item=>!excluded.has(item));
      if (!incoming.length) return;
      added+=incoming.length;
      attachments+=incoming.reduce((sum,c)=>sum+c.assets.length,0);
      const row=list.createEl('details',{cls:'ms-backup-destination'});
      const summary=row.createEl('summary');
      setIcon(summary.createSpan({cls:'ms-dest-icon',attr:{'aria-hidden':'true'}}),icon);
      summary.createSpan({cls:'ms-dest-name',text:name});
      summary.createSpan({cls:'ms-dest-total',text:this.t(incoming.length+' 篇',countLabel(incoming.length,'sheet'))});
      setIcon(summary.createSpan({cls:'ms-dest-chevron',attr:{'aria-hidden':'true'}}),'f7-chevron-right');
      row.addEventListener('toggle',()=>{
        if (!row.open || row.childElementCount>1) return;
        const titles=row.createEl('ul');
        let cursor=0;
        const more=()=>{
          for (const item of incoming.slice(cursor,cursor+PREVIEW_PAGE_SIZE)) {
            titles.createEl('li',{text:item.title||this.t('无标题','Untitled')});
          }
          cursor+=PREVIEW_PAGE_SIZE;
          if (cursor<incoming.length) {
            const next=row.createEl('button',{text:this.t('显示更多','Show more'),attr:{type:'button'}});
            next.addEventListener('click',()=>{next.remove();more();});
          }
        };
        more();
      });
    };
    destination(appearanceIcon('notebook-tabs'),this.t('笔记','Notes'),plan.notes.filter(c=>!isBackupTrashGroup(c.groupPath)));
    for (const project of plan.projects) {
      if (archived.has(project)) continue;
      const existing=this.findProject(project);
      const icon=existing ? this.plugin.getFolderAppearance?.(existing.rootPath)?.icon : null;
      destination(appearanceIcon(projectIcon(icon ?? null)),this.t('项目 › ','Projects › ')+(existing?.name??project.name),project.candidates);
    }
    destination(appearanceIcon('trash-2'),this.t('废纸篓','Trash'),plan.notes.filter(c=>isBackupTrashGroup(c.groupPath)));
    destinations.hidden = !added;
    const review = this.comparisons.length;
    const heading = section.createDiv({cls:'ms-import-estimate'});
    if (!added) heading.createEl('h3',{text:this.t('没有可新增的文稿','No new sheets to import')});
    if (attachments) heading.createEl('p',{text:this.t('含 '+attachments+' 个附件','Includes '+countLabel(attachments,'attachment')+'.')});
    if (this.identical.size) heading.createEl('p',{text:this.t(this.identical.size+' 篇已导入',this.identical.size+' already imported')});
    if (review) heading.createEl('p',{text:this.t(`${review} 篇有不同版本，将保留本机的正文。`,`Local text will be kept for ${countLabel(review,'sheet')} with changes.`)});
    for (const project of archived) {
      section.createEl('p', {cls:'ms-import-warning', text:this.t(
        '将跳过已归档的项目「' + project.name + '」。如需导入，请先取消归档。',
        '“' + project.name + '” is archived and will be skipped. Unarchive it to import its sheets.')});
    }
    if (review) {
      const conflicts = section.createEl('details');
      conflicts.createEl('summary', { text: this.t('查看更新及冲突', 'Review updates and conflicts') });
      for (const row of this.comparisons) {
        const detail = conflicts.createEl('details');
        detail.createEl('summary', { text: row.candidate.title + ' · ' + row.reason });
        detail.addEventListener('toggle', () => {
          if (!detail.open || detail.childElementCount > 1) return;
          const excerpt = (title: string, text: string) => {
            detail.createEl('p', { text: title });
            const pre = detail.createEl('pre', { text });
            pre.addClass('ms-migration-details');
            return pre;
          };
          excerpt(this.t('备份中的正文', 'Incoming body'), row.candidate.markdown);
          for (const path of row.paths) {
            const file = this.app.vault.getAbstractFileByPath(path);
            const unavailable = this.t('文件已移动或暂时无法读取', 'Moved or unavailable');
            const block = excerpt(this.t('本地已保存的正文', 'Saved local body') + ' · ' + path, unavailable);
            if (!(file instanceof TFile)) continue;
            void this.app.vault.read(file).then(text => {
              if (!this.closed && block.isConnected) block.setText(stripFrontmatter(text));
            }).catch(() => block.setText(unavailable));
          }
        });
      }
    }
    this.displayIssues(section,plan.skipped,plan.warnings);
    if (added) section.createDiv({cls:'ms-originals-safe',text:this.t('已有文稿不会被覆盖。','Existing sheets won’t be overwritten.')});
    const footer = section.createDiv({cls:'ms-import-footer ms-review-actions'});
    const cancel=footer.createEl('button',{text:added ? this.t('取消','Cancel') : this.t('完成','Done')});
    cancel.addEventListener('click',()=>this.finish());
    if (!added) return;
    const importButton=footer.createEl('button',{text:this.t(`导入 ${added} 篇文稿`,`Import ${countLabel(added,'sheet')}`),cls:'mod-cta ms-confirm-backup'});
    importButton.addEventListener('click',()=>void this.runBackupImport(plan));
  }

  private displayIssues(section: HTMLElement, skipped: string[], warnings: string[]): void {
    if (!skipped.length && !warnings.length) return;
    const unlisted=this.backupPlan?.unlistedStorages ?? [];
    const {rows,other}=scanDetails(skipped,warnings,this.t.bind(this),unlisted);
    if (unlisted.length) {
      const details=section.createEl('details',{cls:'ms-backup-skip'});
      const summary=details.createEl('summary');
      setIcon(summary.createSpan({attr:{'aria-hidden':'true'}}),'info');
      summary.createEl('strong',{text:this.t('将跳过 '+unlisted.length+' 个文件夹',
        countLabel(unlisted.length,'folder')+' will be skipped')});
      setIcon(summary.createSpan({attr:{'aria-hidden':'true'}}),'f7-chevron-right');
      details.createDiv({text:this.t('以下文件夹未列在备份清单中。','Not listed in the backup index.')});
      for (const {name,packages:n} of unlisted) {
        const line=details.createDiv({cls:'ms-skipped-name'});
        line.createEl('bdi',{text:name});
        line.createEl('small',{text:this.t(n+' 个文稿包',countLabel(n,'sheet package'))});
      }
    }
    const items=rows.filter(row=>!row.skippedFolder);
    if (!items.length && !other.length) return;
    const notices=section.createEl('details',{cls:'ms-scan-warnings'});
    if(this.backupPlan && items.length+other.length<=3) notices.open=true;
    notices.createEl('summary',{text:[
      items.length && this.t(`${items.length} 项无法导入`,`${items.length} ${items.length===1?'item':'items'} can’t be imported`),
      other.length && this.t(`${other.length} 条提示`,countLabel(other.length,'notice')),
    ].filter(Boolean).join(' · ')});
    const list=notices.createEl('ul');
    for (const row of items.slice(0,60)) list.createEl('li',{text:row.sourcePath+' · '+row.detail});
    this.renderWarnings(list,other.slice(0,60));
    if (items.length>60 || other.length>60) list.createEl('li',{text:this.t('此处仅显示前 60 项。','Only the first 60 of each are shown.')});
  }

  private renderPreview(container: HTMLElement, scan: ImportScan): void {
    const section = container.createEl('section', { cls: 'ms-migration-section ms-preview-section' });
    const heading = section.createDiv({ cls: 'ms-preview-heading' });
    const assets = scan.candidates.reduce((sum, candidate) => sum + candidate.assets.length, 0);
    const hashCounts = new Map<string, number>();
    for (const candidate of scan.candidates) {
      hashCounts.set(candidate.hash, (hashCounts.get(candidate.hash) ?? 0) + 1);
    }
    const sameBatchDuplicates = [...hashCounts.values()].reduce((sum, count) => sum + Math.max(0, count - 1), 0);
    const candidateRiskCount = scan.candidates.reduce((sum, candidate) => {
      const missing = findMissingAssetReferences(candidate.markdown, candidate.assets.map((asset) => asset.originalPath));
      return sum + candidate.warnings.length + missing.length;
    }, 0);
    const targetRoot = this.targetRoot;
    const selectedCandidates = scan.candidates.filter((candidate) => this.selected.has(candidate));
    if (this.targetMode==='other' && this.other) {
      const parent=this.other.parent;
      const adjusted=selectedCandidates.map(c=>({...c,groupPath:otherGroup(c.groupPath,parent)}));
      const groups=planNotesDestinationGroups(targetRoot,adjusted,true);
      this.groupMap=new Map(selectedCandidates.map((c,i)=>[c.groupPath,groups.get(adjusted[i]!.groupPath)??targetRoot]));
    } else this.groupMap = this.targetMode === 'notes'
      ? planNotesDestinationGroups(targetRoot, selectedCandidates)
      : planDestinationGroups(targetRoot, selectedCandidates);
    const risks = candidateRiskCount;
    heading.createSpan({text:[
      this.t(`${formatCount(scan.candidates.length)} 篇文稿`, countLabel(scan.candidates.length, 'sheet')),
      assets && this.t(`${assets} 个附件`, countLabel(assets, 'attachment')),
      sameBatchDuplicates && this.t(`${sameBatchDuplicates} 项重复`, countLabel(sameBatchDuplicates, 'duplicate')),
      risks && this.t(`${risks} 条提示`, countLabel(risks, 'warning')),
    ].filter(Boolean).join(' · ')});

    this.displayIssues(section,scan.skipped,scan.warnings);
    const commonInbox=this.targetMode==='notes' && selectedCandidates.length>0 &&
      selectedCandidates.every(c=>this.groupMap.get(c.groupPath)===targetRoot+'/Inbox');
    if (commonInbox) heading.createSpan({text:this.t('存入收件箱','Save to Inbox')});

    const pageCount = Math.max(1, Math.ceil(scan.candidates.length / PREVIEW_PAGE_SIZE));
    this.previewPage = Math.max(0, Math.min(this.previewPage, pageCount - 1));
    const pageStart = this.previewPage * PREVIEW_PAGE_SIZE;
    const pageCandidates = scan.candidates.slice(pageStart, pageStart + PREVIEW_PAGE_SIZE);
    let updateControls = (): void => {};
    const list = section.createDiv({ cls: 'ms-import-list' });
    // Keep all warnings, project types, duplicate checks and batch controls.
    const simple=this.singleSheet && !assets && !risks && !sameBatchDuplicates
      && !this.existingHashes.has(scan.candidates[0]!.hash)
      && (commonInbox || (this.targetMode==='other' && this.groupMap.get(scan.candidates[0]!.groupPath)===targetRoot));
    if (simple) { heading.hidden=true; list.hidden=true; }
    const directories=new Map<string,HTMLElement>();
    if (!simple) for (const candidate of pageCandidates) {
      const mapped=this.groupMap.get(candidate.groupPath);
      const local=mapped ? relativePath(targetRoot,mapped)
        : this.targetMode==='other' && this.other ? otherGroup(candidate.groupPath,this.other.parent) : candidate.groupPath;
      let parent:HTMLElement=list;
      let path='';
      if (!(this.targetMode==='notes' && local==='Inbox')) {
        for (const part of local.split('/').filter(p=>p && p!=='.')) {
          path+='/'+part;
          let group=directories.get(path);
          if (!group) {
            const folder=parent.createEl('details',{cls:'ms-import-directory'});
            folder.open=true;
            const header=folder.createEl('summary');
            setIcon(header.createSpan({attr:{'aria-hidden':'true'}}),'f7-chevron-right');
            setIcon(header.createSpan({attr:{'aria-hidden':'true'}}),'f7-folder');
            header.createSpan({text:part});
            group=folder.createDiv();
            directories.set(path,group);
          }
          parent=group;
        }
      }
      this.renderCandidate(
        parent,
        candidate,
        this.existingHashes.has(candidate.hash),
        (hashCounts.get(candidate.hash) ?? 0) > 1,
        () => this.render(),
      );
    }
    if (pageCount > 1) {
      const pagination = section.createDiv({ cls: 'ms-import-pagination' });
      const previous = pagination.createEl('button', { text: this.t('上一页', 'Previous') });
      previous.disabled = this.previewPage === 0;
      previous.addEventListener('click', () => {
        this.previewPage -= 1;
        this.render();
      });
      pagination.createSpan({
        text: this.t(
          `第 ${this.previewPage + 1} / ${pageCount} 页（本页 ${pageCandidates.length} 项）`,
          `Page ${this.previewPage + 1} of ${pageCount} (${pageCandidates.length} items)`,
        ),
      });
      const next = pagination.createEl('button', { text: this.t('下一页', 'Next') });
      next.disabled = this.previewPage >= pageCount - 1;
      next.addEventListener('click', () => {
        this.previewPage += 1;
        this.render();
      });
    }

    const checkMaterials = !this.plainSheets && !this.plainFolder;
    if (checkMaterials) {
      const acknowledgement = section.createDiv({ cls: 'ms-material-acknowledgement' });
      const acknowledge = acknowledgement.createEl('input', { type: 'checkbox' });
      acknowledge.checked = this.materialsAcknowledged;
      const enhancedBackup = scan.candidates.length > 0 && scan.candidates.every((candidate) => (
        candidate.sourceId !== undefined && candidate.contentHash !== undefined
      ));
      const acknowledgementText = acknowledgement.createEl('label', {
        text: enhancedBackup
          ? this.t('我已确认导入位置，并核对了文稿的顺序和素材标记。', 'I’ve checked the destination, sheet order and material markers.')
          : this.t('我已核对文稿。按组导出时可能缺少素材。', 'I’ve reviewed the selected sheets. Group exports may omit material sheets.'),
      });
      const acknowledgementId = `ms-material-${Date.now()}`;
      acknowledge.id = acknowledgementId;
      acknowledgementText.htmlFor = acknowledgementId;
      acknowledge.addEventListener('change', () => {
        this.materialsAcknowledged = acknowledge.checked;
        updateControls();
      });
    }

    const footer = section.createDiv({ cls: 'ms-import-footer' });
    const summary = footer.createSpan();
    summary.hidden=!!simple;
    const importButton = footer.createEl('button', { text: this.t('导入', 'Import'), cls: 'mod-cta ms-import-submit' });
    updateControls = () => {
      const selection = summarizeCandidateSelection(scan.candidates, this.selected, this.existingHashes);
      const n = selection.actionableCount;
      const skipped = selection.skippedCount;
      if (this.plainFolder) {
        summary.hidden = skipped===0;
        importButton.setText(this.t('导入 '+n+' 篇文稿','Import '+countLabel(n,'sheet')));
      }
      summary.setText([
        !this.plainFolder && this.t(`将新增 ${n} 篇文稿`, `${countLabel(n, 'sheet')} to import`),
        skipped && this.t(`跳过 ${skipped} 篇重复文稿`, `${countLabel(skipped, 'duplicate')} skipped`),
      ].filter(Boolean).join(' · '));
      importButton.disabled = Boolean(this.targetError)
        || !targetRoot
        || selection.actionableCount === 0
        || (checkMaterials && !this.materialsAcknowledged);
    };
    updateControls();
    importButton.addEventListener('click', () => {
      const selection = summarizeCandidateSelection(scan.candidates, this.selected, this.existingHashes);
      if (!importButton.disabled) void this.runImport(selection.selectedCandidates);
    });
  }

  private renderCandidate(
    container: HTMLElement,
    candidate: ImportCandidate,
    alreadyImported: boolean,
    sameBatchDuplicate: boolean,
    onSelectionChange: () => void,
  ): void {
    const missingAssets = findMissingAssetReferences(candidate.markdown, candidate.assets.map((asset) => asset.originalPath));
    const hasWarnings = candidate.warnings.length > 0 || missingAssets.length > 0;
    const row = container.createDiv({ cls: `ms-import-row${alreadyImported ? ' is-duplicate' : ''}${hasWarnings ? ' has-warning' : ''}` });
    const checkbox = row.createEl('input', { type: 'checkbox', attr: { 'aria-label': this.t(`导入 ${candidate.title}`, `Import ${candidate.title}`) } });
    checkbox.checked = this.selected.has(candidate);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) this.selected.add(candidate);
      else this.selected.delete(candidate);
      onSelectionChange();
    });

    const copy = row.createDiv({ cls: 'ms-import-copy' });
    copy.createEl('strong', { text: candidate.title });
    if (alreadyImported) copy.createSpan({text:this.t('已导入，将自动跳过','Already imported. Will be skipped.')});
    else if (sameBatchDuplicate && this.selected.has(candidate)) {
      copy.createSpan({text:this.t('重复文稿只导入一次','Duplicate sheets will be imported only once')});
    }
    if (hasWarnings) {
      const details = [
        ...new Set(candidate.warnings.map(item => importIssue(item, this.t.bind(this)))),
        ...(missingAssets.length > 0 ? [this.t(`缺少 ${missingAssets.length} 个附件引用`, `${missingAssets.length} attachment references are missing`)] : []),
      ];
      copy.createEl('small', { text: details.join(' · '), cls: 'ms-import-warning' });
    }

    if (this.targetMode === 'project') {
      const type = row.createEl('select', { attr: { 'aria-label': this.t(`${candidate.title} 的文稿类型`, `Sheet type for ${candidate.title}`) } });
      type.createEl('option', { text: this.t('普通文稿', 'Regular Sheet'), value: 'draft' });
      type.createEl('option', { text: this.t('素材', 'Material'), value: 'material' });
      type.value = candidate.kind;
      type.addEventListener('change', () => { candidate.kind = type.value === 'material' ? 'material' : 'draft'; });
    }
  }

  private findProject(project: BackupImportPlan['projects'][number]): ProjectRecord | undefined {
    return this.projects.find(p => project.sourceId && p.ulyssesSourceId === project.sourceId)
      ?? this.projects.find(p => p.name === project.name && (!project.sourceId || !p.ulyssesSourceId));
  }

  private async compareBackup(plan: BackupImportPlan): Promise<void> {
    this.comparisons = [];
    this.identical = new Set();
    const inspect = async (roots: string[], candidates: ImportCandidate[]) => {
      if (!roots.length || !candidates.length) return;
      const index = await sourceIndex(this.app, roots);
      for (const candidate of candidates) {
        if (this.closed) return;
        const row = await decideImport(this.app, index, candidate);
        if (row.kind === 'same') this.identical.add(candidate);
        else if (row.kind !== 'new') {
          this.comparisons.push({ candidate, paths: row.paths,
            reason: decisionText(row.kind, (zh, en) => this.t(zh, en)) });
        }
      }
    };
    await inspect([this.plugin.settings.notesFolder, this.plugin.notesRepository.trashPath], plan.notes);
    for (const project of plan.projects) {
      if (this.closed) break;
      const target = this.findProject(project);
      if (target && !target.archived) await inspect([target.rootPath], project.candidates);
    }
  }

  private async appendLibrary(file:File) {
    if (this.busy || this.closed || !this.backupPlan || this.plugin.lock?.isLocked()) return;
    const ticket=++this.operationId;
    const abort=this.scanAbortController=new AbortController();
    const previous=this.comparisons, count=this.identical;
    this.busy=true;
    this.busyLabel=this.t('正在检查文库…','Checking library…');
    this.render();
    try {
      const plan=await this.plugin.scanBackupMigrationFiles([file],abort.signal);
      if (this.closed || ticket!==this.operationId || this.plugin.lock?.isLocked()) return;
      const libs=[...this.libraries,{name:file.name,plan}];
      const limits=this.scanLimits();
      let combined:BackupImportPlan;
      try {combined=combineLibraries(libs,{maxEntries:limits.maxEntries,maxReadBytes:limits.maxInputBytes},this.t.bind(this));}
      catch(error) {
        if (error instanceof Error) new Notice(error.message);
        return;
      }
      await this.compareBackup(combined);
      if (this.closed || ticket!==this.operationId) return;
      this.libraries=libs;
      this.sourceLabel=this.t(libs.length+' 个文库',libs.length+' libraries');
      this.backupPlan=combined;
    } catch {
      if (this.closed || ticket!==this.operationId) return;
      this.comparisons=previous;
      this.identical=count;
      new Notice(this.t('无法添加这份备份。已保留之前的预览。','Could not add this backup. The previous preview is unchanged.'));
    } finally {
      if (this.scanAbortController===abort) this.scanAbortController=null;
      if (!this.closed && ticket===this.operationId) {this.busy=false;this.render();}
    }
  }

  private async handleFiles(files: File[], backup = false): Promise<void> {
    if (files.length === 0 || this.busy || this.closed || this.plugin.lock?.isLocked()) return;
    if (this.welcome) this.targetError = '';
    if (this.targetError) return;
    const operationId = ++this.operationId;
    const scanAbortController = new AbortController();
    this.scanAbortController = scanAbortController;
    this.busy = true;
    this.busyLabel = this.t('正在准备预览…', 'Preparing preview…');
    this.scan = null;
    this.libraries=[];
    this.backupPlan = null;
    this.selected.clear();
    this.groupMap.clear();
    this.plainFolder = false;
    this.plainSheets = files.every(file => !file.webkitRelativePath && /\.(?:md|markdown|txt)$/i.test(file.name));
    this.previewPage = 0;
    this.materialsAcknowledged = false;
    const folder = files[0]?.webkitRelativePath?.split('/')[0];
    this.sourceLabel = folder || (files.length === 1 ? files[0]!.name :
      this.t(`已选 ${files.length} 个文件`, `${files.length} files selected`));
    this.render();
    if (folder) {
      const progress=this.contentEl.querySelector('.ms-migration-busy');
      progress?.parentElement?.createEl('button',{cls:'ms-cancel-preview',attr:{type:'button'},text:this.t('取消预览','Cancel preview')}).addEventListener('click',()=>{
        if (this.closed || this.scanAbortController!==scanAbortController || this.operationId!==operationId) return;
        this.operationId++;
        scanAbortController.abort();
        this.scanAbortController=null;
        this.busy=false;
        this.sourceLabel=this.folderHelp();
        this.render();
      });
    }
    try {
      if (this.welcome) {
        await this.checkDestination(operationId);
        if (this.closed || operationId !== this.operationId || this.targetError) return;
        if (this.plugin.lock?.isLocked()) { this.sourceLabel = ''; return; }
      }
      const limits = this.scanLimits();
      const isCancelled = (): boolean => this.closed
        || operationId !== this.operationId
        || scanAbortController.signal.aborted;
      const likelyBackup = looksLikeBackupSelection(files);
      if (!backup && files.some(file => /\.ulixes\.zip$/i.test(file.name) && !file.webkitRelativePath)) {
        this.sourceLabel = this.t('请用「导入项目副本」打开 .ulixes.zip。','Use Import project copy to open .ulixes.zip files.');
        return;
      }
      const ambiguousZip = files.length === 1
        && !files[0]!.webkitRelativePath
        && files[0]!.name.toLocaleLowerCase('en-US').endsWith('.zip');
      if (backup || likelyBackup || ambiguousZip) {
        try {
          const backupPlan = await this.plugin.scanBackupMigrationFiles(files, scanAbortController.signal);
          if (this.closed || operationId !== this.operationId) return;
          if(this.documentsOnly) {
            this.sourceLabel=this.t('这是 Ulysses 文库备份。请从设置中选择「从 Ulysses 导入」。','This is a Ulysses library. Use Import from Ulysses in Settings.');
            return;
          }
          await this.compareBackup(backupPlan);
          if (isCancelled()) return;
          this.libraries=[{name:this.sourceLabel,plan:backupPlan}];
          this.backupPlan = backupPlan;
          return;
        } catch (error) {
          if (backup && isDefinitelyNotNativeBackup(error)) {
            const documents = this.sourceName(false);
            this.sourceLabel = this.t(`未找到 Ulysses 文库备份。要导入普通文件，请选择「${documents}」。`,
              `No Ulysses backup found. For individual files, choose “${documents}”.`);
            return;
          }
          if (backup || likelyBackup) throw error;
          if (!isDefinitelyNotNativeBackup(error)) throw error;
          // A generic ZIP with no .ulbackup root may be a TextBundle batch.
          // Corruption, limits, and malformed backup metadata still surface.
        }
      }
      const scan = await this.plugin.scanMigrationFiles(
        files,
        limits,
        isCancelled,
        scanAbortController.signal,
      );
      if (this.closed || operationId !== this.operationId) return;
      this.other=this.plugin.planOtherImport?.(scan.candidates.map(c=>c.groupPath));
      if (this.targetMode==='other') {
        this.existingHashes=this.other?.reuse?await getNotesImportedHashes(this.plugin.app,this.other.root):new Set();
        if (isCancelled()) return;
      }
      this.scan = scan;
      // A directory of ordinary documents has no Ulysses material markers.
      // Preserve folder routing, even for a folder containing only one file.
      this.plainFolder=!!folder && files.every(file=>
        /[.](md|markdown|txt)$/i.test(file.name) &&
        !/[.](?:textbundle|ulbackup|ulstoragebackup|ulysses)(?:\/|$)/i.test(file.webkitRelativePath)) &&
        scan.candidates.every(c=>/[.](md|markdown|txt)$/i.test(c.sourcePath)
          && !c.sourcePath.includes('!/') && !c.sourceId && !c.assets.length);
      if (!this.plainSheets && files.every(file=>!file.webkitRelativePath) &&
          scan.candidates.every(c=>/[.](md|markdown|txt)$/i.test(c.sourcePath) && !c.sourcePath.includes('!/')) &&
          files.every(file=>/[.](md|markdown|txt)$/i.test(file.name) || scan.skipped.includes(file.name))) this.plainSheets=true;
      this.selected = new Set(scan.candidates);
      if (!scan.candidates.length) {
        this.scan = null;
        this.sourceLabel = this.t('没有找到可导入的文稿。请选择文稿或包含文稿的文件夹。',
          'No sheets found. Choose a supported file or a folder containing sheets.');
        if (scan.warnings.length) this.sourceLabel += ' ' + importIssue(scan.warnings[0]!, this.t.bind(this));
      }
    } catch (error) {
      if (this.closed || operationId !== this.operationId) return;
      this.sourceLabel = this.t(`无法预览：${importIssue(error, this.t.bind(this), 'file')}`, `Could not preview. ${importIssue(error, this.t.bind(this), 'file')}`);
    } finally {
      if (operationId===this.operationId && folder && !this.scan && !this.backupPlan && this.sourceLabel && Platform.isIosApp)
        this.sourceLabel+=' '+this.folderHelp();
      if (this.scanAbortController === scanAbortController) this.scanAbortController = null;
      if (!this.closed && operationId === this.operationId) {
        this.busy = false;
        this.render();
      }
    }
  }

  private async runImport(candidates: ImportCandidate[]): Promise<void> {
    if (this.busy || this.closed || this.targetError || this.plugin.lock?.isLocked()) return;
    const project = this.projects.find((item) => item.rootPath === this.projectRoot);
    if (this.targetMode === 'project' && !project) {
      new Notice(this.t('请先选择或新建目标项目。', 'Choose or create a destination project first.'));
      return;
    }
    const operationId = ++this.operationId;
    this.busy = true;
    this.busyLabel = this.targetMode==='other'?this.t('正在复制文稿…','Copying sheets…'):this.targetMode === 'notes'
      ? this.t('正在导入笔记…', 'Importing sheets into Notes…')
      : this.t('正在导入项目…', 'Importing sheets into the project…');
    this.render();
    try {
      const issues = {
        warnings: this.scan?.warnings,
        skipped: this.scan?.skipped,
        groupMap: new Map(this.groupMap),
      };
      if (this.targetMode==='other' && (!this.other || !this.scan)) throw Error('Missing import plan');
      const result = this.targetMode==='other'
        ? await this.plugin.runOtherImport(candidates,issues,this.other!,this.scan!.candidates.map(c=>c.groupPath))
        : this.targetMode === 'notes'
        ? await this.plugin.runNotesMigration(candidates, issues)
        : await this.plugin.runMigration(project!, candidates, issues);
      const expected=issues.skipped?.length ?? 0;
      this.releasePreviewState();
      candidates.length = 0;
      if (project) {
        try {
          await this.plugin.refreshLibraryViews(project.rootPath);
        } catch {
          new Notice(this.t(
            '项目列表未能刷新，请重新打开项目查看导入结果。',
            'Reopen the project to see the import results. The list could not refresh.',
          ));
        }
      }
      if (this.closed || operationId !== this.operationId) {
        this.notifyResult(result,expected);
        return;
      }
      this.busy = false;
      this.renderResult(result,expected);
    } catch (error) {
      if (this.closed || operationId !== this.operationId) {
        new Notice(this.t(`导入未完成：${importIssue(error, this.t.bind(this), 'file')}`, `Import did not finish: ${importIssue(error, this.t.bind(this), 'file')}`));
        return;
      }
      this.busy = false;
      new Notice(this.t(`导入未完成：${importIssue(error, this.t.bind(this), 'file')}`, `Import did not finish: ${importIssue(error, this.t.bind(this), 'file')}`));
      this.render();
    }
  }

  private async runBackupImport(plan: BackupImportPlan): Promise<void> {
    if (this.busy || this.closed || this.plugin.lock?.isLocked()) return;
    const operationId = ++this.operationId;
    this.busy = true;
    this.busyLabel = this.t(
      '正在还原笔记、项目、组和附件…',
      'Restoring Notes, Projects, hierarchy, and attachments…',
    );
    this.render();
    try {
      const expected=plan.skipped.length;
      const result = await this.plugin.runBackupMigration(plan);
      this.releasePreviewState();
      if (this.closed || operationId !== this.operationId) {
        this.notifyResult(result,expected);
        return;
      }
      this.busy = false;
      this.renderResult(result,expected);
    } catch (error) {
      if (this.closed || operationId !== this.operationId) {
        new Notice(this.t(`备份导入未完成：${importIssue(error, this.t.bind(this), 'file')}`, `Backup import did not finish: ${importIssue(error, this.t.bind(this), 'file')}`));
        return;
      }
      this.busy = false;
      new Notice(this.t(`备份导入未完成：${importIssue(error, this.t.bind(this), 'file')}`, `Backup import did not finish: ${importIssue(error, this.t.bind(this), 'file')}`));
      this.render();
    }
  }

  private resultSummary(result: ImportRunResult,expected=0): string {
    return [
      this.t(`已导入 ${result.imported} 篇文稿`, `${countLabel(result.imported, 'sheet')} imported`),
      result.skipped>expected && this.t('另有 '+(result.skipped-expected)+' 项跳过',countLabel(result.skipped-expected,'additional item')+' skipped'),
      result.warnings && this.t(`${result.warnings} 条提示`, countLabel(result.warnings, 'warning')),
      result.failed && this.t(`${result.failed} 项失败`, `${result.failed} failed`),
    ].filter(Boolean).join(' · ');
  }

  private notifyResult(result: ImportRunResult,expected=0): void {
    const path = result.reportPath;
    const summary = this.resultSummary(result,expected);
    if (this.plugin.lock?.isLocked()) return;
    if (!path) {
      new Notice(summary + '\n' + this.t('未能保存导入结果，请核对导入结果。', 'Could not save import results. Review the imported sheets.'), 10000);
      return;
    }
    if (result.imported && !result.failed && !result.warnings && result.skipped<=expected) return;
    const open = this.reportAction(path);
    resultNotice(this.plugin, summary, this.t('查看导入结果', 'View Results'), async () => { await open(); });
  }

  private reportAction(path: string) {
    const report = this.app.vault.getAbstractFileByPath(path);
    const version = report instanceof TFile ? stamp(report) : null;
    const epoch = this.plugin.privacyEpoch;
    return async () => {
      if (epoch !== this.plugin.privacyEpoch || this.plugin.lock?.isLocked()) return false;
      if (!(report instanceof TFile) || report.path !== path || stamp(report) !== version || this.app.vault.getAbstractFileByPath(path) !== report) {
        new Notice(this.t('原导入记录已移动或更改，请重新核对。', 'The original results file moved or changed. Please check it again.'));
        return false;
      }
      await this.plugin.openPath(path);
      if (epoch !== this.plugin.privacyEpoch || this.plugin.lock?.isLocked()) return false;
      const ws = this.app.workspace;
      if (ws && ws.getActiveFile() !== report) throw new Error('Report did not become active');
      // Settings can be opened from the Library drawer. Opening a Markdown
      // report behind it leaves the user looking at the library on return.
      if (Platform.isPhone) {
        if (ws?.leftSplit?.collapsed === false) ws.leftSplit.collapse();
        if (ws?.rightSplit?.collapsed === false) ws.rightSplit.collapse();
      }
      return true;
    };
  }

  private bindReport(open: HTMLButtonElement, path: string): void {
    const openOriginal = this.reportAction(path);
    const showReport = async () => {
      if (this.closed || open.disabled) return;
      open.disabled = true;
      try {
        if (!await openOriginal()) {open.disabled = false;return;}
        if (this.closed) return;
        this.finish('report');
      } catch {
        open.disabled = false;
        new Notice(this.t('无法打开导入结果。','Could not open the import results.'));
      }
    };
    open.addEventListener('click', () => void showReport());
  }

  // Discover the saved files in the current library, including pre-upgrade runs.
  // Keep the backup-wide report and the per-folder reports in their original locations.
  private bindSection(entries:{toggle:HTMLButtonElement;group:HTMLElement}[],toggle:HTMLButtonElement,
    group:HTMLElement, valid:()=>boolean):void {
    group.hidden=true;
    toggle.setAttribute('aria-expanded','false');
    entries.push({toggle,group});
    toggle.addEventListener('click',()=>{
      if (!valid()) return;
      const open=group.hidden;
      for (const item of entries) {
        item.group.hidden=!(item.group===group && open);
        item.toggle.setAttribute('aria-expanded', String(!item.group.hidden));
      }
    });
  }

  private renderReports(shell: HTMLElement,entries:{toggle:HTMLButtonElement;group:HTMLElement}[]=[]): void {
    const vault=this.app.vault, settings=this.plugin.settings;
    const files: {file:TFile; label:string}[]=[];
    const collect=(path:string,pattern:RegExp,label:string)=>{
      const folder=vault.getAbstractFileByPath(path);
      if (!(folder instanceof TFolder)) return;
      for (const file of folder.children) {
        if (file instanceof TFile && pattern.test(file.name)) files.push({file,label});
      }
    };
    collect(this.notesRoot+'/_Ulixes Import',/^Ulixes Backup [0-9]{4}-.+[.]md$/,this.t('Ulysses 备份汇总','Ulysses backup summary'));
    const roots=new Set([this.notesRoot,...this.projects.map(item=>item.rootPath)]);
    const base=otherFolderBase(settings);
    const parent=base ? vault.getAbstractFileByPath(base) : vault.getRoot();
    if (parent instanceof TFolder) for (const item of parent.children) {
      if (item instanceof TFolder && isOtherFolderPath(item.path,settings)) roots.add(item.path);
    }
    for (const root of roots) collect(root+'/_migration',/^import-report-[0-9]{4}-.+[.]md$/,root);
    if (!files.length) return;
    files.sort((a,b)=>b.file.stat.ctime-a.file.stat.ctime || b.file.path.localeCompare(a.file.path));
    const history=shell.createDiv({cls:'ms-import-entry ms-import-reports'});
    const toggle=history.createEl('button',{cls:'ms-import-trigger',attr:{type:'button'}});
    setIcon(toggle.createSpan({cls:'ms-entry-icon',attr:{'aria-hidden':'true'}}),'f7-clock-3');
    const copy=toggle.createSpan({cls:'ms-entry-copy'});
    copy.createSpan({cls:'ms-entry-label',text:this.t('导入结果','Import Results')});
    copy.createSpan({cls:'ms-entry-detail',text:this.t('查看以往的导入记录','Review previous imports')});
    setIcon(toggle.createSpan({cls:'ms-entry-next',attr:{'aria-hidden':'true'}}),'f7-chevron-right');
    const list=history.createDiv({cls:'ms-entry-options'});
    this.bindSection(entries,toggle,list,()=>!this.closed && !this.busy && !this.plugin.lock?.isLocked());
    let cursor=0;
    const more=files.length>20 ? list.createEl('button',{cls:'ms-import-pick',text:this.t('显示更多','Show More'),attr:{type:'button'}}) : null;
    const append=()=>{
      for (const {file,label} of files.slice(cursor,cursor+20)) {
        const button=list.createEl('button',{cls:'ms-import-pick',attr:{type:'button',title:file.path}});
        button.createSpan({cls:'ms-pick-label',text:label});
        button.createSpan({cls:'ms-pick-detail',text:new Date(file.stat.ctime).toLocaleString(this.t('zh-CN','en-US'))});
        this.bindReport(button,file.path);
      }
      cursor+=20;
      if (more) {
        more.hidden=cursor>=files.length;
        list.append(more);
      }
    };
    more?.addEventListener('click',append);
    append();
  }

  private renderResult(result: ImportRunResult,expected=0): void {
    if (this.closed) return;
    this.contentEl.empty();
    this.dialog?.titleEl.setText(this.t('导入结果', 'Import results'));
    const resultEl = this.contentEl.createDiv({ cls: 'ms-migration-result' });
    const needsReview = !result.reportPath || result.failed > 0 || result.warnings > 0 || result.skipped > expected || !result.imported;
    const icon = resultEl.createDiv({ cls: 'ms-result-icon' });
    setIcon(icon, needsReview ? 'f7-triangle-alert' : 'f7-check');
    if (needsReview) icon.addClass('has-issues');
    resultEl.createEl('h3', {text:!result.imported ? this.t('没有导入文稿','No Sheets Imported')
      : needsReview ? this.t('请核对导入结果','Review Import Results') : this.t('已完成','Completed')});
    resultEl.createEl('p', { text: this.resultSummary(result,expected) });
    if (result.reportPath) {
      const open = resultEl.createEl('button', { text: this.t('查看导入结果', 'View Results'), cls: 'ms-view-report', attr:{type:'button'} });
      this.bindReport(open,result.reportPath);
    } else {
      const details = resultEl.createEl('details', { cls: 'ms-inline-report' });
      details.open = true;
      details.createEl('summary', { text: this.t('未能保存导入结果，详情如下', 'Could not save import results. Details follow.') });
      details.createEl('pre', { text: result.rows.map(row => formatResultRow(row, this.t.bind(this))).join('\n\n') });
    }
    const done = resultEl.createEl('button', { text: this.t('完成', 'Done'),
      cls: 'ms-import-done ms-import-primary mod-cta', attr:{type:'button'} });
    done.addEventListener('click', () => this.finish());
    done.focus({preventScroll:true});
  }

  private async createProject(): Promise<void> {
    if (this.busy || this.closed || this.projectPromptOpen) return;
    this.projectPromptOpen = true;
    if (this.dialog) this.containerEl.hidden = true;
    try {
      const project = await this.plugin.createProjectFromUi({ revealLibrary: false });
      if (!project || this.closed) return;
      this.projects = await this.plugin.repository.listProjects();
      if (this.closed) return;
      this.targetMode = 'project';
      this.projectRoot = project.rootPath;
      await this.refreshExistingHashes();
      this.targetError = '';
    } catch (error) {
      if (!this.closed) {
        this.targetError = this.t(
          `无法刷新导入位置：${importIssue(error, this.t.bind(this), 'file')}`,
          `Could not refresh the import destination: ${importIssue(error, this.t.bind(this), 'file')}`,
        );
        new Notice(this.targetError);
      }
    } finally {
      this.projectPromptOpen = false;
      if (!this.closed) {
        this.containerEl.hidden = false;
        this.render();
      }
    }
  }

  private async changeTarget(targetValue: string): Promise<void> {
    if (this.busy || this.closed || targetValue === this.currentTargetValue) return;
    const previousTargetMode = this.targetMode;
    const previousProjectRoot = this.projectRoot;
    const previousHashes = this.existingHashes;
    const previousTargetError = this.targetError;
    const operationId = ++this.operationId;
    this.targetMode = targetValue===OTHER_TARGET?'other':targetValue === NOTES_TARGET ? 'notes' : 'project';
    this.projectRoot = this.targetMode === 'project' ? targetValue : '';
    this.existingHashes = new Set<string>();
    this.groupMap = new Map<string, string>();
    this.targetError = '';
    this.busy = true;
    this.busyLabel = this.t('正在核对导入位置…', 'Checking the import destination…');
    this.render();
    try {
      const hashes = this.targetMode==='other' ? (this.other?.reuse ? await getNotesImportedHashes(this.plugin.app,this.other.root):new Set<string>()) : this.targetMode === 'notes'
        ? await getNotesImportedHashes(this.plugin.app, this.notesRoot)
        : await this.plugin.repository.getImportedHashes(this.projectRoot);
      if (this.closed || operationId !== this.operationId || this.currentTargetValue !== targetValue) return;
      this.existingHashes = hashes;
      this.targetError = '';
    } catch (error) {
      if (this.closed || operationId !== this.operationId) return;
      this.targetMode = previousTargetMode;
      this.projectRoot = previousProjectRoot;
      this.existingHashes = previousHashes;
      this.targetError = previousTargetError;
      new Notice(this.t(
        `无法核对导入位置：${importIssue(error, this.t.bind(this), 'file')}`,
        `Could not check the import destination: ${importIssue(error, this.t.bind(this), 'file')}`,
      ));
    } finally {
      if (!this.closed && operationId === this.operationId) {
        this.busy = false;
        this.render();
      }
    }
  }

  private async refreshExistingHashes(): Promise<void> {
    const expectedTarget = this.currentTargetValue;
    const hashes = this.targetMode==='other' ? (this.other?.reuse ? await getNotesImportedHashes(this.plugin.app,this.other.root):new Set<string>()) : this.targetMode === 'notes'
      ? await getNotesImportedHashes(this.plugin.app, this.notesRoot)
      : await this.plugin.repository.getImportedHashes(this.projectRoot);
    if (!this.closed && this.currentTargetValue === expectedTarget) this.existingHashes = hashes;
  }

  private get notesRoot(): string {
    const settings = this.plugin.settings as typeof this.plugin.settings & { notesFolder?: string };
    return settings.notesFolder?.trim() || DEFAULT_NOTES_FOLDER;
  }

  private get targetRoot(): string {
    return this.targetMode==='other' ? this.other?.root??'Imports' : this.targetMode === 'notes' ? this.notesRoot : this.projectRoot;
  }

  private get currentTargetValue(): string {
    return this.targetMode==='other'?OTHER_TARGET:this.targetMode === 'notes' ? NOTES_TARGET : this.projectRoot;
  }

  private scanLimits(): ScanLimits {
    return Platform.isMobile
      ? { maxInputBytes: 64 * 1024 * 1024, maxArchiveEntryBytes: 32 * 1024 * 1024, maxEntries: 5000 }
      : { maxInputBytes: 512 * 1024 * 1024, maxArchiveEntryBytes: 256 * 1024 * 1024, maxEntries: 20000 };
  }

  private releasePreviewState(): void {
    this.comparisons = [];
    this.identical = new Set();
    this.scan = null;
    this.libraries=[];
    this.backupPlan = null;
    this.selected.clear();
    this.groupMap.clear();
    this.existingHashes.clear();
    this.sourceLabel = '';
  }

  private t(chinese: string, english: string): string {
    return typeof this.plugin.t === 'function' ? this.plugin.t(chinese, english) : chinese;
  }
}


function looksLikeBackupSelection(files: File[]): boolean {
  return files.some((file) => {
    const path = (file.webkitRelativePath || file.name).replace(/\\/g, '/').toLocaleLowerCase('en-US');
    return path.includes('.ulbackup/')
      || path.includes('.ulstoragebackup/')
      || path.endsWith('.ulbackup')
      || /(^|\/)content\/(?:main|groups|unfiled|extras)-ul(?:group|trash)(?:\/|$)/u.test(path);
  });
}

function isDefinitelyNotNativeBackup(error: unknown): boolean {
  return error instanceof Error
    && /^Expected one \.ulbackup root Info\.plist; found 0\.$/u.test(error.message);
}

function countLabel(count: number, noun: 'sheet' | 'project' | 'attachment' | 'duplicate' | 'warning' | 'notice' | 'folder' | 'sheet package' | 'additional item' | 'format notice'): string {
  return formatCount(count) + ' ' + noun + (count === 1 ? '' : 's');
}

function formatResultRow(row: ImportRunResult['rows'][number], t: (zh: string, en: string) => string): string {
  const destination = row.destinationPath ? ` → ${reportName(row.destinationPath,t)}` : '';
  return `[${statusLabel(row.status, t)}] ${reportName(row.sourcePath,t)}${destination}\n${reportDetail(row,t)}`;
}
