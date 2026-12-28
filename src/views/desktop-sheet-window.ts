import { PhoneSheetMetrics } from './phone-sheet-metrics';

// Only flat lists use this. The complete ordered data
// remains in WriterLibraryView for filtering, commands and history navigation.
const windows = new WeakMap<HTMLElement, { sync(): void; reveal(index: number): void }>();

// Each divider belongs to the preceding row. Only its immediate neighbour
// matters, including a group heading or a virtual window's trailing spacer.
export function syncSheetDivider(row: Element | null | undefined): void {
  if (!row?.classList?.contains('ms-sheet-row')) return;
  const next = row.nextElementSibling;
  if (next?.classList.contains('ms-sheet-row')) {
    row.setAttribute('data-ms-next', next.classList.contains('is-active') ? 'active' : 'row');
  } else if (next?.classList.contains('ms-sheet-group-heading') || next?.classList.contains('ms-phone-sheet-group')) {
    row.setAttribute('data-ms-next', 'heading');
  } else row.removeAttribute('data-ms-next');
}

export function syncSheetWindow(list: HTMLElement): void {
  windows.get(list)?.sync();
}

export function revealWindowRow(list: HTMLElement, index: number): void {
  windows.get(list)?.reveal(index);
}

export function sheetRange(count: number, top: number, height: number, stride: number): [number, number] {
  const first = Math.min(count - 1, Math.max(0, Math.floor(top / stride)));
  const size = Math.max(1, Math.ceil(height / stride));
  const buffer = Math.max(12, size);
  return [Math.max(0, first - buffer), Math.min(count, first + size + buffer)];
}

export function mountSheetWindow(
  list: HTMLElement, count: number, create: (i: number) => HTMLElement,
  release: (row: HTMLElement) => void, phone = false,
): void {
  const spacer = () => list.createDiv({ attr: { 'aria-hidden': 'true' } });
  const before = spacer();
  const after = spacer();
  const rows = new Map<number, HTMLElement>();
  // A font-size change can alter the pitch without resizing the pane.
  const mobile = phone ? new PhoneSheetMetrics(count) : null;
  let pitch = mobile?.estimate ?? 0;
  let pendingReveal: number | undefined;
  const observer = new ResizeObserver(entries => {
    if (!list.isConnected) { observer.disconnect(); return; }
    if (mobile) {
      for (const entry of entries) {
        if (entry.target === list || entry.target.classList.contains('is-sliding')) continue;
        const i = Number(entry.target.getAttribute('aria-posinset')) - 1;
        if (entry.target !== rows.get(i)) continue;
        mobile.record(i, entry.borderBoxSize?.[0]?.blockSize ?? entry.target.getBoundingClientRect().height);
      }
      sync();
      return;
    }
    // At a million pixels, subtracting screen coordinates loses enough
    // precision to shift the end of the list by several whole rows.
    const box = entries.find(entry => entry.target === rows.get(start))?.borderBoxSize?.[0];
    if (box && box.blockSize > 0) pitch = box.blockSize;
    sync();
  });
  let start = 0, end = 0, stride = 0;
  function draw(lo: number, hi: number, step: number): void {
    if (lo === start && hi === end && step === stride) return;
    if (!mobile && start !== lo) observer.unobserve(rows.get(start)!);
    if (mobile && !after.parentElement) list.append(after);
    for (const [i, row] of rows) {
      if (i >= lo && i < hi) continue;
      if (mobile) observer.unobserve(row);
      release(row);
      const previous = row.previousElementSibling;
      row.remove();
      syncSheetDivider(previous);
      rows.delete(i);
    }
    let anchor: HTMLElement = after;
    for (let i = hi - 1; i >= lo; i--) {
      let row = rows.get(i);
      if (!row) {
        row = create(i);
        row.setAttribute('aria-posinset', String(i + 1));
        row.setAttribute('aria-setsize', String(count));
        list.insertBefore(row, anchor);
        syncSheetDivider(row);
        syncSheetDivider(row.previousElementSibling);
        rows.set(i, row);
        if (mobile) observer.observe(row);
      }
      anchor = row;
    }
    if (!mobile && (!end || start !== lo)) observer.observe(rows.get(lo)!);
    start = lo;
    end = hi;
    stride = step;
    if (mobile) {
      before.style.height = mobile.top(lo) + 'px';
      after.style.height = (mobile.top(count) - mobile.top(hi)) + 'px';
      // The phone draws its separator on every row except the last child.
      if (hi === count) after.remove();
      return;
    }
    // Before attachment the native scroller must already accept a saved
    // position. Measure the fractional, pixel-rounded pitch once mounted.
    const dated = !step && rows.get(lo)!.querySelector('.ms-sheet-created-stamp');
    const size = step ? step + 'px' : dated
      ? '(var(--ms-row-base-height) + 13px + var(--ms-row-gap))' : 'var(--ms-row-base-height)';
    before.style.height = 'calc(' + lo + ' * ' + size + ')';
    after.style.height = 'calc(' + (count - hi) + ' * ' + size + ')';
  }
  function measure(): number {
    if (!pitch) pitch = rows.get(start)!.getBoundingClientRect().height;
    return pitch;
  }
  function sync(): void {
    if (!list.isConnected) return;
    const height = list.clientHeight;
    if (!height) return;
    const step = measure();
    if (step <= 0) return;
    if (mobile && pendingReveal !== undefined) {
      list.scrollTop = Math.max(0, mobile.top(pendingReveal) + step / 2 - height / 2);
      pendingReveal = undefined;
    }
    const top = mobile ? mobile.indexAt(list.scrollTop) * step : list.scrollTop;
    const [lo, hi] = sheetRange(count, top, height, step);
    draw(lo, hi, step);
  }
  function reveal(i: number): void {
    if (i < 0 || i >= count || rows.has(i)) return;
    const step = measure();
    if (step <= 0) return;
    if (mobile && !list.clientHeight) {
      // The drawer can be hidden while a keyboard command changes the file.
      pendingReveal = i;
      draw(Math.max(i - 12, 0), Math.min(i + 13, count), step);
      return;
    }
    list.scrollTop = Math.max(0, (mobile?.top(i) ?? i * step) + step / 2 - list.clientHeight / 2);
    sync();
  }
  // Don't let native anchoring add a second scroll adjustment as the
  // spacers trade height with rows. Overlapping buttons retain their focus.
  list.addClass('ms-windowed-list');
  draw(0, Math.min(count, phone ? 24 : 40), pitch);
  windows.set(list, { sync, reveal });
  list.addEventListener('scroll', sync, { passive: true });
  observer.observe(list);
}
