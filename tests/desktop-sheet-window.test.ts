import { afterEach, expect, it, vi } from 'vitest';
import { MockElement } from 'obsidian';
import { mountSheetWindow, revealWindowRow, syncSheetDivider, syncSheetWindow } from '../src/views/desktop-sheet-window';

afterEach(() => vi.unstubAllGlobals());

it('tracks selection, section boundaries and the last divider on the immediately preceding row', () => {
  const row = (name: string) => {
    const el = new MockElement();
    el.addClass(name);
    return Object.assign(el, {
      classList: { contains: (cls: string) => el.hasClass(cls) },
      removeAttribute: (name: string) => el.attributes.delete(name),
    });
  };
  const current = row('ms-sheet-row');
  const next = row('ms-sheet-row');
  const check = (sibling: MockElement | null, expected?: string) => {
    Object.assign(current, { nextElementSibling: sibling });
    syncSheetDivider(current as unknown as Element);
    expect(current.attributes.get('data-ms-next')).toBe(expected);
  };
  check(next, 'row');
  next.addClass('is-active');
  check(next, 'active');
  next.removeClass('is-active');
  check(next, 'row');
  check(row('ms-sheet-group-heading'), 'heading');
  check(row('ms-phone-sheet-group'), 'heading');
  check(row('spacer'));
  check(next, 'row');
  check(null);
});

it('bounds rows, preserves overlap, and reveals distant documents at fractional pitch', () => {
  let resize!: (entries: unknown[]) => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: typeof resize) { resize = callback; }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const host = Object.assign(new MockElement(), { scrollTop: 0, clientHeight: 720 });
  const list = host as unknown as HTMLElement;
  const mounted = new Set<number>();
  let pitch = 119.296875;
  mountSheetWindow(list, 13296, i => {
    const row = new MockElement();
    row.dataset.index = String(i);
    mounted.add(i);
    return Object.assign(row, {
      remove: () => host.children.splice(host.children.indexOf(row), 1),
      getBoundingClientRect: () => ({ height: pitch, top: Math.round(host.children.indexOf(row) * pitch) }),
    }) as unknown as HTMLElement;
  }, row => mounted.delete(Number(row.dataset.index)));
  const indices = () => host.children.slice(1, -1).map(row => Number(row.dataset.index));
  syncSheetWindow(list);
  expect(indices()[0]).toBe(0);
  revealWindowRow(list, 6648);
  expect(indices()).toContain(6648);
  const overlap = host.children.find(row => row.dataset.index === '6648');
  host.scrollTop += pitch * 2;
  syncSheetWindow(list);
  expect(host.children).toContain(overlap);
  expect(host.children[0]!.style.height).toContain('119.296875px');
  pitch = 104.296875;
  resize([{ target: host.children[1], borderBoxSize: [{ blockSize: pitch }] }]);
  expect(host.children[0]!.style.height).toContain('104.296875px');
  host.scrollTop = 13296 * pitch - host.clientHeight;
  syncSheetWindow(list);
  expect(indices().at(-1)).toBe(13295);
  expect(indices()).toEqual([...mounted].sort((a, b) => a - b));
  expect(mounted.size).toBeLessThan(40);
  revealWindowRow(list, 0);
  expect(indices()[0]).toBe(0);
  expect(host.scrollTop).toBe(0);
  host.isConnected = false;
  host.scrollTop = pitch * 5000;
  syncSheetWindow(list);
  expect(indices()[0]).toBe(0);
});
