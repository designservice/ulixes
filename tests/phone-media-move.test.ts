import { expect, it, vi } from 'vitest';
import { MockElement, TFile, WorkspaceLeaf } from 'obsidian';
import Plugin from '../src/main';
import { PhoneInspector, WriterDashboardView } from '../src/views/dashboard-view';
import { MoveSheetModal } from '../src/modals/move-sheet-modal';

const t = (_zh: string, en: string) => en;

async function inspect(tab: 'outline' | 'attachments', referencesOnly = false) {
  const source = new TFile('Notes/A.md');
  const names = ['11111111-2222-4333-8444-555555555554.abc1234.png',
    '11111111-2222-4333-8444-555555555555.png', 'field guide.pdf'];
  const files = names.map(name => new TFile('Media/' + name));
  const plugin = new Plugin({
    vault: { cachedRead: async () => referencesOnly ? '' : names.map(name => '![[' + name + ']]').join('\n'),
      getAbstractFileByPath: (path: string) => files.find(file => file.path === path),
      getResourcePath: (file: TFile) => file.path },
    metadataCache: {
      getFileCache: () => referencesOnly
        ? { frontmatter: { 'odyssey-attachments': files.map(file => file.path) } }
        : { embeds: names.map(link => ({ link })), frontmatter: {} },
      getFirstLinkpathDest: (name: string) => files.find(file => file.name === name),
      resolvedLinks: {},
    },
    workspace: { getActiveFile: () => source },
  } as never);
  plugin.t = t;
  plugin.revealWritingHeading = vi.fn();
  const modal = new PhoneInspector(plugin, () => {});
  modal.close = vi.fn();
  for (const node of [modal.titleEl, modal.contentEl]) Object.assign(node, { setText: vi.fn() });
  modal.onOpen();
  await modal.display(source,tab);
  return { content: modal.contentEl as unknown as MockElement, source, plugin, files };
}

it('shows compact numbered media in the index and jumps to the correct reference',async()=>{
  const {content,source,plugin,files}=await inspect('outline');
  const rows=content.querySelector('.ms-media-index')!.children;
  expect(rows.map(row=>row.querySelector('.ms-media-name')?.textContent)).toEqual(['Image 1','Image 2','field guide.pdf']);
  expect(rows[1].dataset.attachmentPath).toBe(files[1].path);
  rows[1].click();
  expect(plugin.revealWritingHeading).toHaveBeenCalledWith(source,1);
});

it('gives images thumbnail buttons and keeps the PDF readable in the inspector',async()=>{
  const {content}=await inspect('attachments');
  const gallery=content.querySelector('.ms-media-gallery')!;
  expect(gallery.children.map(item=>item.hasClass('ms-media-tile'))).toEqual([true,true,false]);
  expect(gallery.querySelector('.ms-media-name')?.textContent).toBe('field guide.pdf');
  expect(content.querySelector('.ms-dashboard-attachment-bullet')).toBeNull();
  expect(content.querySelector('.ms-dashboard-section-action')).toBeTruthy();
});

it('keeps reference status accessible without covering desktop or phone thumbnails',async()=>{
  const {content,source,plugin}=await inspect('attachments',true);
  const dashboard=new WriterDashboardView(new WorkspaceLeaf(),plugin);
  dashboard.showTab('attachments');
  await dashboard.setSource(source);
  const desktop=dashboard.contentEl as unknown as MockElement;
  for (const tile of [desktop.querySelector('.ms-dashboard-attachment')!,content.querySelector('.ms-media-tile')!]) {
    expect(tile.attributes.get('aria-description')).toBe('Attached only');
    expect(tile.attributes.get('title')).toBe('Attached only');
    expect(tile.querySelector('.ms-reference-label')).toBeNull();
  }
  expect(content.querySelector('.ms-media-row')?.querySelector('.ms-reference-label')?.textContent).toBe('Attached only');
});

it('folding the current group or cancelling never chooses a destination',()=>{
  const choose=vi.fn();
  const modal=new MoveSheetModal({} as never,{
    root:'Notes',current:'Notes/A',heading:'Notes',t,choose,
    groups:['A','A/B','A/B/C'].map(name=>({name:name.split('/').pop()!,path:'Notes/'+name})),
    appearance:()=>({icon:null,color:null}),
  });
  modal.onOpen();
  const el=modal.contentEl as unknown as MockElement;
  const fold=el.querySelector('.ms-move-fold')!;
  const children=el.querySelector('.ms-move-children')!;
  fold.click();
  expect(children.hidden).toBe(true);
  expect(fold.attributes.get('aria-expanded')).toBe('false');
  fold.click();
  expect(children.hidden).toBe(false);
  const target=children.querySelector('.ms-move-target')!;
  expect(target.attributes.get('aria-label')).toBe('A › B');
  expect(target.attributes.get('title')).toBe('A › B');
  expect(target.dataset.groupPath).toBe('Notes/A/B');
  modal.onClose();
  target.click();
  expect(choose).not.toHaveBeenCalled();
});
