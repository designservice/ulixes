import { afterEach, describe, expect, it, vi } from 'vitest';
import { WriterLibraryView } from '../src/views/library-view';

function fixture() {
  const media = { matches: false };
  vi.stubGlobal('window', { matchMedia: () => media });
  function animate(frames: Keyframe[], options: KeyframeAnimationOptions) {
    return { frames, options, currentTime: 0, playState: 'running', cancel: vi.fn(),
      effect: { getComputedTiming: () => ({ progress: .5 }) } };
  }
  const list = { animate: vi.fn(animate) };
  const frame = { style: { setProperty: vi.fn() }, append: vi.fn() };
  const contentEl = {
    querySelector: () => list, parentElement: {}, after: vi.fn(),
    ownerDocument: { importNode: () => ({
      createDiv: () => frame, animate, setAttribute: vi.fn(), remove: vi.fn(),
    }) },
  };
  const view = Object.assign(Object.create(WriterLibraryView.prototype), {
    app: { workspace: { leftSplit: { collapsed: false } } }, contentEl,
  });
  const departing = { paneClass: ' ms-pane-sheets', page: { querySelector: () => null }, shell: { className: 'ms-library-shell', style: { getPropertyValue: () => '' } },
    scroller: { scrollTop: 0 }, top: 92, inset: 59, left: 0, width: 368, viewportWidth: 400, height: 750 };
  return { view, list, departing, frame, media };
}

afterEach(() => vi.unstubAllGlobals());

describe('phone page transitions', () => {
  it('preserves the scrolled list and the animation clock across refreshes', () => {
    const { view, departing, frame } = fixture();
    view.runPhoneTransition('push', departing);
    const exit = view.phoneExit;
    expect(exit.layer.inert).toBe(true);
    expect(exit.layer.className).toBe('manuscript-studio-library ms-phone-departure ms-pane-sheets');
    expect(frame.append).toHaveBeenCalledWith(departing.page);
    expect(departing.scroller.scrollTop).toBe(92);
    expect(view.phoneScreenAnimation.frames[0].translate).toBe('400px 0');
    expect(exit.animation.frames[1].translate).toBe('-26% 0');
    view.phoneScreenAnimation.currentTime = 130;
    view.runPhoneTransition(null);
    expect(view.phoneScreenAnimation.currentTime).toBe(130);
    expect(view.phoneExit).toBe(exit);
    exit.animation.onfinish();
    expect(exit.layer.remove).toHaveBeenCalled();
    expect(view.phoneExit).toBeUndefined();
  });

  it('reverses from the current edge and ignores late cleanup from a replaced layer', () => {
    const { view, departing } = fixture();
    view.runPhoneTransition('push', departing);
    const first = view.phoneExit;
    view.runPhoneTransition('pop', departing);
    first.animation.oncancel();
    expect(first.layer.remove).toHaveBeenCalled();
    expect(view.phoneExit.animation.frames[0].translate).toBe('50% 0');
    expect(view.phoneScreenAnimation.frames[0].translate).toBe('-52px 0');
    view.runPhoneTransition('push', departing);
    expect(view.phoneScreenAnimation.frames[0].translate).toBe('300px 0');
    expect(view.phoneExit.animation.frames[0].translate).toBe('-6.5% 0');
    view.searchVisible = true;
    view.runPhoneTransition(null);
    expect(view.phoneExit).toBeUndefined();
    expect(view.phoneScreenAnimation).toBeNull();
  });

  it('keeps reduced motion, closed drawers and search stationary', () => {
    const { view, list, departing, media } = fixture();
    media.matches = true;
    view.runPhoneTransition('push', departing);
    media.matches = false;
    view.app.workspace.leftSplit.collapsed = true;
    view.runPhoneTransition('pop', departing);
    view.app.workspace.leftSplit.collapsed = false;
    view.searchVisible = true;
    view.runPhoneTransition('push', departing);
    expect(list.animate).not.toHaveBeenCalled();
    expect(view.contentEl.after).not.toHaveBeenCalled();
  });
});

it('starts immediately, shortens a partial reversal, and clears both tracks on reduced motion', () => {
  const { view, departing, media } = fixture();
  view.runPhoneTransition('push', departing);
  expect(view.phoneScreenAnimation.options.duration).toBe(280);
  expect(view.phoneScreenAnimation.options.delay ?? 0).toBe(0);
  view.runPhoneTransition('pop', departing);
  expect(view.phoneScreenAnimation.options.duration).toBeCloseTo(240 * Math.sqrt(.5));
  const exit = view.phoneExit;
  media.matches = true;
  view.runPhoneTransition(null);
  expect(exit.layer.remove).toHaveBeenCalled();
  expect(view.phoneScreenAnimation).toBeNull();
});

it('settles both sections even when their taps share a frame and cancel events arrive late', () => {
  const {view, media} = fixture();
  view.isPhoneLayout = () => true;
  const make = () => {
    const events: Record<string, () => void> = {};
    const motion = {cancel: vi.fn(), addEventListener: (k: string, fn: () => void) => {events[k] = fn;}};
    return {events, motion, animate: () => motion, addClass: vi.fn(), removeClass: vi.fn(), scrollHeight: 80};
  };
  const a = make(), b = make();
  const first = vi.fn(), second = vi.fn(), third = vi.fn();
  view.animateSectionCollapse(a, null, true, first);
  view.animateSectionCollapse(b, null, true, second);
  expect(first).toHaveBeenCalledOnce();
  expect(a.removeClass).toHaveBeenCalledWith('ms-clip-transition');
  a.events.cancel();
  expect(second).not.toHaveBeenCalled();
  media.matches = true;
  view.animateSectionCollapse(b, null, false, third);
  b.events.finish();
  expect(second).toHaveBeenCalledOnce();
  expect(third).toHaveBeenCalledOnce();
  expect(view.phoneCollapseAnimation).toBeNull();
});
