import { createDetachedEl, domType, workspaceDocument } from '../windows';
import { syncSheetWindow } from './desktop-sheet-window';
import { ItemView, setIcon, WorkspaceLeaf } from 'obsidian';
import { VIEW_TYPE_WRITER_SHEET_LIST } from '../constants';
import { localKey } from '../storage-profile';
import type ManuscriptStudioPlugin from '../main';

export function updateReviewDot(plugin:ManuscriptStudioPlugin,host:HTMLElement) {
    const key=host.dataset.reviewId;
    const dot=host.querySelector?.('.ms-review-dot');
    const status=key && plugin.history?.reviewStatus?.(key);
    if (!status) {dot?.remove();return;}
    const marker=dot ?? host.createSpan({cls:'ms-review-dot',attr:{role:'img','aria-label':plugin.t('有待确认的修改','Edits to review')}});
    marker.classList.toggle('ms-awaiting-history',status==='saved');
    if (!dot) host.prepend(marker);
  }

// Desktop moves the mounted rows into a separate leaf. Subscribe on both
// hosts so a late history delivery can add or clear the dot without a redraw.
export function watchReviewDots(view:ItemView,plugin:ManuscriptStudioPlugin) {
  const stop=plugin.history?.observeVersions?.(key=>{
    if (!view.contentEl.isConnected || plugin.lock?.isLocked()) return;
    view.contentEl.querySelectorAll<HTMLElement>('[data-review-id]').forEach(el=>{
      if (!key || key===el.dataset.reviewId) updateReviewDot(plugin,el);
    });
  });
  if (stop) view.register(stop);
}

// Short-lived history only. Search terms must not be written to storage.
export function rememberListTop(positions: Map<string, number>, key: string, scroller: HTMLElement): void {
  // The phone drawer can be display:none while a vault refresh replaces
  // its rows. Its zero measurements do not describe a return to the top.
  if (!Number.isFinite(scroller.scrollTop) || scroller.clientHeight === 0) return;
  const limit = scroller.scrollHeight - scroller.clientHeight;
  const top = Number.isFinite(limit) ? Math.min(limit, scroller.scrollTop) : scroller.scrollTop;
  positions.delete(key);
  positions.set(key, Math.max(0, top));
  if (positions.size > 32) positions.delete(positions.keys().next().value!);
}

// Both full and local filter renders replace the scroller. Keep the heading
// in sync even when restoring a saved position never fires a scroll event.
export function restoreDesktopListTop(list: HTMLElement, top: number): void {
  const pane = list.closest?.<HTMLElement>('.manuscript-studio-sheet-list');
  // A newly created list is already at zero. Reading or writing scrollTop
  // just after insertion would force style and layout before row selection.
  if (top || !pane) list.scrollTop = top;
  if (!pane) return;
  const syncHeading = () => {
    if (list.isConnected) pane.classList.toggle('is-scrolled', list.scrollTop > 0);
  };
  if (top) {
    syncSheetWindow(list);
    syncHeading();
  } else pane.classList.remove('is-scrolled');
  list.addEventListener('scroll', syncHeading, { passive: true });
}

// Reserve most of the window for the sheet list and manuscript. Let very
// wide windows add space to the editor after the rails reach their caps.
export function writingSideWidths(total: number): [number, number] {
  return [
    Math.max(176, Math.min(236, Math.round(total * 0.16))),
    Math.max(194, Math.min(256, Math.round(total * 0.18))),
  ];
}

export class WriterSheetListView extends ItemView {
  private listShare?: number;

  onResize(): void {
    const tabs = this.containerEl.closest<HTMLElement>('.workspace-tabs');
    const split = tabs?.parentElement;
    if (!tabs || !split?.matches('.workspace-split.mod-root.mod-vertical')
      || split.querySelectorAll(':scope > .workspace-tabs, :scope > .workspace-split').length !== 2) return;
    const share = tabs.clientWidth / split.clientWidth;
    if (share > 0.08 && share < 0.5) this.listShare = share;
  }

  private owner: object | null = null;
  private readonly positions = new Map<string, number>();
  private listKey = '';
  private navigationCollapsed = false;
  private revealNavigation: (() => void) | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: ManuscriptStudioPlugin,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_WRITER_SHEET_LIST;
  }

  getDisplayText(): string {
    return this.plugin.t('文稿', 'Sheets');
  }

  getIcon(): string {
    return 'files';
  }

  async onOpen(): Promise<void> {
    // Keep the shared Ulixes component skin, but mount it in its own real
    // workspace leaf rather than pretending it is a second column inside the
    // library sidebar.
    this.contentEl.addClass('manuscript-studio-library', 'manuscript-studio-sheet-list');
    this.containerEl
      .closest<HTMLElement>('.workspace-tabs')
      ?.addClass('ms-sheet-list-tabs');
    watchReviewDots(this,this.plugin);
    this.plugin.attachSheetListView(this);
  }

  // New vertical splits get equal shares. Only seed that untouched layout,
  // then respect manual adjustments until an explicit layout reset.
  fitInitialSplit(reset = false, fitSides = false): void {
    const tabs = this.containerEl.closest<HTMLElement>('.workspace-tabs');
    const split = tabs?.parentElement;
    if (!tabs || !split?.matches('.workspace-split.mod-vertical')
      || tabs.closest('.mod-left-split, .mod-right-split')) return;
    const panes = Array.from(split.children).filter((el): el is HTMLElement =>
      domType(el, HTMLElement) && el.matches('.workspace-tabs, .workspace-split'));
    if (panes.length !== 2 || panes[0] !== tabs) return;
    // The host may reparent this leaf after onOpen.
    tabs.addClass?.('ms-sheet-list-tabs');
    const editor = panes[1]!;
    const left = tabs.getBoundingClientRect().width;
    const right = editor.getBoundingClientRect().width;
    if (!left || !right) return;
    const grow = Number(getComputedStyle(editor).flexGrow);
    if (!(grow > 0)) return;
    const main = split.matches('.mod-root') && !!split.parentElement
      && tabs.ownerDocument === workspaceDocument(this.app.workspace);
    const fresh = Math.abs(left - right) <= 2;
    let saved: unknown;
    if (main && !reset) {
      try { saved = this.app.loadLocalStorage?.(localKey('desktop-sheet-share')); }
      catch { /* Recreate the default split without device storage. */ }
    }
    const share = typeof saved === 'number' && saved > 0.08 && saved < 0.5 ? saved : undefined;
    // Only migrate the old squeezed preset once. A restored, hand-sized split
    // keeps its existing proportions, including after a disable/enable cycle.
    const squeezed = main && !share && !reset && right < 500 && (fresh || left <= 200)
      && split.clientWidth < split.parentElement.clientWidth * 0.59;
    if (!reset && !fresh && !squeezed) return;
    if (main && (fitSides || squeezed)) this.fitSidebars(split, reset || squeezed);
    const space = tabs.getBoundingClientRect().width + editor.getBoundingClientRect().width;
    const target = share && fresh ? Math.round(space * share)
      : Math.max(180, Math.min(288, Math.round(space * 0.30)));
    if (target >= space || (!reset && target * 2 >= space)) return;
    // A sum below one leaves blank space at the end of a flex container.
    if (grow < 1) editor.style.flexGrow = String(Math.max(1, grow));
    tabs.style.flexGrow = String(Math.max(1, grow) * target / (space - target));
  }

  private fitSidebars(split: HTMLElement, reset: boolean): void {
    const { leftSplit, rightSplit } = this.app.workspace;
    const root = split.parentElement;
    if (!root) return;
    const left = root.querySelector<HTMLElement>(':scope > .mod-left-split');
    const right = root.querySelector<HTMLElement>(':scope > .mod-right-split');
    const total = split.getBoundingClientRect().width
      + (left?.getBoundingClientRect().width ?? 0) + (right?.getBoundingClientRect().width ?? 0);
    // setSize is optional on older hosts. Only size visible Ulixes panes.
    const fit = (dock: typeof leftSplit & { size?: number; setSize?(width: number): void },
      pane: Element | null | undefined, width: number) => {
      if (!pane?.getBoundingClientRect().width || dock?.collapsed || (!reset && dock?.size !== 300)) return;
      dock?.setSize?.(width);
    };
    const [library, inspector] = writingSideWidths(total);
    fit(leftSplit, left?.querySelector('.manuscript-studio-library'), library);
    fit(rightSplit, right?.querySelector('.ms-dashboard-view'), inspector);
  }

  async onClose(): Promise<void> {
    if (this.listShare) {
      try { this.app.saveLocalStorage?.(localKey('desktop-sheet-share'), this.listShare); }
      catch { /* Device storage can be unavailable. */ }
    }
    this.containerEl
      .closest<HTMLElement>('.workspace-tabs')
      ?.removeClass('ms-sheet-list-tabs');
    this.plugin.handleSheetListViewClosed(this);
    this.positions.clear();
    this.owner = null;
    this.contentEl.classList?.remove('ms-reveal-library');
    this.contentEl.empty();
  }

  isOwnedBy(owner: object): boolean {
    return this.owner === owner;
  }

  getContentRoot(): HTMLElement {
    return this.contentEl;
  }

  renderFrom(
    owner: object,
    listKey: string,
    render: (container: HTMLElement) => void,
    options: {
      navigationCollapsed: boolean;
      listPositions?: Map<string, number>;
      revealNavigation: () => void;
    },
  ): void {
    const previous = this.contentEl.querySelector<HTMLElement>('.ms-sheets');
    const positions = options.listPositions ?? this.positions;
    if (this.owner !== owner) this.positions.clear();
    const previousList = previous?.querySelector<HTMLElement>('.ms-sheet-list');
    const previousKey = previous?.dataset.msListKey;
    if (this.owner === owner && previousKey && previousList) {
      rememberListTop(positions, 'list:' + previousKey, previousList);
    }
    const sameScope = this.owner === owner && this.listKey === listKey;

    // Keep the actual input connected through a metadata refresh. Restoring a
    // value and caret on a replacement cannot restore an IME composition.
    const controls = previous?.querySelector<HTMLElement>('.ms-library-controls');
    const focused = controls?.querySelector('input') === this.contentEl.ownerDocument.activeElement;
    const retained = sameScope && focused ? previous?.parentElement : null;
    const staging = retained ?? createDetachedEl(this.contentEl.ownerDocument, 'div');
    staging.addClass('ms-sheet-list-host');
    render(staging);
    if (retained && previous && controls) {
      // Rendering appends a fresh section. Its handlers close over this same
      // host, so subsequent local search and sort operations still target it.
      const next = staging.lastElementChild;
      const nextControls = next?.querySelector('.ms-library-controls');
      if (next && next !== previous && nextControls) {
        for (const selector of ['.ms-library-search-scope', '.ms-library-filter-button']) {
          const fresh = nextControls.querySelector(selector);
          if (fresh) controls.querySelector(selector)?.replaceWith(fresh);
        }
        for (const child of Array.from(previous.children)) if (child !== controls) child.remove();
        previous.dataset.msListKey = (next as HTMLElement).dataset.msListKey ?? '';
        while (next.firstChild && next.firstChild !== nextControls) controls.before(next.firstChild);
        nextControls.remove();
        previous.append(...Array.from(next.childNodes));
        next.remove();
      } else if (next !== previous) {
        previous.remove();
      }
    }
    this.promoteHeadingActionsToToolbar(staging);
    this.owner = owner;
    this.listKey = listKey;
    this.navigationCollapsed = options.navigationCollapsed;
    this.revealNavigation = options.revealNavigation;
    this.renderNavigationReveal(staging);
    if (!retained) this.contentEl.replaceChildren(staging);
    const section = staging.querySelector<HTMLElement>('.ms-sheets');
    const list = section?.querySelector<HTMLElement>('.ms-sheet-list');
    const key = section?.dataset.msListKey;
    if (list && key) restoreDesktopListTop(list, positions.get('list:' + key) ?? 0);
  }


  clearOwner(owner: object): void {
    if (this.owner !== owner) return;
    this.positions.clear();
    this.owner = null;
    this.listKey = '';
    this.revealNavigation = null;
    this.contentEl.classList?.remove('ms-reveal-library');
    this.contentEl.empty();
  }

  setNavigationCollapsed(collapsed: boolean): void {
    this.navigationCollapsed = collapsed;
    const host = this.contentEl.querySelector<HTMLElement>('.ms-sheet-list-host');
    if (!host) return;
    host.querySelector('.ms-sheet-list-navigation-reveal')?.remove();
    this.renderNavigationReveal(host);
  }

  private renderNavigationReveal(host: HTMLElement): void {
    this.contentEl.classList?.toggle('ms-reveal-library', this.navigationCollapsed && !!this.revealNavigation);
    if (!this.navigationCollapsed || !this.revealNavigation) return;
    // Once the library is collapsed this sheet toolbar becomes the first
    // visible Ulixes toolbar. Keep the restore action inside that real
    // toolbar rather than absolutely positioning it at x=10, where the macOS
    // traffic-light hit region can paint the button but intercept its click.
    const toolbar = host.querySelector<HTMLElement>('.ms-sheet-list-toolbar') ?? host;
    const button = createDetachedEl(host.ownerDocument ?? workspaceDocument(this.app?.workspace), 'button');
    button.className = 'clickable-icon ms-sheet-list-navigation-reveal';
    button.setAttrs({
      'aria-label': this.plugin.t('展开文库栏', 'Show Library sidebar'),
      'data-tooltip-position': 'top',
    });
    toolbar.insertBefore(button, toolbar.firstChild);
    setIcon(button, 'f7-panel-left');
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();

      // The library owner normally owns this state transition. Obsidian can,
      // however, detach the hidden left leaf from pointer routing while its
      // split is collapsed. Keep the owner callback for its local state, then
      // expand the native split directly as a defensive fallback so the
      // visible reveal control can never become a dead button.
      this.revealNavigation?.();
      const leftSplit = this.app.workspace.leftSplit;
      if (leftSplit.collapsed !== false && 'expand' in leftSplit) leftSplit.expand();
      if (this.navigationCollapsed) this.setNavigationCollapsed(false);
    });
  }

  /**
   * Ulysses keeps list-wide actions in the window toolbar and the selected
   * group name in a separate content heading below it. Only list-wide actions
   * (filter/search and create/empty) are promoted. Contextual actions such as
   * sorting remain beside the group title and appear on hover, matching the
   * native Ulysses hierarchy.
   */
  private promoteHeadingActionsToToolbar(host: HTMLElement): void {
    // `renderFrom` deliberately passes its staging host to the library
    // renderer, and that renderer adds the column class to the host itself.
    // Element.querySelector() never includes the element it is called on, so
    // the previous lookup silently skipped every real Notes/Project render.
    // Keep the descendant fallback for tests and older embedded layouts.
    const column = host.matches('.ms-project-sheets-column')
      ? host
      : host.querySelector<HTMLElement>('.ms-project-sheets-column');
    if (!column) return;

    // Always mount the window-toolbar plane, even while a large library is
    // still resolving its heading actions. Previously the toolbar only
    // existed when a brittle direct-child selector happened to match, which
    // let the group title jump into the macOS titlebar and underneath the
    // traffic lights on restored workspaces.
    column.querySelector(':scope > .ms-sheet-list-toolbar')?.remove();
    const heading = column.querySelector<HTMLElement>('.ms-sheets .ms-section-heading');
    const actions = heading?.querySelector<HTMLElement>('.ms-sheet-heading-actions');

    const toolbar = createDetachedEl(column.ownerDocument ?? workspaceDocument(this.app?.workspace), 'div');
    toolbar.className = 'ms-sheet-list-toolbar';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', this.plugin.t('文稿工具栏', 'Sheet toolbar'));
    const toolbarActions = actions
      ? Array.from(actions.children).filter(
        (item): item is HTMLElement => domType(item, HTMLElement)
          && item.classList.contains('ms-sheet-toolbar-action'),
      )
      : [];
    if (toolbarActions.length > 0) toolbar.append(...toolbarActions);
    toolbar.dataset.actionCount = String(toolbarActions.length);
    column.insertBefore(toolbar, column.firstChild);
  }
}
