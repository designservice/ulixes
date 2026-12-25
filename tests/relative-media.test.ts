import { expect, it } from 'vitest';
import { TFile } from 'obsidian';
import { mediaReference, resolveMedia } from '../src/sheet-model';

it('keeps the exact asset after a library rename and a change in sheet depth', () => {
  const ref = mediaReference('Before/Book/Chapter', 'Before/Book/_assets/id/a b.pdf');
  expect(ref).toBe('../_assets/id/a b.pdf');
  const target = new TFile('After/Novel/_assets/id/a b.pdf');
  const other = new TFile('After/Other/_assets/id/a b.pdf');
  const files = new Map([[target.path, target], [other.path, other]]);
  const app = { vault: { getAbstractFileByPath: (p: string) => files.get(p) } } as never;
  const source = new TFile('After/Novel/Part/Chapter/a.md');
  expect(resolveMedia(app, source, ref)).toBe(target);
  expect(resolveMedia(app, source, 'Before/Book/_assets/id/a b.pdf')).toBe(target);
  const duplicate = new TFile('After/Novel/Part/_assets/id/a b.pdf');
  files.set(duplicate.path, duplicate);
  expect(resolveMedia(app, source, ref)).toBeNull();
  files.delete(duplicate.path);
  files.delete(target.path);
  expect(resolveMedia(app, source, ref)).toBeNull();
  expect(resolveMedia(app, source, '../_assets/id/../../Other/_assets/id/a b.pdf')).toBeNull();
});

it('recognizes the adjacent assets folder without searching the vault for bare filenames', () => {
  const target = new TFile('Notes/_assets/pic.png');
  const app = { vault: { getAbstractFileByPath: (p: string) => p === target.path ? target : null } } as never;
  const ref = mediaReference('Notes', target.path);
  expect(ref).toBe('./_assets/pic.png');
  expect(resolveMedia(app, new TFile('Notes/A.md'), ref)).toBe(target);
  expect(resolveMedia(app, new TFile('Notes/Nested/A.md'), ref)).toBeNull();
});
