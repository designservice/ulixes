import { Platform, type App } from 'obsidian';

interface Companion {
  apiVersion: number;
  available(): boolean;
  supportsMacLogin?(): boolean;
  authenticate(enrolling: boolean, chinese: boolean, useMacLogin?: boolean): Promise<boolean>;
}

type Registry = { plugins?: { plugins?: Record<string, Companion>; manifests?: Record<string, unknown>;
  enabledPlugins?: Set<string>; enablePlugin?: (id: string) => Promise<unknown>; enablePluginAndSave?: (id: string) => Promise<unknown> } };
const suggestionKey = 'ulixes:touch-id-suggestion';
export type TouchSuggestion = 'install' | 'restore' | 'setup';
const preference = 'ulixes:touch-id-enrollment-v1';

// Scope consent to this device, vault and password generation. The salt is
// a non-secret identifier. The companion never gets the password or verifier.
export class MacUnlock {
  constructor(private readonly app: App) {}

  provider(owner = false): Companion | null {
    if (!Platform.isMacOS || Platform.isMobile || !Platform.isDesktopApp) return null;
    try {
      const plugin = (this.app as App & Registry).plugins?.plugins?.['ulixes-touch-id'];
      return plugin?.apiVersion === 1 && typeof plugin.authenticate === 'function'
        && (owner ? plugin.supportsMacLogin?.() : plugin.available()) === true ? plugin : null;
    } catch { return null; }
  }

  status(): 'ready' | 'unavailable' | 'disabled' | 'missing' | 'inactive' {
    if (this.provider()) return 'ready';
    const registry = (this.app as App & Registry).plugins;
    if (registry?.plugins?.['ulixes-touch-id']) return 'unavailable';
    if (!registry?.manifests?.['ulixes-touch-id']) return 'missing';
    return registry.enabledPlugins?.has?.('ulixes-touch-id') ? 'inactive' : 'disabled';
  }

  // Optional host capability. Never change the enabled list at launch or on update.
  canEnable(): boolean {
    return Platform.isMacOS && Platform.isDesktopApp && !Platform.isMobile &&
      typeof (this.app as App & Registry).plugins?.enablePluginAndSave === 'function';
  }

  async enableCompanion(): Promise<boolean> {
    if (!this.canEnable() || this.status() !== 'disabled') return false;
    const plugins = (this.app as App & Registry).plugins;
    try {
      await plugins?.enablePluginAndSave?.('ulixes-touch-id');
      return !!plugins?.plugins?.['ulixes-touch-id'] && plugins.enabledPlugins?.has?.('ulixes-touch-id') !== false;
    } catch { return false; }
  }

  // Retry an enabled extension only after normal startup has finished.
  // This must never change the user's enabled list.
  canRetryInactive(): boolean {
    return Platform.isMacOS && Platform.isDesktopApp && !Platform.isMobile && this.app.workspace.layoutReady
      && typeof (this.app as App & Registry).plugins?.enablePlugin === 'function';
  }

  async retryInactive(): Promise<void> {
    if (!this.canRetryInactive() || this.status() !== 'inactive') return;
    await (this.app as App & Registry).plugins?.enablePlugin?.('ulixes-touch-id');
  }

  // Keep suggestions local and independent of the password and unlock preferences.
  suggestion(record: string, version: string): TouchSuggestion | null {
    if (!Platform.isMacOS || !Platform.isDesktopApp || Platform.isMobile || Platform.isIosApp) return null;
    const status = this.status();
    const enrolled = this.enrolled(record);
    if (status === 'inactive' || status === 'unavailable' || (status === 'ready' && enrolled)) return null;
    const action = status === 'missing' ? 'install' : enrolled ? 'restore' : 'setup';
    const key = enrolled ? action + ':' + version : action;
    try {
      const seen: unknown = this.app.loadLocalStorage(suggestionKey);
      if (seen === key || seen === 'password-only') return null;
      this.app.saveLocalStorage(suggestionKey, key);
      return action;
    } catch { return null; }
  }

  resetSuggestion(passwordOnly = false): void {
    try {
      if (passwordOnly || this.app.loadLocalStorage(suggestionKey) != null) {
        this.app.saveLocalStorage(suggestionKey, passwordOnly ? 'password-only' : null);
      }
    }
    catch { /* Optional reminders must never interfere with unlocking. */ }
  }

  enrolled(record: string | null): boolean {
    if (!record || !Platform.isMacOS || Platform.isMobile) return false;
    try { return this.app.loadLocalStorage(preference) === record.slice(0, 32); }
    catch { return false; }
  }

  set(record: string, enabled: boolean): void {
    const value = enabled ? record.slice(0, 32) : null;
    this.app.saveLocalStorage(preference, value);
    if ((this.app.loadLocalStorage(preference) ?? null) !== value) throw Error('Cannot save preference');
    this.resetSuggestion(!enabled);
  }

  async confirm(enrolling: boolean, chinese: boolean, current: () => boolean, owner = false): Promise<boolean> {
    const provider = this.provider(owner);
    if (!provider || !current()) return false;
    try {
      const ok = owner ? await provider.authenticate(enrolling, chinese, true) : await provider.authenticate(enrolling, chinese);
      return ok === true && provider === this.provider(owner) && current();
    } catch { return false; }
  }
}
