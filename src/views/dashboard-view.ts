import { syncPhoneDrawers } from './phone-drawers';
import { PrivateModal as Modal } from '../private-modal';
import { importValue } from '../import-properties';
import { userMessage } from '../user-message';
import { ImagePreview } from '../modals/image-preview';
import { imageCaption, mediaLine, referenceOnly } from '../media-caption';
import { PhoneMenu } from './phone-menu';
import {
  Platform,
  getFrontMatterInfo,
  ItemView,
  Menu,
  Notice,
  parseYaml,
  setIcon,
  TFile,
  type WorkspaceLeaf,
} from 'obsidian';
import { AttachmentRepository, groupMediaImages, type AttachmentRecord } from '../attachments';
import { type NoteDraft, noteDraftKey, restoreDraft, storeDraft } from '../note-drafts';
import { odysseyIcon } from '../icons';
import {
  PROP_GOAL,
  PROP_FAVORITE,
  PROP_KIND,
  PROP_NOTE,
  PROP_NOTES,
  PROP_SOURCE_KEYWORDS,
  PROP_SOURCE_NOTE,
  PROP_SOURCE_NOTES,
} from '../constants';
import { clampGoal, formatCount, stripFrontmatter } from '../utils';
import {
  formatReadingDuration,
  formatStatisticDecimal,
  writingStatistics,
} from '../writing-statistics';

import { dashboardView as VIEW_TYPE_WRITER_DASHBOARD } from '../storage-profile';
export { VIEW_TYPE_WRITER_DASHBOARD };

type DashboardTab = 'overview' | 'stats' | 'outline' | 'attachments' | 'notes';

interface DashboardHost {
  isArchivedFile?(file: TFile): boolean;
  app: ItemView['app'];
  t(chinese: string, english: string): string;
  closeDashboard(): void;
  canRenameNativeDocument?(file: TFile): boolean;
  renameNativeDocument?(file: TFile): Promise<void>;
  inspectorPin?(file: TFile): boolean | undefined;
  changePin?(file: TFile, desired: boolean): Promise<void>;
  updateInspectorFlag?(file: TFile, patch: { favorite: boolean } | { kind: 'draft' | 'material' }): Promise<void>;
  openFile(file: TFile): Promise<void>;
  setWritingFileGoal(file: TFile): Promise<void>;
  setWritingFileCreationDate(file: TFile): Promise<void>;
  editWritingFileKeywords(file: TFile, anchor?: HTMLElement): Promise<void>;
  setWritingFileNotes(file: TFile, notes: string[], expected: string[], draftKey?: string | null): Promise<boolean>;
  addWritingFileAttachments(file: TFile): Promise<void>;
  removeWritingFileAttachment(file: TFile, attachment: AttachmentRecord): Promise<void>;
  revealWritingHeading(file: TFile, line: number): Promise<void>;
  saveImageCaption(file: TFile, image: TFile, expected: string, value: string): Promise<void>;
}

interface DashboardSnapshot {
  draftKey: string | null;
  source: TFile | null;
  markdown: string;
  attachments: AttachmentRecord[];
  headings: Array<{ heading: string; level: number; line: number }>;
  outgoingLinks: DashboardLink[];
  incomingLinks: Array<{ file: TFile; count: number }>;
  keywords: string[];
  notes: string[];
  goalWords: number;
  favorite?: boolean;
  material?: boolean;
}

const EMPTY_SNAPSHOT: DashboardSnapshot = {
  draftKey: null,
  source: null,
  markdown: '',
  attachments: [],
  headings: [],
  outgoingLinks: [],
  incomingLinks: [],
  keywords: [],
  notes: [],
  goalWords: 0,
};

export class WriterDashboardView extends ItemView {
  private readonly panel: DashboardPanel;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: DashboardHost) {
    super(leaf);
    this.panel = new DashboardPanel(this.contentEl, plugin);
  }

  getViewType(): string {
    return VIEW_TYPE_WRITER_DASHBOARD;
  }

  getDisplayText(): string {
    return this.plugin.t('Ulixes 操作面板', 'Ulixes Dashboard');
  }

  getIcon(): string {
    return 'panel-right';
  }

  onOpen(): Promise<void> { return this.panel.onOpen(); }
  onClose(): Promise<void> { return this.panel.onClose(); }
  get hasSource(): boolean { return this.panel.hasSource; }
  setSource(file: TFile | null): Promise<void> { return this.panel.setSource(file); }
  showTab(tab: DashboardTab): void { this.panel.showTab(tab); }
  refresh(): Promise<void> { return this.panel.refresh(); }
}

/** Shares the inspector content with the desktop leaf without activating a drawer. */
export class PhoneInspector extends Modal {
  private panel?: DashboardPanel;
  private closing = false;

  constructor(private readonly plugin: DashboardHost, private readonly dismissed: () => void) {
    super(plugin.app);
  }

  onOpen(): void {
    this.modalEl.addClass('ms-phone-inspector');
    this.limitSheetMotion(false);
    this.contentEl.addClass('ms-dashboard-view');
    this.titleEl.setText(this.plugin.t('操作面板', 'Dashboard'));
  }

  async display(file: TFile, tab: DashboardTab): Promise<void> {
    this.contentEl.setText(this.plugin.t('正在载入…', 'Loading…'));
    this.modalEl.toggleClass('ms-quick-outline', tab === 'outline');
    this.panel ??= new DashboardPanel(this.contentEl, this.plugin, () => this.close(), this.modalEl);
    await this.panel.load(file, tab);
  }

  // The host can defer onClose until the dismissal animation completes.
  // Release the toolbar immediately, including for a second tap on another tab.
  close(): void {
    if (this.closing) return;
    this.closing = true;
    this.dismissed();
    super.close();
    this.limitSheetMotion(true);
  }

  // Obsidian installs its slide after layout. Use that one transition instead
  // of sliding the same panel twice. Never adjust animations on other modals.
  private limitSheetMotion(closing: boolean): void {
    const win = this.containerEl.ownerDocument.defaultView;
    if (!win || win.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const limit = closing ? 160 : 190;
    let frames = 0;
    const check = () => {
      if (this.closing !== closing || !this.containerEl.isConnected) return;
      const backdrop = this.containerEl.querySelector<HTMLElement>(':scope > .modal-bg');
      for (const surface of [this.modalEl, backdrop]) {
        for (const animation of surface?.getAnimations?.() ?? []) {
          const duration = animation.effect?.getTiming().duration;
          if (typeof duration === 'number' && duration > limit && Number.isFinite(duration)
            && animation.playbackRate === 1) animation.updatePlaybackRate(duration / limit);
        }
      }
      if (++frames < 3) win.requestAnimationFrame(check);
    };
    win.requestAnimationFrame(check);
  }

  onClose(): void {
    void this.panel?.onClose();
    if (!this.closing) this.dismissed();
  }
}

// Share live edits across panels even when device storage is unavailable.
const pendingNotes = new WeakMap<TFile, NoteDraft>();

class DashboardPanel {
  private readonly attachments: AttachmentRepository;
  private source: TFile | null = null;
  get hasSource(): boolean { return this.source !== null && this.emptySourceTimer === null; }
  private activeTab: DashboardTab = 'overview';
  private snapshot: DashboardSnapshot = EMPTY_SNAPSHOT;
  private refreshToken = 0;
  private selectionRead?: { file: TFile; token: number; done: Promise<void> };
  private grouping?: DashboardSnapshot;
  private closed = false;
  // A jump is local to this sheet. Keep it through a metadata refresh, but
  // never point to the same line number in another manuscript.
  private lastJump?: string;
  private lastImageClick?: { source: TFile; file: TFile; time: number; target: symbol };
  private emptySourceTimer: number | null = null;
  private draft: NoteDraft | null = null;
  private get editingNoteIndex(): number | null { return this.draft?.index ?? null; }
  private get noteDraft(): string { return this.draft?.text ?? ''; }
  private set noteDraft(text: string) {
    if (!this.source || !this.draft) return;
    this.draft.text = text;
    pendingNotes.set(this.source, this.draft);
    this.persistDraft(this.draft);
  }

  private storageWarning = false;
  private warnDraftStorage(): void {
    if (this.storageWarning) return;
    this.storageWarning = true;
    new Notice(this.plugin.t(
      '无法更新本机笔记草稿。请在退出前保存笔记。',
      'Local draft storage is unavailable. Save your note before quitting.',
    ));
  }

  private persistDraft(draft: NoteDraft, clear = false): void {
    try {
      if (!draft.key && !clear) return this.warnDraftStorage();
      storeDraft(this.plugin.app, draft, clear);
      this.storageWarning = false;
    } catch { this.warnDraftStorage(); }
  }

  private recoverDraft(): NoteDraft | null {
    if (!this.source || this.source !== this.snapshot.source) return null;
    const current = pendingNotes.get(this.source);
    if (current) return current;
    try {
      const restored = restoreDraft(this.plugin.app, this.snapshot.draftKey);
      if (restored) pendingNotes.set(this.source, restored);
      return restored;
    } catch {
      this.warnDraftStorage();
      return null;
    }
  }

  private clearDraft(source: TFile, draft: NoteDraft): void {
    if (pendingNotes.get(source) !== draft) return;
    pendingNotes.delete(source);
    this.persistDraft(draft, true);
  }

  constructor(
    private readonly contentEl: HTMLElement,
    private readonly plugin: DashboardHost,
    private readonly dismiss?: () => void,
    private readonly phoneModal?: HTMLElement,
  ) {
    this.attachments = new AttachmentRepository(plugin.app);
  }

  async load(file: TFile, tab: DashboardTab): Promise<void> {
    this.activeTab = tab;
    await this.setSource(file);
  }

  async onOpen(): Promise<void> {
    this.closed = false;
    this.contentEl.addClass('ms-dashboard-view');
    syncPhoneDrawers(this.contentEl.ownerDocument);
    await this.refresh();
  }

  async onClose(): Promise<void> {
    this.closed = true;
    this.selectionRead = undefined;
    this.grouping = undefined;
    this.lastJump = undefined;
    this.snapshot = EMPTY_SNAPSHOT;
    this.refreshToken += 1;
    if (this.emptySourceTimer !== null) {
      window.clearTimeout(this.emptySourceTimer);
      this.emptySourceTimer = null;
    }
    this.contentEl.empty();
    syncPhoneDrawers(this.contentEl.ownerDocument);
  }

  /** Set the document represented by the inspector. */
  async setSource(file: TFile | null): Promise<void> {
    if (this.emptySourceTimer !== null) {
      window.clearTimeout(this.emptySourceTimer);
      this.emptySourceTimer = null;
    }
    // Native file-open and explicit row navigation can race. Only share
    // navigation reads. An explicit metadata refresh always gets a new token.
    if (file && this.selectionRead?.file === file && this.selectionRead.token === this.refreshToken) {
      return this.selectionRead.done;
    }
    // Workspace transitions (closing a Project, switching panes) pass through
    // a fileless instant before the real document is announced. Painting the
    // empty state for that one frame flashed its large glyph in the Inspector,
    // so a null source only lands if nothing replaces it almost immediately.
    if (file === null && this.source !== null) {
      this.emptySourceTimer = window.setTimeout(() => {
        this.emptySourceTimer = null;
        this.draft = null;
        this.source = null;
        void this.refresh();
      }, 250);
      return;
    }
    if (this.source !== file) this.draft = null;
    this.source = file;
    const done = this.refresh();
    if (!file) return done;
    const read = { file, token: this.refreshToken, done };
    this.selectionRead = read;
    try { await done; }
    finally { if (this.selectionRead === read) this.selectionRead = undefined; }
  }

  showTab(tab: DashboardTab): void {
    const changed = this.activeTab !== tab;
    this.activeTab = tab;
    this.renderCurrent();
    // Background metadata refreshes must not replay a tab transition.
    if (changed) this.contentEl.querySelector('.ms-dashboard-panel')?.addClass('is-tab-change');
  }

  /** Re-read public MetadataCache/Vault state for the current document. */
  async refresh(): Promise<void> {
    const token = ++this.refreshToken;
    const source = this.source;
    let snapshot = EMPTY_SNAPSHOT;

    if (source?.extension.toLocaleLowerCase('en-US') === 'md') {
      const cache = this.plugin.app.metadataCache.getFileCache(source);
      let markdown = '';
      try {
        markdown = await this.plugin.app.vault.cachedRead(source);
      } catch {
        // Keep metadata-backed tabs useful while a file is syncing or unavailable.
      }
      if (this.closed || token !== this.refreshToken) return;
      const app = this.plugin.app;
      const repository = this.attachments;
      let media: AttachmentRecord[] | undefined;
      let outgoing: DashboardLink[] | undefined;
      let incoming: DashboardSnapshot['incomingLinks'] | undefined;
      const properties = frontmatterFromMarkdown(markdown) ?? cache?.frontmatter;
      snapshot = {
        draftKey: noteDraftKey(source, properties),
        source,
        markdown,
        get attachments() { return media ??= repository.listFor(source); },
        set attachments(rows: AttachmentRecord[]) { media = rows; },
        headings: (cache?.headings ?? []).map(({ heading, level, position }) => ({
          heading,
          level,
          line: position.start.line,
        })),
        get outgoingLinks() {
          return outgoing ??= collectOutgoingLinks(app, source, markdown, cache?.links ?? []);
        },
        get incomingLinks() { return incoming ??= collectIncomingLinks(app, source); },
        keywords: extractKeywords(this.phoneModal ? properties : cache?.frontmatter),
        favorite: properties?.[PROP_FAVORITE] === true || properties?.[PROP_FAVORITE] === 'true',
        material: properties?.[PROP_KIND] === 'material',
        // Read the just-written Markdown first. MetadataCache can trail a
        // processFrontMatter write by one tick, which previously made a newly
        // added second note appear to have replaced the first one.
        notes: extractNotes(properties),
        goalWords: clampGoal(cache?.frontmatter?.[PROP_GOAL]),
      };
    }

    if (this.closed || token !== this.refreshToken) return;
    const sameSource = this.snapshot.source === source;
    this.grouping = undefined;
    this.snapshot = snapshot;
    if (!sameSource) this.lastJump = undefined;
    // Metadata updates must not remount a textarea during IME composition.
    if (sameSource && this.activeTab === 'notes' && this.editingNoteIndex !== null
      && this.contentEl.querySelector('.ms-dashboard-note-editor')) return;
    if (sameSource && !this.phoneModal && this.editingNoteIndex === null) this.refreshPanelInPlace();
    else this.renderCurrent();
  }

  private refreshPanelInPlace(): void {
    const top = this.contentEl.querySelector<HTMLElement>('.ms-dashboard-panel')?.scrollTop;
    this.renderCurrent();
    if (top) {
      const panel = this.contentEl.querySelector<HTMLElement>('.ms-dashboard-panel');
      if (panel) panel.scrollTop = top;
    }
  }

  private groupVisibleMedia(): void {
    const snapshot = this.snapshot;
    if (this.grouping === snapshot) return;
    const token = this.refreshToken;
    if (snapshot.attachments.length > 1) {
      this.grouping = snapshot;
      const current = () => !this.closed && token === this.refreshToken && this.snapshot === snapshot;
      void groupMediaImages(this.plugin.app, snapshot.attachments, current).then(rows => {
        if (!current() || rows.length === snapshot.attachments.length) return;
        snapshot.attachments = rows;
        if (this.activeTab === 'attachments' || (this.phoneModal && this.activeTab === 'outline') || (this.activeTab === 'overview' && this.editingNoteIndex === null)) {
          // Duplicate checks finish after the user may already have scrolled.
          this.refreshPanelInPlace();
        }
      });
    }
  }

  private openLinkedFile(file: TFile): void {
    this.dismiss?.();
    void this.plugin.openFile(file);
  }

  private renderCurrent(): void {
    this.contentEl.empty();
    const shell = this.contentEl.createDiv({ cls: 'ms-dashboard-shell' });
    const file = this.source;
    if (!this.phoneModal && file && /^(base|canvas)$/i.test(file.extension)) {
      this.renderTabs(shell, true);
      const panel = shell.createDiv({ cls: 'ms-dashboard-panel ms-native-info' });
      const section = panel.createEl('section', { cls: 'ms-dashboard-section' });
      const heading = section.createDiv({ cls: 'ms-dashboard-section-heading' });
      heading.createEl('h3', { text: this.plugin.t('文件信息', 'File Info') });
      if (this.plugin.canRenameNativeDocument?.(file)) {
        const rename = heading.createEl('button', {
          cls: 'clickable-icon ms-dashboard-section-action',
          attr: { type: 'button', 'aria-label': this.plugin.t('重命名文件', 'Rename File') },
        });
        setIcon(rename, 'f7-pencil');
        rename.addEventListener('click', () => {
          if (this.source === file) void this.plugin.renameNativeDocument?.(file);
        });
      }
      const list = section.createEl('dl');
      const field = (label: string, value: string) => {
        list.createEl('dt', { text: label });
        list.createEl('dd', { text: value });
      };
      field(file.extension.toLowerCase() === 'base' ? 'Base' : 'Canvas', file.basename);
      if (file.parent?.name && file.parent.path !== '/') field(this.plugin.t('位置', 'Location'), file.parent.name);
      field(this.plugin.t('上次修改', 'Last modified'), new Date(file.stat.mtime).toLocaleString());
      return;
    }
    if (this.phoneModal) this.renderPhoneHeader(this.phoneModal);
    else this.renderTabs(shell);
    const currentTab = this.activeTab;
    const panel = shell.createDiv({
      cls: `ms-dashboard-panel is-${currentTab}`,
      attr: { role: this.phoneModal ? 'group' : 'tabpanel' },
    });

    if (!this.snapshot.source) {
      this.renderEmpty(
        panel,
        this.plugin.t('操作面板', 'Dashboard'),
        'panel-right',
        this.plugin.t('打开笔记或项目中的文稿以查看详情。', 'Open a sheet in Notes or Projects to see its details.'),
      );
      return;
    }

    if (currentTab === 'overview' || currentTab === 'attachments') this.groupVisibleMedia();
    if (this.phoneModal && currentTab === 'overview') return this.renderPhoneOverview(panel, this.snapshot.source);
    if (this.phoneModal && currentTab === 'outline') {
      this.groupVisibleMedia();
      const { headings, outgoingLinks, incomingLinks, attachments } = this.snapshot;
      if (headings.length) this.renderOutlineSection(panel);
      if (outgoingLinks.length) this.renderOutgoingLinksSection(panel);
      if (attachments.length) this.renderAttachmentSection(panel);
      if (incomingLinks.length) this.renderIncomingLinksSection(panel);
      if (!panel.childElementCount && !headings.length && !outgoingLinks.length && !attachments.length && !incomingLinks.length) {
        this.renderOutline(panel);
      }
      return;
    }
    switch (currentTab) {
      case 'overview':
        this.renderOverview(panel);
        return;
      case 'stats':
        this.renderStats(panel);
        return;
      case 'outline':
        this.renderOutline(panel);
        return;
      case 'attachments':
        this.renderAttachments(panel);
        return;
      case 'notes':
        this.renderNotes(panel);
    }
  }

  private renderPhoneHeader(modal: HTMLElement): void {
    const toolbar = modal.querySelector<HTMLElement>('.ms-inspector-tools')
      ?? modal.createDiv({cls:'ms-inspector-tools'});
    toolbar.empty();
    if (modal.hasClass('ms-quick-outline')) return;
    const { plugin, snapshot } = this;
    const home = this.activeTab === 'overview';
    const action = toolbar.createEl('button', { cls: 'ms-inspector-nav', attr: {
      type: 'button', 'aria-label': home ? plugin.t('更多', 'More') : plugin.t('返回', 'Back'),
    } });
    setIcon(action, home ? 'ellipsis' : 'chevron-left');
    action.addEventListener('click', () => {
      if (!home) return this.showTab('overview');
      const source = snapshot.source;
      if (!source) return;
      const menu = new PhoneMenu();
      menu.addItem(i => i.setDisabled(this.readOnly).setTitle(plugin.t('关键字', 'Keywords')).setIcon('tag').onClick(() => this.editKeywords()));
      menu.addItem(i => i.setDisabled(this.readOnly).setTitle(plugin.t('字数目标', 'Word Goal')).setIcon('odyssey-goal')
        .onClick(() => void plugin.setWritingFileGoal(source).then(() => this.refresh())));
      menu.addItem(i => i.setTitle(plugin.t('媒体', 'Media')).setIcon('odyssey-photos').onClick(() => this.showTab('attachments')));
      menu.addItem(i => i.setTitle(plugin.t('笔记', 'Notes')).setIcon('odyssey-note').onClick(() => this.showTab('notes')));
      const path = source.path;
      menu.show(action, plugin.t('返回', 'Back'), () => action.isConnected
        && this.snapshot.source === source && source.path === path
        && plugin.app.vault.getAbstractFileByPath(path) === source);
    });
  }

  private renderPhoneOverview(panel: HTMLElement, file: TFile): void {
    const { plugin, snapshot } = this;
    const stats = writingStatistics(stripFrontmatter(snapshot.markdown));
    const summary = panel.createEl('button', { cls: 'ms-inspector-card ms-inspector-counts',
      attr: {type: 'button', 'aria-label': plugin.t('查看详细统计', 'View statistics')} });
    const metric = (value: string, label: string) => {
      const line = summary.createSpan();
      line.createEl('strong', {text:value});
      line.createSpan({text:' ' + label});
    };
    metric(formatCount(stats.characters), plugin.t('字符', 'characters'));
    metric(formatCount(stats.words), plugin.t('字', 'words'));
    metric(formatReadingDuration(stats.averageSeconds, (zh,en) => plugin.t(zh,en)),
      plugin.t('平均阅读时间', 'average reading time'));
    if (snapshot.goalWords) metric(formatCount(snapshot.goalWords), plugin.t('字数目标', 'word goal'));
    summary.addEventListener('click', () => this.showTab('stats'));
    if (snapshot.keywords.length) {
      const chips = panel.createEl('button', {cls:'ms-inspector-card ms-inspector-tags', attr:{type:'button'}});
      for (const word of snapshot.keywords) chips.createSpan({text:'#' + word});
      chips.disabled = this.readOnly;
      chips.addEventListener('click', () => this.editKeywords());
    }
    const list = panel.createDiv({cls:'ms-inspector-card'});
    const row = (icon: string, title: string, tab: DashboardTab, count?: number, section?: string) => {
      const button = list.createEl('button', {cls:'ms-inspector-row',attr:{type:'button'}});
      setIcon(button.createSpan(), icon);
      button.createSpan({text:title});
      if (count) button.createSpan({cls:'ms-inspector-count', text:String(count)});
      button.addEventListener('click', () => {
        this.showTab(tab);
        if (section) this.contentEl.querySelector<HTMLElement>(section)?.scrollIntoView({block:'start'});
      });
    };
    row('odyssey-outline', plugin.t('大纲','Outline'), 'outline');
    if (snapshot.outgoingLinks.length) row('f7-link', plugin.t('链接','Links'), 'outline', snapshot.outgoingLinks.length, '.ms-dashboard-links');
    if (snapshot.attachments.length) row('odyssey-photos', plugin.t('媒体','Media'), 'attachments', snapshot.attachments.length);
    if (snapshot.notes.length) row('odyssey-note', plugin.t('笔记','Notes'), 'notes', snapshot.notes.length);
    const flags = panel.createDiv({cls:'ms-inspector-flags'});
    const pin = plugin.inspectorPin?.(file);
    const flag = (kind: 'pin' | 'favorite' | 'material', label: string) => {
      const selected = kind === 'pin' ? !!pin : !!snapshot[kind];
      const button = flags.createEl('button', {cls:'ms-flag-' + kind,attr:{type:'button','aria-pressed':String(selected)}});
      button.disabled = this.readOnly || (kind === 'pin' && (pin === undefined || !plugin.changePin));
      const icons = {
        pin: selected ? 'odyssey-pin' : 'odyssey-pin-outline',
        favorite: selected ? 'f7-star-fill' : 'f7-star',
        material: selected ? 'odyssey-material' : 'odyssey-material-outline',
      };
      setIcon(button.createSpan(), icons[kind]);
      button.createSpan({text:label});
      const handleClick = async (): Promise<void> => {
        if (button.disabled || this.closed || this.source !== file || this.readOnly) return;
        button.disabled = true;
        try {
          if (kind === 'pin') {
            if (plugin.inspectorPin?.(file) === selected) await plugin.changePin?.(file, !selected);
          } else await plugin.updateInspectorFlag?.(file, kind === 'favorite' ? {favorite:!selected} : {kind:selected ? 'draft' : 'material'});
          if (!this.closed && this.source === file) await this.refresh();
        } catch (error) { new Notice(userMessage(error, this.plugin.t.bind(this.plugin))); }
        finally { button.disabled = false; }
      };
      button.addEventListener('click', () => void handleClick());
    };
    flag('pin', plugin.t('置顶','Pin'));
    flag('favorite', plugin.t('最爱','Favorite'));
    flag('material', plugin.t('素材','Material'));
    const dates = panel.createDiv({cls:'ms-inspector-dates'});
    const format = (time: number) => new Date(time).toLocaleString(undefined, {dateStyle:'short',timeStyle:'short'});
    const edit = dates.createEl('button', {text:plugin.t('创建于 ','Created: ') + format(file.stat.ctime),attr:{type:'button'}});
    edit.disabled = this.readOnly;
    if (!this.readOnly) setIcon(edit.createSpan(), 'f7-pencil');
    edit.addEventListener('click', () => void plugin.setWritingFileCreationDate(file).then(() => this.refresh()));
    dates.createDiv({text:plugin.t('修改于 ','Modified: ') + format(file.stat.mtime)});
  }

  private renderTabs(container: HTMLElement, toolbarOnly = false): void {
    const tabs: Array<{ id: DashboardTab; icon: string; zh: string; en: string }> = [
      { id: 'overview', icon: this.activeTab === 'overview' ? 'odyssey-overview-selected' : 'f7-layout-grid', zh: '概览', en: 'Overview' },
      { id: 'stats', icon: 'odyssey-trend', zh: '统计', en: 'Statistics' },
      { id: 'outline', icon: 'odyssey-outline', zh: '大纲', en: 'Outline' },
      // One name for this tab everywhere: the tab, its empty state and the
      // section heading all read Media.
      { id: 'attachments', icon: this.activeTab === 'attachments' ? 'odyssey-photos-selected' : 'odyssey-photos', zh: '媒体', en: 'Media' },
      { id: 'notes', icon: this.activeTab === 'notes' ? 'odyssey-note-selected' : 'odyssey-note', zh: '笔记', en: 'Notes' },
    ];
    // Ulysses gives the Inspector its own window-toolbar row. The Dashboard
    // visibility control lives there, while the five Inspector destinations
    // occupy a separate ribbon below it. Keeping the close button in the
    // tablist made Ulixes read as one stretched Obsidian toolbar and shifted
    // every Inspector icon away from the editor toolbar datum.
    if (!this.dismiss) {
      const toolbar = container.createDiv({
        cls: 'ms-dashboard-toolbar',
        attr: {
          role: 'toolbar',
          'aria-label': this.plugin.t('操作面板工具栏', 'Dashboard toolbar'),
        },
      });
      const close = toolbar.createEl('button', {
        cls: 'clickable-icon ms-dashboard-close',
        attr: {
          type: 'button',
          'aria-label': this.plugin.t('隐藏操作面板', 'Hide Dashboard'),
        },
      });
      setIcon(close, 'f7-panel-right');
      // Obsidian activates a sidebar leaf on mousedown, and activating a leaf that
      // lives in a collapsed split expands that split again. Collapsing on click
      // therefore undid itself on the first press and only stuck on the second,
      // once the leaf was already active. Suppress the activation at mousedown —
      // by click time the expand has already happened.
      close.addEventListener('mousedown', (event) => {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
      }, { capture: true });
      close.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        if (this.dismiss) this.dismiss();
        else this.plugin.closeDashboard();
      });
    }

    if (toolbarOnly) return;
    const tablist = container.createDiv({
      cls: 'ms-dashboard-tabs',
      attr: {
        role: 'tablist',
        style: `--ms-inspector-tab-count:${tabs.length}`,
      },
    });
    for (const tab of tabs) {
      const label = this.plugin.t(tab.zh, tab.en);
      const selected = this.activeTab === tab.id;
      const button = tablist.createEl('button', {
        cls: `ms-dashboard-tab${this.activeTab === tab.id ? ' is-active' : ''}`,
        attr: {
          type: 'button',
          role: 'tab',
          'aria-label': label,
          'aria-selected': String(selected),
        },
      });
      setIcon(button, odysseyIcon(tab.icon));
      button.addEventListener('click', () => {
        if (this.activeTab === tab.id) return;
        this.showTab(tab.id);
      });
    }
  }

  private renderOverview(container: HTMLElement): void {
    const source = this.snapshot.source;
    if (!source) return;
    const body = stripFrontmatter(this.snapshot.markdown);
    const stats = writingStatistics(body);
    const section = container.createEl('section', { cls: 'ms-dashboard-section' });
    this.renderMetricHeading(section, this.plugin.t('进度', 'Progress'));
    this.renderMetric(section, this.plugin.t('字符', 'Characters'), formatCount(stats.characters));
    this.renderMetric(section, this.plugin.t('字数', 'Words'), formatCount(stats.words));
    this.renderMetric(
      section,
      this.plugin.t('平均阅读', 'Average'),
      formatReadingDuration(stats.averageSeconds, (zh, en) => this.plugin.t(zh, en)),
    );
    const keywords = container.createEl('section', { cls: 'ms-dashboard-section' });
    this.renderSectionHeading(
      keywords,
      this.plugin.t('关键字', 'Keywords'),
      'plus',
      this.plugin.t('编辑关键字', 'Edit keywords'),
      () => this.editKeywords(keywords),
    );
    if (this.snapshot.keywords.length > 0) {
      const list = keywords.createDiv({ cls: 'ms-dashboard-keywords' });
      for (const keyword of this.snapshot.keywords) {
        list.createSpan({ text: Platform.isMobile ? `#${keyword}` : keyword, cls: 'ms-dashboard-keyword' });
      }
    }

    if (this.snapshot.headings.length > 0) this.renderOutlineSection(container);
    if (this.snapshot.outgoingLinks.length > 0) this.renderOutgoingLinksSection(container);
    if (this.snapshot.incomingLinks.length > 0) this.renderIncomingLinksSection(container);
    if (this.snapshot.notes.length > 0) this.renderSourceNoteSection(container, true);
    if (this.snapshot.attachments.length > 0) this.renderAttachmentSection(container);
  }

  private renderStats(container: HTMLElement): void {
    const body = stripFrontmatter(this.snapshot.markdown);
    const stats = writingStatistics(body);
    const section = container.createEl('section', { cls: 'ms-dashboard-section' });
    this.renderMetricHeading(section, this.plugin.t('统计', 'Counter'));
    this.renderMetric(section, this.plugin.t('字符', 'Characters'), formatCount(stats.characters));
    this.renderMetric(section, this.plugin.t('不含空格', 'Without Spaces'), formatCount(stats.charactersWithoutSpaces));
    this.renderMetric(section, this.plugin.t('字数', 'Words'), formatCount(stats.words));
    this.renderMetric(section, this.plugin.t('句子', 'Sentences'), formatCount(stats.sentences));
    this.renderMetric(
      section,
      this.plugin.t('每句字数', 'Words/Sentence'),
      stats.sentences > 0 ? formatStatisticDecimal(stats.words / stats.sentences) : '0',
    );
    this.renderMetric(section, this.plugin.t('段落', 'Paragraphs'), formatCount(stats.paragraphs));
    this.renderMetric(section, this.plugin.t('行数', 'Lines'), formatCount(stats.lines));
    this.renderMetric(section, this.plugin.t('页数', 'Pages'), formatStatisticDecimal(stats.pages));

    const reading = container.createEl('section', { cls: 'ms-dashboard-section' });
    this.renderMetricHeading(reading, this.plugin.t('阅读时间', 'Reading Time'));
    this.renderMetric(reading, this.plugin.t('慢速', 'Slow'), formatReadingDuration(
      stats.slowSeconds,
      (zh, en) => this.plugin.t(zh, en),
    ));
    this.renderMetric(reading, this.plugin.t('平均', 'Average'), formatReadingDuration(
      stats.averageSeconds,
      (zh, en) => this.plugin.t(zh, en),
    ));
    this.renderMetric(reading, this.plugin.t('快速', 'Fast'), formatReadingDuration(
      stats.fastSeconds,
      (zh, en) => this.plugin.t(zh, en),
    ));
    this.renderMetric(reading, this.plugin.t('朗读', 'Aloud'), formatReadingDuration(
      stats.aloudSeconds,
      (zh, en) => this.plugin.t(zh, en),
    ));
  }

  private renderOutline(container: HTMLElement): void {
    if (this.snapshot.headings.length === 0) {
      this.renderEmpty(
        container,
        this.plugin.t('大纲', 'Outline'),
        'odyssey-outline',
        this.plugin.t('当前文稿还没有标题。', 'This sheet has no headings yet.'),
      );
      return;
    }
    this.renderOutlineSection(container);
  }

  private markJump(button: HTMLElement, key: string): void {
    if (this.phoneModal || Platform.isMobile) return;
    if (this.lastJump === key) button.addClass('ms-last-jump');
    button.addEventListener('click', () => {
      this.contentEl.querySelector('.ms-last-jump')?.removeClass('ms-last-jump');
      this.lastJump = key;
      button.addClass('ms-last-jump');
    });
  }

  private renderOutlineSection(container: HTMLElement): void {
    const section = container.createEl('section', { cls: 'ms-dashboard-section' });
    section.createEl('h3', { text: this.plugin.t('大纲', 'Outline') });
    const list = section.createEl('ol', { cls: 'ms-dashboard-outline' });
    for (const heading of this.snapshot.headings) {
      const headingLevel = Math.min(6, Math.max(1, heading.level));
      const item = list.createEl('li', {
        attr: {
          style: `--ms-outline-depth:${Math.max(0, heading.level - 1)};--ms-outline-color:var(--h${headingLevel}-color,var(--ms-editor-accent))`,
          'data-heading-level': String(headingLevel),
        },
      });
      const jump = item.createEl('button', {
        cls: 'ms-dashboard-outline-jump',
        attr: {
          type: 'button',
          'aria-label': heading.heading,
        },
      });
      jump.createSpan({
        cls: 'ms-dashboard-outline-bullet',
        attr: { 'aria-hidden': 'true' },
      });
      jump.createSpan({ text: heading.heading, cls: 'ms-dashboard-outline-label' });
      this.markJump(jump, 'heading:' + heading.line + ':' + heading.heading);
      jump.addEventListener('click', () => {
        const source = this.snapshot.source;
        if (!source) return;
        this.dismiss?.();
        void this.plugin.revealWritingHeading(source, heading.line);
      });
    }
  }

  private renderAttachments(container: HTMLElement): void {
    if (this.snapshot.attachments.length === 0) {
      this.renderEmpty(container, this.plugin.t('媒体', 'Media'), 'images', '', () => {
        const source = this.snapshot.source;
        if (!source) return;
        void this.plugin.addWritingFileAttachments(source).then(() => this.refresh());
      });
      return;
    }
    this.renderAttachmentSection(container);
  }

  private renderOutgoingLinksSection(container: HTMLElement): void {
    const section = container.createEl('section', { cls: 'ms-dashboard-section' });
    section.createEl('h3', { text: this.plugin.t('链接', 'Links') });
    const list = section.createEl('ol', { cls: 'ms-dashboard-links' });
    for (const link of this.snapshot.outgoingLinks) {
      const item = list.createEl('li');
      const open = item.createEl('button', {
        cls: 'ms-dashboard-link',
        attr: { type: 'button', 'aria-label': link.external ? link.href : link.label },
      });
      open.createSpan({
        cls: 'ms-dashboard-link-bullet',
        attr: { 'aria-hidden': 'true' },
      });
      open.createSpan({ text: link.label, cls: 'ms-dashboard-link-label' });
      // The Inspector lists what this sheet contains, so a click moves the
      // editor to the link rather than leaving the manuscript for a browser
      // tab or another note. Opening the destination stays on the context menu.
      open.addEventListener('click', () => {
        this.revealInSheet([link.href, link.label], () => {
          if (link.external) window.open(link.href, '_blank');
          else if (link.file) this.openLinkedFile(link.file);
        });
      });
      open.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        const menu = new Menu();
        menu.addItem((entry) => entry
          .setTitle(link.external
            ? this.plugin.t('在浏览器中打开', 'Open in browser')
            : this.plugin.t('打开链接目标', 'Open link target'))
          .setIcon('f7-external-link')
          .onClick(() => {
            if (link.external) window.open(link.href, '_blank');
            else if (link.file) this.openLinkedFile(link.file);
          }));
        menu.showAtMouseEvent(event);
      });
    }
  }

  private renderIncomingLinksSection(container: HTMLElement): void {
    const section = container.createEl('section', { cls: 'ms-dashboard-section' });
    section.createEl('h3', { text: this.plugin.t('传入链接', 'Incoming Links') });
    const list = section.createEl('ol', { cls: 'ms-dashboard-incoming-links' });
    for (const incoming of this.snapshot.incomingLinks) {
      const item = list.createEl('li');
      const label = this.plugin.app.metadataCache.getFileCache(incoming.file)?.headings?.[0]?.heading?.trim()
        || incoming.file.basename;
      const open = item.createEl('button', {
        cls: 'ms-dashboard-incoming-link',
        attr: {
          type: 'button',
          'aria-label': label,
        },
      });
      setIcon(open, 'f7-link');
      open.createSpan({ text: label });
      if (incoming.count > 1) {
        open.createEl('small', { text: String(incoming.count) });
      }
      open.addEventListener('click', () => this.openLinkedFile(incoming.file));
    }
  }

  /**
   * Moves the visible editor to the first line of this sheet that mentions any
   * of `needles` — the Inspector's Media and Links rows point back into the
   * manuscript instead of opening something new. Falls back when the mention
   * lives outside the body (frontmatter-only attachments, stale snapshots).
   */
  private revealInSheet(needles: string[], fallback: () => void): void {
    const source = this.snapshot.source;
    const wanted = needles.filter((needle) => needle.length > 0);
    if (!source || wanted.length === 0) {
      fallback();
      return;
    }
    const lines = this.snapshot.markdown.split('\n');
    const line = lines.findIndex((text) => wanted.some((needle) => text.includes(needle)));
    if (line < 0) {
      fallback();
      return;
    }
    this.dismiss?.();
    void this.plugin.revealWritingHeading(source, line);
  }

  private renderAttachmentSection(container: HTMLElement): void {
    const section = container.createEl('section', { cls: 'ms-dashboard-section' });
    const quick = !!this.phoneModal && this.activeTab === 'outline';
    if (quick) section.createEl('h3', { text: this.plugin.t('媒体', 'Media') });
    else this.renderSectionHeading(
      section,
      this.plugin.t('媒体', 'Media'),
      'plus',
      this.plugin.t('添加参考附件（不插入正文）', 'Attach for reference without inserting in text'),
      () => this.addAttachments(),
    );
    if (this.snapshot.attachments.length === 0) {
      return;
    }
    if (this.phoneModal) return this.renderPhoneMedia(section, quick);
    const list = section.createDiv({ cls: 'ms-dashboard-attachments' });
    for (const {record: attachment, label} of this.labeledAttachments()) {
      const open = list.createEl('button', {
        cls: `ms-dashboard-attachment is-${attachment.kind}`,
        attr: {
          type: 'button',
          'aria-label': label,
          'data-attachment-path': attachment.file.path,
        },
      });
      open.createSpan({
        cls: 'ms-dashboard-attachment-bullet',
        attr: { 'aria-hidden': 'true' },
      });
      const preview = open.createSpan({ cls: 'ms-dashboard-attachment-preview' });
      if (attachment.kind === 'image') {
        preview.createEl('img', {
          attr: {
            src: this.plugin.app.vault.getResourcePath(attachment.file),
            alt: '',
            loading: 'lazy',
          },
        });
      } else {
        setIcon(preview, attachment.kind === 'pdf' ? 'f7-file-text' : odysseyIcon('paperclip'));
      }
      const copy = open.createSpan({ cls: 'ms-dashboard-attachment-copy' });
      copy.createEl('strong', { text: label });
      copy.createSpan({
        text: attachment.copies?.length
          ? this.plugin.t(`相同图片 · ${1 + attachment.copies.length} 个文件`, `Same image · ${1 + attachment.copies.length} files`)
          : referenceOnly(attachment)
            ? this.plugin.t('仅作参考', 'Reference only')
          : attachment.embedded
            ? this.plugin.t('内嵌附件', 'Embedded attachment')
            : this.plugin.t('链接附件', 'Linked attachment'),
      });
      this.markJump(open, 'attachment:' + attachment.file.path);
      this.bindAttachment(open, attachment);
    }
  }

  private labeledAttachments() {
    const records = this.snapshot.attachments;
    const totals = new Map<string, number>();
    for (const {kind} of records) totals.set(kind, (totals.get(kind) ?? 0) + 1);
    const position = new Map<string, number>();
    const labels = {
      image: this.plugin.t('图片', 'Image'), pdf: 'PDF', audio: this.plugin.t('音频', 'Audio'),
      video: this.plugin.t('视频', 'Video'), file: this.plugin.t('文件', 'File'),
    };
    return records.map(record => {
      const {file, kind} = record;
      const count = (position.get(kind) ?? 0) + 1;
      position.set(kind, count);
      const raw = record.label.trim() || file.name;
      const opaque = /^(?:[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}|[a-f\d]{24,})(?:[._-]|$)/i.test(raw);
      const label = opaque ? labels[kind] + ((totals.get(kind) ?? 0) > 1 ? ' ' + count : '') : raw;
      return {record, label};
    });
  }

  private renderPhoneMedia(section: HTMLElement, quick: boolean): void {
    if (!quick) section.addClass('ms-gallery-section');
    const list = section.createDiv({ cls: quick ? 'ms-media-index' : 'ms-media-gallery' });
    let tiled = false;
    for (const {record, label} of this.labeledAttachments()) {
      const {file, kind} = record;
      const tile = !quick && kind === 'image';
      const open = list.createEl('button', {
        cls: tile ? 'ms-media-tile' : 'ms-media-row',
        attr: { type: 'button', 'aria-label': label, 'data-attachment-path': file.path },
      });
      if (tile) {
        if (!tiled) {
          list.addClass('ms-tiled');
          tiled = true;
        }
        const img = open.createEl('img', { attr: { alt: '', loading: 'lazy' } });
        img.addEventListener('error', () => { open.empty(); open.createSpan({text: label}); });
        img.src = this.plugin.app.vault.getResourcePath(file);
      } else {
        const icon = open.createSpan({ cls: 'ms-media-symbol', attr: { 'aria-hidden': 'true' } });
        if (!quick) setIcon(icon, kind === 'pdf' ? 'f7-file-text' : odysseyIcon('paperclip'));
        open.createSpan({ cls: 'ms-media-name', text: label });
      }
      this.bindAttachment(open, record);
    }
  }

  private bindAttachment(open: HTMLButtonElement, attachment: AttachmentRecord): void {
    const source = this.snapshot.source;
    const desktopImage = !this.phoneModal && !Platform.isMobile && attachment.kind === 'image';
    const reference = referenceOnly(attachment);
    const label = reference ? this.plugin.t('仅附件','Attached only')
      : attachment.embedded ? this.plugin.t('正文内嵌','Embedded') : this.plugin.t('正文链接','Linked');
    open.setAttribute('title', label);
    open.setAttribute('aria-description', label);
    if (reference && open.hasClass('ms-media-row')) open.createSpan({cls:'ms-reference-label',text:label});
    const preview = () => {
      if (!source || this.closed || source !== this.snapshot.source) return;
      const {app} = this.plugin;
      const file = attachment.file;
      const caption = imageCaption(app.metadataCache.getFileCache(source)?.frontmatter,file.path);
      const url = app.vault.getResourcePath(file).split('?')[0];
      const editor = app.workspace.getLeavesOfType('markdown').find(leaf =>
        (leaf.view as {file?:TFile}).file === source)?.view.containerEl;
      const anchor = !reference && editor && Array.from(editor.querySelectorAll('img'))
        .find(img => img.src.split('?')[0] === url && img.getClientRects().length);
      new ImagePreview(app,anchor || null,file,caption,
        this.readOnly ? null : value => this.plugin.saveImageCaption(source,file,caption,value),
        (zh,en) => this.plugin.t(zh,en)).open();
    };
    const target = Symbol();
    open.addEventListener('click', event => {
      if (desktopImage && reference) { preview(); return; }
      if (desktopImage && event.detail > 1) return;
      // Focusing the editor can rebuild this row between the two clicks.
      // In that case the browser delivers two single clicks to different nodes.
      if (desktopImage && source && event.detail === 1) {
        const last = this.lastImageClick;
        const time = performance.now();
        if (last && last.target !== target && last.file === attachment.file
          && last.source === source && time - last.time < 450) {
          this.lastImageClick = undefined;
          preview();
          return;
        }
        this.lastImageClick = {source, file: attachment.file, time, target};
      }
      const line = mediaLine(this.snapshot.markdown, attachment);
      if (line !== null && source) {
        this.dismiss?.();
        void this.plugin.revealWritingHeading(source,line);
      } else this.openLinkedFile(attachment.file);
    });
    if (desktopImage && !reference) {
      open.addEventListener('dblclick', () => {
        this.lastImageClick = undefined;
        preview();
      });
      open.addEventListener('keydown', event => {
        if (event.key !== ' ' || event.repeat) return;
        event.preventDefault();
        preview();
      });
    }
    open.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      if (!source || this.closed || source !== this.snapshot.source) return;
      const menu = new Menu();
      const files = [attachment, ...(attachment.copies ?? [])];
      for (const record of files) {
        const suffix = files.length > 1 ? ' · ' + record.file.path : '';
        menu.addItem((item) => item
          .setTitle(this.plugin.t('打开附件', 'Open attachment') + suffix)
          .setIcon('f7-external-link')
          .onClick(() => this.openLinkedFile(record.file)));
      }
      if (this.readOnly) { menu.showAtMouseEvent(event); return; }
      menu.addSeparator();
      for (const record of files) {
        const suffix = files.length > 1 ? ' · ' + record.file.path : '';
        menu.addItem((item) => item
          .setTitle(this.plugin.t('从文稿移除', 'Remove from sheet') + suffix)
          .setIcon('f7-x')
          .onClick(() => {
            if (this.closed || source !== this.snapshot.source) return;
            void this.plugin.removeWritingFileAttachment(source, record).then(() => this.refresh());
          }));
      }
      menu.showAtMouseEvent(event);
    });
  }

  private renderNotes(container: HTMLElement): void {
    this.draft ??= this.recoverDraft();
    if (this.snapshot.notes.length === 0 && this.editingNoteIndex === null) {
      this.renderEmpty(container, this.plugin.t('笔记', 'Notes'), 'odyssey-note', '', () => {
        const source = this.snapshot.source;
        if (!source) return;
        this.beginNoteEditing(this.snapshot.notes.length);
      });
      return;
    }
    this.renderSourceNoteSection(container);
  }

  private renderSourceNoteSection(container: HTMLElement, compact = false): void {
    const section = container.createEl('section', { cls: 'ms-dashboard-section' });
    this.renderSectionHeading(
      section,
      this.plugin.t('笔记', 'Notes'),
      'plus',
      this.plugin.t('添加笔记', 'Add note'),
      () => this.beginNoteEditing(this.snapshot.notes.length),
    );
    if (this.editingNoteIndex !== null && !compact) {
      const editor = section.createEl('textarea', {
        cls: 'ms-dashboard-note-editor',
        attr: {
          rows: '8',
          placeholder: this.plugin.t('为当前文稿添加笔记…', 'Add a note to this sheet…'),
        },
      });
      editor.value = this.noteDraft;
      const draft = this.draft;
      editor.addEventListener('input', () => {
        if (draft === this.draft) this.noteDraft = editor.value;
      });
      const actions = section.createDiv({ cls: 'ms-dashboard-note-actions' });
      const cancel = actions.createEl('button', {
        text: this.plugin.t('取消', 'Cancel'),
        attr: { type: 'button' },
      });
      cancel.addEventListener('click', () => {
        if (draft !== this.draft) return;
        if (this.source && draft) this.clearDraft(this.source, draft);
        this.draft = null;
        void this.refresh();
      });
      const save = actions.createEl('button', {
        text: this.plugin.t('保存', 'Save'),
        cls: 'mod-cta',
        attr: { type: 'button' },
      });
      save.addEventListener('click', () => void this.saveNote());
      if (!this.phoneModal) editor.ownerDocument?.defaultView?.setTimeout(() => { if (editor.isConnected) editor.focus(); }, 0);
      return;
    }
    if (this.snapshot.notes.length > 0) {
      const notes = section.createDiv({ cls: 'ms-dashboard-notes-list' });
      this.snapshot.notes.forEach((note, index) => {
        const item = notes.createEl('button', {
          text: note,
          cls: 'ms-dashboard-source-note',
          attr: { type: 'button' },
        });
        if (!compact && !this.readOnly) {
          item.addEventListener('click', () => this.beginNoteEditing(index));
          item.addEventListener('contextmenu', (event) => {
            event.preventDefault();
            const original = this.snapshot;
            const menu = new Menu();
            menu.addItem((entry) => entry
              .setTitle(this.plugin.t('编辑笔记', 'Edit note'))
              .setIcon('f7-pencil')
              .onClick(() => { if (this.snapshot === original) this.beginNoteEditing(index); }));
            menu.addItem((entry) => entry
              .setTitle(this.plugin.t('移除笔记', 'Remove note'))
              .setIcon('f7-trash-2')
              .onClick(() => void this.removeNote(index, original)));
            menu.showAtMouseEvent(event);
          });
        }
      });
    }
  }

  private get readOnly(): boolean {
    return !!this.snapshot.source && !!this.plugin.isArchivedFile?.(this.snapshot.source);
  }

  private renderSectionHeading(
    container: HTMLElement,
    title: string,
    icon: string,
    label: string,
    onClick: () => void,
  ): void {
    const heading = container.createDiv({ cls: 'ms-dashboard-section-heading' });
    heading.createEl('h3', { text: title });
    if (this.readOnly) return;
    const action = heading.createEl('button', {
      cls: 'clickable-icon ms-dashboard-section-action',
      attr: { type: 'button', 'aria-label': label },
    });
    setIcon(action, icon === 'plus' ? 'f7-circle-plus' : icon);
    action.addEventListener('click', onClick);
  }

  private editKeywords(anchor?: HTMLElement): void {
    const source = this.snapshot.source;
    if (!source) return;
    void this.plugin.editWritingFileKeywords(source, anchor).then(() => this.refresh());
  }

  private addAttachments(): void {
    const source = this.snapshot.source;
    if (!source) return;
    void this.plugin.addWritingFileAttachments(source).then(() => this.refresh());
  }

  private beginNoteEditing(index: number): void {
    if (this.readOnly || !this.source || this.snapshot.source !== this.source) return;
    this.draft ??= this.recoverDraft() ?? {
      key: this.snapshot.draftKey, index, text: this.snapshot.notes[index] ?? '', base: [...this.snapshot.notes],
    };
    this.showTab('notes');
  }

  private async saveNote(): Promise<void> {
    const source = this.snapshot.source;
    const draft = this.draft;
    if (!source || source !== this.source || !draft) return;
    const { base, index, text } = draft;
    const notes = [...base];
    const value = text.trim();
    if (value) notes[index] = value;
    else if (index < notes.length) notes.splice(index, 1);
    if (!await this.plugin.setWritingFileNotes(source, notes, base, draft.key)) return;
    if (draft.text !== text) {
      // A later keystroke may already belong to a reopened Inspector.
      draft.base = notes;
      if (!value) draft.index = notes.length;
      if (pendingNotes.get(source) === draft) this.persistDraft(draft);
      return;
    }
    this.clearDraft(source, draft);
    if (this.closed || this.draft !== draft) return;
    this.draft = null;
    await this.refresh();
  }

  private async removeNote(index: number, original = this.snapshot): Promise<void> {
    const source = original.source;
    if (!source || source !== this.source || this.editingNoteIndex !== null) return;
    const notes = original.notes.filter((_, noteIndex) => noteIndex !== index);
    const saved = await this.plugin.setWritingFileNotes(source, notes, original.notes);
    if (saved && !this.closed && this.source === source) await this.refresh();
  }

  private renderMetric(container: HTMLElement, label: string, value: string): void {
    const row = container.createDiv({ cls: 'ms-dashboard-metric' });
    row.createSpan({ text: label });
    row.createEl('strong', { text: value });
  }

  private renderActionMetric(
    container: HTMLElement,
    label: string,
    value: string,
    actionLabel: string,
    onClick: () => void,
  ): void {
    const row = container.createDiv({ cls: 'ms-dashboard-metric' });
    row.createSpan({ text: label });
    const action = row.createEl('button', {
      cls: 'ms-dashboard-metric-value-action',
      attr: {
        type: 'button',
        'aria-label': actionLabel,
      },
    });
    action.createEl('strong', { text: value });
    action.addEventListener('click', onClick);
  }

  /**
   * Ulysses prints the same target glyph beside Progress, Counter and
   * Reading Time. It is decoration in all three: none of them is a control.
   */
  private renderMetricHeading(container: HTMLElement, label: string): void {
    const heading = container.createDiv({ cls: 'ms-dashboard-section-heading' });
    heading.createEl('h3', { text: label });
    const glyph = heading.createSpan({
      cls: 'ms-dashboard-section-glyph',
      attr: { 'aria-hidden': 'true' },
    });
    setIcon(glyph, 'odyssey-goal');
  }

  private renderEmpty(
    container: HTMLElement,
    label: string,
    icon: string,
    detail = '',
    onAdd?: () => void,
  ): void {
    const compact = !this.phoneModal && !!onAdd;
    const empty = container.createEl(compact ? 'section' : 'div', {
      cls: compact ? 'ms-dashboard-section ms-dashboard-empty-section' : 'ms-dashboard-empty-state',
      attr: { 'aria-label': detail || label },
    });
    if (!compact) {
      const glyph = empty.createSpan({ cls: 'ms-dashboard-empty-icon', attr: { 'aria-hidden': 'true' } });
      setIcon(glyph, odysseyIcon(icon));
    }
    empty.createEl(compact ? 'h3' : 'strong', { text: label });
    if (detail) empty.createEl('p', { text: detail });
    if (!onAdd || this.readOnly) return;
    const add = empty.createEl('button', {
      cls: 'ms-dashboard-empty-add',
      text: this.plugin.t('添加…', 'Add…'),
      attr: { type: 'button' },
    });
    add.addEventListener('click', onAdd);
  }

}

function extractKeywords(frontmatter: Record<string, unknown> | undefined): string[] {
  if (!frontmatter) return [];
  const values = [
    frontmatter.keywords,
    frontmatter.keyword,
    frontmatter.tags,
    importValue(frontmatter, PROP_SOURCE_KEYWORDS),
  ];
  const keywords = values.flatMap((value) => {
    if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === 'string');
    return typeof value === 'string' ? value.split(/[,\n]/u) : [];
  }).map((value) => value.trim().replace(/^#+/u, '')).filter(Boolean);
  return [...new Set(keywords)];
}

export function extractNotes(frontmatter: Record<string, unknown> | undefined): string[] {
  if (!frontmatter) return [];
  const local = frontmatter[PROP_NOTES];
  if (Array.isArray(local)) {
    return local.filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
  const legacyLocal = frontmatter[PROP_NOTE];
  if (typeof legacyLocal === 'string' && legacyLocal.trim()) return [legacyLocal.trim()];
  const source = importValue(frontmatter, PROP_SOURCE_NOTES);
  if (Array.isArray(source)) {
    return source.filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
  const legacySource = importValue(frontmatter, PROP_SOURCE_NOTE);
  return typeof legacySource === 'string' && legacySource.trim()
    ? [legacySource.trim()]
    : [];
}

function frontmatterFromMarkdown(markdown: string): Record<string, unknown> | undefined {
  if (!markdown) return undefined;
  try {
    const info = getFrontMatterInfo(markdown);
    if (!info.exists) return undefined;
    const parsed: unknown = parseYaml(info.frontmatter);
    return parsed && typeof parsed === 'object'
      ? parsed as Record<string, unknown>
      : undefined;
  } catch {
    return undefined;
  }
}

function collectIncomingLinks(
  app: ItemView['app'],
  target: TFile,
): Array<{ file: TFile; count: number }> {
  const resolved = app.metadataCache.resolvedLinks ?? {};
  const incoming: Array<{ file: TFile; count: number }> = [];
  for (const [sourcePath, destinations] of Object.entries(resolved)) {
    const count = destinations[target.path] ?? 0;
    if (count < 1) continue;
    const source = app.vault.getAbstractFileByPath(sourcePath);
    if (source instanceof TFile) incoming.push({ file: source, count });
  }
  return incoming.sort((left, right) => (
    left.file.basename.localeCompare(right.file.basename, undefined, { numeric: true })
  ));
}

interface DashboardLink {
  href: string;
  label: string;
  external: boolean;
  file: TFile | null;
}

interface CachedLinkReference {
  link: string;
  displayText?: string;
}

function collectOutgoingLinks(
  app: ItemView['app'],
  source: TFile,
  markdown: string,
  references: CachedLinkReference[],
): DashboardLink[] {
  const links = new Map<string, DashboardLink>();
  // Ulysses sheets carry plenty of pasted, scheme-less URLs. MetadataCache
  // never reports bare text, so scan the body for them as well.
  // The scheme-less form must end its host in a real, common TLD. Anything
  // looser listed prose as links: “4.5/5”, “0.7.60/main.js”, and Ulysses'
  // own “….ulstoragebackup/Content/…” storage paths all qualified before.
  // A URL is spelled with URL characters. The previous class was "anything
  // that is not whitespace or a closing bracket", so a link followed by
  // Chinese prose swallowed the sentence after it — a domain followed by a
  // full-width closing paren became one enormous host that the URL parser then
  // punycoded into nonsense. Spell the allowed characters instead.
  const URL_TAIL = "[A-Za-z0-9\\-._~:/?#@!$&*+;=%]";
  const TLD = '(?:com|net|org|io|co|cn|me|tv|fm|am|app|dev|ai|info|biz|edu|gov|us|uk|jp|kr|de|fr|ru|in|au|ca|br|es|it|nl|se|ch|hk|tw|sg|xyz|news|blog|site|online|store|live|link|page|wiki|moe)';
  const bare = (markdown.match(new RegExp(
    `(?:https?://|www\\.)${URL_TAIL}+|\\b[a-z0-9][a-z0-9-]*(?:\\.[a-z0-9-]+)*\\.${TLD}\\b/${URL_TAIL}+`,
    'gi',
  )) ?? []).map((match) => match.replace(/[.,;:!?)\]}]+$/u, ''));
  const syntheticReferences: {link: string; displayText?: string}[] = bare.map((match) => ({
    // isExternalHref only admits schemed URLs, so a pasted bare domain must
    // arrive dressed; the label logic strips it again for display.
    link: /^https?:\/\//i.test(match) ? match : 'https://' + match.replace(/^www\./i, 'www.'),
  }));
  for (const reference of [...references, ...syntheticReferences]) {
    const rawHref = reference.link.trim();
    if (!rawHref) continue;
    if (isExternalHref(rawHref)) {
      const href = cleanExternalHref(rawHref);
      const key = canonicalExternalLinkKey(href);
      // MetadataCache may report the same destination as both an explicit
      // Markdown link and a bare autolink (and can preserve `www.` on only one
      // of them). Keep one Inspector row, preferring the first explicit label.
      if (links.has(key)) continue;
      links.set(key, {
        href,
        label: linkLabel(href, reference.displayText),
        external: true,
        file: null,
      });
      continue;
    }
    const href = rawHref;
    const file = app.metadataCache.getFirstLinkpathDest(href, source.path);
    if (!(file instanceof TFile) || !['md', 'canvas', 'base'].includes(file.extension.toLowerCase())) continue;
    links.set(`file:${file.path}`, {
      href: file.path,
      label: reference.displayText?.trim() || file.basename,
      external: false,
      file,
    });
  }
  for (const href of extractExternalLinks(markdown)) {
    const key = canonicalExternalLinkKey(href);
    if (links.has(key)) continue;
    links.set(key, {
      href,
      label: linkLabel(href),
      external: true,
      file: null,
    });
  }
  return [...links.values()];
}

export function extractExternalLinks(markdown: string): string[] {
  const links = new Map<string, string>();
  const body = stripFrontmatter(markdown);
  for (const match of body.matchAll(/\b(?:https?:\/\/|obsidian:\/\/)[^\s<>"'`]+/giu)) {
    const href = cleanExternalHref(match[0]);
    if (href) links.set(canonicalExternalLinkKey(href), href);
  }
  return [...links.values()];
}

function cleanExternalHref(raw: string): string {
  // MetadataCache can surface a malformed bare URL from imported Ulysses
  // Markdown as `https://example.com](...` while the Markdown parser also
  // reports the real destination. Treat the Markdown destination boundary as
  // syntax, otherwise the Inspector renders two visually identical links.
  const trimmed = raw.trim();
  const markdownBoundary = trimmed.indexOf('](');
  const bounded = markdownBoundary >= 0
    ? trimmed.slice(0, markdownBoundary)
    : trimmed;
  return bounded.replace(/[\])}>.,;!?，。；！？]+$/u, '');
}

/**
 * Identity used by the Inspector only. Ulysses presents `www.example.com`
 * and `example.com` as the same destination, and its compact label hides the
 * protocol, so showing both variants reads as an obvious duplicate. Preserve
 * the original href for opening while comparing web links without the
 * cosmetic `www.` prefix or an http/https distinction.
 */
export function canonicalExternalLinkKey(href: string): string {
  const cleaned = cleanExternalHref(href);
  try {
    const url = new URL(cleaned);
    const hostname = url.hostname.toLocaleLowerCase('en-US').replace(/^www\./u, '');
    // Ulysses treats links to the same YouTube video as one Inspector item,
    // even when one came from a share URL or carries playlist/tracking data.
    // Normal URL identity is deliberately retained for every other host.
    if (hostname === 'youtu.be') {
      const videoId = url.pathname.split('/').filter(Boolean)[0];
      if (videoId) return `youtube:${videoId}`;
    }
    if ((hostname === 'youtube.com' || hostname === 'm.youtube.com')
      && url.pathname.replace(/\/+$/u, '') === '/watch') {
      const videoId = url.searchParams.get('v')?.trim();
      if (videoId) return `youtube:${videoId}`;
    }
    const defaultPort = (url.protocol === 'http:' && url.port === '80')
      || (url.protocol === 'https:' && url.port === '443');
    const port = url.port && !defaultPort ? `:${url.port}` : '';
    const path = url.pathname === '/' ? '' : url.pathname;
    const scheme = /^https?:$/u.test(url.protocol) ? 'web:' : url.protocol.toLocaleLowerCase('en-US');
    return `${scheme}//${hostname}${port}${path}${url.search}${url.hash}`;
  } catch {
    return cleaned.toLocaleLowerCase('en-US');
  }
}

function isExternalHref(href: string): boolean {
  return /^(?:https?:\/\/|obsidian:\/\/)/iu.test(href);
}

function linkLabel(href: string, displayText?: string): string {
  const explicit = displayText?.trim();
  if (explicit && explicit !== href) return explicit;
  try {
    const url = new URL(href);
    const host = url.hostname.replace(/^www\./iu, '');
    const path = url.pathname === '/' ? '' : url.pathname;
    return `${host}${path}${url.search}${url.hash}` || href;
  } catch {
    return href.replace(/^[a-z]+:\/\//iu, '');
  }
}
