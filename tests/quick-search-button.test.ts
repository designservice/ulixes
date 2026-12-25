import { describe, expect, it, vi } from 'vitest';
import { syncQuickSearchButton } from '../src/views/quick-search-button';

describe('desktop quick search launcher', () => {
  it('stays next to history without mirroring the Find bar or duplicating listeners', () => {
    const open = vi.fn();
    const attributes = new Map<string, string>();
    const button = {
      getAttribute: (name: string) => attributes.get(name),
      setAttribute: (name: string, value: string) => attributes.set(name, value),
      addEventListener: vi.fn(), remove: vi.fn(),
    };
    const history = { nextElementSibling: null as typeof button | null,
      after: vi.fn(() => { history.nextElementSibling = button; }) };
    const header = { ownerDocument: { createElement: vi.fn(() => button) },
      querySelector: (selector: string) => selector === '.view-header-nav-buttons'
        ? history : selector === '.ms-quick-search-button' ? history.nextElementSibling : null };
    const container = { querySelector: (selector: string) => selector === '.view-header'
      ? header : { offsetParent: {} } } as unknown as HTMLElement;
    syncQuickSearchButton(container, true, 'Quick Search', open);
    syncQuickSearchButton(container, true, '快速搜索', open);
    expect(history.after).toHaveBeenCalledTimes(1);
    expect(header.ownerDocument.createElement).toHaveBeenCalledTimes(1);
    expect(attributes.get('aria-label')).toBe('快速搜索');
    expect(attributes.get('aria-haspopup')).toBe('dialog');
    expect(attributes.has('aria-pressed')).toBe(false);
    expect(button.addEventListener).toHaveBeenCalledTimes(1);
    expect(button.addEventListener).toHaveBeenCalledWith('click', open);
    syncQuickSearchButton(container, false, '', open);
    expect(button.remove).toHaveBeenCalledOnce();
  });
});
