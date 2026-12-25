import type { TFile, WorkspaceLeaf } from 'obsidian';

export type VisitDirection = -1 | 1;
export type VisitMove = { leaf: WorkspaceLeaf; index: number };
export type VisitIntent = 'open' | 'preview' | VisitMove;

// Only the recent list persists. The cursor belongs to one editor and its
// entries retain file identity across renames, never just a reusable path.
export class SheetVisits {
  private entries: TFile[] = [];
  private cursor = -1;

  visit(file: TFile): void {
    if (this.entries[this.cursor] === file) return;
    this.entries.length = this.cursor + 1;
    this.entries.push(file);
    if (this.entries.length > 100) this.entries.shift();
    this.cursor = this.entries.length - 1;
  }

  destination(direction: VisitDirection, shown: TFile | null, valid: (file: TFile) => boolean) {
    // A folder preview sits outside the timeline. Back returns to the last
    // deliberate visit, without making that preview a Forward destination.
    const start = direction === -1 ? this.cursor : this.cursor + 1;
    for (let i = start; i >= 0 && i < this.entries.length; i += direction) {
      const file = this.entries[i]!;
      if (file !== shown && valid(file)) return { file, index: i };
    }
    return null;
  }

  // Commit only after the editor has actually opened the requested file.
  move(index: number, file: TFile): void {
    if (this.entries[index] === file) this.cursor = index;
  }
}
