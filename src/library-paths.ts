import { isReservedLibraryPath } from './constants';
import { dirname, joinPath, isWithinPath } from './utils';

export type LibraryRoots = { notesFolder: string; rootFolder: string };
export const pathKey = (path: string) => path.normalize('NFC').toLowerCase();
export function overlaps(a: string, b: string): boolean {
  return isWithinPath(pathKey(a), pathKey(b)) || isWithinPath(pathKey(b), pathKey(a));
}

export function libraryTrash({notesFolder, rootFolder}: LibraryRoots): string {
  const parent = dirname(notesFolder);
  return joinPath(parent && parent === dirname(rootFolder) ? parent : notesFolder, 'Trash');
}

export function validRoot(path: unknown): path is string {
  return typeof path === 'string' && !/[:\\]/.test(path)
    && path.split('/').every(p => p.length > 0 && !p.startsWith('.') && p.trim() === p)
    && !isReservedLibraryPath(path);
}

export function safeRoots(roots: LibraryRoots): boolean {
  const {notesFolder: notes, rootFolder: projects} = roots;
  if (!validRoot(notes) || !validRoot(projects) || overlaps(notes, projects)) return false;
  const trash = libraryTrash(roots);
  // Only the dedicated child of Notes may be nested in a live root.
  return !overlaps(projects, trash) && !isWithinPath(pathKey(notes), pathKey(trash));
}

export function reservedChoice(path: string, current?: LibraryRoots): boolean {
  return !validRoot(path) || isReservedLibraryPath(path, current)
    || (!!current && isWithinPath(pathKey(path), pathKey(libraryTrash(current))));
}

// Other Folders live alongside Notes. In a legacy vault whose Notes are
// themselves top-level, this keeps the original top-level scope.
export function otherFolderBase(roots: LibraryRoots): string {
  return dirname(roots.notesFolder);
}

export function isOtherFolderPath(path: string, roots: LibraryRoots): boolean {
  const name = path.split('/').pop();
  return !!name && dirname(path) === otherFolderBase(roots) && validRoot(name) && validRoot(path)
    && !['ulixes', 'ulysses', 'notes', 'projects', 'trash', '_backups'].includes(pathKey(name))
    && !overlaps(path, roots.notesFolder) && !overlaps(path, roots.rootFolder)
    && !overlaps(path, libraryTrash(roots));
}
