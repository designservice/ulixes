// Phone previews can grow with titles, keywords and text size. Estimate only
// unseen rows, then retain measured heights as the window moves past them.
// A Fenwick tree stores the difference from the default, so both a long fling
// and correcting an individual height avoid walking every preceding sheet.
export class PhoneSheetMetrics {
  static readonly estimate = 108;
  readonly estimate = PhoneSheetMetrics.estimate;
  private readonly delta: Float64Array;
  // Successive scroll events usually stay in the same row. Cache only
  // that interval, never the contents or a second copy of the height tree.
  private last = -1;
  private from = 0;
  private until = 0;

  constructor(private readonly count: number) {
    this.delta = new Float64Array(count + 1);
  }

  top(index: number): number {
    let sum = index * this.estimate;
    for (let i = index; i > 0; i -= i & -i) sum += this.delta[i]!;
    return sum;
  }

  record(index: number, height: number): void {
    if (!Number.isFinite(height) || height <= 0 || index < 0 || index >= this.count) return;
    const diff = height - (this.top(index + 1) - this.top(index));
    if (!diff) return;
    if (index <= this.last) this.last = -1;
    for (let i = index + 1; i <= this.count; i += i & -i) this.delta[i]! += diff;
  }

  indexAt(offset: number): number {
    if (this.last >= 0 && offset >= this.from && offset < this.until) return this.last;
    let lo = 0, hi = this.count;
    let from = 0, until = Infinity;
    while (hi - lo > 1) {
      const mid = (lo + hi) >>> 1;
      const edge = this.top(mid);
      if (edge <= offset) {
        lo = mid;
        from = edge;
      } else {
        hi = mid;
        until = edge;
      }
    }
    this.last = lo;
    this.from = from;
    this.until = until;
    return lo;
  }
}
