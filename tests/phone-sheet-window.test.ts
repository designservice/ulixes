import { afterEach, expect, it, vi } from 'vitest';
import { MockElement } from 'obsidian';
import { mountSheetWindow, revealWindowRow, syncSheetWindow } from '../src/views/desktop-sheet-window';
import { PhoneSheetMetrics } from '../src/views/phone-sheet-metrics';

afterEach(() => vi.unstubAllGlobals());

it('accounts for taller and shorter phone rows without shifting distant boundaries on a repeat measurement', () => {
  const sizes = new PhoneSheetMetrics(13296);
  sizes.record(0, 124.25);
  sizes.record(0, 124.25);
  sizes.record(48, 106);
  sizes.record(48, 0);
  expect(sizes.top(1)).toBe(124.25);
  expect(sizes.top(13296)).toBe(13296 * 108 + 14.25);
  for (const i of [1, 48, 49, 6648, 13295]) {
    expect(sizes.indexAt(sizes.top(i) - 0.25)).toBe(i - 1);
    expect(sizes.indexAt(sizes.top(i))).toBe(i);
  }
  expect(sizes.indexAt(-50)).toBe(0);
  expect(sizes.indexAt(sizes.top(13296) + 20)).toBe(13295);
});

it('restores an offscreen phone selection on drawer expansion, with no trailing separator', () => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const host = Object.assign(new MockElement(), {scrollTop:0, clientHeight:0});
  const remove = (row: MockElement) => host.children.splice(host.children.indexOf(row),1);
  const create = host.createDiv.bind(host);
  host.createDiv = opts => {
    const el = create(opts);
    Object.defineProperty(el, 'parentElement', {get: () => host.children.includes(el) ? host : null});
    return Object.assign(el, {remove: () => remove(el)});
  };
  const list = host as unknown as HTMLElement;
  mountSheetWindow(list, 13296, i => {
    const row = new MockElement();
    row.dataset.index = String(i);
    return Object.assign(row, {remove: () => remove(row)}) as unknown as HTMLElement;
  }, () => {}, true);
  revealWindowRow(list, 13295);
  host.clientHeight = 720;
  syncSheetWindow(list);
  expect(host.scrollTop).toBeGreaterThan(1000000);
  expect(host.children.at(-1)?.dataset.index).toBe('13295');
  expect(host.children.length).toBeLessThan(40);
  revealWindowRow(list, 0);
  expect(host.children[1]?.dataset.index).toBe('0');
});

it('reuses the current phone interval until a resize affects its boundaries', () => {
  const sizes = new PhoneSheetMetrics(1024);
  const top = vi.spyOn(sizes, 'top');
  const y = 500 * 108;
  expect(sizes.indexAt(y)).toBe(500);
  top.mockClear();
  expect(sizes.indexAt(y + 107.75)).toBe(500);
  expect(top).not.toHaveBeenCalled();
  sizes.record(900, 120);
  top.mockClear();
  expect(sizes.indexAt(y)).toBe(500);
  expect(top).not.toHaveBeenCalled();
  sizes.record(500, 66.5);
  expect(sizes.indexAt(y + 66.5)).toBe(501);
  sizes.record(2, 180);
  expect(sizes.indexAt(y + 66.5)).toBe(499);
  expect(sizes.indexAt(y + 72)).toBe(500);
  expect(sizes.indexAt(-10)).toBe(0);
  expect(sizes.indexAt(1e7)).toBe(1023);
});
