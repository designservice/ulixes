import { watchSettingsHeader } from './modals/phone-host';
import { nativePhoneUI } from './views/phone-menu';
import { reservedChoice, overlaps as pathsOverlap } from './library-paths';
import { PrivateSuggestModal as SuggestModal } from './private-modal';
import { isCompositionKey } from './ime';
import { privacyLockLabel } from './password-copy';
import { obsidianTouchIcon } from './obsidian-touch';
import { userMessage } from './user-message';
import { setIcon, App, Notice, Platform, PluginSettingTab, Setting, TFolder, type DropdownComponent, type ToggleComponent, normalizePath } from 'obsidian';
import type ManuscriptStudioPlugin from './main';
import { numberedName, themeNameKey, themeNameLimit } from './themes/ulysses-theme';
import { renderThemeSamples, themeDraft } from './modals/theme-import';
import { createDetachedEl, workspaceDocument } from './windows';
import { promptForConfirmation } from './modals/prompts';
import { createWriterId, parseGoalInput } from './utils';
import type { ManuscriptStudioSettings } from './types';
import { historyLimits, historyMinutes } from './sheet-history';

// The illustration is non-interactive. The adjacent text gives the full instructions.
function appLockGuide(parent: HTMLElement, ios: boolean, t: (zh: string, en: string) => string): void {
  const diagram = parent.createDiv({cls:'ms-app-lock-guide', attr:{'aria-hidden':'true'}});
  const first = diagram.createDiv({cls:'ms-app-lock-origin'});
  const tile = first.createDiv({cls:'ms-app-lock-icon'});
  if (ios) {
    tile.createEl('img', {attr:{alt:'', src:obsidianTouchIcon}});
    setIcon(tile.createSpan({cls:'ms-app-lock-press'}), 'pointer');
  } else setIcon(tile, 'settings');
  first.createSpan({text:ios ? 'Obsidian' : t('设置', 'Settings')});
  setIcon(diagram.createSpan({cls:'ms-app-lock-arrow'}), 'arrow-right');
  const menu = diagram.createDiv({cls:'ms-app-lock-menu'});
  menu.createDiv({cls:'ms-app-lock-line'});
  const choice = menu.createDiv({cls:'ms-app-lock-choice'});
  setIcon(choice.createSpan(), ios ? 'scan-face' : 'search');
  choice.createSpan({text:ios ? t('需要面容 ID','Require Face ID') : t('应用锁','App lock')});
  menu.createDiv({cls:'ms-app-lock-line'});
}

// Scroll the tab alone. scrollIntoView can also move the enclosing modal.
export function revealSettingsSection(section: 'library' | 'general' | 'writing' | 'privacy', root: ParentNode = workspaceDocument()): void {
  const heading = root.querySelector<HTMLElement>('.manuscript-studio-settings [data-ms-settings="' + section + '"]');
  if (!heading) return;
  const panel = heading.closest<HTMLElement>('.vertical-tab-content')
    ?? heading.closest<HTMLElement>('.manuscript-studio-settings');
  if (!panel) return;
  const view = panel.ownerDocument?.defaultView ?? window;
  const header = parseFloat(view.getComputedStyle(panel).paddingTop) || 0;
  const offset = header + Math.min(88, Math.max(0,panel.clientHeight - header) * .14);
  panel.scrollTop = Math.max(0, panel.scrollTop + heading.getBoundingClientRect().top
    - panel.getBoundingClientRect().top - offset);
  heading.classList.add('ms-settings-arrival');
  view.setTimeout(() => heading.classList.remove('ms-settings-arrival'), 1800);
}

// A row without a description centers its label beside the control. All
// descriptions (including the live ones) are populated during the render.
function alignSettingLabel(info: HTMLElement) {
  info.classList?.toggle('ms-label-only', !info.querySelector?.('.setting-item-description:not(:empty)'));
}

// ToggleComponent.setValue can synchronously fire onChange. A rollback,
// refresh or incoming setting must never be interpreted as a user gesture.
const reflecting = new WeakSet<object>();
function reflect<T>(control: {setValue(value: T): unknown; getValue?(): T}, value: T): void {
  if (control.getValue?.() === value) return;
  reflecting.add(control);
  try { control.setValue(value); } finally { reflecting.delete(control); }
}

export function historySize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let index = 0;
  while (bytes >= 1000 && index < units.length - 1) { bytes /= 1000; index++; }
  return Number(bytes.toFixed(index && bytes < 100 ? 1 : 0)) + ' ' + units[index];
}

type NumericMenu = {
  current: number;
  presets: number[];
  min: number;
  max: number;
  unit: string;
  initial?: number;
  format: (n: number) => string;
  save: (value: number) => Promise<boolean>;
};

// Keep the saved value even if it came from the previous slider or text field.
function numericMenu(dropdown: DropdownComponent, t: (zh: string, en: string) => string, config: NumericMenu): void {
  const { min, max, format, presets, unit } = config;
  const choices = new Set([...presets, config.current]);
  for (const n of [...choices].sort((a, b) => a - b)) dropdown.addOption(String(n), format(n));
  dropdown.addOption('custom', t('自定义…', 'Custom…'));
  const commit = async (n: number) => {
    const prior = config.current;
    config.current = n;
    if (!await config.save(n) && config.current === n) {
      config.current = prior;
      reflect(dropdown, String(prior));
    }
  };
  dropdown.setValue(String(config.current)).onChange(async value => {
    if (reflecting.has(dropdown)) return;
    if (value !== 'custom') return commit(Number(value));
    reflect(dropdown, String(config.current));
    const select = dropdown.selectEl;
    editNumber(select, config.current || config.initial || 5, min, max, unit, t, n => {
      if (n === config.current) return;
      if (!choices.has(n)) {
        choices.add(n);
        const option = createDetachedEl(select.ownerDocument, 'option');
        option.value = String(n);
        option.text = format(n);
        const index = Array.from(select.options).findIndex(o => o.value === 'custom' || Number(o.value) > n);
        select.add(option, index);
      }
      reflect(dropdown, String(n));
      void commit(n);
    });
  });
}

// Commit only a complete number. Empty input must never turn off locking.
function editNumber(select: HTMLSelectElement, current: number, min: number, max: number,
  unit: string, t: (zh: string, en: string) => string, save: (value: number) => void): void {
  const input = createDetachedEl(select.ownerDocument, 'input');
  const goal = max === Number.MAX_SAFE_INTEGER;
  input.type = goal ? 'text' : 'number';
  input.inputMode = 'numeric';
  input.min = String(min);
  input.max = String(max);
  input.value = String(current);
  input.setAttribute('aria-label', max === Number.MAX_SAFE_INTEGER ? unit : `${unit} (${min}–${max})`);
  const label = createDetachedEl(select.ownerDocument, 'label');
  label.className = 'ms-setting-number';
  label.append(input, unit);
  select.replaceWith(label);
  let cancel = false;
  input.addEventListener('keydown', event => {
    if (isCompositionKey(event)) return;
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    cancel = event.key === 'Escape';
    input.blur();
  });
  input.addEventListener('blur', () => {
    const n = goal ? parseGoalInput(input.value) : input.valueAsNumber;
    label.replaceWith(select);
    if (cancel) return;
    if (n === null || !Number.isSafeInteger(n) || n < min || n > max) {
      new Notice(max === Number.MAX_SAFE_INTEGER ? t('请输入正整数。', 'Enter a positive whole number.') : t(`请输入 ${min} 到 ${max} 之间的整数。`, `Enter a whole number from ${min} to ${max}.`));
      return;
    }
    save(n);
  }, { once: true });
  input.focus();
  input.select();
}

export class ManuscriptStudioSettingTab extends PluginSettingTab {
  private importSession?: { close(): void };
  private historyScan?: AbortController;
  private expandInstallGuide?: () => void;
  private pendingSection?: 'library' | 'general' | 'writing' | 'privacy' | 'touch' | 'history';

  // Desktop settings may open in a separate window, after openTabById returns.
  reveal(section?: 'library' | 'general' | 'writing' | 'privacy' | 'touch' | 'history'): void {
    if (this.filePage) this.renderOverview();
    this.pendingSection = section;
    if (section && this.containerEl?.isConnected) this.revealWhenVisible();
  }

  private revealWhenVisible(): void {
    const section = this.pendingSection;
    if (!section) return;
    const panel = this.containerEl;
    (panel.ownerDocument.defaultView ?? window).requestAnimationFrame(() => {
      if (this.pendingSection !== section || !panel.isConnected || !panel.clientHeight) return;
      this.pendingSection = undefined;
      if (section === 'history') {
        if (!this.plugin.lock?.isLocked?.()) this.openHistoryPreferences((zh,en) => this.plugin.t(zh,en));
        return;
      }
      if (section === 'touch') this.expandInstallGuide?.();
      revealSettingsSection(section === 'touch' ? 'privacy' : section, panel);
    });
  }
  private stopHeader?: () => void;
  private stopDetailBack?: () => void;
  private stopPolicy?: () => void;
  private stopHistoryStatus?: () => void;

  constructor(app: App, private readonly plugin: ManuscriptStudioPlugin) {
    super(app, plugin);
    this.plugin.register(() => this.leavePage());
  }

  private leavePage(): void {
    this.stopHeader?.();
    this.stopHeader = undefined;
    this.refreshTheme = undefined;
    this.stopDetailBack?.();
    this.stopDetailBack = undefined;
    this.importSession?.close();
    this.importSession = undefined;
    this.historyScan?.abort();
    this.historyScan = undefined;
    this.stopHistoryStatus?.();
    this.stopHistoryStatus = undefined;
    this.stopPolicy?.();
    this.stopPolicy = undefined;
  }

  hide(): void {
    this.expandInstallGuide = undefined;
    this.plugin.lock.onTouchStatusChange = undefined;
    this.plugin.lock?.dismissSettings(this.containerEl.ownerDocument);
    this.leavePage();
    super.hide();
  }

  private async saveValue<K extends keyof ManuscriptStudioSettings>(
    key: K, value: ManuscriptStudioSettings[K],
  ): Promise<boolean> {
    if (this.plugin.lock?.isLocked?.()) return false;
    const settings = this.plugin.settings;
    const previous = settings[key];
    settings[key] = value;
    try {
      await this.plugin.saveSettings();
      return true;
    } catch {
      if (settings[key] === value) settings[key] = previous;
      new Notice(this.plugin.t('未能保存设置，请重试。', 'Could not save this setting. Try again.'));
      return false;
    }
  }

  // Native headings belong above the card. Redraws after a subpage use
  // the same groups and the same row callbacks as Obsidian's initial render.
  renderOverview(): void {
    this.containerEl.empty();
    for (const group of this.getSettingDefinitions()) {
      const wrapper = this.containerEl.createDiv({cls:'setting-group'});
      new Setting(wrapper).setName(group.heading).setHeading();
      const listEl = wrapper.createDiv({cls:'setting-items'});
      for (const item of group.items) item.render(new Setting(listEl).setName(item.name), {listEl});
    }
  }

  getSettingDefinitions() {
    const t = (zh: string, en: string) => this.plugin.t(zh, en);
    type Host = {listEl: HTMLElement};
    type Row = {name: string; aliases: string[]; render: (setting: Setting, group: Host) => void};
    const groups: {type: 'group'; heading: string; items: Row[]}[] = [];
    let items: Row[] = [];
    let section: 'general' | 'writing' | 'privacy' | 'library' = 'general';
    const group = (id: typeof section, heading: string) => {
      section = id;
      items = [];
      groups.push({type:'group',heading,items});
    };
    const { containerEl } = this;
    const row = (name: string, render: Row['render'], aliases: string[] = []) => {
      const first = !items.length;
      const id = section;
      items.push({ name, aliases, render: (setting, host) => {
        this.plugin.lock?.watchSettingsPanel?.(containerEl);
        if (first) {
          const wrapper = host.listEl.parentElement;
          const heading = wrapper?.querySelector('.setting-item-heading') ?? wrapper;
          heading?.setAttribute('data-ms-settings',id);
          if (id === 'general') {
            this.filePage = false;
            this.leavePage();
            containerEl.addClass('manuscript-studio-settings');
            // Wait for Obsidian to finish making this the active settings tab.
            queueMicrotask(() => {
              if (containerEl.isConnected && containerEl.clientHeight && this.containerEl === containerEl) {
                this.plugin.recheckEntryTheme();
              }
            });
            if (Platform.isPhone) this.stopHeader = watchSettingsHeader(containerEl);
          }
          if (id === 'privacy' && containerEl.ownerDocument !== workspaceDocument(this.app?.workspace) && containerEl.ownerDocument?.defaultView) {
            this.plugin.lock.watchSettings(containerEl.ownerDocument);
          }
        }
        render(setting,host);
        if (setting.infoEl) alignSettingLabel(setting.infoEl);
        if (id === 'library') this.revealWhenVisible();
      }});
    };
    group('general',t('通用','General'));
    row(t('语言', 'Language'), setting => {
      setting.settingEl.addClass('ms-choice-row');
      setting
        .addDropdown((dropdown) => dropdown
          .addOption('auto', t('跟随 Obsidian', 'Match Obsidian'))
          .addOption('zh-CN', '中文')
          .addOption('en', 'English')
          .setValue(this.plugin.settings.language)
          .onChange(async (value) => {
            if (reflecting.has(dropdown)) return;
            if (!await this.saveValue('language', value === 'zh-CN' || value === 'en' ? value : 'auto')) {
              reflect(dropdown, this.plugin.settings.language);
              return;
            }
            this.plugin.refreshCommandNames?.();
            if (!this.filePage && containerEl.isConnected) {
              this.update?.();
              this.renderOverview();
            }
            await this.plugin.refreshLibraryViews();
          }));
    });
    row(t('显示项目文稿', 'Show project sheets'), setting => {
      setting
        .setDesc(t(
          '在「全部」「最近 7 天」「最爱」及过滤器中显示未归档项目的文稿。',
          'Includes active projects in All, Last 7 Days, Favorites and library filters.',
        ))
        .addToggle(toggle => toggle.setValue(this.plugin.settings.includeProjectsInGlobalFilters)
          .onChange(async value => {
            if (reflecting.has(toggle)) return;
            if (!await this.saveValue('includeProjectsInGlobalFilters', value)) {
              reflect(toggle, this.plugin.settings.includeProjectsInGlobalFilters === true);
              return;
            }
            await this.plugin.refreshLibraryViews();
          }));
    }, ['在文库列表中显示项目文稿','Include project sheets in library lists']);
    row(t('显示已归档的项目', 'Show archived projects'), setting => {
      setting
        .addToggle(toggle => toggle.setValue(this.plugin.settings.showArchivedProjects)
          .onChange(async value => {
            if (reflecting.has(toggle)) return;
            if (!await this.saveValue('showArchivedProjects', value)) {
              reflect(toggle, this.plugin.settings.showArchivedProjects);
              return;
            }
            await this.plugin.refreshLibraryViews();
          }));
    });
    row(t('显示素材文稿', 'Show material sheets'), setting => {
      setting
        .setDesc(t(
          '素材不计入项目字数或合并稿。',
          'Excluded from project totals and compiled drafts.',
        ))
        .addToggle((toggle) => toggle
          .setValue(this.plugin.settings.showMaterialsInLibrary)
          .onChange(async (value) => {
            if (reflecting.has(toggle)) return;
            if (!await this.saveValue('showMaterialsInLibrary', value)) {
              reflect(toggle, this.plugin.settings.showMaterialsInLibrary === true);
              return;
            }
            await this.plugin.refreshLibraryViews();
          }));
    });
    if (Platform.isDesktopApp && !Platform.isMobile && !Platform.isPhone) {
      row(t('启动时恢复写作布局', 'Restore writing layout on startup'), setting => {
        setting.setDesc(t('上次保留了文库或文稿列表时，重新打开文稿，保留普通笔记标签。仅在这台电脑生效。',
          'When the library or sheet list was open, return to a sheet and keep ordinary notes in their tabs. This computer only.'))
          .addToggle(toggle => toggle.setValue(this.plugin.restoreDesktopWriting)
            .onChange(value => this.plugin.setRestoreDesktopWriting(value)));
      });
      row(t('恢复默认布局', 'Restore default layout'), setting => {
        setting
          .setDesc(t(
            '恢复四栏，保留当前文稿，关闭多余的未固定文稿分栏。',
            'Restore four panes. Keep this sheet and close extra unpinned sheet panes.',
          ))
          .addButton(button => button.setButtonText(t('恢复', 'Restore')).onClick(async () => {
            button.setDisabled(true);
            try {
              await this.plugin.restoreWritingLayout();
              (this.app as App & { setting?: { close?(): void } }).setting?.close?.();
            } catch (error) {
              new Notice(t('无法恢复布局。', 'Could not restore the layout. ') + userMessage(error, t));
            } finally {
              button.setDisabled(false);
            }
          }));
      });
    }
    group('writing',t('写作','Writing'));
    row(t('编辑器主题', 'Editor theme'), setting => {
      const selectedTheme = () => this.plugin.settings.importedThemes
        .find(theme => theme.id === this.plugin.settings.editorTheme);
      const themeInput = createDetachedEl(containerEl.ownerDocument, 'input');
      themeInput.type = 'file';
      // iOS can identify an unregistered .ultheme as generic binary data.
      themeInput.accept = Platform.isIosApp
        ? '.ultheme,application/zip,application/octet-stream'
        : '.ultheme,application/zip';
      themeInput.addClass('ms-visually-hidden');
      themeInput.addEventListener('change', () => {
        const file = themeInput.files?.[0];
        if (!file) return;
        themeInput.value = '';
        if (!/\.(ultheme|zip)$/i.test(file.name) || /^(image|video)\//i.test(file.type)) {
          new Notice(t('请选择 .ultheme 主题文件。', 'Choose a .ultheme file.'));
          return;
        }
        void this.plugin.importUlyssesTheme(file);
      });
      setting.settingEl.append(themeInput);

      const name = selectedTheme()?.displayName ?? (this.plugin.settings.editorTheme === 'simple' ? 'Simple' : 'Freestraction');
      const editorTheme = setting.addButton(button => {
        button.setButtonText(name).onClick(() => this.displayTheme(t));
        button.buttonEl.addClass('ms-theme-open');
        button.buttonEl.setAttribute('aria-label', t('选择主题：','Choose theme: ') + name);
        setIcon(button.buttonEl.createSpan({attr:{'aria-hidden':'true'}}), 'chevron-right');
      });
      editorTheme.settingEl.addClass('ms-theme-setting', 'ms-choice-row');
      // On macOS Settings can live in a different window from the workspace.
      if (!Platform.isMobile && containerEl.ownerDocument !== workspaceDocument(this.app?.workspace)) {
        editorTheme.settingEl.addEventListener('dragover', event => {
          if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
        });
        editorTheme.settingEl.addEventListener('drop', event => this.plugin.handleThemeDrop(event), true);
      }
      const description = editorTheme.descEl;
      description.addClass('ms-theme-links');
      // On phones the links occupy the full second row. Keep their tab order
      // ahead of the theme button and leave the host's name wrapper intact.
      if (Platform.isPhone) editorTheme.settingEl.insertBefore(description, editorTheme.controlEl);
      const importHint = Platform.isMobile ? t('选择 .ultheme 主题文件','Choose a .ultheme file')
        : t('选择或拖入 .ultheme 主题文件','Choose or drop a .ultheme file');
      const pickTheme = description.createEl('button', {cls:'ms-theme-pick', text:t('导入主题…','Import…'),
        attr:{type:'button',title:importHint,'aria-label':importHint}});
      pickTheme.addEventListener('click', () => themeInput.click());
      description.createEl('a', {text: t('浏览主题 ↗','Browse themes ↗'),
        attr: {href:'https://styles.ulysses.app/themes', target:'_blank', rel:'noopener noreferrer'}});
    }, ['.ultheme', '编辑器主题', 'Editor theme']);
    row(t('新文稿字数目标', 'New sheet word goal'), setting => {
      setting.settingEl.addClass('ms-choice-row');
      if (Platform.isPhone) setting.settingEl.addClass('ms-writing-choice');
      setting
        .addDropdown(dropdown => numericMenu(dropdown, t, {
          current: this.plugin.settings.defaultGoalWords,
          presets: [0, 500, 1000, 2000, 5000],
          min: 1, max: Number.MAX_SAFE_INTEGER, unit: t('字', 'words'), initial: 1000,
          format: n => n ? n.toLocaleString('en-US') : t('无', 'None'),
          save: goal => this.saveValue('defaultGoalWords', goal),
        }));
    }, ['默认字数目标','Default word goal']);
    const typography = <K extends 'writingFont' | 'writingSpacing'>(key:K, label:string,
      choices: [NonNullable<ManuscriptStudioSettings[K]>,string][]) => {
      row(label, setting => {
        setting.settingEl.addClass('ms-choice-row');
        if (Platform.isPhone) setting.settingEl.addClass('ms-writing-choice');
        setting.addDropdown(menu => {
          for (const [id,name] of choices) menu.addOption(id,name);
          menu.setValue(this.plugin.settings[key] ?? 'default').onChange(async value => {
            if (reflecting.has(menu)) return;
            const option = choices.find(([id]) => id === value);
            if (!option || !await this.saveValue(key,option[0])) reflect(menu,this.plugin.settings[key] ?? 'default');
          });
        });
      });
    };
    typography('writingFont',t('正文字体','Text font'),[
      ['default',t('默认','Default')],['serif',t('衬线','Serif')],['sans',t('无衬线','Sans serif')],['mono',t('等宽','Monospaced')],
    ]);
    typography('writingSpacing',t('行距','Line spacing'),[
      ['compact',t('紧凑','Compact')],['default',t('默认','Default')],['loose',t('宽松','Relaxed')],
    ]);
    if (!Platform.isPhone) {
      row(t('专注模式正文宽度', 'Focus mode text width'), setting => {
        setting.settingEl.addClass('ms-choice-row');
        setting
          .addDropdown(dropdown => numericMenu(dropdown, t, {
            current: this.plugin.settings.focusLineWidth,
            presets: [560, 640, 760, 880, 980],
            min: 560, max: 980, unit: 'px',
            format: n => `${n} px`,
            save: width => this.saveValue('focusLineWidth', width),
          }));
      });
    }
    group('privacy',t(...privacyLockLabel));
    const mobileLock = Platform.isIosApp || Platform.isMobile;
    if (mobileLock) {
      row(t('系统级 App 锁（推荐）', 'System app lock (recommended)'), setting => {
        const guide = setting;
        const summary = t('锁定整个 Obsidian，保护所有文库。', 'Lock Obsidian to protect all libraries.');
        const system = Platform.isTablet ? 'iPadOS 18' : 'iOS 18';
        const steps = Platform.isIosApp
          ? t(`在主屏幕长按 Obsidian，选择「需要面容 ID」「需要触控 ID」或「需要密码」。适用于 ${system} 及以上版本。`,
            `On ${system} or later, touch and hold Obsidian on the Home Screen. Tap Require Face ID, Touch ID, or Passcode.`)
          : t('在系统设置中搜索「应用锁」。如果设备支持，请为 Obsidian 开启。',
            'Search for App lock in device settings. If available, turn it on for Obsidian.');
        guide.addButton(button => {
          let expanded = false;
          const render = () => {
            guide.setDesc(expanded ? steps : summary);
            if (expanded) appLockGuide(guide.descEl, Platform.isIosApp, t);
            button.setButtonText(expanded ? t('收起','Show less') : t('查看图解','View guide'));
            button.buttonEl.setAttribute('aria-expanded', String(expanded));
          };
          render();
          button.onClick(() => { expanded = !expanded; render(); });
        });
      });
    }
    const lock = this.plugin.lock;
    const refresh = () => {
      if (!this.filePage && containerEl.isConnected && this.containerEl === containerEl) this.renderOverview();
    };
    const macLock = Platform.isMacOS && Platform.isDesktopApp && !mobileLock;
    if (macLock) {
      row(t('触控 ID（推荐）', 'Touch ID (recommended)'), setting => {
        const touch = setting;
        const renderTouch = () => {
          this.expandInstallGuide = undefined;
          const status = lock.touchStatus();
          const enrolled = lock.touchEnabled();
          const hasPassword = lock.hasPassword();
          const owner = containerEl.ownerDocument;
          const fingerprint = t('用指纹解锁此文库。','Unlock this library with your fingerprint.');
          if (status === 'missing') {
            const intro = enrolled
              ? t('请重新安装 Ulixes Touch ID，恢复指纹解锁。','Reinstall Ulixes Touch ID to use your fingerprint again.')
              : t('触控 ID 需要单独安装扩展。也可使用文库密码。','Touch ID requires a separate add-on. You can also use a library password.');
            const steps = [
              t('点击上方链接，或在「设置 → 第三方插件」中搜索 Ulixes Touch ID。','Follow the link above or search for Ulixes Touch ID in Settings → Community plugins.'),
              t('点击「安装」，然后启用插件。','Select Install, then Enable.'),
            ];
            if (!enrolled) steps.push(t('回到「隐私锁」，开启触控 ID。','Return to Privacy Lock and turn on Touch ID.'));
            touch.setDesc(intro).addButton(button => {
              let expanded = false;
              const render = (show: boolean) => {
                expanded = show;
                touch.setDesc(intro);
                touch.descEl.createEl('br');
                touch.descEl.createEl('a', {
                  text: t('在社区插件中打开 Ulixes Touch ID','Open Ulixes Touch ID in Community plugins'),
                  cls: 'external-link', attr: {
                    href: 'obsidian://show-plugin?id=ulixes-touch-id',
                    target: '_blank', rel: 'noopener noreferrer',
                  },
                });
                if (show) {
                  const list = touch.descEl.createEl('ol');
                  for (const step of steps) list.createEl('li', {text:step});
                  touch.descEl.createEl('a', {
                    text: t('手动安装说明','Manual installation instructions'), cls: 'external-link',
                    attr: { href: 'https://github.com/designservice/ulixes-touch-id', target: '_blank', rel: 'noopener noreferrer' },
                  });
                }
                button.setButtonText(show ? t('收起','Show less') : t('安装指南','How to install'));
                button.buttonEl.setAttribute('aria-expanded', String(show));
              };
              render(false);
              this.expandInstallGuide = () => render(true);
              button.onClick(() => render(!expanded));
            });

          } else if (status === 'disabled') {
            if (lock.canEnableCompanion()) {
              touch.setDesc(enrolled
                ? t('Ulixes Touch ID 已停用。','Ulixes Touch ID is off.')
                : fingerprint);
              touch.addButton(button => button.setButtonText(enrolled ? t('恢复触控 ID','Restore Touch ID') : t('设置触控 ID','Set up Touch ID')).onClick(async () => {
                button.setDisabled(true);
                await lock.startTouchSetup(refresh, owner);
                if (button.buttonEl.isConnected) button.setDisabled(false);
              }));
            } else {
              touch.setDesc(t('请在「设置 → 第三方插件」开启 Ulixes Touch ID。','Turn on Ulixes Touch ID in Settings → Community plugins.'));
            }
          } else if (status === 'inactive') {
            touch.setDesc(t('Ulixes Touch ID 尚未就绪。请稍后再试。','Ulixes Touch ID isn’t ready yet. Try again shortly.'));
          } else if (!hasPassword && enrolled && lock.supportsMacLogin()) {
            touch.setDesc(status === 'ready'
              ? t('已开启。用指纹或 Mac 登录密码解锁。','On. Use Touch ID or your Mac login password.')
              : t('触控 ID 暂不可用。请用 Mac 登录密码解锁。','Touch ID is unavailable. Use your Mac login password.'));
            touch.addButton(button => button.setButtonText(t('关闭','Turn off')).onClick(() => lock.configure('revoke', refresh, owner)));
          } else if (status === 'unavailable') {
            touch.setDesc(t('触控 ID 暂不可用。请检查系统设置中的「触控 ID 与密码」。',
              'Touch ID is unavailable. Check Touch ID & Password in System Settings.'));
          } else if (!hasPassword) {
            if (lock.supportsMacLogin()) {
              touch.setDesc(t('用指纹或 Mac 登录密码解锁此文库。','Unlock this library with Touch ID or your Mac login password.'));
              touch.addButton(button => button.setButtonText(t('开启触控 ID','Turn on Touch ID'))
                .onClick(() => lock.startTouchSetup(refresh, owner)));
            } else {
              touch.setDesc(t('更新 Ulixes Touch ID 后，即可单独使用触控 ID。','Update Ulixes Touch ID to unlock without a library password.'));
            }
          } else if (enrolled) {
            touch.setDesc(t('已开启。用指纹或文库密码解锁。','On. Use Touch ID or your library password.'));
          } else {
            touch.setDesc(fingerprint);
            touch.addButton(button => button.setButtonText(t('开启触控 ID','Turn on Touch ID'))
              .onClick(() => lock.configure('enroll', refresh, owner)));
          }
          // Even without the Mac plugin, users can choose password-only access.
          if (hasPassword && enrolled) {
            touch.addButton(button => button.setButtonText(status === 'ready' ? t('关闭','Turn off') : t('仅用密码','Use password only'))
              .onClick(() => lock.configure('revoke', refresh, owner)));
          }
        };
        renderTouch();
        lock.onTouchStatusChange = () => {
          if (touch.settingEl.isConnected) {
            touch.clear();
            renderTouch();
          }
        };
      });
    }
    row(t('文库密码锁', 'Library password lock'), setting => {
      const passwordLock = setting
        .setDesc(mobileLock
          ? lock.hasPassword()
            ? t('已开启。打开或切回 Obsidian 时需解锁。', 'On. Unlock when you open or return to Obsidian.')
            : t('打开或切回 Obsidian 时解锁。', 'Unlock when you open or return to Obsidian.')
          : lock.hasPassword()
            ? t('已开启。启动 Obsidian 时需解锁。', 'On. Unlock when Obsidian starts.')
            : macLock && lock.touchEnabled() ? t('可另设文库密码，作为备用解锁方式。','Add a library password as another way to unlock.')
            : t('启动 Obsidian 时解锁。', 'Unlock this library at startup.'));
      if (lock.hasPassword()) {
        passwordLock.addButton(button => button.setButtonText(t('更改密码', 'Change password')).onClick(() => lock.configure('change', refresh, containerEl.ownerDocument)))
          .addButton(button => button.setButtonText(t('关闭', 'Turn off')).onClick(() => {
            if (macLock && lock.touchEnabled() && !lock.supportsMacLogin()) {
              new Notice(t('请先更新并启用 Ulixes Touch ID，或关闭触控 ID。','Update and enable Ulixes Touch ID or turn off Touch ID first.'));
              return;
            }
            lock.configure('disable', refresh, containerEl.ownerDocument);
          }));
      } else {
        passwordLock.addButton(button => button.setButtonText(t('设置密码', 'Set password')).onClick(() => lock.configure('enable', refresh, containerEl.ownerDocument)));
      }
    }, ['密码锁', 'Password lock']);
    if (!Platform.isMobile && (lock.hasPassword() || (macLock && lock.touchEnabled()))) {
      row(t('离开后锁定', 'Lock after leaving'), setting => {
        setting.settingEl.addClass('ms-choice-row');
        setting
          .addDropdown(dropdown => numericMenu(dropdown, t, {
            current: lock.idleMinutes(),
            presets: [0, ...historyMinutes, 60],
            min: 1, max: 1440, unit: t('分钟', 'minutes'),
            format: n => n === 0 ? t('关闭', 'Off') : t(n + ' 分钟', n === 1 ? '1 minute' : n + ' minutes'),
            save: minutes => this.saveValue('lockIdleMinutes', minutes),
          }));
      });
    }
    group('library',t('文库','Library'));
    row(t('文库','Library'), (setting,host) => {
      const menu = setting.settingEl;
      menu.empty();
      menu.removeClass('setting-item');
      menu.addClass('ms-file-menu');
      host.listEl.append(menu);
      this.displayFileMenu(t, menu);
    }, ['导入', 'Import', 'Ulysses 文库备份', 'Ulysses Backup', '从 Ulysses 导入', 'Import from Ulysses',
      '导入文稿', 'Import Documents', '恢复原始日期', 'Restore Original Dates', '导入 Ulysses 文库', 'Import Ulysses Library', '文件夹与命名', 'Folders & Naming',
      '历史版本', 'Version History', '文稿版本', 'Sheet Versions', '版本历史', 'Versions', '文库修复', 'Library Repair',
      '整理未命名文稿', 'Name untitled sheets', '恢复导入文稿的原始日期', 'Restore original dates for imported sheets']);
    return groups;
  }

  private filePage = false;

  private detailPage(label: string, backLabel: string, render: (done: () => void) => void,
    focusTarget: () => HTMLElement | null | undefined): void {
    const panel = this.containerEl;
    const offset = panel.scrollTop;
    this.filePage = true;
    this.plugin.lock.onTouchStatusChange = undefined;
    this.expandInstallGuide = undefined;
    panel.empty();
    const header = panel.createDiv({cls:'ms-file-header'});
    const back = header.createEl('button', {cls:'ms-file-back',
      attr:{type:'button','aria-label':backLabel}});
    setIcon(back.createSpan({attr:{'aria-hidden':'true'}}), 'chevron-left');
    const heading = new Setting(header).setName(label).setHeading();
    heading.infoEl.addClass('ms-file-title-info');
    const title = heading.nameEl;
    title.addClass('ms-file-title');
    title.setAttribute('tabindex', '-1');
    title.setAttribute('role', 'heading');
    title.setAttribute('aria-level', '2');
    const done = () => {
      if (!back.isConnected) return;
      this.renderOverview();
      panel.scrollTop = offset;
      focusTarget()?.focus({preventScroll:true});
    };
    back.addEventListener('click', done);
    this.stopDetailBack?.();
    this.stopDetailBack = Platform.isPhone ? this.phoneDetailBack(back, done) : undefined;
    render(done);
    panel.querySelectorAll?.<HTMLElement>('.setting-item-info').forEach(alignSettingLabel);
    panel.scrollTop = 0;
    title.focus({preventScroll:true});
  }

  // Own one level of navigation only while our detail is mounted. Keep
  // the host's close button, vertical scrolling and nested dialogs native.
  private phoneDetailBack(back: HTMLElement, done: () => void): (() => void) | undefined {
    const panel = this.containerEl;
    // A native Settings screen owns its Back and edge gestures. Our
    // detail page still has its own explicit, local return button.
    if (nativePhoneUI(panel.ownerDocument)) return;
    const modal = panel.closest<HTMLElement>('.modal.mod-settings');
    if (!modal) return;
    const nativeBack = '.modal-header .modal-setting-back-button';
    const active = () => back.isConnected && modal.contains(panel) && !this.plugin.lock?.isLocked?.();
    const click = (event: MouseEvent) => {
      if (!active() || !modal.querySelector(nativeBack)?.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      done();
    };
    const headerBack = modal.querySelector<HTMLElement>(nativeBack);
    if (headerBack?.getClientRects().length) back.hidden = true;
    let swipe: Touch | undefined;
    const start = (event: TouchEvent) => {
      swipe = undefined;
      const el = event.target as HTMLElement;
      if (!active() || event.touches.length !== 1 || !panel.contains(el) ||
          el.closest('input,textarea,select,[contenteditable=true],[role=slider]')) return;
      swipe = event.touches[0];
    };
    const track = (event: TouchEvent) => {
      const first = swipe;
      if (!first) return;
      const end = event.type === 'touchend';
      const point = end ? event.changedTouches[0] : event.touches[0];
      if (!active() || !point || first.identifier !== point.identifier || event.touches.length !== (end ? 0 : 1)) {
        swipe = undefined;
        return;
      }
      const dx = point.clientX - first.clientX;
      const dy = Math.abs(point.clientY - first.clientY);
      if (end || dx < -8 || dy > Math.max(8,dx * 0.7)) swipe = undefined;
      if (dx < 10 || dy > dx * 0.7) return;
      if (event.cancelable) event.preventDefault();
      event.stopImmediatePropagation();
      if (end && dx >= 60) done();
    };
    const cancel = () => { swipe = undefined; };
    const controller = new AbortController();
    const options = {capture:true,signal:controller.signal};
    modal.addEventListener('click',click,options);
    modal.addEventListener('touchstart',start,{...options,passive:true});
    modal.addEventListener('touchmove',track,{...options,passive:false});
    modal.addEventListener('touchend',track,{...options,passive:false});
    modal.addEventListener('touchcancel',cancel,options);
    return () => controller.abort();
  }

  private refreshTheme?: () => void;

  refreshWritingSettings(): void {
    if (!this.containerEl?.isConnected || !this.containerEl.isShown()) return;
    if (this.filePage) this.refreshTheme?.();
    else if (!this.containerEl.querySelector('input:focus')) {
      const offset = this.containerEl.scrollTop;
      this.renderOverview();
      this.containerEl.scrollTop = offset;
    }
  }

  private displayTheme(t: (zh: string, en: string) => string): void {
    const panel = this.containerEl;
    const settings = this.plugin.settings;
    let current = settings.editorTheme;
    let enabled = settings.manuscriptLight;
    let imported = settings.importedThemes;
    const desktop = Platform.isDesktopApp && !Platform.isMobile;
    const label = t('编辑器主题','Editor theme');
    this.detailPage(label, t('返回写作设置','Back to Writing settings'), done => {
      const page = panel.createDiv({cls:'ms-theme-page'});
      const select = page.createEl('select',{cls:'dropdown ms-theme-select',attr:{'aria-label':label}});
      const nameArea = page.createDiv();
      const preview = page.createDiv({cls:'ms-theme-preview'});
      const hint = enabled ? undefined : page.createEl('p',{cls:'setting-item-description',
        text:t('选择主题将启用 Ulixes 排版。','Choosing a theme enables Ulixes layout styling.')});
      const actions = page.createDiv({cls:'ms-theme-actions'});
      if (Platform.isMobile) page.createEl('p', {
        cls:'setting-item-description ms-theme-customize-hint',
        text:t('配色可在 Mac 版 Ulixes 中调整。','Customize colors in Ulixes on Mac.'),
      });
      const builtin = (id:string) => id === 'simple' || id === 'freestraction';
      const options = () => {
        select.empty();
        const option = (id:string, name:string) => {
          const item = select.createEl('option',{text:name});
          item.value = id;
          return item;
        };
        // Make the last-used theme selectable even if layout styling is off.
        if (!enabled) {
          const placeholder = option('',t('选择主题…','Choose a theme…'));
          placeholder.disabled = placeholder.hidden = true;
        }
        option('freestraction','Freestraction');
        option('simple','Simple');
        for (const theme of imported) if (!builtin(theme.id)) option(theme.id,theme.displayName);
        select.value = enabled ? current : '';
      };
      let busy = false;
      const fresh = () => settings === this.plugin.settings && current === settings.editorTheme
        && enabled === settings.manuscriptLight && imported === settings.importedThemes;
      const available = () => page.isConnected && !this.plugin.lock?.isLocked?.();
      const setBusy = (value:boolean) => {
        busy = value;
        select.disabled = value;
        actions.inert = nameArea.inert = preview.inert = value;
      };
      type Theme = ReturnType<typeof themeDraft>;
      const draw = () => {
        select.hidden = false;
        nameArea.empty();
        actions.empty();
        preview.empty();
        if (hint) hint.hidden = enabled;
        const id = select.value || current;
        const theme = !builtin(id) ? imported.find(item => item.id === id) : undefined;
        renderThemeSamples(preview, theme ?? (id === 'simple' ? 'simple' : 'freestraction'), t);
        if (!select.value) return;
        if (theme) {
          const remove = actions.createEl('button',{cls:'ms-theme-remove',text:t('移除主题…','Remove theme…'),attr:{type:'button'}});
          remove.addEventListener('click', () => { void removeTheme(theme); });
        }
        if (desktop) {
          const edit = actions.createEl('button',{cls:'ms-theme-edit',text:t('自定义配色…','Customize colors…'),attr:{type:'button'}});
          edit.addEventListener('click', () => {
            if (busy || !available()) return;
            if (!fresh()) return done();
            try { customize(themeDraft(preview, current, imported)); }
            catch { new Notice(t('暂时无法调整此主题。','Could not edit this theme.')); }
          });
        }
      };
      const reload = () => {
        current = settings.editorTheme;
        imported = settings.importedThemes;
        enabled = settings.manuscriptLight;
        options();
        draw();
      };
      this.refreshTheme = () => {
        if (!page.isConnected || busy || fresh()) return;
        if (!select.hidden) reload();
        else if (actions.querySelector('.ms-theme-save-as')) {
          new Notice(t('其他设备更新了主题。可另存为新主题。','Themes changed on another device. You can save your edits as a new theme.'));
        }
      };
      const save = async (next:string, draft?:Theme) => {
        if (busy || !available()) return;
        if (!fresh()) return done();
        const themes = !draft ? imported : draft.id === current
          ? imported.map(item => item.id === current ? draft : item) : [...imported,draft];
        setBusy(true);
        if (!draft) draw();
        settings.importedThemes = themes;
        settings.manuscriptLight = true;
        const saved = await this.saveValue('editorTheme', next);
        setBusy(false);
        if (!saved) {
          if (settings.importedThemes === themes) settings.importedThemes = imported;
          if (settings.editorTheme === current) settings.manuscriptLight = enabled;
          if (!draft && available()) {
            select.value = enabled ? current : '';
            draw();
          }
          return;
        }
        current = next;
        enabled = true;
        imported = themes;
        if (!available()) return;
        if (!fresh()) return done();
        if (hint) hint.hidden = true;
        if (draft) { options(); draw(); }
        select.focus({preventScroll:true});
      };
      const removeTheme = async (theme:Theme) => {
        if (busy || !available() || builtin(theme.id) || current !== theme.id) return;
        if (!fresh()) return done();
        setBusy(true);
        try {
          const custom = theme.id.startsWith('ulixes-custom-');
          const chars=Array.from(theme.displayName.replace(/\s+/g,' ').trim());
          const name=chars.length>24 ? chars.slice(0,14).join('')+'…'+chars.slice(-6).join('') : chars.join('');
          const confirmed = await promptForConfirmation(this.app,
            t('移除主题？','Remove theme?'),
            t('「'+name+'」','“'+name+'”')+'\n'+(
            custom ? t('将从所有同步设备移除此主题，并切回 Freestraction。此配色无法恢复。',
              'This removes the theme from all synced devices and switches to Freestraction. These colors can’t be recovered.')
              : t('将从所有同步设备移除此主题，并切回 Freestraction。原主题文件会保留。',
                'This removes the theme from all synced devices and switches to Freestraction. The original file is kept.')),
            t('移除','Remove'),t);
          if (!confirmed || !available()) return;
          if (!fresh() || !imported.includes(theme)) return done();
          await this.plugin.removeImportedTheme(theme.id);
          if (!available() || settings !== this.plugin.settings) return;
          current = settings.editorTheme;
          imported = settings.importedThemes;
          options();
          draw();
        } catch {
          new Notice(t('无法移除主题，请重试。','Could not remove this theme. Try again.'));
        } finally { setBusy(false); }
      };
      const customize = (draft:Theme) => {
        select.hidden = true;
        preview.empty();
        actions.empty();
        const field = nameArea.createEl('label',{cls:'ms-theme-name'});
        const original = draft.id === current ? draft.id : undefined;
        const label = field.createSpan({text:original ? t('主题名称','Theme name') : t('新主题名称','New theme name')});
        const input = field.createEl('input',{type:'text'});
        input.value = draft.displayName;
        const error = nameArea.createDiv({cls:'ms-theme-name-error',attr:{role:'status'}});
        const cancel = actions.createEl('button',{cls:'ms-theme-edit',text:t('取消','Cancel'),attr:{type:'button'}});
        const copy = original ? actions.createEl('button',{cls:'ms-theme-save-as',
          text:t('另存为…','Save As…'),attr:{type:'button'}}) : undefined;
        const submit = actions.createEl('button',{cls:'mod-cta ms-theme-save',
          text:original ? t('保存','Save') : t('另存为','Save As'),attr:{type:'button'}});
        let copying = !original;
        let prior = '';
        let changed = false;
        const normalize = themeNameKey;
        const validate = () => {
          const names = new Set(['simple','freestraction',...settings.importedThemes
            .filter(item=>copying || item.id!==original).map(item=>normalize(item.displayName))]);
          const name = input.value.trim();
          error.textContent = !name ? t('请输入主题名称。','Enter a theme name.')
            : name.length > themeNameLimit ? t('主题名称不能超过 512 个字符。','Use 512 characters or fewer.')
            : names.has(normalize(name)) ? t('这个名称已被使用。','This name is already in use.') : '';
          submit.disabled = !!error.textContent || (!copying && !changed && name === draft.displayName);
        };
        input.addEventListener('input',validate);
        renderThemeSamples(preview,draft,t,()=>{changed=true;validate();});
        validate();
        copy?.addEventListener('click',()=>{
          if (busy || !available()) return;
          copying = true;
          prior = input.value;
          label.textContent = t('新主题名称','New theme name');
          copy.remove();
          submit.textContent = t('另存为','Save As');
          if (!prior.trim() || normalize(prior) === normalize(draft.displayName)) {
            const used = new Set(settings.importedThemes.map(item => normalize(item.displayName)));
            let i = 2;
            do { input.value = numberedName(draft.displayName,i++); } while (used.has(normalize(input.value)));
          }
          validate();
          input.focus();
          input.select();
        });
        cancel.addEventListener('click',()=>{
          if (busy) return;
          if (copy && copying) {
            copying = false;
            submit.before(copy);
            label.textContent = t('主题名称','Theme name');
            submit.textContent = t('保存','Save');
            input.value = prior;
            validate();
            input.focus();
          } else { reload(); select.focus(); }
        });
        submit.addEventListener('click',()=>{
          validate();
          if (busy || submit.disabled || !submit.isConnected || !available()) return;
          if (!fresh()) {
            if (!copying) {
              error.textContent = t('主题已更新，请另存为新主题。','This theme changed. Save your edits as a new theme.');
              return;
            }
            current = settings.editorTheme;
            enabled = settings.manuscriptLight;
            imported = settings.importedThemes;
          }
          const id = copying ? 'ulixes-custom-' + createWriterId() : draft.id;
          if (copying && imported.some(item => item.id === id)) return;
          void save(id,{...draft,id,displayName:input.value.trim()});
        });
        input.focus({preventScroll:true});
        input.select();
      };
      select.addEventListener('change', () => {
        const next = select.value;
        if (busy || !available() || select.hidden || (current === next && enabled)
          || !(builtin(next) || imported.some(item => item.id === next))) {
          select.value = enabled ? current : '';
          return;
        }
        void save(next);
      });
      options();
      draw();
    }, () => panel.querySelector<HTMLButtonElement>('.ms-theme-open'));
  }

  private displayFileMenu(t: (zh: string, en: string) => string, menu: HTMLElement): void {
    const panel = this.containerEl;
    const item = (label: string, action: () => void) => {
      const button = menu.createEl('button', {cls:'ms-file-link', attr:{type:'button'}});
      button.createSpan({text:label});
      setIcon(button.createSpan({attr:{'aria-hidden':'true'}}), 'chevron-right');
      button.addEventListener('click', action);
    };
    const page = (label: string, render: (done: () => void) => void) => item(label, () => {
      this.detailPage(label, t('返回文库设置','Back to Library settings'), render, () => {
        const links = panel.querySelectorAll<HTMLButtonElement>('.ms-file-link');
        return Array.from(links).find(link => link.textContent === label);
      });
    });
    page(t('导入', 'Import'), done => {
      const container = panel.createDiv({cls:'ms-import-page'});
      const report = (message: string) => {
        container.empty();
        container.createDiv({cls:'ms-file-issue', text:message, attr:{role:'alert'}});
        container.createEl('button', {text:t('重试','Retry')}).addEventListener('click', start);
      };
      const start = () => {
        try {
          this.importSession = this.plugin.openMigration(undefined, false, report, {
            container, done, renderPickerFooter: () => this.displayDateRepair(container, t),
          });
        } catch (error) {
          report(t('无法开始导入。', 'Could not start import. ') + userMessage(error, t));
        }
      };
      start();
    });
    page(t('文件夹与命名', 'Folders & Naming'), () => this.displayFoldersAndNaming(t));
    item(t('历史版本', 'Version History'), () => this.openHistoryPreferences(t));
  }

  private openHistoryPreferences(t: (zh: string, en: string) => string): void {
    const label = t('历史版本', 'Version History');
    this.detailPage(label, t('返回文库设置','Back to Library settings'), () => this.displayHistory(t),
      () => Array.from(this.containerEl.querySelectorAll<HTMLButtonElement>('.ms-file-link')).find(link => link.textContent === label));
  }

  private preferenceGroup(parent: HTMLElement): HTMLElement {
    return parent.createDiv({cls:'setting-group ms-preference-group'}).createDiv({cls:'setting-items'});
  }

  private displayFoldersAndNaming(t: (zh: string, en: string) => string): void {
    const folders = this.preferenceGroup(this.containerEl);
    for (const kind of ['projects', 'notes'] as const) {
      const projects = kind === 'projects';
      const title = projects ? t('项目文件夹', 'Projects folder') : t('笔记文件夹', 'Notes folder');
      const path = () => projects ? this.plugin.settings.rootFolder : this.plugin.settings.notesFolder;
      const row = new Setting(folders).setName(title).setDesc(path());
      row.settingEl.setAttribute('data-ms-folder-location','');
      row.addButton(button => button.setButtonText(t('选择…', 'Choose…')).onClick(() => {
        const picker = new LibraryFolderPicker(this.app, t, async next => {
          if (next === path()) return;
          const other = projects ? this.plugin.settings.notesFolder : this.plugin.settings.rootFolder;
          if (pathsOverlap(next, other)) {
            new Notice(t('项目和笔记文件夹不能相同或互相包含。', 'Projects and Notes folders cannot overlap.'));
            return;
          }
          if (!await promptForConfirmation(this.app, title,
            t(`改用「${next}」？已有文件会留在原处。`, `Use “${next}”? Existing files will stay in place.`),
            t('使用此文件夹', 'Use folder'), t, 'primary')) return;
          button.setDisabled(true);
          try { await this.plugin.setLibraryRoot(kind, next); }
          catch (error) { new Notice(t('切换文件夹失败。', 'Could not switch folders. ') + userMessage(error, t)); }
          finally { row.setDesc(path()); button.setDisabled(false); }
        }, this.plugin.settings);
        picker.setPlaceholder(title);
        picker.open();
      }));
    }

    const naming = this.preferenceGroup(this.containerEl);
    new Setting(naming)
      .setName(t('自动重命名导入的文稿', 'Auto-rename imported sheets'))
      .setDesc(t(
        '在笔记或项目中修改首个一级标题后，离开文稿时更新文件名。手动命名除外。',
        'After you change the first H1 in Notes or Projects, the file is renamed when you leave. Keeps custom filenames.',
      ))
      .addToggle(toggle => toggle
        .setValue(this.plugin.settings.followImportedTitles === true)
        .onChange(async value => {
          if (reflecting.has(toggle)) return;
          if (!await this.saveValue('followImportedTitles', value)) {
            reflect(toggle, this.plugin.settings.followImportedTitles === true);
            return;
          }
          this.plugin.refreshImportedTitleTracking();
        }));

    new Setting(naming)
      .setName(t('整理未命名文稿', 'Name untitled sheets'))
      .setDesc(t(
        '根据正文预览文件名，导入文稿除外。',
        'Preview names based on the text. Excludes imports.',
      ))
      .addButton(button => button
        .setButtonText(t('查看…', 'Review…'))
        .onClick(() => this.plugin.openSheetNames()));
  }

  private displayDateRepair(container: HTMLElement, t: (zh: string, en: string) => string): void {
    const dates = this.preferenceGroup(container);
    dates.addClass('ms-date-repair');
    new Setting(dates)
      .setName(t('恢复原始日期','Restore Original Dates'))
      .setDesc(t('覆盖导入文稿的创建和修改日期。','Overwrites creation and modification dates for imported documents.'))
      .addButton(button => button.setButtonText(t('恢复…', 'Restore…')).onClick(async () => {
        button.setDisabled(true);
        try { await this.plugin.restoreImportedUlyssesDates(); }
        catch (error) { new Notice(t('无法恢复原始日期。', 'Could not restore original dates. ') + userMessage(error, t)); }
        finally { button.setDisabled(false); }
      }));
  }

  private displayHistory(t: (zh: string, en: string) => string): void {
    const { history } = this.plugin;
    const root = this.containerEl.createDiv({cls:'ms-local-history'});
    const historySetting = (container: HTMLElement) => {
      const row = new Setting(container);
      row.settingEl.addClass('ms-version-setting');
      row.infoEl.addClass('ms-version-info');
      row.controlEl.addClass('ms-version-control');
      return row;
    };
    const el = root.createDiv({cls:'ms-history-group'});
    const error = () => new Notice(t('未能保存历史版本设置。', 'Could not save version history settings.'));
    let automatic: ToggleComponent;
    historySetting(el)
      .setName(t('自动保存本机版本', 'Auto-save local versions'))
      .setDesc(t(
        '停笔后更新本机版本，按下方间隔保留历史。',
        'Update the local draft when you pause. Keep versions at the interval below.',
      ))
      .addToggle(toggle => {
        automatic = toggle;
        toggle.setValue(history.automatic).onChange(enabled => {
          if (reflecting.has(toggle) || enabled === history.automatic) return;
          if (this.plugin.lock?.isLocked?.()) { reflect(toggle, history.automatic); return; }
          try { history.setAutomatic(enabled); updatePolicy(); }
          catch { reflect(toggle, history.automatic); error(); }
        });
      });

    const failure = historySetting(el)
      .setName(t('部分版本未保存', 'Some versions were not saved'))
      .setDesc(t('请检查本机空间后重试。', 'Check device storage and retry.'))
      .addButton(button => button.setButtonText(t('重试', 'Retry')).onClick(() => history.retry()));

    let confirming = false;
    let every: DropdownComponent, count: DropdownComponent;
    const interval = historySetting(el)
      .setName(t('保存间隔', 'Save every'))
      .addDropdown(dropdown => {
        every = dropdown;
        for (const n of historyMinutes) dropdown.addOption(String(n), t(n + ' 分钟', n === 1 ? '1 minute' : n + ' minutes'));
        dropdown.setValue(String(history.minutes)).onChange(value => {
          if (reflecting.has(dropdown) || Number(value) === history.minutes) return;
          if (this.plugin.lock?.isLocked?.()) { reflect(dropdown, String(history.minutes)); return; }
          try { history.setMinutes(Number(value)); }
          catch { reflect(dropdown, String(history.minutes)); error(); }
        });
      });
    const limit = historySetting(el)
      .setName(t('每篇保留', 'Keep per sheet'))
      .addDropdown(dropdown => {
        count = dropdown;
        for (const n of historyLimits) dropdown.addOption(String(n), t(n + ' 个自动版本', n + ' versions'));
        dropdown.setValue(String(history.limit)).onChange(async value => {
          if (reflecting.has(dropdown) || Number(value) === history.limit) return;
          if (this.plugin.lock?.isLocked?.()) { reflect(dropdown, String(history.limit)); return; }
          const previous = history.limit;
          const target = Number(value);
          if (confirming) { reflect(dropdown, String(previous)); return; }
          try {
            if (target < previous) {
              confirming = true;
              reflect(dropdown, String(previous));
              if (!await promptForConfirmation(this.app,t('减少保留的自动版本？','Keep fewer automatic versions?'),
                t(`下次自动保存时，每篇只保留最近 ${target} 个自动版本。手动版本和冲突稿不变。`,
                  `Starting with each sheet’s next auto-save, only the latest ${target} auto-saves will be kept. Manual saves and conflicts stay intact.`),
                t('减少保留数量','Keep fewer'),t) || this.plugin.lock?.isLocked() || !el.isConnected
                || history.limit !== previous || !history.automatic) return;
            }
            history.setLimit(target);
          }
          catch { reflect(dropdown, String(history.limit)); error(); }
          finally { confirming = false; }
        });
      });
    for (const row of [interval, limit]) {
      row.settingEl.addClass('ms-choice-row');
      row.settingEl.setAttribute('data-ms-version-policy','');
    }

    const updatePolicy = () => {
      failure.settingEl.hidden = !history.failureCount;
      reflect(automatic, history.automatic);
      reflect(every, String(history.minutes));
      reflect(count, String(history.limit));
      for (const row of [interval, limit]) row.settingEl.hidden = !history.automatic;
    };
    updatePolicy();
    this.stopPolicy = history.observe(updatePolicy);

    const sync = history.sync;
    if (sync) {
      const group = root.createDiv({cls:'ms-history-group ms-history-sharing'});
      const nextDevice = t('请在其他设备打开同一文库，进入 Ulixes → 历史版本，也开启「跨设备同步」。',
        'On your other devices, open the same vault and turn on Cross-Device Sync in Ulixes → Version History.');
      const share = historySetting(group).setName(t('跨设备同步','Cross-Device Sync'));
      share.addToggle(toggle=>{
        const refresh = () => {
          reflect(toggle,sync.active);
          share.setDesc(sync.issue
            ? t('部分版本尚未同步。本机版本已保留，请检查文库同步。','Some versions haven’t synced. Local copies are kept. Check vault sync.')
            : sync.active
              ? nextDevice
              : t('同步这台设备上已有和新保存的历史版本。','Sync existing and new versions on this device.'));
        };
        let asking = false;
        toggle.onChange(async enabled=>{
          if (reflecting.has(toggle) || enabled===sync.active || asking) return;
          asking = true;
          try {
            if (!enabled) { sync.disable(); history.clearAppendChecks(); return; }
            refresh();
            const epoch = this.plugin.privacyEpoch;
            const yes = await promptForConfirmation(this.app, t('开启历史版本同步？','Sync version history?'),
              t('已有和新保存的版本会自动同步，可能包括已删除的文稿。','Existing and new versions will sync automatically, including versions of deleted sheets.') + '\n\n' + nextDevice,
              t('开启同步','Enable sync'),t,'primary');
            if (yes && group.isConnected && epoch === this.plugin.privacyEpoch && !this.plugin.lock?.isLocked() && !sync.active) sync.enable();
          } catch { error(); }
          finally { asking = false; refresh(); }
        });
        const stop=this.stopPolicy;
        const unsubscribe=history.observe(refresh);
        this.stopPolicy=()=>{stop?.();unsubscribe();};
        refresh();
      });
      const info = group.createEl('details',{cls:'ms-sharing-info'});
      info.createEl('summary',{text:t('同步说明','How sync works')});
      info.createEl('p',{text:t('在需要同步的设备上分别开启此项，并使用同一种文库同步方式。',
        'Enable this on each device and use the same sync service for this vault.')});
      info.createEl('p',{text:t('只同步文稿正文，不含附件。关闭后，已同步的版本仍会保留。',
        'Only text is synced, without attachments. Turning sync off keeps versions already synced.')});
      const guide = (name: string, detail: string) => {
        const line = info.createEl('p');
        line.createEl('strong', {text:name});
        line.createSpan({text:detail});
      };
      guide('iCloud Drive', t('在各台设备上打开 iCloud Drive 中的同一文库。',
        'Open the same vault in iCloud Drive on each device.'));
      guide('Obsidian Sync', t('在各台设备的「设置 → 同步」中开启「同步所有其他类型」，再重启 Obsidian。',
        'On each device, turn on “Sync all other types” in Settings → Sync, then restart Obsidian.'));
      void sync.sync();
    }

    const actions = root.createDiv({cls:'ms-history-group ms-local-actions'});
    const action = (text: string) => actions.createEl('button',{text,attr:{type:'button'}});
    const exportButton = action(t('导出本机历史版本…','Export Local Versions…'));
    const clear = action(t('清除本机历史版本…','Clear Local Versions…'));
    const size = clear.createSpan({cls:'ms-local-size'});
    const retry = action(t('重新统计本机版本','Retry version count'));
    retry.hidden = true;
    exportButton.hidden = clear.hidden = true;
    const measure = async () => {
      if (!actions.isConnected || this.plugin.lock?.isLocked()) return;
      this.historyScan?.abort();
      const scan = this.historyScan = new AbortController();
      try {
        const { bytes, sheets, versions } = await history.usage(scan.signal);
        if (scan.signal.aborted || !actions.isConnected) return;
        retry.hidden = true;
        exportButton.hidden = clear.hidden = !versions;
        size.textContent = t(
          `${sheets} 篇文稿 · ${versions} 个版本 · 约 ${historySize(bytes)}`,
          `${sheets} ${sheets === 1 ? 'sheet' : 'sheets'} · ${versions} ${versions === 1 ? 'version' : 'versions'} · About ${historySize(bytes)}`);
      } catch {
        if (!scan.signal.aborted) {
          clear.hidden = true;
          retry.hidden = false;
        }
      }
    };
    retry.addEventListener('click', () => void measure());
    const exportAll = async () => {
      if (exportButton.disabled || this.plugin.lock?.isLocked()) return;
      exportButton.disabled = true;
      try { await this.plugin.exportHistory(); }
      finally { exportButton.disabled = false; }
    };
    exportButton.addEventListener('click', () => void exportAll());
    const clearAll = async () => {
      if (clear.disabled || clear.hidden || this.plugin.lock?.isLocked()) return;
      clear.disabled = true;
      try { await this.plugin.clearDeviceHistory(); }
      finally {
        clear.disabled = false;
        if (actions.isConnected) { updatePolicy(); await measure(); }
      }
    };
    clear.addEventListener('click', () => void clearAll());
    this.stopHistoryStatus = history.observeVersions(() => { if (!clear.disabled) void measure(); });
    void measure();
  }
}

export class LibraryFolderPicker extends SuggestModal<string> {
  private readonly folders: string[];
  private readonly keys: string[];
  private readonly existing: Set<string>;
  constructor(app: App, private readonly t: (zh: string, en: string) => string,
    private readonly choose: (path: string) => Promise<void>,
    private readonly roots?: { notesFolder: string; rootFolder: string }) {
    super(app);
    this.folders = app.vault.getAllFolders(false).map(folder => folder.path)
      .filter(path => !reservedChoice(path, roots)).sort();
    // The picker can search the whole vault. Fold paths once per opening,
    // retaining the original strings for display and case-sensitive lookup.
    this.keys = this.folders.map(path => path.toLowerCase());
    this.existing = new Set(this.folders);
  }
  getSuggestions(query: string): string[] {
    const raw = query.trim();
    if (!raw) return this.folders;
    const path = normalizePath(raw);
    const key = path.toLowerCase();
    const matches: string[] = [];
    let exact = false;
    this.keys.forEach((name, index) => {
      if (name === key) exact = true;
      if (name.includes(key)) matches.push(this.folders[index]!);
    });
    if (!reservedChoice(path, this.roots) && !raw.startsWith('/') && !raw.includes(':') && !raw.includes('\\')
      && path.split('/').every(part => part && !part.startsWith('.'))
      && !exact
      && !this.app.vault.getAbstractFileByPath(path)) matches.push(path);
    return matches;
  }
  renderSuggestion(path: string, el: HTMLElement): void {
    el.setText(this.existing.has(path) ? path : this.t(`使用新文件夹「${path}」`, `Use new folder “${path}”`));
  }
  onChooseSuggestion(path: string): void {
    if (reservedChoice(normalizePath(path), this.roots)) return;
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file && !(file instanceof TFolder)) return;
    void this.choose(path);
  }
}
