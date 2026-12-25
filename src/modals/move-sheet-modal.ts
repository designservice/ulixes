import { PrivateModal as Modal } from '../private-modal';
import { type App, setIcon } from 'obsidian';
import { odysseyIcon } from '../appearance-icons';
import type { FolderAppearance } from '../types';
import { dirname } from '../utils';

type Destination = { path: string; name: string };
type MoveOptions = {
  native?: boolean;
  t: (zh: string, en: string) => string;
  root: string;
  rootLabel?: string;
  heading: string;
  current: string;
  groups: Destination[];
  appearance: (path: string) => FolderAppearance;
  choose: (path: string) => void;
};

export class MoveSheetModal extends Modal {
  private settled = false;

  constructor(app: App, private readonly options: MoveOptions) { super(app); }

  onOpen(): void {
    const { t, root, current, heading, groups, appearance, choose } = this.options;
    this.modalEl.addClass('ms-writer-dialog', 'ms-move-dialog');
    this.contentEl.addClass('ms-move-content');
    this.titleEl.createSpan({ cls: 'ms-move-hint', text: this.options.native
      ? t('将这个文件移到新的组。', 'Move this file to a new group.')
      : t('将这篇文稿移到新的组。', 'Move this sheet to a new group.') });
    this.titleEl.createSpan({ text: t('文库', 'Library') });
    this.contentEl.createEl('h3', { text: heading });
    const card = this.contentEl.createDiv({ cls: 'ms-move-card' });
    // A selectable library root is a peer of Inbox. It never folds the whole list.
    const children = new Map<string, Destination[]>();
    const paths = new Set(groups.map(group => group.path));
    for (const group of groups) {
      const parent = dirname(group.path);
      const key = parent !== root && paths.has(parent) ? parent : '';
      if (!children.has(key)) children.set(key, []);
      children.get(key)!.push(group);
    }
    const render = (host: HTMLElement, parent: string, level: number, breadcrumb: string): void => {
      for (const { path, name } of children.get(parent) ?? []) {
        const label = path === root ? this.options.rootLabel ?? name
          : this.options.rootLabel && path === root + '/Inbox' ? t('收件箱', 'Inbox') : name;
        const location = breadcrumb ? breadcrumb + ' › ' + label : label;
        const row = host.createDiv({ cls: 'ms-move-row' });
        row.style.paddingInlineStart = Math.min(level, 5) * 20 + 'px';
        const target = row.createEl('button', {
          cls: 'ms-move-target',
          attr: { type: 'button', title: location, 'aria-label': location, 'data-group-path': path },
        });
        const icon = target.createSpan({ cls: 'ms-move-icon' });
        const look = appearance(path);
        const inbox = path === root + '/Inbox' && (!look.icon || look.icon === 'folder');
        setIcon(icon, odysseyIcon(inbox ? 'inbox' : look.icon ?? 'folder'));
        if (look.color) icon.style.color = look.color;
        target.createSpan({ cls: 'ms-move-label', text: label });
        if (path === current) {
          target.disabled = true;
          target.setAttribute('aria-current', 'location');
          row.addClass('is-current');
        } else {
          target.addEventListener('click', () => {
            if (this.settled) return;
            this.settled = true;
            this.close();
            choose(path);
          });
        }
        if (!children.has(path)) continue;
        const fold = row.createEl('button', {
          cls: 'ms-move-fold',
          attr: { type: 'button', 'aria-label': label, 'aria-expanded': 'true' },
        });
        const branch = host.createDiv({ cls: 'ms-move-children' });
        setIcon(fold, 'f7-chevron-down');
        fold.addEventListener('click', () => {
          branch.hidden = !branch.hidden;
          fold.setAttribute('aria-expanded', String(!branch.hidden));
          setIcon(fold, branch.hidden ? 'f7-chevron-right' : 'f7-chevron-down');
        });
        render(branch, path, level + 1, location);
      }
    };
    render(card, '', 0, '');
  }

  onClose(): void {
    this.settled = true;
    this.contentEl.empty();
  }
}
