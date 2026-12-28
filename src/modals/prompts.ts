import { PrivateModal as Modal } from '../private-modal';
import { isCompositionKey } from '../ime';
import { App, Notice, Platform, Setting, setIcon } from 'obsidian';
import { parseGoalInput } from '../utils';
import { startPhoneSheet } from './phone-sheet';
import { AppearanceBand } from './appearance-picker';
import { FolderAppearanceModal } from './folder-appearance-modal';
import type { FolderAppearance } from '../types';

// Safari can end composition before the keydown that accepts a candidate.
// Legacy keyCode 229 covers that event even when isComposing is already false.
export function onPromptEnter(input: HTMLInputElement, submit: () => void): void {
  let composing = false;
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; });
  input.addEventListener('blur', () => { composing = false; });
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.defaultPrevented || event.repeat) return;
    event.stopPropagation();
    if (composing || isCompositionKey(event)) return;
    event.preventDefault();
    submit();
  });
}

export type Translator = (chinese: string, english: string) => string;
const chineseOnly: Translator = (chinese) => chinese;

export interface ProjectPromptResult {
  name: string;
  goalWords: number;
  appearance: FolderAppearance;
}

export interface GroupPromptResult {
  name: string;
  appearance: FolderAppearance;
}


abstract class PromiseModal<T> extends Modal {
  private settled = false;
  /** Subclasses each carry their own `t`; this is the one `caption` uses. */
  protected t2: Translator = chineseOnly;

  constructor(
    app: App,
    private readonly resolveResult: (value: T | null) => void,
  ) {
    super(app);
  }

  protected finish(value: T): void {
    if (this.settled) return;
    this.settled = true;
    this.resolveResult(value);
    this.close();
  }

  /**
   * The reference's New/Edit Project sheet commits from a ✓
   * disc in the nav row with ✕ opposite it, and carries no button at its foot.
   *
   * Obsidian already draws the ✕ — `.modal-header-button`, its own control,
   * its own glass. This adds the twin and lets the stylesheet send one to each
   * end, rather than rebuilding a nav row that already has half of itself.
   *
   * Phone only. The desktop keeps the footer button, whose pixels
   * tests/desktop-untouched.test.ts holds still.
   */
  protected mountPhoneCommit(label: string, commit: () => void): boolean {
    if (!Platform.isPhone || typeof this.modalEl?.createEl !== 'function') return false;
    const button = this.modalEl.createEl('button', {
      cls: 'ms-modal-commit clickable-icon',
      attr: { type: 'button', 'aria-label': label },
    });
    setIcon(button, 'f7-check');
    button.addEventListener('click', () => commit());
    this.modalEl.addClass('ms-has-phone-commit');
    startPhoneSheet(this.modalEl, this.contentEl);
    return true;
  }

  /**
   * Dropping the captions while keeping the word-goal field was about the phone
   * sheet, whose title has already said what the field is for. The desktop
   * dialog is a form with room for a caption and no title doing that job, and
   * dropping them there was a regression, caught by reviewing the desktop.
   */
  protected caption(setting: Setting, chinese: string, english: string): Setting {
    if (!Platform.isPhone) setting.setName(this.t2(chinese, english));
    return setting;
  }

  protected promptAction(label: string, commit: () => void): void {
    this.modalEl.addClass('ms-writer-dialog', 'ms-single-prompt');
    this.contentEl.addClass('ms-single-field');
    this.footerCommit(new Setting(this.contentEl).addButton(button => button
      .setButtonText(label).setCta().onClick(commit)));
    this.mountPhoneCommit(label, commit);
  }

  /** The footer button the phone replaces with the ✓ above. */
  protected footerCommit(setting: Setting): Setting {
    setting.settingEl.addClass('ms-modal-footer-commit');
    return setting;
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.settled) this.resolveResult(null);
  }
}

/* New Group and New Project both offer an icon in the reference, which asks
   for the appearance while you name the thing — a colour band and an icon grid
   under the name field — rather than sending you back through Edit Group
   afterwards. Both create dialogs mount the same band. */
function selectDefaultName(input: HTMLInputElement): void {
  const select = () => {
    if (input.readOnly) return;
    input.removeEventListener('focus',select);
    input.select();
  };
  input.addEventListener('focus',select);
}

class ProjectPromptModal extends PromiseModal<ProjectPromptResult> {
  /* the reference opens New Project with "Untitled" already in the
     field, so ✓ is reachable without typing a word — a name you
     have not chosen yet is not a reason to block creating the thing. Ours
     started empty and refused to create until something was typed. */
  private name = '';
  private goalWords: number | null = 0;
  private readonly appearance = new AppearanceBand(
    (chinese, english) => this.t(chinese, english),
    { icon: 'book-closed', color: null },
  );

  constructor(
    app: App,
    resolve: (value: ProjectPromptResult | null) => void,
    private readonly rootFolder: string,
    private readonly t: Translator,
  ) {
    super(app, resolve);
  }

  onOpen(): void {
    this.titleEl.setText(this.t('新建项目', 'New Project'));
    this.contentEl.addClass('manuscript-studio-modal', 'ms-create-with-appearance');
    /* The descriptions under Project name and Project word goal were not
       needed — the reference names the field and stops. Both descriptions said what the
       field already says. */
    /* Drop the captions but keep the word goal. The PHONE's sheet is a
       name field
       and the appearance card, nothing else — no caption over the field,
       because the title has already said what it is for. The desktop dialog
       keeps its captions; `caption` is where that split lives. The label is on
       the `aria-label` either way, which is where a name a screen reader still
       needs belongs once the eye no longer needs one. */
    this.t2 = (zh, en) => this.t(zh, en);
    this.caption(new Setting(this.contentEl), '项目名称', 'Project name')
      .addText((text) => {
        this.name = this.t('未命名', 'Untitled');
        text
          .setValue(this.name)
          .setPlaceholder(this.t('例如：雾城来信', 'For example: Letters from Mist City'))
          .onChange((value) => { this.name = value; });
        text.inputEl.setAttribute('aria-label', this.t('项目名称', 'Project name'));
        onPromptEnter(text.inputEl, () => {
          if (this.name.trim()) this.submit();
        });
        selectDefaultName(text.inputEl);
      });
    this.caption(new Setting(this.contentEl), '项目目标字数', 'Project word goal')
      .addText((text) => {
        text
          .setPlaceholder('80000')
          .onChange((value) => { this.goalWords = value.trim() ? parseGoalInput(value) : 0; });
        text.inputEl.setAttribute('aria-label', this.t('项目目标字数', 'Project word goal'));
      });
    this.appearance.mount(this.contentEl, this.app);
    this.footerCommit(new Setting(this.contentEl)
      .addButton((button) => button
        .setButtonText(this.t('创建项目', 'Create Project'))
        .setCta()
        .onClick(() => this.submit())));
    this.mountPhoneCommit(this.t('创建项目', 'Create Project'), () => this.submit());
  }

  private submit(): void {
    if (!this.name.trim()) return;
    if (this.goalWords === null) {
      new Notice(this.t('请输入非负整数，例如 3,000。设为 0 可清除目标。', 'Enter a whole number such as 3,000. Use 0 to clear the goal.'));
      return;
    }
    this.finish({
      name: this.name,
      goalWords: this.goalWords,
      appearance: this.appearance.value,
    });
  }
}

class GroupPromptModal extends PromiseModal<GroupPromptResult> {
  private name = '';
  private readonly appearance = new AppearanceBand(
    (chinese, english) => this.t(chinese, english),
    { icon: 'files', color: null },
  );

  constructor(
    app: App,
    resolve: (value: GroupPromptResult | null) => void,
    private readonly heading: string,
    private readonly placeholder: string,
    private readonly t: Translator,
  ) {
    super(app, resolve);
  }

  onOpen(): void {
    this.titleEl.setText(this.heading);
    this.contentEl.addClass('manuscript-studio-modal', 'ms-create-with-appearance');
    // Same sheet as New Project, so the same phone-only caption drop.
    this.t2 = (zh, en) => this.t(zh, en);
    this.caption(new Setting(this.contentEl), '名称', 'Name').addText((text) => {
      /* Same as the Project sheet: a name you have not chosen yet is not a
         reason to block creating the thing. */
      this.name = this.t('未命名', 'Untitled');
      text
        .setValue(this.name)
        .setPlaceholder(this.placeholder)
        .onChange((value) => { this.name = value; });
      text.inputEl.setAttribute('aria-label', this.t('名称', 'Name'));
      onPromptEnter(text.inputEl, () => {
        if (this.name.trim()) this.submit();
      });
      selectDefaultName(text.inputEl);
    });
    this.appearance.mount(this.contentEl, this.app);
    this.footerCommit(new Setting(this.contentEl).addButton((button) => button
      .setButtonText(this.t('创建', 'Create'))
      .setCta()
      .onClick(() => this.submit())));
    this.mountPhoneCommit(this.t('创建', 'Create'), () => this.submit());
  }

  private submit(): void {
    if (!this.name.trim()) return;
    this.finish({ name: this.name, appearance: this.appearance.value });
  }
}

class NamePromptModal extends PromiseModal<string> {
  private value = '';

  constructor(
    app: App,
    resolve: (value: string | null) => void,
    private readonly heading: string,
    private readonly placeholder: string,
    private readonly t: Translator,
    private readonly prefill = false,
  ) {
    super(app, resolve);
  }

  onOpen(): void {
    this.titleEl.setText(this.heading);
    this.contentEl.addClass('manuscript-studio-modal');
    new Setting(this.contentEl).setName(this.t('名称', 'Name')).addText((text) => {
      text.inputEl.setAttribute('aria-label', this.t('名称', 'Name'));
      text.setPlaceholder(this.placeholder).onChange((value) => { this.value = value; });
      if (this.prefill) {
        this.value = this.placeholder;
        text.setValue(this.value);
        text.inputEl.addEventListener('focus', () => text.inputEl.select(), { once: true });
      }
      onPromptEnter(text.inputEl, () => {
        if (this.value.trim()) this.finish(this.value);
      });
      if (!Platform.isPhone) window.setTimeout(() => text.inputEl.focus(), 0);
    });
    this.promptAction(this.t('确定', 'Confirm'), () => {
      if (this.value.trim()) this.finish(this.value);
    });
  }
}

class GoalPromptModal extends PromiseModal<number> {
  private goal: number | null;

  private submit(): void {
    if (this.goal === null) {
      new Notice(this.t('请输入非负整数，例如 3,000。设为 0 可清除目标。', 'Enter a whole number such as 3,000. Use 0 to clear the goal.'));
      return;
    }
    this.finish(this.goal);
  }

  constructor(
    app: App,
    resolve: (value: number | null) => void,
    current: number,
    private readonly heading: string,
    private readonly t: Translator,
  ) {
    super(app, resolve);
    this.goal = current;
  }

  onOpen(): void {
    this.titleEl.setText(this.heading);
    this.contentEl.addClass('manuscript-studio-modal');
    if (Platform.isPhone) this.contentEl.addClass('ms-standalone-input');
    new Setting(this.contentEl)
      .setName(this.t('字数目标', 'Word Goal'))
      .setDesc(this.t('设为 0 可清除目标。', 'Set to 0 to clear the goal.'))
      .addText((text) => {
        text.inputEl.setAttribute('aria-label', this.t('字数目标', 'Word Goal'));
        if (Platform.isPhone) text.inputEl.inputMode = 'numeric';
        text.setValue(String(this.goal || '')).setPlaceholder('3000').onChange((value) => { this.goal = parseGoalInput(value); });
        onPromptEnter(text.inputEl, () => {
          this.submit();
        });
        if (!Platform.isPhone) window.setTimeout(() => text.inputEl.focus(), 0);
      });
    this.promptAction(this.t('保存目标', 'Save goal'), () => this.submit());
  }
}

class DateTimePromptModal extends PromiseModal<number> {
  private timestamp: number;

  constructor(
    app: App,
    resolve: (value: number | null) => void,
    current: number,
    private readonly heading: string,
    private readonly t: Translator,
  ) {
    super(app, resolve);
    this.timestamp = current;
  }

  onOpen(): void {
    this.titleEl.setText(this.heading);
    this.contentEl.addClass('manuscript-studio-modal', 'ms-date-time-modal');
    if (!Platform.isPhone) {
      this.modalEl.addClass('ms-writer-dialog', 'ms-single-prompt');
      this.contentEl.addClass('ms-single-field');
    }
    /* the phone's sheet is a title and the date itself — no caption,
       because the title has already said what the date is for. The desktop
       dialog keeps one. */
    this.t2 = (zh, en) => this.t(zh, en);
    this.caption(new Setting(this.contentEl), '创建日期', 'Creation Date')
      .addText((text) => {
        text.inputEl.type = 'datetime-local';
        text.inputEl.value = localDateTimeValue(this.timestamp);
        text.inputEl.setAttribute('aria-label', this.heading);
        text.onChange((value) => {
          const timestamp = new Date(value).getTime();
          if (Number.isFinite(timestamp)) this.timestamp = timestamp;
        });
        onPromptEnter(text.inputEl, () => {
          this.finish(this.timestamp);
        });
        if (!Platform.isPhone) window.setTimeout(() => text.inputEl.focus(), 0);
      });
    this.footerCommit(new Setting(this.contentEl).addButton((button) => button
      .setButtonText(this.t('保存日期', 'Save date'))
      .setCta()
      .onClick(() => this.finish(this.timestamp))));
    this.mountPhoneCommit(this.t('保存日期', 'Save date'), () => this.finish(this.timestamp));
  }
}

class KeywordsPromptModal extends PromiseModal<string[]> {
  private value: string;

  constructor(
    app: App,
    resolve: (value: string[] | null) => void,
    current: string[],
    private readonly t: Translator,
    private readonly suggestions: string[] = [],
  ) {
    super(app, resolve);
    this.value = current.join(', ');
  }

  onOpen(): void {
    this.titleEl.setText(this.t('关键字', 'Keywords'));
    this.contentEl.addClass('manuscript-studio-modal');
    if (Platform.isPhone) this.contentEl.addClass('ms-standalone-input');
    new Setting(this.contentEl)
      .setName(this.t('文稿关键字', 'Sheet keywords'))
      .setDesc(this.t('使用逗号或换行分隔；留空可清除。', 'Separate keywords with commas or new lines; leave empty to clear.'))
      .addTextArea((text) => {
        text
          .setValue(this.value)
          .setPlaceholder(this.t('人物, 第二幕, 待核实', 'character, act two, verify'))
          .onChange((value) => { this.value = value; });
        text.inputEl.setAttribute('aria-label', this.t('文稿关键字', 'Sheet keywords'));
        text.inputEl.rows = 4;
        if (!Platform.isPhone) window.setTimeout(() => text.inputEl.focus(), 0);
        // the library's existing keywords, one click to append.
        const existing = this.suggestions.filter((keyword) => keyword);
        if (existing.length > 0) {
          const rail = this.contentEl.createDiv({ cls: 'ms-keyword-suggestions' });
          for (const keyword of existing) {
            const chip = rail.createEl('button', {
              cls: 'ms-keyword-chip',
              text: `#${keyword}`,
              attr: { type: 'button' },
            });
            chip.addEventListener('click', () => {
              const parts = parseKeywords(this.value);
              if (parts.some((part) => part.toLocaleLowerCase() === keyword.toLocaleLowerCase())) return;
              this.value = [...parts, keyword].join(', ');
              text.setValue(this.value);
              if (!Platform.isPhone) text.inputEl.focus();
            });
          }
        }
      });
    this.promptAction(this.t('保存关键字', 'Save keywords'), () => this.finish(parseKeywords(this.value)));
  }
}

class ConfirmationPromptModal extends PromiseModal<boolean> {
  constructor(
    app: App,
    resolve: (value: boolean | null) => void,
    private readonly heading: string,
    private readonly message: string,
    private readonly confirmLabel: string,
    private readonly t: Translator,
    private readonly tone: 'warning' | 'primary',
    private readonly more?: {label:string; text:string},
  ) {
    super(app, resolve);
  }

  onOpen(): void {
    this.titleEl.setText(this.heading);
    this.contentEl.addClass('manuscript-studio-modal');
    this.modalEl.addClass('ms-writer-dialog', 'ms-confirm-dialog');
    // Keep paths and warnings on separate lines within one scrollable paragraph.
    if (this.message) {
      const [first, ...rest] = this.message.split('\n');
      const message = this.contentEl.createEl('p', { text: first });
      for (const line of rest) {
        message.createEl('br');
        message.createSpan({ text: line });
      }
    }
    if (this.more) {
      const details=this.contentEl.createEl('details',{cls:'ms-receipt-more'});
      details.createEl('summary',{text:this.more.label});
      details.createDiv({text:this.more.text});
    }
    const actions = this.contentEl.createDiv({ cls: 'ms-confirm-actions' });
    const cancel = actions.createEl('button', { text: this.t('取消', 'Cancel') });
    cancel.addEventListener('click', () => this.finish(false));
    const confirm = actions.createEl('button', { text: this.confirmLabel, cls: this.tone === 'warning' ? 'mod-warning' : 'mod-cta' });
    confirm.addEventListener('click', () => this.finish(true));
    window.setTimeout(() => cancel.focus(), 0);
  }
}

export type WritingExportFormat = 'pdf' | 'markdown';
export type WritingExportScope = 'sheet' | 'project';
export interface WritingExportRequest {
  format: WritingExportFormat;
  scope: WritingExportScope;
}

class ExportFormatPromptModal extends PromiseModal<WritingExportRequest> {
  private exportScope: WritingExportScope = 'sheet';

  constructor(
    app: App,
    resolve: (value: WritingExportRequest | null) => void,
    private readonly t: Translator,
    private readonly projectAvailable: boolean,
  ) {
    super(app, resolve);
  }

  onOpen(): void {
    this.titleEl.setText(this.t('导出', 'Export'));
    this.contentEl.addClass('manuscript-studio-modal', 'ms-export-format-modal');
    this.modalEl.addClass('ms-writer-dialog', 'ms-export-dialog');
    if (this.projectAvailable) {
      new Setting(this.contentEl)
        .setName(this.t('导出范围', 'Export scope'))
        .setDesc(this.t(
          '合并项目时不包含素材文稿。',
          'Project exports exclude material sheets.',
        ))
        .addDropdown((dropdown) => dropdown
          .addOption('sheet', this.t('当前文稿', 'Current Sheet'))
          .addOption('project', this.t('整个项目', 'Entire Project'))
          .setValue(this.exportScope)
          .onChange((value) => { this.exportScope = value === 'project' ? 'project' : 'sheet'; }));
    }
    new Setting(this.contentEl)
      .setName('Markdown')
      .setDesc(this.t('保存到文库。有本地图片或附件时会打包为 ZIP。', 'Save to your vault. Local images and attachments are included in a ZIP.'))
      .addButton(button => button
        .setButtonText(this.t('保存到文库', 'Save to vault'))
        .onClick(() => this.finish({ format: 'markdown', scope: this.exportScope })));
    if (Platform.isDesktopApp) new Setting(this.contentEl)
      .setName('PDF')
      .setDesc(this.t('在 Obsidian 中设置页面并保存。', 'Set up the page and save in Obsidian.'))
      .addButton(button => button
        .setButtonText(this.t('页面设置…', 'Page Setup…'))
        .onClick(() => this.finish({ format: 'pdf', scope: this.exportScope })));
  }
}

export function promptForProject(
  app: App,
  rootFolder: string,
  t: Translator = chineseOnly,
): Promise<ProjectPromptResult | null> {
  if (Platform.isPhone) {
    return new Promise((resolve) => new ProjectPromptModal(app, resolve, rootFolder, t).open());
  }
  /* Same split as New Group below, for the same reason: on the desktop, the
     dialog that creates a Project is the dialog that edits one. */
  return new Promise((resolve) => {
    let settled = false;
    const modal = new FolderAppearanceModal(
      app,
      t('未命名', 'Untitled'),
      { icon: 'book-closed', color: null },
      async (name, appearance, goalWords) => {
        settled = true;
        resolve({ name, goalWords, appearance });
      },
      t,
      true,
      {
        title: ['新建项目', 'New Project'],
        name: ['项目名称', 'Project name'],
        confirm: ['创建项目', 'Create Project'],
      },
      { label: ['项目目标字数', 'Project word goal'], placeholder: '80000', value: 0 },
    );
    const close = modal.onClose.bind(modal);
    modal.onClose = (): void => {
      close();
      if (!settled) resolve(null);
    };
    modal.open();
  });
}

export function promptForGroup(
  app: App,
  t: Translator = chineseOnly,
): Promise<GroupPromptResult | null> {
  return promptForGroupAppearance(app, t('新建组', 'New Group'), t('例如：第一部', 'For example: Part One'), t);
}

/** The same dialog under a caller-chosen heading — Notes groups and external
 *  folders name themselves differently but choose an appearance the same way. */
/**
 * The desktop had its own dialog for Add Group and was using the iOS one:
 * creating went through the iOS panel while editing went through the desktop
 * dialog.
 *
 * The mix was the bug. The inline appearance band came in for the
 * PHONE, where the reference asks for the appearance while you name the thing;
 * it went to both surfaces and left the desktop creating a group through an
 * iOS sheet and editing one through the desktop dialog.
 *
 * The desktop creates through the same dialog it edits through — the one with
 * the name row, the colour band and the three icon wells behind "…". Only the
 * title and the confirm button differ, which is what a create is. The phone
 * keeps its sheet.
 */
export function promptForGroupAppearance(
  app: App,
  heading: string,
  placeholder: string,
  t: Translator = chineseOnly,
): Promise<GroupPromptResult | null> {
  if (Platform.isPhone) {
    return new Promise((resolve) => new GroupPromptModal(app, resolve, heading, placeholder, t).open());
  }
  return new Promise((resolve) => {
    let settled = false;
    const modal = new FolderAppearanceModal(
      app,
      t('未命名', 'Untitled'),
      { icon: 'files', color: null },
      async (name, appearance) => {
        settled = true;
        resolve({ name, appearance });
      },
      t,
      true,
      /* `heading` reaches here already translated, so both halves are it. */
      { title: [heading, heading], name: ['组名称', 'Group name'], confirm: ['创建', 'Create'] },
    );
    // Ensure cancellation also settles the caller's promise.
    const close = modal.onClose.bind(modal);
    modal.onClose = (): void => {
      close();
      if (!settled) resolve(null);
    };
    modal.open();
  });
}

export function promptForName(
  app: App,
  heading: string,
  placeholder: string,
  t: Translator = chineseOnly,
  prefill = false,
): Promise<string | null> {
  return new Promise((resolve) => new NamePromptModal(app, resolve, heading, placeholder, t, prefill).open());
}

export function promptForGoal(
  app: App,
  current: number,
  heading = '文稿目标',
  t: Translator = chineseOnly,
): Promise<number | null> {
  return new Promise((resolve) => new GoalPromptModal(app, resolve, current, heading, t).open());
}

export function promptForDateTime(
  app: App,
  current: number,
  heading = '调整创建日期',
  t: Translator = chineseOnly,
): Promise<number | null> {
  return new Promise((resolve) => new DateTimePromptModal(app, resolve, current, heading, t).open());
}

export function promptForKeywords(
  app: App,
  current: string[],
  t: Translator = chineseOnly,
  suggestions: string[] = [],
): Promise<string[] | null> {
  return new Promise((resolve) => new KeywordsPromptModal(app, resolve, current, t, suggestions).open());
}

export function promptForExportFormat(
  app: App,
  t: Translator = chineseOnly,
  projectAvailable = false,
): Promise<WritingExportRequest | null> {
  return new Promise((resolve) => new ExportFormatPromptModal(app, resolve, t, projectAvailable).open());
}

export function promptForConfirmation(
  app: App,
  heading: string,
  message: string,
  confirmLabel: string,
  t: Translator = chineseOnly,
  tone: 'warning' | 'primary' = 'warning',
  more?: {label:string; text:string},
): Promise<boolean> {
  return new Promise((resolve) => new ConfirmationPromptModal(
    app,
    (value) => resolve(value === true),
    heading,
    message,
    confirmLabel,
    t,
    tone,more,
  ).open());
}

function parseKeywords(value: string): string[] {
  return [...new Set(value
    .split(/[,\n]/u)
    .map((keyword) => keyword.trim().replace(/^#+/u, ''))
    .filter(Boolean))];
}

function localDateTimeValue(timestamp: number): string {
  const date = new Date(Number.isFinite(timestamp) && timestamp > 0 ? timestamp : Date.now());
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}
