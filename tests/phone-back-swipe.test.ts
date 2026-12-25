import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'obsidian';
import Plugin from '../src/main';

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Platform, 'isPhone');
});

function harness() {
  Object.assign(Platform, { isPhone: true });
  const plugin = new Plugin({} as never, {} as never);
  const handlers = new Map();
  const button = { click: vi.fn(), getBoundingClientRect: () => ({
    left: 12, top: 50, width: 44, height: 44, bottom: 94, right: 56,
  }) };
  const library = { querySelector: vi.fn(() => button) };
  class Target {
    closest(selector: string) { return selector === '.manuscript-studio-library' ? library : null; }
  }
  vi.stubGlobal('Element', Target);
  vi.stubGlobal('window', { innerWidth: 390, innerHeight: 844 });
  vi.stubGlobal('document', {});
  plugin.registerDomEvent = (_el, name, fn, options) => {
    expect(options).toEqual({ passive: true });
    handlers.set(name, fn);
  };
  (plugin as any).mountPhoneBackSwipe();
  const target = new Target();
  function touch(type: string, clientX: number, clientY = 80, identifier = 1) {
    const points = [{ clientX, clientY, identifier }];
    handlers.get('touch' + type)({ target, touches: type === 'end' ? [] : points, changedTouches: points });
  }
  return { touch, button, library, target };
}

describe('phone edge navigation', () => {
  it('takes one step after a deliberate swipe, tolerating slight initial jitter', () => {
    const { touch, button } = harness();
    touch('start', 10); touch('move', 11, 83); touch('end', 110); touch('end', 110);
    expect(button.click).toHaveBeenCalledOnce();
  });
  it('yields to scrolling, short swipes, cancellations and different fingers', () => {
    const { touch, button } = harness();
    touch('start', 20); touch('move', 5); touch('end', 140);
    touch('start', 5); touch('end', 100, 160);
    touch('start', 25); touch('end', 140);
    touch('start', 5); touch('end', 55);
    touch('start', 5); touch('move', 8, 110); touch('end', 110);
    touch('start', 5); touch('cancel', 6); touch('end', 110);
    touch('start', 5); touch('end', 110, 80, 2);
    expect(button.click).not.toHaveBeenCalled();
  });
  it('leaves a hidden drawer, a replaced screen and editor touches alone', () => {
    const { touch, button, library, target } = harness();
    const rect = button.getBoundingClientRect;
    button.getBoundingClientRect = () => ({ ...rect(), left: -380, right: -336 });
    touch('start', 5); touch('end', 110);
    button.getBoundingClientRect = rect;
    touch('start', 5);
    const other = { ...button, click: vi.fn() };
    library.querySelector.mockReturnValue(other);
    touch('end', 110);
    target.closest = () => null;
    touch('start', 5); touch('end', 110);
    expect(button.click).not.toHaveBeenCalled();
    expect(other.click).not.toHaveBeenCalled();
  });
});
