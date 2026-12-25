import { expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import Plugin from '../src/main';
import type { AttachmentRecord } from '../src/attachments';
import { imageCaption, mediaLine, updateCaption } from '../src/media-caption';

it('jumps to the embed rather than the first filename in properties or body text',()=>{
  const markdown='---\nodyssey-attachments: [a.png]\n---\nSee a.png\n![[a.png|100]]';
  const start=markdown.indexOf('![[');
  const record={file:new TFile('a.png'),managed:true,embedded:true,link:'a.png',position:start,
    ranges:[{start,end:markdown.length,original:markdown.slice(start)}]} as AttachmentRecord;
  expect(mediaLine(markdown,record)).toBe(4);
  expect(mediaLine(markdown,{...record,embedded:false,position:Number.MAX_SAFE_INTEGER,ranges:[]})).toBeNull();
});

it('keeps captions independent by image and rejects concurrent edits',()=>{
  const props={other:'unaltered'};
  expect(updateCaption(props,'one.jpg','','山')).toBe(true);
  expect(updateCaption(props,'two.jpg','','雨')).toBe(true);
  expect(updateCaption(props,'one.jpg','','other')).toBe(false);
  expect(imageCaption(props,'one.jpg')).toBe('山');
  expect(updateCaption(props,'one.jpg','山','')).toBe(true);
  expect(imageCaption(props,'two.jpg')).toBe('雨');
  expect(updateCaption(props,'two.jpg','雨','')).toBe(true);
  expect(props).toEqual({other:'unaltered'});
});

it('saves only to the source sheet and preserves dates and other fields',async()=>{
  const source=new TFile('Notes/A.md'), image=new TFile('Media/A.png');
  const props={tags:['stay']};
  const processFrontMatter=vi.fn(async(_file,edit)=>edit(props));
  const plugin=new Plugin({vault:{read:async()=>'',getAbstractFileByPath:(p:string)=>p===source.path?source:image},
    workspace:{getLeavesOfType:()=>[]}, fileManager:{processFrontMatter}} as never) as any;
  plugin.repository={findProjectRoot:()=>null};
  plugin.isOdysseyWritingFile=()=>true;
  await plugin.saveImageCaption(source,image,'','第一版');
  expect(processFrontMatter).toHaveBeenCalledWith(source,expect.any(Function),{mtime:source.stat.mtime,ctime:source.stat.ctime});
  expect(imageCaption(props,image.path)).toBe('第一版');
  expect(props.tags).toEqual(['stay']);
  plugin.lock={isLocked:()=>true};
  await expect(plugin.saveImageCaption(source,image,'第一版','新版')).rejects.toThrow();
  expect(processFrontMatter).toHaveBeenCalledTimes(1);
});

it('finds the image after text shifts and ignores other links, empty properties and dividers', () => {
  const original = '![[a.png|100]]';
  const record = {file:new TFile('a.png'),embedded:true,link:'a.png',position:9,
    ranges:[{start:9,end:9+original.length,original}]} as AttachmentRecord;
  const markdown = '---\n---\nSee a.png [[another]]\n![[beta.png]]\n'+original+'\n---\nMore';
  expect(mediaLine(markdown,record)).toBe(4);
  expect(mediaLine(markdown,{...record,ranges:[]})).toBe(4);
  expect(mediaLine('---\nfile: ![[a.png]]\n...\n![[beta.png]]',{...record,ranges:[]})).toBeNull();
});

it('preserves extra caption fields and refuses duplicate entries after sync', () => {
  const row = {path:'a.jpg',caption:'A',credit:'author'};
  const props = {'odyssey-image-captions':[row, {...row,caption:'B'}]};
  expect(updateCaption(props,row.path,'A','C')).toBe(false);
  expect(props['odyssey-image-captions']).toHaveLength(2);
  props['odyssey-image-captions'].pop();
  expect(updateCaption(props,row.path,'A','C')).toBe(true);
  expect(props['odyssey-image-captions']).toEqual([{...row,caption:'C'}]);
});
