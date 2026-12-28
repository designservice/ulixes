import { expect, it } from 'vitest';
import { watchPhoneForm, watchSettingsHeader } from '../src/modals/phone-host';

function webview() {
  const observers = new Set<Observer>();
  class Observer {
    constructor(private changed: () => void) {}
    disconnect() { observers.delete(this); }
    observe(_target: Element, options: MutationObserverInit) {
      expect(options.subtree).toBeFalsy();
      observers.add(this);
    }
    notify() { this.changed(); }
  }
  const nodes = new Set<object>();
  const body = element();
  const doc = {body: Object.assign(body,{contains:(el: object) => nodes.has(el)}),
    defaultView: {MutationObserver:Observer}};
  function open() {
    const form = {isConnected:true, ownerDocument:doc, parentElement:body, matches:() => true};
    nodes.add(form);
    watchPhoneForm(form as never);
    return () => { nodes.delete(form); form.isConnected = false; };
  }
  return {doc, open, observers, notify:() => [...observers].forEach(o => o.notify())};
}

function element() {
  const attrs = new Set<string>();
  return {attrs,
    removeAttribute:(name: string) => attrs.delete(name),
    setAttribute:(name: string) => attrs.add(name),
    toggleAttribute:(name: string, on: boolean) => on ? attrs.add(name) : attrs.delete(name)};
}

it('waits for the last form to leave its own WebView, including the exit animation', () => {
  const a = webview(), b = webview();
  const first = a.open(), second = a.open(), other = b.open();
  a.notify();
  expect(a.doc.body.attrs.has('data-ms-phone-form')).toBe(true);
  first();
  a.notify();
  expect(a.doc.body.attrs.has('data-ms-phone-form')).toBe(true);
  second();
  a.notify();
  expect(a.doc.body.attrs.size).toBe(0);
  expect(a.observers.size).toBe(0);
  expect(b.doc.body.attrs.has('data-ms-phone-form')).toBe(true);
  other();
  b.notify();
  expect(b.doc.body.attrs.size).toBe(0);
});

it('tracks only the active settings page and raised X, then releases all marks', () => {
  const {doc,notify,observers} = webview();
  let hasX = true, hasPage = false;
  const svg = {classList:{contains:() => hasX}};
  const button = {...element(), matches:() => true, querySelectorAll:() => [svg]};
  const modal = {...element(),children:[button]};
  const panel = {ownerDocument:doc, parentElement:modal, closest:() => modal,
    classList:{contains:() => true},querySelector:() => hasPage ? {} : null};
  const stop = watchSettingsHeader(panel as never)!;
  expect(modal.attrs).toEqual(new Set(['data-ms-settings-panel']));
  expect(button.attrs.has('data-ms-settings-x')).toBe(true);
  hasX = false;
  hasPage = true;
  notify();
  expect(button.attrs.size).toBe(0);
  expect(modal.attrs.has('data-ms-settings-page')).toBe(true);
  hasX = true;
  notify();
  expect(button.attrs.has('data-ms-settings-x')).toBe(true);
  stop();
  expect(observers.size).toBe(0);
  expect(button.attrs.size).toBe(0);
  expect(modal.attrs.size).toBe(0);
});
