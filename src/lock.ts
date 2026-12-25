import { setModalPrivacy } from './private-modal';
import { workspaceDocument, watchPopouts } from './windows';
import startupStyles from './startup.css?raw';
import { passwordDescription, type LockMode as Mode } from './password-copy';
import { MacUnlock } from './mac-unlock';
import { Notice, Platform, setIcon, type Events } from 'obsidian';
import type ManuscriptStudioPlugin from './main';
import { macOnly, MacVerificationFailed, hintLimit, InvalidHint, LocalPassword } from './password';

// A window can disappear between enumeration and any DOM operation.
function isolated(action: () => void): void {
  try { action(); } catch { /* Continue protecting or releasing the other windows. */ }
}

function focused(doc: Document | undefined): boolean {
  try { return !!doc && !doc.defaultView?.closed && doc.hasFocus(); }
  catch { return false; }
}

const retiredKey = 'ulixes:retired-mac-lock-v1';
export class OdysseyLock {
  private readonly mac: MacUnlock;
  private updateTouch?: () => void;
  private autoPrompt = false;
  private readonly password: LocalPassword;
  private record: string | null = null;
  private setupRequired = false;
  private suspended = false;
  private locked = false;
  private dialog?: HTMLDialogElement;
  private readonly covers = new Map<Document, HTMLDialogElement>();
  private generation = 0;
  private settingsDoc?: Document;
  private settingsPanel?: HTMLElement;
  private restorePanel?: () => void;

  // Settings may be a separate document outside workspace.iterateAllLeaves.
  // Own only our tab, never the window or the native settings navigation.
  watchSettingsPanel(panel: HTMLElement): void {
    if (this.disposed) return;
    if (panel !== this.settingsPanel) {
      this.releasePanel();
      this.settingsPanel = panel;
    }
    this.updatePanel();
  }

  private releasePanel(): void {
    isolated(() => this.restorePanel?.());
    this.restorePanel = undefined;
    this.settingsPanel = undefined;
  }

  private updatePanel(): void {
    setModalPrivacy(this.plugin.app, !this.disposed && this.isLocked());
    const panel = this.settingsPanel;
    if (!panel) return;
    if (!this.isLocked() || this.disposed) {
      isolated(() => this.restorePanel?.());
      this.restorePanel = undefined;
    } else if (!this.restorePanel) {
      const inert = panel.inert;
      const block = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation(); };
      const events = ['click', 'change', 'input', 'drop', 'submit', 'keydown'];
      this.restorePanel = () => {
        for (const type of events) isolated(() => panel.removeEventListener(type, block, { capture: true }));
        isolated(() => panel.removeAttribute('data-ms-settings-locked'));
        panel.inert = inert;
      };
      isolated(() => panel.setAttribute('data-ms-settings-locked', ''));
      isolated(() => { panel.inert = true; });
      for (const type of events) isolated(() => panel.addEventListener(type, block, { capture: true }));
    }
  }
  private idle: number | undefined;
  private disposed = false;
  private readonly t: (zh: string, en: string) => string;

  private get mainDocument(): Document { return workspaceDocument(this.plugin.app?.workspace); }

  constructor(private readonly plugin: ManuscriptStudioPlugin) {
    this.mac = new MacUnlock(plugin.app);
    this.password = new LocalPassword(plugin.app);
    this.t = (zh, en) => plugin.t(zh, en);
  }

  onTouchStatusChange?: () => void;
  canEnableCompanion(): boolean { return this.mac.canEnable(); }
  private startingTouch = false;

  async startTouchSetup(refresh: () => void, owner: Document): Promise<void> {
    const record = this.record;
    const generation = this.generation;
    const current = () => !this.disposed && !this.isLocked() && !this.dialog && this.generation === generation
      && !!owner.defaultView && !owner.defaultView.closed && !owner.hidden && this.password.read() === record;
    if (this.startingTouch || !Platform.isMacOS || Platform.isMobile || !Platform.isDesktopApp) return;
    this.startingTouch = true;
    try {
      if (!current()) return;
      if (this.touchStatus() === 'disabled') {
        const started = await this.mac.enableCompanion();
        if (!current()) return;
        this.onTouchStatusChange?.();
        if (!started) {
          new Notice(this.t('请在「设置 → 第三方插件」开启 Ulixes Touch ID。', 'Turn on Ulixes Touch ID in Settings → Community plugins.'));
          return;
        }
      }
      if (!this.touchAvailable()) {
        new Notice(this.t('触控 ID 暂不可用，请检查 Mac 的触控 ID 设置。','Touch ID is unavailable. Check Touch ID settings on your Mac.'));
      } else if (!record) {
        if (!this.supportsMacLogin()) {
          new Notice(this.t('请先更新 Ulixes Touch ID。','Update Ulixes Touch ID first.'));
          return;
        }
        const saved = await this.password.update(null, '', null, current, '', {
          keepMacOnly:true, confirm:() => this.mac.confirm(true, this.t('zh','en') === 'zh', current, true),
        });
        if (saved) {
          this.record = this.password.read();
          this.protectPreview(this.enabled());
          this.mac.resetSuggestion();
          refresh();
        }
      } else if (this.touchEnabled()) {
        this.mac.resetSuggestion();
        new Notice(this.t('已恢复触控 ID 解锁。','Touch ID is back on.'));
      } else {
        this.configure('enroll', refresh, owner);
      }
    } catch (error) {
      if (error instanceof MacVerificationFailed || this.disposed) return;
      new Notice(this.t('无法开启触控 ID，请稍后再试。','Could not turn on Touch ID. Try again later.'));
    } finally {
      this.startingTouch = false;
    }
  }

  private suggestTouch(owner: Document): void {
    if (!Platform.isMacOS || !Platform.isDesktopApp || Platform.isMobile || Platform.isIosApp) return;
    const generation = this.generation;
    const current = () => generation === this.generation && !this.disposed && !this.isLocked() && !this.dialog;
    this.plugin.app.workspace.onLayoutReady(() => {
      if (!current() || !this.record || macOnly(this.record) || !owner.defaultView || owner.defaultView.closed) return;
      const action = this.mac.suggestion(this.record, this.plugin.manifest.version);
      if (!action) return;
      const t = this.t;
      const restore = action === 'restore';
      const install = action === 'install';
      const title = restore ? t('重新开启触控 ID？', 'Turn Touch ID back on?')
        : t('用触控 ID 解锁？', 'Unlock with Touch ID?');
      const dialog = owner.body.createEl('dialog', {
        cls:'ms-password-dialog ms-lock-overlay ms-password-panel ms-touch-suggestion',
        attr:{'aria-label':title, 'aria-describedby':'ulixes-touch-detail'},
      });
      this.dialog = dialog;
      setIcon(dialog.createDiv({cls:'ms-touch-icon',attr:{'aria-hidden':'true'}}), 'fingerprint');
      dialog.createEl('h2', {cls:'ms-lock-title', text:title});
      dialog.createDiv({cls:'ms-lock-hint',attr:{id:'ulixes-touch-detail'},text:install
        ? t('安装 Ulixes Touch ID 后，就能用指纹解锁文库。','Install Ulixes Touch ID to use your fingerprint instead of typing your password.')
        : t('下次可用指纹解锁文库，也可以继续使用密码。','Use your fingerprint next time. You can still use your password.')});
      const buttons = dialog.createDiv({cls:'ms-password-actions'});
      const later = buttons.createEl('button', {cls:'ms-lock-button',attr:{type:'button'}, text:t('暂不','Not now')});
      const accept = buttons.createEl('button', {cls:'ms-lock-button is-primary',attr:{type:'button'},text:install
        ? t('查看安装指南','How to install') : restore ? t('重新开启','Turn back on') : t('设置触控 ID','Set up Touch ID')});
      const dismiss = () => { if (this.dialog === dialog) this.close(); };
      later.addEventListener('click', dismiss);
      dialog.addEventListener('close', dismiss);
      accept.addEventListener('click', () => {
        if (this.dialog !== dialog || !dialog.open || this.generation !== generation || this.isLocked() || this.disposed) return;
        dismiss();
        if (install) this.plugin.openSettings('touch');
        else void this.startTouchSetup(() => this.onTouchStatusChange?.(), dialog.ownerDocument);
      });
      dialog.showModal();
      later.focus({preventScroll:true});
    });
  }
  touchStatus() { return this.mac.status(); }
  touchAvailable(): boolean { return !!this.mac.provider(); }
  supportsMacLogin(): boolean { return !!this.mac.provider(true); }
  touchEnabled(): boolean { return macOnly(this.record) || this.mac.enrolled(this.record); }
  hasPassword(): boolean { return this.record !== null && !macOnly(this.record); }
  enabled(): boolean { return this.setupRequired || this.record !== null; }
  idleMinutes(): number {
    const delay = this.plugin.settings?.lockIdleMinutes;
    return typeof delay === 'number' && Number.isInteger(delay) && delay >= 0 && delay <= 1440 ? delay : 5;
  }
  isLocked(): boolean { return this.suspended || this.locked; }

  private readonly popouts = new Set<Document>();
  private readonly clearIdle = () => window.clearTimeout(this.idle);
  private readonly scheduleIdle = () => {
    this.clearIdle();
    if (Platform.isMobile || this.disposed || !this.enabled() || this.isLocked()) return;
    const minutes = this.idleMinutes();
    if (minutes > 0) this.idle = window.setTimeout(() => {
      if (!focused(this.mainDocument) && !focused(this.settingsDoc) && ![...this.popouts].some(focused)) this.lock(true);
    }, minutes * 60_000);
  };

  // A separate Settings window can have focus while the editor is blurred.
  watchSettings(doc: Document): void {
    if (this.settingsDoc === doc || this.disposed || !doc.defaultView || doc === this.mainDocument) return;
    this.detachSettings();
    this.settingsDoc = doc;
    const win = doc.defaultView;
    win.addEventListener('focus', this.clearIdle);
    win.addEventListener('blur', this.scheduleIdle);
    win.addEventListener('pagehide', this.detachSettings);
    if (focused(doc)) this.clearIdle();
  }

  private readonly detachSettings = () => {
    const doc = this.settingsDoc;
    if (!doc) return;
    this.settingsDoc = undefined;
    const win = doc.defaultView;
    win?.removeEventListener('focus', this.clearIdle);
    win?.removeEventListener('blur', this.scheduleIdle);
    win?.removeEventListener('pagehide', this.detachSettings);
    this.dismissSettings(doc);
    if (!this.disposed && !this.mainDocument.hasFocus()) this.scheduleIdle();
  };

  dismissSettings(doc: Document): void {
    if (this.settingsPanel?.ownerDocument === doc) this.releasePanel();
    if (!this.locked && this.dialog?.ownerDocument === doc) this.close();
  }

  // Obsidian replays a noninteractive clone before any community plugin
  // runs. Keep the marker while the lock is enabled, even after unlocking.
  private protectPreview(enabled: boolean): void {
    if (Platform.isDesktopApp) this.mainDocument.body.classList.toggle('ms-private-preview', enabled);
  }

  private readonly shields = new Map<Document, () => void>();

  // Last resort for a live window whose modal cannot open. Restore the
  // original DOM flags on unlock. Do not depend on plugin CSS loading.
  private shield(doc: Document): void {
    isolated(() => {
      if (doc.defaultView?.closed || this.shields.has(doc)) return;
      const root = doc.documentElement ?? doc.body;
      if (!root) return;
      const hidden = root.hidden, inert = root.inert;
      this.shields.set(doc, () => { root.hidden = hidden; root.inert = inert; });
      root.hidden = true;
      root.inert = true;
    });
  }

  private unshield(doc: Document): void {
    const restore = this.shields.get(doc);
    if (restore) isolated(restore);
    this.shields.delete(doc);
  }

  private visitWindows(visit: (doc: Document) => void): void {
    const seen = new Set<Document>();
    const each = (doc?: Document) => {
      if (!doc || seen.has(doc) || doc === this.mainDocument) return;
      seen.add(doc);
      try { if (!doc.defaultView?.closed) visit(doc); }
      catch { this.shield(doc); }
    };
    for (const doc of this.popouts) each(doc);
    isolated(() => this.plugin.app.workspace.iterateAllLeaves(leaf => {
      isolated(() => each(leaf.view?.containerEl?.ownerDocument));
    }));
  }

  private readonly curtains = new Map<Document, () => void>();

  // Local lock state is synchronous. Cover restored panes before settings I/O
  // and keep them covered until authentication succeeds.
  protectStartup(): void {
    this.plugin.register(() => this.protectPreview(false));
    try {
      if (this.password.read() === null) return;
    } catch { /* start() will show the damaged-record message under guard. */ }
    this.locked = true;
    this.updatePanel();
    this.protectPreview(true);
    const protect = (doc: Document) => {
      if (this.curtains.has(doc)) return;
      // Obsidian attaches styles.css after onload resolves. Use the window's
      // own stylesheet constructor so this also works in restored popouts.
      let cleanup: () => void;
      try {
        const sheet = new (doc.defaultView ?? window).CSSStyleSheet();
        sheet.replaceSync(startupStyles);
        doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
        cleanup = () => {
          doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(candidate => candidate !== sheet);
        };
      } catch {
        // Older WebViews may lack constructable stylesheets.
        const roots = doc.body.findAll(':scope > .app-container:not([hidden])');
        for (const root of roots) root.hidden = true;
        cleanup = () => { for (const root of roots) root.hidden = false; };
      }
      this.curtains.set(doc, cleanup);
      const curtain = doc.body.createEl('dialog', {cls:'ms-startup-curtain'});
      curtain.setAttribute('closedby','none');
      curtain.addEventListener('cancel', event => event.preventDefault());
      this.curtains.set(doc, () => {
        isolated(() => curtain.remove());
        cleanup();
      });
      curtain.showModal();
    };
    this.plugin.register(() => this.clearCurtains());
    const primary = this.mainDocument;
    try { protect(primary); } catch { this.shield(primary); }
    const workspace = this.plugin.app.workspace;
    this.visitWindows(protect);
    this.plugin.registerEvent(workspace.on('window-open', (_leaf, win) => {
      if (this.curtains.size || this.shields.size) isolated(() => {
        const doc = win.document;
        try { protect(doc); } catch { this.shield(doc); }
      });
    }));
    this.plugin.registerEvent(workspace.on('window-close', (_leaf, win) => {
      isolated(() => {
        this.curtains.delete(win.document);
        this.shields.delete(win.document);
      });
    }));
  }

  private clearCurtains(): void {
    for (const clear of this.curtains.values()) isolated(clear);
    for (const doc of this.shields.keys()) this.unshield(doc);
    this.curtains.clear();
  }

  start(): void {
    const workspace = this.plugin.app.workspace;
    if (Platform.isMacOS && !Platform.isMobile) {
      const events: Events = workspace;
      this.plugin.registerEvent(events.on('ulixes:touch-id-status', () => {
        this.updateTouch?.();
        // On unload, the host removes the registry entry after the notification.
        window.setTimeout(() => { if (!this.disposed) { this.updateTouch?.(); this.onTouchStatusChange?.(); } }, 0);
      }));
      this.plugin.registerEvent(events.on('ulixes:mac-away', () => {
        if (this.enabled() && (this.locked || (this.touchEnabled() && this.idleMinutes() > 0))) {
          this.lock();
          this.autoPrompt = true; // Wait for focus after wake, never prompt while going to sleep.
        }
      }));
      workspace.onLayoutReady(() => this.updateTouch?.());
    }
    watchPopouts(this.plugin, (doc, scope) => {
      this.popouts.add(doc);
      if (this.locked) this.cover(doc);
      scope.registerDomEvent(doc.defaultView!, 'focus', this.clearIdle);
      scope.registerDomEvent(doc.defaultView!, 'blur', this.scheduleIdle);
      if (focused(doc)) this.clearIdle();
      scope.register(() => {
        this.popouts.delete(doc);
        this.covers.delete(doc);
        this.shields.delete(doc);
        if (!this.disposed && !this.mainDocument.hasFocus()) this.scheduleIdle();
      });
    });
    this.plugin.registerDomEvent(window, 'keydown', event => {
      if (this.locked && event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
    this.plugin.registerDomEvent(window, 'pagehide', () => {
      this.preparePause();
      this.suspended = true;
      isolated(() => this.updatePanel());
      this.hide();
    });
    this.plugin.registerDomEvent(window, 'pageshow', () => {
      this.suspended = false;
      isolated(() => this.updatePanel());
    });
    const main = this.mainDocument;
    this.plugin.registerDomEvent(main, 'visibilitychange', () => {
      if (main.hidden && Platform.isMobile) {
        if (!this.enabled()) this.preparePause();
        this.hide();
      }
      if (!main.hidden) this.updateTouch?.();
    });
    this.plugin.registerDomEvent(window, 'blur', this.scheduleIdle);
    this.plugin.registerDomEvent(window, 'focus', () => {
      window.clearTimeout(this.idle);
      if (this.locked && this.enabled() && this.shields.has(main)) this.lock();
      this.updateTouch?.();
    });
    this.plugin.register(() => {
      this.disposed = true;
      isolated(() => this.releasePanel());
      isolated(() => this.detachSettings());
      window.clearTimeout(this.idle);
      this.close();
    });
    try {
      this.record = this.password.read();
      if ((this.curtains.size || this.shields.size) && !this.record) throw Error('Lock changed during startup');
      // An existing local password always wins. Only the Mac used the old
      // device lock, so its synced preference must never enroll a phone.
      this.setupRequired = !this.record && Platform.isMacOS && !Platform.isMobile
        && this.plugin.settings?.lockOnStart === true
        && this.plugin.app.loadLocalStorage(retiredKey) !== true;
    } catch {
      // A damaged local verifier must not silently open the workspace.
      this.protectPreview(true);
      this.locked = true;
      isolated(() => this.updatePanel());
      this.cover(this.mainDocument, this.t(
        '无法打开密码锁。请重新启动 Obsidian。',
        'Could not open the password lock. Restart Obsidian.'));
      this.coverPopouts();
      return;
    }
    if (this.enabled()) {
      this.protectPreview(true);
      this.lock(true);
    }
  }

  private cover(doc: Document, message = this.t('请在主窗口解锁 Ulixes。','Unlock Ulixes in the main window.')): void {
    const existing = this.covers.get(doc);
    if (existing?.isConnected && existing.open) return;
    if (existing) {
      this.covers.delete(doc);
      isolated(() => existing.remove());
    }
    try { this.mountCover(doc, message); }
    catch { this.shield(doc); }
  }

  private mountCover(doc: Document, message: string): void {
    const dialog = doc.body.createEl('dialog', {cls:'ms-password-dialog ms-lock-overlay'});
    const card = dialog.createDiv({cls:'ms-lock-card'});
    card.createDiv({ cls: 'ms-lock-glyph', attr: { 'aria-hidden': 'true' } });
    card.createDiv({cls:'ms-lock-title',text:message});
    dialog.setAttribute('closedby', 'none');
    dialog.addEventListener('cancel', event => event.preventDefault());
    dialog.addEventListener('close', () => {
      if (this.covers.get(doc) === dialog && this.locked && !dialog.open) {
        try { if (dialog.isConnected) dialog.showModal(); else this.shield(doc); }
        catch { this.shield(doc); }
      }
    });
    try { dialog.showModal(); }
    catch (error) { isolated(() => dialog.remove()); throw error; }
    this.covers.set(doc, dialog);
    this.unshield(doc);
  }

  private coverPopouts(): void {
    this.visitWindows(doc => this.cover(doc));
  }

  private preparePause(): void {
    if (this.isLocked() || this.disposed) return;
    isolated(() => this.plugin.prepareHistoryPause?.());
    isolated(() => this.plugin.history?.preparePause?.());
    isolated(() => this.plugin.history?.sync?.lock());
  }

  private hide(): void {
    this.generation++;
    if (this.enabled()) this.lock();
    else {
      isolated(() => this.plugin.cancelPrivateRequests());
      this.dialog?.querySelectorAll('input').forEach(input => { input.value = ''; });
    }
  }

  lock(automatic = false): void {
    if (this.disposed || !this.enabled()) return;
    this.preparePause();
    window.clearTimeout(this.idle);
    this.locked = true;
    try {
      isolated(() => this.updatePanel());
      this.autoPrompt = automatic;
      const primary = this.mainDocument;
      try {
        this.open(this.setupRequired ? 'setup' : 'unlock', undefined, primary);
        this.unshield(primary);
      } catch { this.shield(primary); }
      this.coverPopouts();
    } finally {
      isolated(() => this.plugin.cancelPrivateRequests());
    }
  }

  configure(mode: Exclude<Mode, 'setup' | 'unlock'>, refresh: () => void, owner: Document = this.mainDocument): void {
    if (this.isLocked() || this.disposed) return;
    if (mode === 'revoke' ? !this.touchEnabled() : (mode === 'enable') === this.hasPassword()) return;
    if (typeof crypto === 'undefined' || !crypto?.subtle) return this.failure();
    if (!owner.defaultView || owner.defaultView.closed) return;
    this.watchSettings(owner);
    this.open(mode, refresh, owner);
  }

  private close(): void {
    this.generation++;
    this.updateTouch = undefined;
    const dialog = this.dialog;
    this.dialog = undefined;
    isolated(() => dialog?.querySelectorAll('input').forEach(field => { field.value = ''; }));
    isolated(() => dialog?.querySelector('.ms-password-clue')?.empty());
    isolated(() => dialog?.close());
    isolated(() => dialog?.remove());
    isolated(() => this.updatePanel());
    // Reopening the main dialog must not uncover any other window.
    if (!this.locked || this.disposed) {
      for (const cover of this.covers.values()) isolated(() => cover.remove());
      this.covers.clear();
      this.clearCurtains();
    }
  }

  private failure(): void {
    new Notice(this.t('无法读取本机密码锁，请使用系统锁屏。','Device lock unavailable. Use the system screen lock.'), 10000);
  }

  private macUnlock(card: HTMLElement, dialog: HTMLDialogElement, record: string): void {
    const t = this.t;
    const generation = this.generation;
    const owner = dialog.ownerDocument;
    const detail = card.createDiv({cls:'ms-lock-hint', attr:{role:'status'}});
    const button = card.createEl('button', {cls:'ms-mac-unlock', attr:{type:'button'}});
    const icon = button.createSpan({attr:{'aria-hidden':'true'}});
    setIcon(icon,'fingerprint');
    let restoreFailed = false;
    const label = button.createSpan();
    const current = () => this.locked && !this.disposed && !this.suspended && this.dialog === dialog
      && dialog.open && !owner.hidden && this.generation === generation && this.password.read() === record;
    const prompt = async () => {
      if (button.disabled || !current()) return;
      this.autoPrompt = false;
      button.disabled = true;
      try {
        if (!this.supportsMacLogin()) {
          const status = this.touchStatus();
          if (status === 'disabled') await this.mac.enableCompanion();
          else if (status === 'inactive') await this.mac.retryInactive();
          if (!current()) return;
          restoreFailed = !this.supportsMacLogin();
          if (restoreFailed) return;
        }
        if (await this.mac.confirm(false, t('zh','en') === 'zh', current, true) && current()) {
          this.locked = false;
          this.close();
          void this.plugin.finishFirstEntry?.();
          this.plugin.history?.flush(true); void this.plugin.history?.sync?.sync();
        }
      } catch {
        restoreFailed = !this.supportsMacLogin();
      } finally {
        button.disabled = false;
        if (this.dialog === dialog) this.updateTouch?.();
      }
    };
    button.addEventListener('click', () => void prompt());
    dialog.addEventListener('cancel', event => event.preventDefault());
    this.updateTouch = () => {
      if (this.dialog !== dialog || button.disabled) return;
      const ready = this.supportsMacLogin();
      const status = this.touchStatus();
      const restore = status === 'disabled' && this.canEnableCompanion();
      const retry = status === 'inactive' && this.mac.canRetryInactive();
      const biometric = status === 'ready';
      // A companion loading after the core plugin is not a failed install.
      if (!ready && !this.plugin.app.workspace.layoutReady && !restoreFailed) {
        detail.hide();
        button.hide();
        return;
      }
      icon.hidden = !biometric && !restore;
      button.toggle(ready || restore || retry);
      label.setText(ready ? (biometric ? t('触控 ID','Touch ID') : t('Mac 登录密码','Mac login password'))
        : restore ? t('恢复触控 ID','Restore Touch ID') : t('重试','Retry'));
      detail.toggle(!ready);
      detail.setText(ready ? ''
        : restoreFailed ? t('未能启动 Ulixes Touch ID。请重启 Obsidian，若仍不可用，请重新安装扩展。',
          'Could not start Ulixes Touch ID. Restart Obsidian or reinstall the extension.')
        : restore ? t('Ulixes Touch ID 已停用。','Ulixes Touch ID is off.')
        : status === 'inactive' && !retry && this.plugin.app.workspace.layoutReady
          ? t('请重启 Obsidian 以加载 Ulixes Touch ID。','Restart Obsidian to load Ulixes Touch ID.')
        : status === 'inactive' ? t('Ulixes Touch ID 尚未启动。','Ulixes Touch ID hasn’t started.')
        : t('请重新安装 Ulixes Touch ID 1.1 或更高版本，然后重启 Obsidian。','Reinstall Ulixes Touch ID 1.1 or later and restart Obsidian.'));
      if (ready && this.autoPrompt && dialog.open && !owner.hidden && owner.hasFocus()) void prompt();
    };
    dialog.showModal();
    this.updateTouch();
  }

  private open(mode: Mode, refresh?: () => void, owner: Document = this.mainDocument): void {
    this.close();
    const t = this.t;
    const managingTouch = mode === 'enroll' || mode === 'revoke';
    const unlocking = mode === 'unlock';
    const blocking = unlocking || mode === 'setup';
    const mobile = Platform.isMobile || Platform.isIosApp;
    const sheet = !blocking && mobile;
    const record = this.record;
    const dialog = owner.body.createEl('dialog');
    this.dialog = dialog;
    dialog.className = 'ms-password-dialog ms-lock-overlay';
    if (unlocking) dialog.addClass('ms-unlock');
    else if (!blocking) dialog.addClass(sheet ? 'ms-password-sheet' : 'ms-password-panel');
    if (blocking) {
      dialog.setAttribute('closedby', 'none');
      dialog.addEventListener('close', () => {
        if (this.dialog === dialog && this.locked && !dialog.open) {
          try { if (dialog.isConnected) dialog.showModal(); else this.shield(owner); }
          catch { this.shield(owner); }
        }
      });
    }
    const form = dialog.createEl('form', {cls:'ms-lock-card', attr:{ method:'dialog', autocomplete:'on' }});
    if (blocking) form.createDiv({ cls: 'ms-lock-glyph', attr: { 'aria-hidden': 'true' } });
    const heading = unlocking && macOnly(record) ? t('Ulixes 已锁定', 'Ulixes Is Locked') :
      unlocking ? t('解锁 Ulixes', 'Unlock Ulixes') :
      mode === 'enroll' ? t('开启触控 ID', 'Enable Touch ID') :
      mode === 'revoke' ? t('关闭触控 ID', 'Turn Off Touch ID') :
      mode === 'change' ? t('更改密码', 'Change Password') :
      mode === 'disable' ? t('关闭密码锁', 'Turn Off Password Lock') :
      t('设置密码', 'Set Password');
    dialog.setAttribute('aria-label', heading);
    const header = sheet ? form.createDiv({cls:'ms-password-actions'}) : form;
    const titleEl = header.createEl('h2', {cls:'ms-lock-title', text:heading});
    const onlyMac = macOnly(record);
    if (unlocking && record && onlyMac) {
      this.macUnlock(form, dialog, record);
      return;
    }
    const content = sheet ? form.createDiv({cls:'ms-password-scroll'}) : form;
    const hint = onlyMac && mode === 'revoke'
      ? t('关闭后，打开此文库将不再需要验证。','This library will open without authentication.')
      : passwordDescription(t, mode, mobile, mode === 'change' || mode === 'disable' ? this.touchEnabled() : false,
      !!record && mode === 'change' && !!this.password.hint(record));
    if (hint) content.createDiv({cls:'ms-lock-hint', text:hint});
    const fields = content.createDiv({cls: unlocking ? 'ms-password-fields is-unlock' : 'ms-password-fields'});
    const field = (name: string, title: string, existing: boolean) => {
      const id = 'ulixes-' + name;
      if (!unlocking) fields.createEl('label', {text:title, attr:{for:id}});
      return fields.createEl('input', {attr:{
        id, name, type:'password', 'aria-label':title, placeholder: unlocking ? title : name === 'new-password' ? t('至少 8 个字符','At least 8 characters') : '',
        autocomplete:existing ? 'current-password' : 'new-password',
        enterkeyhint: unlocking || managingTouch || mode === 'disable' || name === 'confirm-password' ? 'go' : 'next',
        required:'', autocapitalize:'off', spellcheck:'false',
      }});
    };
    const old = record && !onlyMac ? field('password', unlocking ? t('密码','Password') : t('当前密码','Current password'), true) : null;
    const creating = mode === 'setup' || mode === 'enable' || mode === 'change';
    const next = creating ? field('new-password',t('新密码','New password'),false) : null;
    const repeat = creating ? field('confirm-password',t('确认新密码','Confirm new password'),false) : null;
    let hintInput: HTMLInputElement | undefined;
    let optional: HTMLDetailsElement | undefined;
    if (creating) {
      optional = fields.createEl('details', {cls:'ms-optional-clue'});
      const summary = optional.createEl('summary', {text:t('添加密码提示（可选）', 'Add a hint (optional)')});
      const label = t('密码提示（可选）', 'Password hint (optional)');
      hintInput = optional.createEl('input', {cls:'ms-password-hint-input', attr:{
        id:'ulixes-clue', type:'text', 'aria-label':label, maxlength:String(hintLimit), autocomplete:'off',
        autocorrect:'off', autocapitalize:'off', spellcheck:'false', enterkeyhint:'go',
      }});
      hintInput.addEventListener('input', () => {
        summary.setText(hintInput?.value.trim() ? t('密码提示', 'Password hint') :
          t('添加密码提示（可选）', 'Add a hint (optional)'));
      });
    }
    const feedback = unlocking ? form.createDiv({cls:'ms-unlock-feedback'}) : content;
    const error = feedback.createDiv({cls:'ms-password-error',attr:{role:'alert'}});
    const offerHint = () => {
      if (!unlocking || !record || feedback.querySelector('button') || !this.password.hint(record)) return;
      const toggle = feedback.createEl('button', {cls:'ms-password-hint-toggle',
        attr:{type:'button','aria-controls':'ulixes-clue-text'}});
      const icon = toggle.createSpan({attr:{'aria-hidden':'true'}});
      const clue = feedback.createDiv({cls:'ms-password-clue',attr:{id:'ulixes-clue-text',role:'status',dir:'auto'}});
      const display = (text: string) => {
        if (text) error.empty();
        clue.setText(text);
        const title = text ? t('隐藏密码提示','Hide password hint') : t('显示密码提示','Show password hint');
        toggle.setAttribute('aria-expanded', String(!!text));
        toggle.setAttribute('aria-label', title);
        toggle.title = title;
        setIcon(icon, text ? 'chevron-up' : 'circle-help');
      };
      display('');
      toggle.addEventListener('click', () => {
        display(clue.textContent ? '' : this.password.hint(record));
        if (!Platform.isMobile) old?.focus();
      });
      old?.addEventListener('input', () => {
        if (clue.textContent) display('');
        toggle.hidden = !!old.value;
      });
    };
    const actions = unlocking ? fields : sheet ? header : form.createDiv({cls:'ms-password-actions'});
    if (!blocking) {
      const cancel = actions.createEl('button', {cls:'ms-lock-button', text:t('取消','Cancel'),attr:{type:'button'}});
      if (sheet) titleEl.before(cancel);
      cancel.addEventListener('click', () => this.close());
    }
    const submit = actions.createEl('button', {cls: unlocking ? 'ms-password-go' : 'ms-lock-button is-primary',
      attr:{type:'submit'}});
    if (unlocking) {
      submit.setAttribute('aria-label', t('解锁', 'Unlock'));
      const arrow = owner.createElementNS('http://www.w3.org/2000/svg','svg');
      arrow.setAttribute('viewBox','0 0 20 20');
      arrow.setAttribute('aria-hidden','true');
      const path = owner.createElementNS(arrow.namespaceURI,'path');
      path.setAttribute('d','M4 10h12m-5-5 5 5-5 5');
      arrow.appendChild(path);
      submit.appendChild(arrow);
    } else {
      submit.setText(mode === 'enroll' ? t('继续', 'Continue') :
        mode === 'revoke' ? t('关闭触控 ID','Turn Off Touch ID') :
        mode === 'disable' ? t('关闭','Turn Off') :
        !mobile && mode === 'enable' ? t('设置密码','Set Password') : t('保存','Save'));
      if (mode === 'disable') submit.addClass('is-destructive');
    }
    let invalid: HTMLInputElement | undefined;
    const clearError = () => {
      error.empty();
      invalid?.removeAttribute('aria-invalid');
      invalid?.removeAttribute('aria-errormessage');
      invalid = undefined;
    };
    const problem = (input: HTMLInputElement, message: string) => {
      clearError();
      invalid = input;
      error.id = 'ulixes-password-error';
      input.after(error);
      input.setAttribute('aria-invalid','true');
      input.setAttribute('aria-errormessage',error.id);
      error.setText(message);
      input.focus();
      if (sheet) input.scrollIntoView({block:'center'});
    };
    form.addEventListener('input', clearError);
    if (!unlocking) form.noValidate = true;
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      if (!blocking) this.close();
    });
    dialog.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key !== 'Enter' || event.isComposing) return;
      const following = event.target === old ? next : event.target === next ? repeat : null;
      if (following) { event.preventDefault(); following.focus(); }
    });
    let touchAttempt = 0;
    if (unlocking && record && this.touchEnabled()) {
      const retry = fields.createEl('button', {cls:'ms-touch-retry',
        attr:{type:'button', hidden:'', 'aria-label':t('使用触控 ID 解锁','Unlock with Touch ID')}});
      setIcon(retry.createSpan({attr:{'aria-hidden':'true'}}), 'fingerprint');
      retry.title = t('使用触控 ID 解锁','Unlock with Touch ID');
      const prompt = async () => {
        if (retry.disabled || submit.disabled || this.dialog !== dialog || this.suspended) return;
        this.autoPrompt = false;
        const attemptId = ++touchAttempt;
        const generation = this.generation;
        const current = () => attemptId === touchAttempt && this.generation === generation
          && this.locked && !this.disposed && !this.suspended && this.dialog === dialog
          && dialog.open && !dialog.ownerDocument.hidden && this.touchEnabled() && this.password.read() === record;
        retry.disabled = true;
        try {
          const ok = await this.mac.confirm(false, t('zh', 'en') === 'zh', current);
          if (ok && current()) {
            this.locked = false;
            this.close();
            void this.plugin.finishFirstEntry?.();
            this.plugin.history?.flush(true); void this.plugin.history?.sync?.sync();
          }
        } catch { /* Keep password entry available. */ }
        finally {
          retry.disabled = false;
          if (this.dialog === dialog) old?.focus();
        }
      };
      retry.addEventListener('click', () => void prompt());
      this.updateTouch = () => {
        const ready = this.touchAvailable();
        retry.toggleAttribute('hidden', !ready);
        if (ready && this.autoPrompt && dialog.open && !dialog.ownerDocument.hidden
          && dialog.ownerDocument.hasFocus() && !old?.value) void prompt();
      };
      old?.addEventListener('input', () => { this.autoPrompt = false; touchAttempt++; });
    }
    const attempt = async () => {
      if (unlocking && !record) return;
      if (submit.disabled || this.suspended || this.dialog !== dialog) return;
      if (!unlocking && old && !old.value) {
        problem(old,t('请输入当前密码。','Enter your current password.'));
        return;
      }
      if (next && Array.from(next.value.normalize('NFC').trim()).length < 8) {
        problem(next,t('请至少输入 8 个字符。','Use at least 8 characters.'));
        return;
      }
      if (next && repeat && next.value !== repeat.value) {
        problem(repeat,t('请再次输入相同的密码。','Enter the same password again.'));
        return;
      }
      this.autoPrompt = false;
      touchAttempt++;
      const generation = this.generation;
      const current = () => this.generation === generation && !this.disposed && this.dialog === dialog
        && dialog.open && dialog.isConnected && !!owner.defaultView && !owner.defaultView.closed;
      submit.disabled = true;
      clearError();
      if (!unlocking) feedback.appendChild(error);
      const pending = () => { if (current()) this.generation++; };
      if (!unlocking) form.addEventListener('input', pending);
      try {
        const keepMacOnly = mode === 'disable' && this.touchEnabled();
        const macTransition = onlyMac || keepMacOnly ? {
          keepMacOnly,
          confirm: () => this.mac.confirm(false, t('zh','en') === 'zh',
            () => current() && !this.suspended && !owner.hidden && this.password.read() === record, true),
        } : undefined;
        const ok = unlocking || (managingTouch && !onlyMac) ? record && await this.password.verify(record, old?.value ?? '')
          : await this.password.update(record, old?.value ?? '', next?.value ?? null, current, hintInput?.value, macTransition);
        if (!current()) return;
        if (!ok) {
          if (!unlocking && old) {
            old.value = '';
            problem(old,t('当前密码不正确。','Current password is incorrect.'));
            return;
          }
          error.setText(old ? t('密码不正确。','Incorrect password.') :
            t('密码锁状态已变更，请重新打开设置。','Lock settings changed. Reopen settings.'));
          if (old) { old.value = ''; old.focus(); }
          const toggle = feedback.querySelector<HTMLButtonElement>('.ms-password-hint-toggle');
          if (toggle) toggle.hidden = false;
          else offerHint();
          return;
        }
        if (managingTouch && record && !onlyMac) {
          const valid = () => current() && !this.suspended && !dialog.ownerDocument.hidden && dialog.open && this.password.read() === record;
          if (mode === 'enroll' && !await this.mac.confirm(true, t('zh','en') === 'zh', valid)) {
            if (current()) {
              error.setText(t('未开启触控 ID，请重试。', 'Touch ID was not enabled. Try again.'));
              if (old) { old.value = ''; old.focus(); }
            }
            return;
          }
          if (!valid()) throw Error('Enrollment expired');
          this.mac.set(record, mode === 'enroll');
        }
        this.record = this.password.read();
        if (onlyMac && this.record && mode === 'enable') {
          try { this.mac.set(this.record, true); }
          catch { new Notice(t('文库密码已设置，请重新开启触控 ID。','Password saved. Turn Touch ID back on.')); }
        }
        this.setupRequired = false;
        this.protectPreview(this.enabled());
        if (!this.record && (mode === 'disable' || onlyMac) && this.plugin.settings?.lockOnStart === true) {
          // Only an authenticated, deliberate removal retires the Mac prompt.
          this.plugin.app.saveLocalStorage(retiredKey, true);
        }
        this.locked = false;
        this.close();
        void this.plugin.finishFirstEntry?.();
        this.plugin.history?.flush(true); void this.plugin.history?.sync?.sync();
        refresh?.();
        if (unlocking || mode === 'setup') this.suggestTouch(owner);
      } catch (reason) {
        if (current() && reason instanceof MacVerificationFailed) {
          error.setText(t('Mac 验证未完成，设置未更改。','Mac verification did not finish. Settings are unchanged.'));
        } else if (current() && reason instanceof InvalidHint && hintInput) {
          if (optional) optional.open = true;
          problem(hintInput,t('请从提示中移除密码。','Remove the password from your hint.'));
        } else if (current()) error.setText(t('未能完成操作，请重试。','Could not complete this action. Try again.'));
      } finally {
        form.removeEventListener('input', pending);
        submit.disabled = false;
      }
    };
    form.addEventListener('submit', event => { event.preventDefault(); void attempt(); });
    dialog.showModal();
    if (sheet) {
      titleEl.tabIndex = -1;
      titleEl.focus({preventScroll:true});
    } else if (!mobile) (old ?? next)?.focus();
    this.updateTouch?.();
  }
}
