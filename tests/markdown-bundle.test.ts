import { MobileExportReceipt } from '../src/modals/mobile-export';
import { afterEach, expect, it, vi } from 'vitest';
import * as obsidian from 'obsidian';
import { TFile } from 'obsidian';
import { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } from '@zip.js/zip.js';
import { MarkdownBundle } from '../src/markdown-bundle';
import { PROP_ATTACHMENTS } from '../src/constants';
import Plugin from '../src/main';

const t = (_zh: string, en: string) => en;
afterEach(() => vi.restoreAllMocks());

function fixture() {
  const files = new Map<string, TFile>();
  const add = (path: string) => {
    const file = new TFile(path);
    files.set(path, file);
    return file;
  };
  const source = add('Notes/Group/Sheet.md');
  const readBinary = vi.fn(async (file: TFile) => new TextEncoder().encode(file.path).buffer);
  const app = {
    vault: {getAbstractFileByPath:(path:string)=>files.get(path), readBinary, adapter:{},
      createBinary:vi.fn(async (path:string,_data:ArrayBuffer)=>add(path)),create:vi.fn(async (path:string)=>add(path))},
    metadataCache:{getFirstLinkpathDest:(p:string)=>files.get(p) ?? [...files.values()].find(file => file.name === p)},
    workspace: {getActiveViewOfType:()=>null},
  };
  const bundle = new MarkdownBundle(app as never,t);
  return {app, bundle, source, add, readBinary};
}

async function unpack(data: Uint8Array) {
  const reader = new ZipReader(new Uint8ArrayReader(data));
  const result = new Map<string,string>();
  for (const entry of await reader.getEntries()) {
    if (!entry.getData) throw new Error('Missing ZIP data');
    const bytes = await entry.getData(new Uint8ArrayWriter(),{useWebWorkers:false,checkSignature:true});
    result.set(entry.filename,new TextDecoder().decode(bytes));
  }
  await reader.close();
  return result;
}

it('round trips Unicode, collisions, Markdown titles, Wiki captions, references and PDF anchors',async () => {
  const {bundle, add, source, readBinary} = fixture();
  const photo = add('Notes/Assets/图片 (1).png');
  const pdf = add('Notes/Group/source.pdf');
  const other = add('Project/图片 (1).png');
  const body = bundle.sheet(source,[
    '![hello](<../Assets/图片 (1).png> "title")',
    '![[图片 (1).png|300]]',
    '[document](source.pdf#page=2)',
    '![[source.pdf#page=3|Read me]]',
    '![[Project/图片 (1).png|另一个]]',
    '[fig]: ../Assets/图片%20(1).png',
    '<img src="source.pdf">',
  ].join('\n'));
  const path = 'assets/%E5%9B%BE%E7%89%87%20%281%29.png';
  expect(body).toContain('![hello](' + path + ' "title")');
  expect(body).toContain('![图片 (1).png](' + path + ')');
  expect(body).toContain('[document](assets/source.pdf#page=2)');
  expect(body).toContain('[Read me](assets/source.pdf#page=3)');
  expect(body).toContain('![另一个](' + path.replace('.png','-2.png') + ')');
  expect(body).toContain('[fig]: ' + path);
  expect(body).toContain('<img src="assets/source.pdf">');
  expect(readBinary).not.toHaveBeenCalled();
  const entries = await unpack((await bundle.archive('A.zip', body, () => true))!);
  expect(entries.size).toBe(4);
  expect(entries.get('A.md')).toBe(body);
  expect(entries.get('assets/图片 (1).png')).toBe(photo.path);
  expect(entries.get('assets/图片 (1)-2.png')).toBe(other.path);
  expect(entries.get('assets/source.pdf')).toBe(pdf.path);
  expect(readBinary).toHaveBeenCalledTimes(3);
});

it('includes managed media without exposing unrelated properties or duplicating the body image',async () => {
  const {bundle, add, source} = fixture();
  add('Assets/photo.png'); add('Assets/notes.pdf'); add('Assets/secret.png');
  vi.spyOn(obsidian,'getFrontMatterInfo').mockReturnValue({exists:true,frontmatter:'metadata'} as never);
  vi.spyOn(obsidian,'parseYaml').mockReturnValue({[PROP_ATTACHMENTS]:['Assets/photo.png','Assets/notes.pdf']});
  const body = bundle.sheet(source, '---\nprivate: yes\nodyssey-attachments: [Assets/photo.png, Assets/notes.pdf]\n---\n![[photo.png]]');
  expect(body).toBe('![photo.png](assets/photo.png)\n\n## Attachments\n\n- [notes.pdf](assets/notes.pdf)');
  expect((await unpack((await bundle.archive('a.zip',body,()=>true))!)).size).toBe(3);
});

it('does not collect code examples, notes, remote URLs or files outside the vault', () => {
  const {bundle,source,add} = fixture();
  add('Notes/Group/A.png'); add('Notes/B.md');
  const body = ['![](https://example.com/A.png)','[note](../B.md)','[[B.md]]','`![[A.png]]`',
    '~~~md','![](A.png)','~~~','![](../../../A.png)','![](file:///A.png)','![](gone.jpg)'].join('\n');
  expect(bundle.sheet(source,body)).toBe(body);
  expect(bundle.hasAssets).toBe(false);
  expect([...bundle.missing]).toEqual(['gone.jpg']);
});

it('uses each draft’s own folder and cancels on lock',async () => {
  const {bundle,source,add,readBinary} = fixture();
  add('Notes/Group/A.png'); add('Elsewhere/A.png');
  const body = [source,add('Elsewhere/B.md')].map(file=>bundle.sheet(file,'![](./A.png)')).join('\n');
  expect(body).toBe('![](assets/A.png)\n![](assets/A-2.png)');
  expect(await bundle.archive('book.zip',body,()=>!readBinary.mock.calls.length)).toBeNull();
  expect(readBinary).toHaveBeenCalledTimes(1);
});

it('the vault fallback writes a binary ZIP or plain Markdown from the live editor',async () => {
  const {app, source, add} = fixture();
  add('Notes/Group/A.png');
  const plugin = new Plugin(app as never, {} as never) as any;
  Object.assign(plugin,{app,t,lock:{isLocked:()=>false},settings:{notesFolder:'Notes'},
    repository:{findProjectRoot:()=>null,ensureFolder:vi.fn(),uniqueFilePath:(p:string)=>p},
    getLiveMarkdown:()=> '![[A.png]]'});
  const receipt = vi.spyOn(MobileExportReceipt.prototype,'open').mockImplementation(()=>{});
  await plugin.exportMarkdown({file:source});
  expect(receipt).toHaveBeenCalledOnce();
  const [file,data] = app.vault.createBinary.mock.calls[0]!;
  expect(file).toBe('Notes/_exports/Sheet.zip');
  expect((await unpack(new Uint8Array(data))).get('Sheet.md')).toBe('![A.png](assets/A.png)');
  plugin.getLiveMarkdown = () => 'Plain text';
  await plugin.exportMarkdown({file:source});
  expect(app.vault.create).toHaveBeenCalledWith('Notes/_exports/Sheet.md','Plain text');
});

it('supports legacy bare spaces as well as escaped paths and excludes hidden vault data', () => {
  const {source, add, bundle} = fixture();
  add('Notes/Group/Photo 1.png');
  add('.obsidian/settings.json');
  expect(bundle.sheet(source, '![](Photo 1.png)')).toBe('![](assets/Photo%201.png)');
  expect(bundle.sheet(source, '![图](Photo\\ 1.png)')).toBe('![图](assets/Photo%201.png)');
  expect(bundle.sheet(source, '[[.obsidian/settings.json]]')).toBe('[[.obsidian/settings.json]]');
});
