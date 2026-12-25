import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Platform } from 'obsidian';
import { MigrationFlow } from '../src/modals/migration-modal';
import type { ImportCandidate, ImportScan } from '../src/importer/textbundle';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function candidate(groupPath: string, hash: string): ImportCandidate {
  return {
    title: groupPath,
    sourcePath: `${groupPath}.textbundle`,
    groupPath,
    markdown: `# ${groupPath}`,
    assets: [],
    kind: 'draft',
    order: 0,
    hash,
    warnings: [],
  };
}

function renderElement(): HTMLElement {
  return {
    checked: false,
    disabled: false,
    hidden: false,
    id: '',
    htmlFor: '',
    createDiv: vi.fn(() => renderElement()),
    createSpan: vi.fn(() => renderElement()),
    createEl: vi.fn(() => renderElement()),
    addEventListener: vi.fn(),
    setText: vi.fn(),
  } as unknown as HTMLElement;
}

describe('MigrationFlow project prompt lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('suspends the parent modal and prevents duplicate project prompts', async () => {
    const prompt = deferred<null>();
    const plugin = {
      app: {},
      createProjectFromUi: vi.fn(() => prompt.promise),
      repository: {
        listProjects: vi.fn(),
        getImportedHashes: vi.fn(),
      },
    };
    const modal = new MigrationFlow(plugin as never);
    (modal as unknown as { render: () => void }).render = vi.fn();

    const first = (modal as unknown as { createProject: () => Promise<void> }).createProject();
    const duplicate = (modal as unknown as { createProject: () => Promise<void> }).createProject();

    expect(plugin.createProjectFromUi).toHaveBeenCalledTimes(1);
    expect(plugin.createProjectFromUi).toHaveBeenCalledWith({ revealLibrary: false });
    expect(modal.containerEl.hidden).toBe(true);

    prompt.resolve(null);
    await Promise.all([first, duplicate]);

    expect(modal.containerEl.hidden).toBe(false);
  });

  it('selects the preferred Project when the migration wizard opens', async () => {
    const first = { rootPath: 'Writing/First', name: 'First' };
    const preferred = { rootPath: 'Writing/Preferred', name: 'Preferred' };
    const plugin = {
      app: {},
      repository: {
        listProjects: vi.fn(async () => [first, preferred]),
        getImportedHashes: vi.fn(async () => new Set<string>()),
      },
    };
    const modal = new MigrationFlow(plugin as never, preferred.rootPath);
    (modal as unknown as { render: () => void }).render = vi.fn();

    await modal.onOpen();

    expect((modal as unknown as { projectRoot: string }).projectRoot).toBe(preferred.rootPath);
    expect(plugin.repository.getImportedHashes).toHaveBeenCalledWith(preferred.rootPath);
  });

  it('renders a busy state before the initial target hash scan finishes', async () => {
    const hashes = deferred<Set<string>>();
    const project = { rootPath: 'Projects/Novel', name: 'Novel' };
    const plugin = {
      app: {},
      repository: {
        listProjects: vi.fn(async () => [project]),
        getImportedHashes: vi.fn(() => hashes.promise),
      },
    };
    const modal = new MigrationFlow(plugin as never, project.rootPath);
    const render = vi.fn();
    (modal as unknown as { render: () => void }).render = render;

    const opening = modal.onOpen();
    expect((modal as unknown as { busy: boolean }).busy).toBe(true);
    expect(render).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(plugin.repository.getImportedHashes).toHaveBeenCalled());

    hashes.resolve(new Set());
    await opening;

    expect((modal as unknown as { busy: boolean }).busy).toBe(false);
    expect(render).toHaveBeenCalledTimes(2);
  });

  it('blocks source selection when the initial target scan fails', async () => {
    const project = { rootPath: 'Projects/Novel', name: 'Novel' };
    const plugin = {
      app: {},
      scanMigrationFiles: vi.fn(),
      repository: {
        listProjects: vi.fn(async () => [project]),
        getImportedHashes: vi.fn(async () => { throw new Error('cache unavailable'); }),
      },
    };
    const modal = new MigrationFlow(plugin as never, project.rootPath);
    (modal as unknown as { render: () => void }).render = vi.fn();

    await expect(modal.onOpen()).resolves.toBeUndefined();
    const state = modal as unknown as {
      busy: boolean;
      targetError: string;
      handleFiles: (files: File[]) => Promise<void>;
    };
    expect(state.busy).toBe(false);
    expect(state.targetError).toContain('无法核对导入位置');
    expect(state.targetError).not.toContain('cache unavailable');

    await state.handleFiles([{} as File]);
    expect(plugin.scanMigrationFiles).not.toHaveBeenCalled();
  });

  it('falls back to Notes when the preferred Project no longer exists', async () => {
    const first = { rootPath: 'Writing/First', name: 'First' };
    const plugin = {
      app: {
        vault: { getAbstractFileByPath: vi.fn(() => null) },
        metadataCache: { getFileCache: vi.fn(() => null) },
      },
      settings: { notesFolder: 'My Notes' },
      repository: {
        listProjects: vi.fn(async () => [first]),
        getImportedHashes: vi.fn(async () => new Set<string>()),
      },
    };
    const modal = new MigrationFlow(plugin as never, 'Writing/Missing');
    (modal as unknown as { render: () => void }).render = vi.fn();

    await modal.onOpen();

    const state = modal as unknown as { projectRoot: string; targetMode: string; targetRoot: string };
    expect(state.targetMode).toBe('notes');
    expect(state.targetRoot).toBe('My Notes');
    expect(state.projectRoot).toBe('');
    expect(plugin.repository.getImportedHashes).not.toHaveBeenCalled();
  });

  it('routes a Notes target through runNotesMigration instead of Project migration', async () => {
    const candidates = [{ title: 'Opening', hash: 'hash' }];
    let receivedCandidates: unknown[] = [];
    let receivedIssues: unknown;
    const result = { imported: 1, skipped: 0, warnings: 0, failed: 0, rows: [] };
    const plugin = {
      app: {
        vault: { getAbstractFileByPath: vi.fn(() => null) },
        metadataCache: { getFileCache: vi.fn(() => null) },
      },
      settings: { notesFolder: 'My Notes' },
      repository: {
        listProjects: vi.fn(async () => []),
        getImportedHashes: vi.fn(async () => new Set<string>()),
      },
      runNotesMigration: vi.fn(async (items: unknown[], issues: unknown) => {
        receivedCandidates = [...items];
        const migrationIssues = issues as { warnings: string[]; skipped: string[]; groupMap: Map<string, string> };
        receivedIssues = { ...migrationIssues, groupMap: new Map(migrationIssues.groupMap) };
        return result;
      }),
      runMigration: vi.fn(),
      refreshLibraryViews: vi.fn(),
    };
    const modal = new MigrationFlow(plugin as never);
    (modal as unknown as { render: () => void; renderResult: () => void }).render = vi.fn();
    (modal as unknown as { renderResult: () => void }).renderResult = vi.fn();
    await modal.onOpen();
    const state = modal as unknown as {
      scan: { warnings: string[]; skipped: string[] };
      groupMap: Map<string, string>;
      runImport: (items: unknown[]) => Promise<void>;
    };
    await (modal as any).changeTarget('__odyssey_notes__');
    state.scan = { warnings: ['scan warning'], skipped: ['ignored'] };
    state.groupMap = new Map([['', 'My Notes/Inbox']]);

    await state.runImport(candidates);

    expect(receivedCandidates).toEqual([{ title: 'Opening', hash: 'hash' }]);
    expect(receivedIssues).toEqual({
      warnings: ['scan warning'],
      skipped: ['ignored'],
      groupMap: new Map([['', 'My Notes/Inbox']]),
    });
    expect(plugin.runMigration).not.toHaveBeenCalled();
    expect(plugin.refreshLibraryViews).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: 'Notes',
      targetMode: 'notes' as const,
      projectRoot: '',
      initialPath: 'Notes/A B 2',
      remainingPath: 'Notes/A B',
    },
    {
      label: 'Project',
      targetMode: 'project' as const,
      projectRoot: 'Projects/Novel',
      initialPath: 'Projects/Novel/A B 2',
      remainingPath: 'Projects/Novel/A B',
    },
  ])('replans $label preview groups from the selected candidates', ({
    targetMode,
    projectRoot,
    initialPath,
    remainingPath,
  }) => {
    const first = candidate('A:B', '1'.repeat(64));
    const second = candidate('A?B', '2'.repeat(64));
    const scan: ImportScan = { candidates: [first, second], warnings: [], skipped: [] };
    const modal = new MigrationFlow({
      app: {},
      settings: { notesFolder: 'Notes' },
    } as never);
    const state = modal as unknown as {
      targetMode: 'notes' | 'project';
      projectRoot: string;
      selected: Set<ImportCandidate>;
      groupMap: Map<string, string>;
      renderCandidate: (
        container: HTMLElement,
        item: ImportCandidate,
        alreadyImported: boolean,
        sameBatchDuplicate: boolean,
        onSelectionChange: () => void,
      ) => void;
      render: () => void;
      renderPreview: (container: HTMLElement, value: ImportScan) => void;
    };
    state.targetMode = targetMode;
    state.projectRoot = projectRoot;
    state.selected = new Set([first, second]);
    const selectionChange = { current: null as (() => void) | null };
    state.render = () => state.renderPreview(renderElement(), scan);
    state.renderCandidate = vi.fn((
      _container,
      item,
      _alreadyImported,
      _sameBatchDuplicate,
      onSelectionChange,
    ) => {
      if (item === first) selectionChange.current = onSelectionChange;
    });

    state.renderPreview(renderElement(), scan);
    expect(state.groupMap.get(second.groupPath)).toBe(initialPath);

    state.selected.delete(first);
    selectionChange.current?.();
    expect(state.groupMap.get(second.groupPath)).toBe(remainingPath);
  });

  it('distinguishes a visible or suspended modal from a detached stale instance', () => {
    const modal = new MigrationFlow({ app: {} } as never);

    expect(modal.isActive()).toBe(true);
    modal.containerEl.hidden = true;
    expect(modal.isActive()).toBe(true);
    modal.containerEl.isConnected = false;
    expect(modal.isActive()).toBe(false);
  });

  it('restores the wizard with the newly created project selected', async () => {
    const project = { rootPath: 'Writing/New novel', name: 'New novel' };
    const importedHashes = new Set(['snapshot-hash']);
    const plugin = {
      app: {},
      createProjectFromUi: vi.fn(async () => project),
      repository: {
        listProjects: vi.fn(async () => [project]),
        getImportedHashes: vi.fn(async () => importedHashes),
      },
    };
    const modal = new MigrationFlow(plugin as never);
    const render = vi.fn();
    (modal as unknown as { render: () => void }).render = render;

    await (modal as unknown as { createProject: () => Promise<void> }).createProject();

    const state = modal as unknown as {
      projectRoot: string;
      existingHashes: Set<string>;
    };
    expect(state.projectRoot).toBe(project.rootPath);
    expect(state.existingHashes).toBe(importedHashes);
    expect(modal.containerEl.hidden).toBe(false);
    expect(render).toHaveBeenCalledTimes(1);
  });
});

describe('source-first import', () => {
  function harness() {
    const plugin = {
      app: {}, t: (_: string,en: string) => en,
      scanBackupMigrationFiles: vi.fn(), scanMigrationFiles: vi.fn(),
      runBackupMigration: vi.fn(), runNotesMigration: vi.fn(),
    };
    const modal = new MigrationFlow(plugin as never) as any;
    modal.render = vi.fn();
    modal.compareBackup = vi.fn();
    return {modal,plugin};
  }
  it.each([0,1])('offers Done only if every sheet was previously imported (%s matching)', matching => {
    const {modal,plugin} = harness();
    const known=candidate('Known','hash');
    if (matching) modal.identical.add(known);
    modal.finish = vi.fn();
    modal.renderBackupPreview(modal.contentEl, {
      notes:[known], projects:[], warnings:[], skipped:[],
    });
    const button = modal.contentEl.querySelector('.ms-import-footer').children[matching ? 0 : 1];
    expect(button.textContent).toBe(matching ? 'Done' : 'Import 1 sheet');
    if (matching) {
      button.click();
      expect(modal.finish).toHaveBeenCalledOnce();
      expect(plugin.runBackupMigration).not.toHaveBeenCalled();
    }
  });

  it('previews a full backup without selecting a destination or writing', async () => {
    const {modal,plugin} = harness();
    const plan = {notes:[candidate('Demo','n')],projects:[]};
    plugin.scanBackupMigrationFiles.mockResolvedValue(plan);
    await modal.handleFiles([{name:'Library.zip'}],true);
    expect(modal.backupPlan).toBe(plan);
    expect(modal.scan).toBeNull();
    expect(plugin.scanMigrationFiles).not.toHaveBeenCalled();
    expect(plugin.runBackupMigration).not.toHaveBeenCalled();
  });
  it('does not silently treat the wrong backup ZIP as a batch of sheets', async () => {
    const {modal,plugin} = harness();
    plugin.scanBackupMigrationFiles.mockRejectedValue(Error('Expected one .ulbackup root Info.plist; found 0.'));
    await modal.handleFiles([{name:'Export.zip'}],true);
    expect(modal.sourceLabel).toContain('“Documents”');
    expect(plugin.scanMigrationFiles).not.toHaveBeenCalled();
    expect(modal.busy).toBe(false);
  });
  it('keeps project copies out of the general importer', async () => {
    const {modal,plugin} = harness();
    await modal.handleFiles([{name:'Book.ulixes.zip'}]);
    expect(modal.sourceLabel).toContain('Import project copy');
    expect(plugin.scanBackupMigrationFiles).not.toHaveBeenCalled();
    expect(plugin.scanMigrationFiles).not.toHaveBeenCalled();
  });
  it('keeps a plain Markdown directory in folder mode and retains material review for bundles',async()=>{
    const {modal,plugin}=harness();
    const doc={...candidate('Book','x'),sourcePath:'Book/one.md'};
    plugin.scanMigrationFiles.mockResolvedValue({candidates:[doc],warnings:[],skipped:[]});
    await modal.handleFiles([{name:'one.md',webkitRelativePath:doc.sourcePath}]);
    expect(modal.plainFolder).toBe(true);
    expect(modal.singleSheet).toBe(false);
    await modal.handleFiles([{name:'text.md',webkitRelativePath:'Book/Draft.textbundle/text.md'}]);
    expect(modal.plainFolder).toBe(false);
    expect(modal.plainSheets).toBe(false);
    expect(plugin.runNotesMigration).not.toHaveBeenCalled();
  });
  it('skips group warnings only for standalone text and resets on another selection', async () => {
    const {modal,plugin} = harness();
    plugin.scanMigrationFiles.mockResolvedValue({candidates:[candidate('Demo','a')],warnings:[]});
    await modal.handleFiles([{name:'test.md'}]);
    expect(modal.plainSheets).toBe(true);
    await modal.handleFiles([{name:'text.md',webkitRelativePath:'Draft.textbundle/text.md'}]);
    expect(modal.plainSheets).toBe(false);
    expect(plugin.runNotesMigration).not.toHaveBeenCalled();
  });
});

describe('import navigation', () => {
  async function welcome(intro = false, reducedMotion?: boolean) {
    const plugin = {
      app:{vault:{getAbstractFileByPath:()=>null}}, settings:{notesFolder:'Ulixes/Notes'},
      t: (_:string, en:string) => en, repository:{listProjects:vi.fn(async () => [])},
      lock:{isLocked:vi.fn(()=>false)}, onMigrationFlowClosed:vi.fn(), activateLibrary:vi.fn(async () => {}),
      scanBackupMigrationFiles:vi.fn(async()=>{throw Error('Expected one .ulbackup root Info.plist; found 0.');}),
      scanMigrationFiles:vi.fn(async()=>({candidates:[],warnings:[],skipped:[]})),
      runNotesMigration:vi.fn(),runBackupMigration:vi.fn(),
    };
    const flow = new MigrationFlow(plugin as never,undefined,true) as any;
    if (reducedMotion !== undefined) flow.contentEl.ownerDocument = {defaultView: {
      matchMedia: () => ({matches:reducedMotion}),setTimeout,clearTimeout,
    }};
    flow.dialog.titleEl.setText=vi.fn();
    flow.dialog.close=()=>flow.onClose();
    await flow.onOpen();
    if (!intro) flow.contentEl.querySelector('.ms-welcome-next').click();
    const rows=()=>[flow.contentEl.querySelector('.ms-welcome-start'),
      ...flow.contentEl.querySelector('.ms-import-choices').children];
    return {flow,plugin,rows};
  }

  it('types once with a correction and shows the tagline only after the last letter',async()=>{
    vi.useFakeTimers();
    try {
      const {flow,plugin}=await welcome(true,false);
      const find=(name:string)=>flow.contentEl.querySelector('.ms-welcome-'+name);
      const heading=find('wordmark');
      expect(heading.textContent).toBe('');
      expect(heading.attributes.get('aria-label')).toBe('Welcome to Ulixes');
      const times:number[]=[];
      const start=Date.now();
      for(const text of ['U','Ul','Uly','Ul','Uli','Ulix','Ulixe','Ulixes']){
        expect(find('typing')).toBeTruthy();
        vi.advanceTimersToNextTimer();
        times.push(Date.now()-start);
        expect(heading.textContent).toBe(text);
      }
      expect(times[3]!-times[2]!).toBeGreaterThan(240);
      expect(new Set(times.map((n,i)=>n-(times[i-1]??0))).size).toBeGreaterThan(4);
      expect(times.at(-1)).toBe(1865);
      expect(find('typing')).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
      find('next').click();
      find('back').click();
      expect(find('wordmark').textContent).toBe('Ulixes');
      expect(vi.getTimerCount()).toBe(0);
      expect(plugin.repository.listProjects).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it.each(['next','skip','close','reduced'])('cancels or bypasses welcome motion for %s',async action=>{
    vi.useFakeTimers();
    try {
      const {flow,plugin}=await welcome(true, action==='reduced');
      const find=(name:string)=>flow.contentEl.querySelector('.ms-welcome-'+name);
      if(action==='reduced') {
        expect(find('wordmark').textContent).toBe('Ulixes');
        expect(find('typing')).toBeNull();
      } else {
        vi.advanceTimersByTime(560);
        expect(find('wordmark').textContent).toBe('Uly');
        if(action==='close') flow.close();
        else find(action).click();
      }
      expect(vi.getTimerCount()).toBe(0);
      expect(plugin.activateLibrary).toHaveBeenCalledTimes(action==='skip'?1:0);
      expect(plugin.repository.listProjects).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('waits for Get started, goes back and never scans during navigation', async()=>{
    const {flow,plugin,rows}=await welcome(true);
    const find=(name:string)=>flow.contentEl.querySelector('.ms-welcome-'+name);
    expect(flow.dialog.titleEl.setText).toHaveBeenLastCalledWith('Welcome to Ulixes');
    expect(find('wordmark').textContent).toBe('Ulixes');
    expect(find('tagline').textContent).toBe('Focused writing in Obsidian.');
    expect(find('next').textContent).toBe('Get started');
    expect(flow.contentEl.querySelector('.ms-import-trigger')).toBeNull();
    find('next').click();
    expect(rows()).toHaveLength(3);
    find('back').click();
    expect(flow.contentEl.querySelector('.ms-import-trigger')).toBeNull();
    find('next').click();
    expect(rows()).toHaveLength(3);
    expect(plugin.activateLibrary).not.toHaveBeenCalled();
    expect(plugin.repository.listProjects).not.toHaveBeenCalled();
  });

  it.each([true,false])('skips to the library without scanning or importing from intro=%s',async intro=>{
    const {flow,plugin}=await welcome(intro);
    const skip=flow.contentEl.querySelector('.ms-welcome-skip');
    skip.click();
    skip.click();
    expect(plugin.activateLibrary).toHaveBeenCalledOnce();
    expect(plugin.onMigrationFlowClosed).toHaveBeenCalledOnce();
    expect(plugin.repository.listProjects).not.toHaveBeenCalled();
    expect(plugin.runNotesMigration).not.toHaveBeenCalled();
    expect(plugin.runBackupMigration).not.toHaveBeenCalled();
  });

  it('blocks navigation and pickers while locked or closed',async()=>{
    const {flow,plugin,rows}=await welcome();
    const row=rows()[1],input=vi.spyOn(row.children[0],'click');
    const click=()=>{
      row.querySelector('.ms-import-trigger').click();
      row.querySelector('.ms-import-pick').click();
      flow.contentEl.querySelector('.ms-welcome-skip')?.click();
    };
    plugin.lock.isLocked.mockReturnValue(true);
    click();
    flow.close();
    plugin.lock.isLocked.mockReturnValue(false);
    click();
    expect(input).not.toHaveBeenCalled();
    expect(plugin.activateLibrary).not.toHaveBeenCalled();
  });

  it.each(['en','zh'])('uses consistent file formats and recovery hints in %s',async language=>{
    const {flow,plugin,rows}=await welcome();
    if (language==='zh') plugin.t=(zh:string)=>zh;
    flow.renderWelcome();
    const expected=language==='zh'?['从 Ulysses 导入','导入文稿']:['Import from Ulysses','Import Documents'];
    const label=(r:any)=>r.querySelector('.ms-entry-label').textContent;
    expect(rows().slice(1).map(label)).toEqual(expected);
    const settings=new MigrationFlow(plugin as never) as any;
    settings.renderSourcePicker(settings.contentEl);
    const sections=settings.contentEl.querySelector('.ms-import-choices').children;
    expect(sections.map(label)).toEqual(language==='zh'?['Ulysses 文库备份','文稿']:['Ulysses Backup','Documents']);
    const formats=sections[1].querySelector('.ms-pick-detail').textContent;
    expect(formats).toBe(rows()[2].querySelector('.ms-pick-detail').textContent);
    expect(formats).toMatch(/Markdown.*TextPack.*ZIP/);
    await flow.handleFiles([{name:'Export.zip'}],true);
    expect(flow.sourceLabel).toContain(expected[1]);
    expect(plugin.runBackupMigration).not.toHaveBeenCalled();
    expect(plugin.runNotesMigration).not.toHaveBeenCalled();
  });

  it('opens only one group at a time and ignores clicks from collapsed options', async()=>{
    const {rows,plugin}=await welcome();
    const [,backup,documents]=rows();
    const trigger=(row:any)=>row.querySelector('.ms-import-trigger');
    const options=(row:any)=>row.querySelector('.ms-entry-options');
    const opened=vi.spyOn(backup.children[0],'click');
    expect(options(backup).hidden).toBe(true);
    trigger(backup).click();
    expect(options(backup).hidden).toBe(false);
    trigger(documents).click();
    expect(options(backup).hidden).toBe(true);
    expect(trigger(backup).attributes.get('aria-expanded')).toBe('false');
    expect(trigger(documents).attributes.get('aria-expanded')).toBe('true');
    backup.querySelector('.ms-import-pick').click();
    expect(opened).not.toHaveBeenCalled();
    trigger(documents).click();
    expect(options(documents).hidden).toBe(true);
    expect(plugin.repository.listProjects).not.toHaveBeenCalled();
  });

  it('uses direct file pickers when a mobile host lacks folder support',async()=>{
    const mobile=Platform.isMobile;
    try {
      Platform.isMobile=true;
      const {rows,plugin}=await welcome();
      for (const row of rows().slice(1)) {
        expect(row.querySelector('.ms-entry-options')).toBeNull();
        const open=vi.spyOn(row.children[0],'click');
        row.querySelector('.ms-import-trigger').click();
        expect(open).toHaveBeenCalledOnce();
        expect(row.querySelector('.ms-entry-detail').textContent).toContain('ZIP');
      }
      expect(plugin.repository.listProjects).not.toHaveBeenCalled();
    } finally { Platform.isMobile=mobile; }
  });

  it.each([1,2])('rejects a directory without relative paths before scanning, source %i',async index=>{
    const {flow,rows,plugin}=await welcome();
    const row=rows()[index];
    const folder=row.children.find((node:any)=>node.attributes.has('webkitdirectory'));
    folder.files=[{name:'Sample.md',webkitRelativePath:''}];
    folder.trigger('change');
    expect(flow.sourceLabel).toContain('ZIP');
    expect(plugin.scanBackupMigrationFiles).not.toHaveBeenCalled();
    expect(plugin.scanMigrationFiles).not.toHaveBeenCalled();
    expect(plugin.repository.listProjects).not.toHaveBeenCalled();
  });

  it('opens the empty library without checking or importing any files',async()=>{
    const {flow,plugin,rows}=await welcome();
    const choices=rows();
    expect(choices).toHaveLength(3);
    expect(choices[0].querySelector('.ms-welcome-label').textContent).toBe('Start Writing');
    expect(choices[1].querySelector('.ms-entry-label').textContent).toBe('Import from Ulysses');
    expect(choices[2].querySelector('.ms-entry-label').textContent).toBe('Import Documents');
    expect(flow.dialog.titleEl.setText).toHaveBeenLastCalledWith('Where would you like to start?');
    choices[0].click();
    expect(plugin.repository.listProjects).not.toHaveBeenCalled();
    expect(plugin.activateLibrary).toHaveBeenCalledOnce();
    expect(plugin.onMigrationFlowClosed).toHaveBeenCalledOnce();
  });

  it('invokes the right native input synchronously and leaves cancel untouched',async()=>{
    const {plugin,rows}=await welcome();
    for(const [index,expected] of [[1,'.zip'],[2,'.zip,.textpack,.md,.markdown,.txt']] as const){
      const row=rows()[index],input=row.children[0];
      expect(input.accept).toBe(expected);
      expect(input.multiple).toBe(index===2);
      const invoked=vi.spyOn(input,'click');
      row.querySelector('.ms-import-trigger').click();
      row.querySelector('.ms-import-pick').click();
      expect(invoked).toHaveBeenCalledOnce();
      input.files=[];
      input.trigger('change');
      expect(rows()[index]).toBe(row);
    }
    expect(plugin.repository.listProjects).not.toHaveBeenCalled();
    expect(plugin.activateLibrary).not.toHaveBeenCalled();
  });

  it('replaces a stalled folder input synchronously and ignores its late selection',async()=>{
    const {flow,rows}=await welcome();
    const row=rows()[2];
    const pick=row.querySelector('.ms-entry-options').children[1];
    row.querySelector('.ms-import-trigger').click();
    const scan=vi.spyOn(flow,'handleFiles').mockResolvedValue(undefined);
    pick.click();
    const stale=flow.picker;
    pick.click();
    const current=flow.picker;
    expect(current).not.toBe(stale);
    expect(current.hasAttribute('webkitdirectory')).toBe(true);
    current.files=stale.files=[{name:'Draft.md',webkitRelativePath:'Book/Draft.md'}];
    stale.trigger('change');
    expect(scan).not.toHaveBeenCalled();
    current.trigger('change');
    expect(scan).toHaveBeenCalledOnce();
  });

  it('returns to the same choices after a failed backup and accepts a different source',async()=>{
    const {flow,plugin,rows}=await welcome();
    await flow.handleFiles([{name:'Export.zip'}],true);
    expect(flow.sourceLabel).toContain('Import Documents');
    expect(plugin.scanMigrationFiles).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(3);
    await flow.handleFiles([{name:'Sample.md'}],false);
    expect(plugin.scanMigrationFiles).toHaveBeenCalledOnce();
    expect(plugin.runNotesMigration).not.toHaveBeenCalled();
    expect(plugin.runBackupMigration).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(3);
  });

  it('never scans a selection before a successful destination check, including on retry',async()=>{
    const {flow,plugin,rows}=await welcome();
    plugin.repository.listProjects.mockRejectedValueOnce(Error('offline'));
    await flow.handleFiles([{name:'Sample.md'}]);
    expect(flow.targetError).toContain('Could not check');
    expect(plugin.scanMigrationFiles).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(3);
    await flow.handleFiles([{name:'Sample.md'}]);
    expect(flow.targetError).toBe('');
    expect(plugin.scanMigrationFiles).toHaveBeenCalledOnce();
    expect(plugin.runNotesMigration).not.toHaveBeenCalled();
  });

  it.each(['lock','close'])('drops results after %s while checking the destination',async mode=>{
    const {flow,plugin}=await welcome();
    const wait=deferred<never[]>();
    plugin.repository.listProjects.mockReturnValueOnce(wait.promise);
    const action=flow.handleFiles([{name:'Sample.md'}]);
    if(mode==='lock')plugin.lock.isLocked.mockReturnValue(true);
    else flow.close();
    wait.resolve([]);
    await action;
    expect(plugin.scanMigrationFiles).not.toHaveBeenCalled();
    expect(plugin.runNotesMigration).not.toHaveBeenCalled();
    expect(plugin.activateLibrary).not.toHaveBeenCalled();
  });

  it('aborts a settings preview and ignores its late results on leaving the page', async () => {
    const pending = deferred<ImportScan>();
    const plugin = {
      app:{}, t: (_:string,en:string) => en, scanMigrationFiles:vi.fn(()=>pending.promise),
      onMigrationFlowClosed:vi.fn(),runNotesMigration:vi.fn(),
    };
    const {MockElement} = await import('obsidian');
    const page={container:new MockElement(), done:vi.fn()};
    const flow = new MigrationFlow(plugin as never,undefined,false,page as never) as any;
    expect(flow.dialog).toBeUndefined();
    const action=flow.handleFiles([{name:'sample.md'}]);
    const signal=plugin.scanMigrationFiles.mock.calls[0]![3];
    flow.close();
    expect(signal.aborted).toBe(true);
    pending.resolve({candidates:[candidate('A','a')], warnings:[], skipped:[]});
    await action;
    expect(page.container.children).toHaveLength(0);
    expect(page.done).not.toHaveBeenCalled();
    expect(plugin.runNotesMigration).not.toHaveBeenCalled();
    expect(flow.scan).toBeNull();
  });
});

describe('Saved import reports', () => {
  it('lists persisted backup summaries and destination reports without including normal sheets or unrelated libraries',async()=>{
    const { TFolder, TFile, MockElement }=await import('./mocks/obsidian');
    const base=new TFolder('Ulixes');
    const project=new TFolder('Ulixes/Projects/Book');
    const other=new TFolder('Ulixes/Diary');
    other.parent=base;
    base.children.push(other);
    const summary=new TFolder('Ulixes/Notes/_Ulixes Import');
    const parts=[other,project,new TFolder('Elsewhere')].map(root=>new TFolder(root.path+'/_migration'));
    const folders=[base,other,summary,...parts];
    const vault={getAbstractFileByPath:(path:string)=>folders.find(folder=>folder.path===path)};
    const bindReport=vi.fn();
    const flow=Object.assign(Object.create(MigrationFlow.prototype),{
      plugin:{app:{vault},settings:{notesFolder:'Ulixes/Notes',rootFolder:'Ulixes/Projects'},
        notesRepository:new (await import('../src/notes/notes-repository')).NotesRepository({vault} as never,()=> 'Ulixes/Notes')},

      projects:[{rootPath:project.path}],bindReport,t:(_cn:string,en:string)=>en,
    });
    const el=new MockElement();
    flow.renderReports(el);
    expect(el.children.length).toBe(0);
    const backup=new TFile(summary.path+'/Ulixes Backup 2024-01-01T01-00-00-000Z.md');
    backup.stat.ctime=100;
    summary.children.push(backup);
    for (const folder of parts) folder.children.push(new TFile(folder.path+'/import-report-2024-01-01-010000.md'),new TFile(folder.path+'/Draft.md'));
    flow.renderReports(el);
    expect(bindReport.mock.calls.map(call=>call[1])).toEqual([backup.path,
      'Ulixes/Projects/Book/_migration/import-report-2024-01-01-010000.md',
      'Ulixes/Diary/_migration/import-report-2024-01-01-010000.md']);
    expect(el.querySelector('.ms-import-reports')?.children.length).toBe(2);
  });
});

it('keeps previewed exclusions out of completion and announces additional skips and failures',()=>{
  const flow=Object.assign(Object.create(MigrationFlow.prototype),{t:(_cn:string,en:string)=>en});
  const result={imported:10,skipped:1,warnings:0,failed:0};
  expect(flow.resultSummary(result,1)).toBe('10 sheets imported');
  expect(flow.resultSummary({...result,skipped:2,failed:1},1)).toBe('10 sheets imported · 1 additional item skipped · 1 failed');
});
