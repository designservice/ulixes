import {it,expect,vi} from 'vitest';
import {SheetHistoryModal} from '../src/modals/sheet-history-modal';
import {MockElement} from './mocks/obsidian';

it('only compares the highlighted row with the current sheet, never another saved row',()=>{
  const detail=new MockElement();
  const getAttribute=function(this:MockElement,name:string){return this.attributes.get(name);};
  const selected={id:'18:17',body:'before'};
  const current={body:'current'};
  const other={id:'18:31',body:'current'};
  const renderDiff=vi.fn();
  const modal=Object.assign(Object.create(SheetHistoryModal.prototype),{
    selected,current,versions:[other,selected],detail,t:(cn:string)=>cn,reviewing:[],mode:'diff',renderDiff,
  });
  const nodes=(node:MockElement):MockElement[]=>[node,...node.children.flatMap(nodes)];
  Object.assign(MockElement.prototype,{getAttribute});
  try {
    modal.renderPreview();
    expect(renderDiff).toHaveBeenCalledWith(detail.querySelector('.ms-version-diff'),selected,current.body);
    expect(nodes(detail).some(el=>el.tagName==='select'||el.textContent==='⇄')).toBe(false);
    expect(detail.querySelector('.ms-restore-bar')?.hidden).toBe(false);
    expect(detail.querySelector('.ms-restore-original')).toBeTruthy();
    modal.mode='current';
    modal.renderPreview();
    expect(detail.querySelector('.ms-restore-bar')?.hidden).toBe(false);
    expect(detail.querySelector('.ms-restore-original')?.disabled).toBe(false);
    expect(detail.querySelector('.ms-restore-copy')).toBeTruthy();
    expect(detail.querySelector('.ms-restore-remove')).toBeTruthy();
    modal.selected=other;
    modal.renderPreview();
    expect(renderDiff).toHaveBeenCalledOnce();
    expect(detail.querySelector('.ms-restore-original')?.disabled).toBe(true);
    expect(detail.querySelector('.ms-history-match')).toBeTruthy();
    expect(detail.querySelector('.ms-restore-caption')).toBeNull();
    expect(detail.querySelector('.ms-version-modes')).toBeNull();
  } finally {Reflect.deleteProperty(MockElement.prototype,'getAttribute');}
});

it('previews what restore will remove from the current draft and bring back from the past',()=>{
  const root=new MockElement();
  const modal=Object.assign(Object.create(SheetHistoryModal.prototype),{t:(cn:string)=>cn});
  modal.renderDiff(root,{body:'今天\n去北京\n明天'},'今天\n去上海\n明天\n新段落');
  const nodes=(node:MockElement):MockElement[]=>[node,...node.children.filter(el=>typeof el!=='string').flatMap(nodes)];
  const text=(tag:string)=>nodes(root).filter(el=>el.tagName===tag).map(el=>el.textContent);
  expect(text('del')).toEqual(['上海','新段落']);
  expect(text('ins')).toEqual(['北京']);
});
