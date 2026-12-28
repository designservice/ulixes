// The host may replace its header or one of its actions without a layout
// event. Keep the fallback buttons independent. Never observe editor text.
const tracked = new WeakMap<HTMLElement, MutationObserver>();

export function syncPhoneHeader(host: HTMLElement, active: boolean): void {
  let observer = tracked.get(host);
  if (!active) {
    observer?.disconnect();
    tracked.delete(host);
    host.removeClass('ms-nav-no-header', 'ms-nav-needs-back', 'ms-nav-needs-more');
    return;
  }
  const update = () => {
    const header = host.querySelector(':scope > .view-header');
    host.toggleClass('ms-nav-no-header', !header);
    host.toggleClass('ms-nav-needs-back', !header?.querySelector('[data-ms-phone-back]'));
    host.toggleClass('ms-nav-needs-more', !header?.querySelector('.ms-sheet-more-toggle'));
    if (!observer) return;
    observer.disconnect();
    observer.observe(host, { childList: true });
    if (header) observer.observe(header, {
      childList: true, subtree: true, attributeFilter: ['data-ms-phone-back', 'class'],
    });
  };
  const Observer = host.ownerDocument?.defaultView?.MutationObserver;
  if (!observer && Observer) {
    observer = new Observer(update);
    tracked.set(host, observer);
  }
  update();
}
