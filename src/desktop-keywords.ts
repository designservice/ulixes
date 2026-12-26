// Reserve the overflow chip only when the complete row cannot fit.
export function fittingKeywords(widths: number[], available: number, more: number, gap: number): number {
  if (widths.reduce((total, w) => total + w + gap, -gap) <= available) return widths.length;
  let used = more;
  for (const [i, width] of widths.entries()) {
    used += width + gap;
    if (used > available) return i;
  }
  return widths.length;
}

export function appendKeywords(existing: string[], input: string): string[] {
  const seen = new Set(existing.map(word => word.toLowerCase()));
  const result = existing.slice();
  for (const item of input.split(/[,，\n]/u)) {
    const word = item.trim().replace(/^#+/u,'').trim();
    if (!word || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    result.push(word);
  }
  return result;
}

// Read all widths before changing a single chip. Resizing a long archive
// should cost one layout pass, even when hundreds of rows have keywords.
let observer: ResizeObserver | undefined;
function measureStrip(list: HTMLElement): () => void {
  const more = list.lastElementChild as HTMLElement;
  const chips = Array.from(list.children).slice(0,-1) as HTMLElement[];
  const available = list.getBoundingClientRect().width;
  const gap = parseFloat(getComputedStyle(list).columnGap) || 0;
  const widths = chips.map(chip => chip.getBoundingClientRect().width);
  const count = fittingKeywords(widths, available, more.getBoundingClientRect().width, gap);
  return () => {
    chips.forEach((chip,i) => { chip.style.visibility = i < count ? 'visible' : 'hidden'; });
    more.style.visibility = count < chips.length ? 'visible' : 'hidden';
    more.style.insetInlineStart = widths.slice(0,count).reduce((sum,w) => sum + w + gap,0) + 'px';
    more.title = chips.slice(count).map(el => el.textContent).join(', ');
  };
}

export function fitKeywordStrip(list: HTMLElement, edit: () => void): void {
  if (typeof ResizeObserver === 'undefined') return;
  list.addClass('ms-desktop-strip');
  observer ??= new ResizeObserver(entries => {
    const rows = new Set<HTMLElement>();
    for (const {target} of entries) {
      const row = target.closest<HTMLElement>('.ms-desktop-strip');
      if (row?.isConnected && row.lastElementChild) rows.add(row);
    }
    const paint = Array.from(rows,measureStrip);
    for (const update of paint) update();
  });
  observer.observe(list);
  for (const chip of Array.from(list.children)) {
    chip.classList.add('ms-desktop-word');
    observer.observe(chip);
  }
  const more = list.createSpan({cls:'ms-sheet-keyword ms-desktop-word ms-keyword-more'});
  more.createSpan({cls:'ms-keyword-dots',text:'…'});
  more.addEventListener('click', event => { event.stopPropagation(); edit(); });
}
