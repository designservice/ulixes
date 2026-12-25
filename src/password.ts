import type { App } from 'obsidian';

// A verifier for this vault on this device. Never serialize to synced plugin settings.
const key = 'ulixes:interface-password-v1';
// Match the hint to one password generation, without changing existing verifiers.
const hintKey = (record: string) => 'ulixes:password-hint-v1:' + record.slice(0, 32);
export const hintLimit = 120;
export class InvalidHint extends Error {}

function checkedHint(text: string, ...passwords: string[]): string {
  const normalize = (s: string) => s.trim().normalize('NFKC').toLowerCase();
  const hint = normalize(text);
  if (text.length > hintLimit || passwords.some(p => normalize(p) && hint.includes(normalize(p)))) {
    throw new InvalidHint();
  }
  return text.trim();
}
const iterations = 600_000;
const hex = (bytes: Uint8Array) => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
const saltBytes = (value: string) => Uint8Array.from(value.match(/../g) ?? [], n => parseInt(n, 16));

async function derive(password: string, salt: string): Promise<Uint8Array> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')),
    'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes(salt), iterations,
  }, material, 256));
}

// Exactly one record is committed for a lock transition. A Mac-only
// record is never accepted as a password verifier, even on downgrade.
export function macOnly(record: string | null): boolean {
  return record !== null && /^mac-v1:[0-9a-f]{32}$/.test(record);
}
export class MacVerificationFailed extends Error {}
interface MacTransition {
  keepMacOnly: boolean;
  confirm: () => Promise<boolean>;
}

export class LocalPassword {
  constructor(private readonly app: Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>) {}

  read(): string | null {
    const value: unknown = this.app.loadLocalStorage(key);
    if (value == null) return null;
    if (typeof value !== 'string' || (!macOnly(value) && !/^[0-9a-f]{32}:[0-9a-f]{64}$/.test(value))) throw Error('Invalid lock data');
    return value;
  }

  async verify(record: string, password: string): Promise<boolean> {
    if (macOnly(record)) return false;
    const bits = await derive(password, record.slice(0, 32));
    const expected = saltBytes(record.slice(33));
    let difference = 0;
    for (let i = 0; i < bits.length; i++) difference |= bits[i]! ^ expected[i]!;
    return difference === 0 && record === this.read();
  }

  hint(record: string): string {
    try {
      if (this.read() !== record) return '';
      const value: unknown = this.app.loadLocalStorage(hintKey(record));
      return typeof value === 'string' && value.length <= hintLimit ? value.trim() : '';
    } catch { return ''; } // A damaged hint must never prevent unlocking.
  }

  private saveHint(record: string, text: string): void {
    const value = text || null;
    this.app.saveLocalStorage(hintKey(record), value);
    if ((this.app.loadLocalStorage(hintKey(record)) ?? null) !== value) throw Error('Cannot save hint');
  }

  async update(previous: string | null, password: string, next: string | null, current: () => boolean, text = '', mac?: MacTransition): Promise<boolean> {
    if (macOnly(previous)) {
      if (!mac) return false;
    } else if (previous !== null && !await this.verify(previous, password)) return false;
    let record = null;
    if (next !== null) {
      if (Array.from(next.normalize('NFC').trim()).length < 8) throw Error('Invalid password length');
      const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
      record = salt + ':' + hex(await derive(next, salt));
    }
    if (!current() || this.read() !== previous) return false;
    const hint = next ? checkedHint(text, next, password) : '';
    if (mac) {
      if (mac.keepMacOnly && next !== null) throw Error('Incompatible lock modes');
      if (!await mac.confirm()) throw new MacVerificationFailed();
      if (!current() || this.read() !== previous) return false;
      if (mac.keepMacOnly) record = 'mac-v1:' + hex(crypto.getRandomValues(new Uint8Array(16)));
    }
    try {
      if (record && hint) this.saveHint(record, hint);
      this.app.saveLocalStorage(key, record);
      if (this.read() !== record) throw Error('Cannot save lock');
    } catch (error) {
      if (record && hint) this.discardHint(record);
      throw error;
    }
    if (previous) this.discardHint(previous);
    return true;
  }

  private discardHint(record: string): void {
    try {
      if (this.read() !== record && this.app.loadLocalStorage(hintKey(record)) != null) {
        this.app.saveLocalStorage(hintKey(record), null);
      }
    } catch { /* An obsolete hint cannot appear under the new password. */ }
  }
}
