import { afterEach, expect, it, vi } from 'vitest';
import { MockElement, Platform } from 'obsidian';
import { WriterLibraryView } from '../src/views/library-view';
import { PhoneMenu } from '../src/views/phone-menu';
import { syncPhoneHeader } from '../src/views/phone-sheet-nav';
import { syncRestoreFooter } from '../src/views/restore-footer';

const original = Platform.isPhone;
afterEach(() => {
  PhoneMenu.dismissAll();
  Object.assign(Platform, { isPhone: original });
});

it('keeps Back and More independent while the host swaps just the phone header', () => {
  let changed: () => void;
  const disconnect = vi.fn(), observe = vi.fn();
  class Observer {
    constructor(cb: () => void) { changed = cb; }
    observe = observe;
    disconnect = disconnect;
  }
  const host = new MockElement();
  Object.assign(host, { ownerDocument: { defaultView: { MutationObserver: Observer } } });
  syncPhoneHeader(host as never, true);
  expect(host.classes).toEqual(new Set(['ms-nav-no-header', 'ms-nav-needs-back', 'ms-nav-needs-more']));
  const header = host.createDiv({ cls: 'view-header' });
  header.createDiv({ cls: 'ms-sheet-more-toggle' });
  changed!();
  expect(host.classes).toEqual(new Set(['ms-nav-needs-back']));
  header.querySelector = selector => selector === '[data-ms-phone-back]' ? new MockElement() : null;
  changed!();
  expect(host.classes).toEqual(new Set(['ms-nav-needs-more']));
  expect(observe).toHaveBeenCalledWith(host, { childList: true });
  expect(observe.mock.calls.every(([element]) => element === host || element === header)).toBe(true);
  syncPhoneHeader(host as never, false);
  expect(disconnect).toHaveBeenCalled();
  expect(host.classes.size).toBe(0);
});

it('sets white paper only for the mounted sheet list and clears it on search and return', () => {
  const view = Object.create(WriterLibraryView.prototype);
  const toggle = vi.fn();
  view.containerEl = { ownerDocument: { body: { classList: { toggle } } } };
  const list = new MockElement();
  view.contentEl = { querySelector: vi.fn().mockReturnValue(list) };
  view.syncPhonePaper();
  expect(toggle).toHaveBeenLastCalledWith('ms-phone-list-paper', true);
  list.addClass('ms-search-results');
  view.syncPhonePaper();
  expect(toggle).toHaveBeenLastCalledWith('ms-phone-list-paper', false);
  view.contentEl.querySelector.mockReturnValue(null);
  view.syncPhonePaper();
  expect(toggle).toHaveBeenLastCalledWith('ms-phone-list-paper', false);
});

it('releases the toolbar when the classic panel is dismissed', () => {
  const body = new MockElement();
  const layer = new MockElement(), panel = new MockElement();
  const rect = () => ({ top: 10, bottom: 20, left: 10, right: 60, width: 50, height: 10 });
  body.createDiv = () => layer;
  layer.createDiv = () => panel;
  Object.assign(layer, { getBoundingClientRect: rect });
  Object.assign(panel.style, { removeProperty: vi.fn() });
  const events = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
  const doc = { body, ...events, defaultView: { ...events, getComputedStyle: () => ({}) } };
  const target = { ownerDocument: doc, matches: () => false, closest: (selector: string) =>
    selector === '.ms-phone-library-tools' ? { getBoundingClientRect: rect } : null };
  const dismiss = new PhoneMenu().show(target as never, 'Back');
  expect(body.hasClass('ms-toolbar-menu-open')).toBe(true);
  expect(panel.hasClass('ms-toolbar-options')).toBe(true);
  PhoneMenu.dismiss(doc as never);
  dismiss();
  expect(body.hasClass('ms-toolbar-menu-open')).toBe(false);
  expect(layer.isConnected).toBe(false);
});

it('clears restore spacing on dismissal and on switching to a different sheet', () => {
  Object.assign(Platform, { isPhone: true });
  const sizer = new MockElement();
  const create = sizer.createDiv.bind(sizer);
  sizer.createDiv = options => Object.assign(create(options), { parentElement: sizer });
  const app = { loadLocalStorage: () => ({ name: 'Draft', time: 10, kind: 'manual' }), saveLocalStorage: vi.fn() };
  const host = { querySelector: (selector: string) => selector === '.ms-restore-origin'
    ? sizer.children.find(child => child.isConnected) ?? null : sizer };
  const sync = (id: string | null) => syncRestoreFooter(app as never, host as never, id, (_, en) => en, vi.fn());
  sync('first');
  expect(sizer.hasClass('ms-has-origin')).toBe(true);
  sizer.children[0]!.children.at(-1)!.trigger('click');
  expect(sizer.hasClass('ms-has-origin')).toBe(false);
  sync('second');
  expect(sizer.hasClass('ms-has-origin')).toBe(true);
  sync(null);
  expect(sizer.hasClass('ms-has-origin')).toBe(false);
});
