import { describe, expect, it, vi } from 'vitest';
import { appendKeywords, fittingKeywords } from '../src/desktop-keywords';
import { quickMatches, sheetResultCopy } from '../src/quick-search';
import type { LibraryDocumentRecord } from '../src/types';

describe('desktop keyword shelf', () => {
  it('reserves a complete overflow pill and refits across fractional widths', () => {
    expect(fittingKeywords([20,40,60],126,23,3)).toBe(3);
    expect(fittingKeywords([20,40,60],125.9,23,3)).toBe(2);
    expect(fittingKeywords([20,40,60],88.9,23,3)).toBe(1);
    expect(fittingKeywords([210],110,23,3)).toBe(0);
    expect(fittingKeywords([90,6],99,23,3)).toBe(2);
  });
  it('preserves the original words, supports paste and avoids duplicate suggestions', () => {
    const current = ['One-liner','Act two'];
    expect(appendKeywords(current,'#one-liner, 旅行，#旅行\n#Draft')).toEqual([...current,'旅行','Draft']);
    expect(current).toEqual(['One-liner','Act two']);
  });
});

describe('quick search', () => {
  const groups = [{path:'Notes/2023',label:'Notes › 2023'}, {path:'Notes/2024',label:'Notes › 2024'}];
  const documents = [{file:{basename:'paper'},groupPath:'Notes/2023',title:'2023 review',
    excerpt:'opening',sheet:{keywords:['BatchGreen'],hasExplicitTitle:true}}] as LibraryDocumentRecord[];
  const source = {groups,documents};
  it('keeps the visible order and puts matching groups before their sheets', () => {
    const body = vi.fn(()=>'');
    expect(quickMatches(source,'',body)).toEqual([]);
    expect(quickMatches(source,'202',body).map(hit=>hit.path)).toEqual(['Notes/2023','Notes/2024','Notes/2023']);
    expect(quickMatches(source,'2023',body)[0]).toEqual(groups[0]);
    expect(quickMatches(source,'#BatchGreen',body)[0]?.document).toBe(documents[0]);
    expect(body).not.toHaveBeenCalled();
  });
  it('identifies headingless snippets and keeps their match and immediate folder visible',()=>{
    const doc={...documents[0]!,sheet:{...documents[0]!.sheet!,hasExplicitTitle:false},title:'opening'};
    const hit={path:'Archive/Work',section:'外部文件夹',label:'Archive › Work',preview:'字'.repeat(90)+'测试'};
    const copy=sheetResultCopy(hit,doc,['测试']);
    expect(copy).toEqual({title:'opening',preview:'…'+'字'.repeat(12)+'测试',ancestors:'外部文件夹 › Archive',parent:'Work'});
    expect(sheetResultCopy(hit,documents[0]!,[]).title).toBe('2023 review');
  });
  it('searches the full body but returns only a preview from the supplied scope', () => {
    const body = () => 'a'.repeat(600)+'海边散步';
    const hits = quickMatches(source,'海边',body);
    expect(hits[0]?.preview).toContain('海边');
    expect(hits[0]?.preview?.length).toBeLessThan(90);
    expect(quickMatches({groups:[],documents:[]},'海边',body)).toEqual([]);
  });
});

it('drops a cleared search, ignores its late failure, and reuses the new result set',async()=>{
  const {QuickSearchModal}=await import('../src/modals/quick-search');
  const scans: {active:()=>boolean, resolve:(s:any)=>void, reject:()=>void}[]=[];
  const load=vi.fn((active:()=>boolean)=>new Promise<any>((resolve,reject)=>scans.push({active,resolve,reject})));
  const source={groups:[],documents:[]};
  const modal=new QuickSearchModal({} as never,'Library',[],load,()=>'',vi.fn(),(_,en)=>en) as any;
  const input={value:'',removeAttribute:vi.fn()};
  const list={empty:vi.fn(),setText:vi.fn(),removeClass:vi.fn(),addClass:vi.fn()};
  Object.assign(modal,{input,list});
  const run=(query:string)=>{input.value=query;return modal.search();};
  const old=run('2');
  const oldAgain=run('20');
  expect(load).toHaveBeenCalledOnce();
  await run('');
  expect(scans[0]!.active()).toBe(false);
  const fresh=run('2023');
  scans[0]!.reject();
  await Promise.all([old,oldAgain]);
  expect(scans[1]!.active()).toBe(true);
  expect(list.setText).toHaveBeenLastCalledWith('Searching…');
  scans[1]!.resolve(source);
  await fresh;
  expect(list.setText).toHaveBeenLastCalledWith('No Matches Found');
  expect(list.removeClass).toHaveBeenCalledWith('ms-showing-hits');
  expect(list.addClass).not.toHaveBeenCalled();
  await run('202');
  expect(load).toHaveBeenCalledTimes(2);
  modal.onClose();
  expect(scans[1]!.active()).toBe(false);
});

it('keeps the first body line of a headingless sheet even with no excerpt', () => {
  const doc = {file:{basename:'paper'},groupPath:'Notes',title:'SIM card. No sim.',
    excerpt:'',sheet:{keywords:[],hasExplicitTitle:false}} as LibraryDocumentRecord;
  const source = {groups:[], documents:[doc]};
  expect(quickMatches(source,'sim',()=> '')[0]?.preview).toBe('SIM card. No sim.');
  doc.excerpt = 'Second line';
  const hit = quickMatches(source,'sim',()=> '')[0]!;
  expect(hit.preview).toBe('SIM card. No sim. Second line');
  expect(sheetResultCopy(hit, doc, [])).toMatchObject({title:doc.title, preview:'Second line'});
  const empty = {...doc, title:'paper', sheet:{...doc.sheet!, hasPreviewText:false}};
  expect(sheetResultCopy({...hit,preview:'paper'},empty,[],'空白稿片')).toMatchObject({title:'空白稿片',preview:''});
});
