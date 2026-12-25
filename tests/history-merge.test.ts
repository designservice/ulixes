import {it,expect} from 'vitest';
import {comparisonDiff,proposeMerge,sharedBase,joinInsertions,insertionBase,threeWay,finishMerge} from '../src/history-merge';
import type {Version} from '../src/sheet-history';
const merge=(base:string|undefined,a:string,b:string,reverse=false)=>proposeMerge(base,a,b,reverse)?.map(x=>x.text).join('');
const base='观测在星期一。\n\n标本来自北京。\n\n晚上记录数据。';
const a=base.replace('一','二'),b=base.replace('北京','上海');
it('keeps both appended paragraphs and reverses only the two additions',()=>{
  expect(merge(base,base+'\n\nMac',base+'\n\niPhone')).toBe(base+'\n\nMac\n\niPhone');
  expect(merge(base,base+'\n\nMac',base+'\n\niPhone',true)).toBe(base+'\n\niPhone\n\nMac');
});
it('retains both independent edits',()=>expect(merge(base,a,b)).toBe(a.replace('北京','上海')));
it('does not assume the longer branch wins',()=>{
  expect(merge(base,base.replace('标本来自北京。',''),b)).toBeUndefined();
  expect(merge(base,base.replace('一','三'),base.replace('一','四'))).toBeUndefined();
});
it('identical edits are not duplicated',()=>expect(merge(base,a,a)).toBe(a));
it('never guesses at the base or joins partial words',()=>{
  expect(merge(undefined,a,b)).toBeUndefined();
  expect(merge('星期','星期三','星期四')).toBeUndefined();
  const x={base:'original',digest:'x'} as Version,y={base:'other',digest:'y',resumeBases:['original']} as Version;
  const orig={digest:'original'} as Version;
  expect(sharedBase(x,y,[orig])).toBe(orig);
  expect(sharedBase({...x,resumeBases:['other']},y,[orig])).toBeUndefined();
});

it('rejects insertions ambiguous across a repeated line',()=>{
  expect(joinInsertions('A\nB\nC','A\nB\nB\nC','A\nD\nB\nC')).toBeUndefined();
});
it('retains CRLF and the original closing paragraph in either merge direction',()=>{
  const orig='开篇\r\n\r\n结尾';
  const left='开篇\r\n\r\n第一句\r\n\r\n结尾',right='开篇\r\n\r\n第二句\r\n\r\n结尾';
  expect(joinInsertions(orig,left,right)?.map(x=>x.text).join('')).toBe('开篇\r\n\r\n第一句\r\n\r\n第二句\r\n\r\n结尾');
  expect(joinInsertions(orig,right,left,true)).toBeDefined();
});
it('reads earlier local end-only records and rejects invalid offsets',()=>{
  const row={body:'稿子\n\n追加',append:{base:'id',length:2}} as Version;
  expect(insertionBase(row)).toBe('稿子');
  expect(insertionBase({...row,append:{base:'id',length:2,at:3}})).toBeUndefined();
});
it('accepts full paragraph inserts sharing a sentence ending with the original',()=>{
  const lead='这行代表对照样本。',last='\n\n结束归档。';
  const phone='\n\n样本由iPhone登记。',mac='\n\n样本由 Mac 归档。';
  expect(joinInsertions(lead+last,lead+phone+last,lead+mac+last)?.map(x=>x.text).join('')).toBe(lead+phone+mac+last);
});

it.each(['\n','\n\n','\r\n','\r\n\r\n'])('merges every pair of independent single paragraph operations with separator %j',sep=>{
  const text=['甲','乙','丙','丁','戊','己'];
  const op=(x:string,type:number)=>type===0?[x+'改']:type===1?[]:[x,'新增'+x];
  for(let i=0;i<6;i++)for(let j=0;j<6;j++)if(i!==j){
    for(let m=0;m<3;m++)for(let n=0;n<3;n++){
      const left=text.flatMap((x,k)=>k===i?op(x,m):[x]).join(sep);
      const right=text.flatMap((x,k)=>k===j?op(x,n):[x]).join(sep);
      const expected=text.flatMap((x,k)=>k===i?op(x,m):k===j?op(x,n):[x]).join(sep);
      expect(merge(text.join(sep),left,right)).toBe(expected);
    }
  }
});
it('merges many replacements, deletions and independent inserts without relying on arrival order',()=>{
  const orig=Array.from({length:51},(_,i)=>'段落'+i);
  for(let seed=0;seed<100;seed++){
    const edit=(apply:number)=>orig.flatMap((x,i)=>{
      if(i%2 || !((1<<((seed+i/2)%2))&apply))return [x];
      switch((seed*7+i/2)%5){
        case 0:return [];
        case 1:return [x,'新增'+i];
        case 2:return ['插入'+i,x];
        default:return ['修改'+i];
      }
    }).join('\n\n');
    expect(merge(edit(0),edit(1),edit(2))).toEqual(edit(3));
    expect(merge(edit(0),edit(2),edit(1))).toEqual(edit(3));
  }
});
it('resolves only overlapping ranges, including delete vs replace, without dropping either clean edit',()=>{
  const orig='标题\n\n周一\n\n去北京\n\n仪器\n\n回家';
  const left=orig.replace('标题','手记').replace('周一','周二').replace('仪器\n\n','');
  const right=orig.replace('周一','周三').replace('仪器','两台仪器')+'\n\n钥匙';
  const plan=threeWay(orig,left,right);
  expect(plan.conflicts.map(c=>c.line)).toEqual([3,7]);
  const [first,second]=plan.conflicts;
  expect(first?.base).toEqual(['周一']);
  const choices=new Map([[first!,first!.a]]);
  expect(finishMerge(plan,choices)).toBeUndefined();
  choices.set(second!,second!.b);
  expect(finishMerge(plan,choices)?.map(s=>s.text).join('')).toBe('手记\n\n周二\n\n去北京\n\n两台仪器\n\n回家\n\n钥匙');
  choices.set(second!,[]);
  expect(finishMerge(plan,choices)?.map(s=>s.text).join('')).toBe(left+'\n\n钥匙');
});
it('can retain an empty result, common edits, Unicode and independent same-line text',()=>{
  expect(merge('A\nB','A','B')).toBe('');
  expect(merge('甲乙丙丁。','甲新乙丙丁。','甲乙丙四。')).toBe('甲新乙丙四。');
  expect(merge('北京','南京','北方')).toBeUndefined();
  expect(merge('go red now','go read now','go red now!')).toBe('go read now!');
  expect(merge('title\nline\nend','new\nline\nend','new\nline\nbye')).toBe('new\nline\nbye');
  expect(merge('👩‍💻\n今天','🧑‍💻\n今天','👩‍💻\n昨天')).toBe('🧑‍💻\n昨天');
});
it('deterministically orders more than one concurrent paragraph insertion',()=>{
  const base='甲\n\n乙\n\n丙';
  const x='甲\n\n甲一\n\n乙\n\n乙一\n\n丙',y='甲\n\n甲二\n\n乙\n\n乙二\n\n丙';
  expect(merge(base,x,y)).toBe('甲\n\n甲一\n\n甲二\n\n乙\n\n乙一\n\n乙二\n\n丙');
  expect(merge(base,x,y)).toBe(merge(base,y,x,true));
});
it('keeps a neighboring title and destination independent of two real disputes',()=>{
  const base='# 实验纪要\n\n周一动身。\n\n目的地是北京。\n\n带上仪器。\n\n晚上记录数据。';
  const a=base.replace('实验纪要','甲组纪要').replace('周一','周二').replace('北京','杭州').replace('带上仪器。\n\n','');
  const b=base.replace('周一','周三').replace('带上仪器。','带上两台仪器。')+'\n\n请记录编号。';
  const plan=threeWay(base,a,b);
  expect(plan.conflicts.map(c=>c.line)).toEqual([3,7]);
  const selected=new Map(plan.conflicts.map((c,i)=>[c,i?c.b:c.a]));
  expect(finishMerge(plan,selected)?.map(s=>s.text).join('')).toBe('# 甲组纪要\n\n周二动身。\n\n目的地是杭州。\n\n带上两台仪器。\n\n晚上记录数据。\n\n请记录编号。');
});
it('does not confuse adjacent additions and removals with equal counts of replacements',()=>{
  const orig='序言\n第1条内容。\n第2条内容。\n结尾';
  const left='序言\n手机第1条内容。\n第2条内容。\n结尾';
  const right='序言\n新增序言。\nMac第1条内容。\n结尾';
  const plan=threeWay(orig,left,right);
  expect(plan.conflicts.map(d=>d.b)).toEqual([['Mac第1条内容。']]);
  const choices=new Map(plan.conflicts.map(d=>[d,d.a]));
  expect(finishMerge(plan,choices)?.map(p=>p.text).join('')).toBe('序言\n新增序言。\n手机第1条内容。\n结尾');
});
it('localizes same-position text conflicts and does not combine edits within a word',()=>{
  expect(threeWay('序\n日期\n尾','序\n日期一\n尾','序\n日期二\n尾').conflicts.map(d=>d.base)).toEqual([['日期']]);
  expect(merge('desk','desak','dbesk')).toBeUndefined();
});
it('retains adjacent clean deletes when another device edited only one of those paragraphs',()=>{
  const plan=threeWay('A\nB\nC\nD','A\nD','A\nNew B\nC\nD');
  expect(plan.conflicts.map(d=>d.base)).toEqual([['B']]);
  expect(finishMerge(plan,new Map(plan.conflicts.map(d=>[d,d.b])))?.map(p=>p.text).join('')).toBe('A\nNew B\nD');
});

for(const eol of ['\n','\r\n'])for(const tail of ['',eol]){
  it('keeps travel paragraphs in every combination, including a leading blank and '+JSON.stringify([eol,tail]),()=>{
    const raw=(lines:string[])=>eol+lines.join(eol+eol)+tail;
    const base=raw(['# 实验设备清单','观测在星期一。','标本来自北京。','实验台备有仪器。','晚上记录数据。','结束归档。']);
    const expected=(day:string,camera:boolean,title='绿组实验纪要')=>raw(['# '+title,'观测在星期'+day+'。','标本来自杭州。',...camera?['实验台备有两台仪器。']:[],'晚上记录数据。','结束归档。','请标注样本编号。']);
    const mac=expected('三',true,'实验设备清单');
    const phone=raw(['# 绿组实验纪要','观测在星期二。','标本来自北京。','晚上记录数据。','结束归档。']);
    for(const [x,y] of [[mac,phone],[phone,mac]]){
      const plan=threeWay(base,x!,y!);
      expect(plan.conflicts.map(c=>c.line)).toEqual([4,8]);
      const [day,gear]=plan.conflicts;
      for(const a of [day!.a,day!.b])for(const b of [gear!.a,gear!.b]){
        expect(finishMerge(plan,new Map([[day!,a],[gear!,b]]))?.map(p=>p.text).join('')).toBe(expected(a[0]!.includes('三')?'三':'二',!!b.length));
      }
    }
    expect(comparisonDiff(mac,phone).map(c=>[c.before[0],c.after[0]])).toEqual([
      ['# 实验设备清单','# 绿组实验纪要'],['观测在星期三。','观测在星期二。'],['标本来自杭州。','标本来自北京。'],
      ['实验台备有两台仪器。',undefined],['请标注样本编号。',undefined]]);
  });
}
