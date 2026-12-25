import {it,expect} from 'vitest';
import {otherPlan,otherGroup} from '../src/importer/other-folders';
const roots={notesFolder:'Ulixes/Notes',rootFolder:'Ulixes/Projects'};
it('routes standalone sheets together but preserves a source folder hierarchy',()=>{
  expect(otherPlan(['',''],roots,[],false).root).toBe('Ulixes/Imports');
  expect(otherPlan([''],roots,['Imports'],true).reuse).toBe(true);
  expect(otherPlan([''],roots,['Imports'],false).root).toBe('Ulixes/Imports 2');
  const p=otherPlan(['采访','采访/人物'],roots,['采访'],false);
  expect(p.root).toBe('Ulixes/采访 2');
  expect(otherGroup('采访/人物',p.parent)).toBe('人物');
  expect(otherGroup('采访',p.parent)).toBe('');
  expect(()=>otherGroup('其他/人物',p.parent)).toThrow();
});
it('never routes into hidden or reserved roots or an existing case alias',()=>{
  for(const input of ['Ulixes','ulixes','.obsidian','_assets','Archive']) {
    expect(otherPlan([input],roots,['archive'],false).root.split('/').pop()?.toLowerCase()).not.toBe(input.toLowerCase());
  }
});
