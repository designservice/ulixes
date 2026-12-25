import { expect, it } from 'vitest';
import { TFile, WorkspaceLeaf } from 'obsidian';
import { WriterLibraryView } from '../src/views/library-view';
import { deriveSheetDisplay } from '../src/repository';
import { quickMatches } from '../src/quick-search';
import { normalizeSearch, searchHit } from '../src/sheet-search';
import type { LibraryDocumentRecord } from '../src/types';

const file = 'Screenshot 2023-01-01 at 1.00.00 PM.' + 'a7'.repeat(16) + '.png';
const heading = '# 访谈\n开场\n第一天\n第二天\n' + '沿途'.repeat(40);
const embeds = [
  '![](<folder (1)/' + file + '>)',
  '![[folder/' + file + '|320x240]]',
  '![](folder/' + file.replaceAll(' ', '%20') + ')',
  '![' + file + '](<folder/' + file + '>)',
  '![Screenshot 2023-01-01 at 1.00.00 PM.png](<folder/' + file + '>)',
];

function previews(sourceMarkdown: string, query: string) {
  const display = deriveSheetDisplay(sourceMarkdown, '旅行');
  const doc = {...display, file:new TFile('Notes/旅行.md'), groupPath:'Notes', documentType:'markdown',
    sheet:{...display,sourceMarkdown}} as LibraryDocumentRecord;
  const hits=quickMatches({documents:[doc],groups:[]},query,()=>normalizeSearch(sourceMarkdown),'图片文件名');
  const view=new WriterLibraryView(new WorkspaceLeaf(), {
    settings:{showMaterialsInLibrary:true},t:(zh:string)=>zh,
  } as never) as any;
  view.searchTerm=query;
  expect(view.filteredDocuments([doc])).toHaveLength(1);
  expect(hits).toHaveLength(1);
  expect(view.snippets.get(doc) ?? doc.excerpt).toBe(hits[0]?.preview);
  return hits[0]!.preview!;
}

it.each(embeds)('summarizes a filename-only match without exposing the destination in %s', embed=>{
  const source=heading+embed+' 结束';
  expect(previews(source,'2023')).toBe('图片文件名 · 2023');
  expect(previews(source,'screenshot')).toBe('图片文件名 · Screenshot');
  expect(searchHit(source,{query:'2023',scope:'anywhere'})?.from).toBe(source.indexOf('2023'));
});

it.each(embeds)('prefers visible prose and reveals the same occurrence for %s', embed=>{
  const source=heading+embed+' 我们在 2023 年重逢。'+embed;
  const snippet=previews(source,'2023');
  expect(snippet).toContain('我们在 2023 年重逢。');
  expect(snippet).not.toMatch(/Screenshot|a7a7|\.png|!\[/u);
  expect(searchHit(source,{query:'2023',scope:'anywhere'})?.from).toBe(source.indexOf('2023 年'));
});

it('retains captions and their original offsets, including non-image transclusions',()=>{
  const source=heading+'![[photo2023.jpg|旅行 2023]] ![河边](<x (2).png>) ![[采访笔记]]';
  const snippet=previews(source,'2023');
  expect(snippet).toContain('旅行 2023 河边 ![[采访笔记]]');
  expect(searchHit(source,{query:'2023',scope:'anywhere'})?.from).toBe(source.lastIndexOf('2023'));
  expect(searchHit(source,{query:'2023',scope:'image'})?.from).toBe(source.indexOf('2023'));
});
