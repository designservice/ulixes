/// <reference lib="es2022.intl" />
// Compare Markdown in caller-specified order. Restoration goes from current to selected.
// Keep source line numbers and literal text, including empty lines and markup.
export interface HistoryChange {
  oldLine: number;
  newLine: number;
  before: string[];
  after: string[];
}

export function historyDiff(before: string, after: string): HistoryChange[] {
  if (before === after) return [];
  const a = before ? before.split(/\r?\n/u) : [];
  const b = after ? after.split(/\r?\n/u) : [];
  return tokenDiff(a,b);
}

export function tokenDiff(a:string[],b:string[]):HistoryChange[] {
  const changes: HistoryChange[] = [];
  let i = 0, j = 0;
  let endA = a.length, endB = b.length;
  while (i < endA && j < endB && a[i] === b[j]) { i++; j++; }
  while (endA > i && endB > j && a[endA - 1] === b[endB - 1]) { endA--; endB--; }

  const emit = (x: number, y: number) => {
    if (x === i && y === j) return;
    changes.push({ oldLine: i + 1, newLine: j + 1, before: a.slice(i, x), after: b.slice(j, y) });
    i = x;
    j = y;
  };

  const rows = endA - i;
  const cols = endB - j;
  // Exact longest common subsequence for typical revisions. Bound the table
  // on phones and use matching, unique lines as anchors for long manuscripts.
  if (rows && cols && (rows + 1) * (cols + 1) <= 1_000_000) {
    const stride = cols + 1;
    const table = new Uint16Array((rows + 1) * stride);
    for (let x = rows - 1; x >= 0; x--) {
      for (let y = cols - 1; y >= 0; y--) {
        const p = x * stride + y;
        table[p] = a[i + x] === b[j + y] ? 1 + table[p + stride + 1]!
          : Math.max(table[p + stride]!, table[p + 1]!);
      }
    }
    let x = i, y = j, p = 0;
    while (x < endA && y < endB) {
      if (a[x] === b[y]) {
        emit(x, y);
        i = ++x;
        j = ++y;
        p += stride + 1;
      } else if (table[p + stride]! >= table[p + 1]!) {
        x++;
        p += stride;
      } else { y++; p++; }
    }
  } else if (rows && cols) {
    const index = new Map<string, number>();
    for (let y = j; y < endB; y++) {
      const line = b[y]!;
      if (line.trim()) index.set(line, index.has(line) ? -1 : y);
    }
    for (let x = i; x < endA && j < endB; x++) {
      const y = index.get(a[x]!);
      if (y === undefined || y < j) continue;
      let left = x, right = y;
      while (left > i && right > j && a[left - 1] === b[right - 1]) { left--; right--; }
      emit(left, right);
      i = x + 1;
      j = y + 1;
      while (i < endA && j < endB && a[i] === b[j]) { i++; j++; }
      x = i - 1;
    }
  }
  emit(endA, endB);
  return changes;
}

// Highlight the changed span of a short line without splitting emoji or combining marks.
export function historyHighlight(oldText: string, newText: string) {
  const whole = { prefix: '', removed: oldText, added: newText, suffix: '' };
  if (oldText.length + newText.length > 4096 || !Intl.Segmenter) return whole;
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const parts = (s: string) => Array.from(segmenter.segment(s), item => item.segment);
  const a = parts(oldText), b = parts(newText);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  return {
    prefix: a.slice(0, start).join(''), removed: a.slice(start, endA).join(''),
    added: b.slice(start, endB).join(''), suffix: a.slice(endA).join(''),
  };
}
