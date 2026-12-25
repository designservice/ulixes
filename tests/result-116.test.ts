import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform, TFile } from 'obsidian';
import { MigrationFlow } from '../src/modals/migration-modal';
import { reportName, reportTable, importIssue } from '../src/importer/report';
import { locationNotice } from '../src/modals/result-notice';

const notices = vi.hoisted(() => [] as {text:string;label?:string;click?:()=>void}[]);
vi.mock('obsidian', async importOriginal => ({
  ...await importOriginal<typeof import('obsidian')>(),
  Notice: class {
    messageEl: any;
    hide() {}
    constructor(text:string){
      const item:typeof notices[number]={text};
      notices.push(item);
      this.messageEl={createEl:(tag:string,options?:{text:string})=>{
        if(tag!=='button')return;
        item.label=options?.text;
        return {isConnected:true,addEventListener:(_:string,callback:Function)=>{
          item.click=()=>callback({stopPropagation:vi.fn()});
        }};
      }};
    }
  },
}));
afterEach(()=>{notices.length=0;vi.restoreAllMocks()});
const names=['/private/secret','C:\\Secret\\name','file:///secret','../secret','notes/../secret','\\\\host\\Secret','secret/Info.plist','secret/Content.xml','secret/info.json'];
describe.each(['en','zh'])('safe results %s',lang=>{
  const t=(zh:string,en:string)=>lang==='en'?en:zh;
  const path='Notes/_migration/report.md';
  function setup(warnings=1){
    const file=new TFile(path);
    const plugin={app:{vault:{getAbstractFileByPath:vi.fn(()=>file)}},t,privacyEpoch:2,lock:{isLocked:vi.fn(()=>false)},openPath:vi.fn()};
    const flow=new MigrationFlow(plugin as never) as any;
    flow.notifyResult({reportPath:path,imported:3,warnings,failed:0,skipped:0,rows:[]});
    return plugin;
  }
  it('reveals only a successfully opened report on phones', async()=>{
    const p=setup();
    const report=p.app.vault.getAbstractFileByPath();
    const leftSplit={collapsed:false,collapse:vi.fn()};
    const rightSplit={collapsed:true,collapse:vi.fn()};
    const getActiveFile=vi.fn(()=>new TFile('unrelated.md'));
    Object.assign(p.app,{workspace:{getActiveFile,leftSplit,rightSplit}});
    const original=Object.getOwnPropertyDescriptor(Platform,'isPhone');
    Object.assign(Platform,{isPhone:true});
    try {
      const open=(new MigrationFlow(p as never) as any).reportAction(path);
      await expect(open()).rejects.toThrow('Report did not become active');
      expect(leftSplit.collapse).not.toHaveBeenCalled();
      getActiveFile.mockReturnValue(report);
      await expect(open()).resolves.toBe(true);
      expect(leftSplit.collapse).toHaveBeenCalledOnce();
      expect(rightSplit.collapse).not.toHaveBeenCalled();
    } finally {
      if(original)Object.defineProperty(Platform,'isPhone',original);
      else Reflect.deleteProperty(Platform,'isPhone');
    }
  });
  it('keeps successful background imports silent',()=>{
    setup(0);
    expect(notices).toHaveLength(0);
  });
  it('still offers results once when an import needs attention',()=>{
    const p=setup();
    expect(notices[0]?.text).toBe(t('已导入 3 篇文稿 · 1 条提示','3 sheets imported · 1 warning'));
    expect(notices[0]?.label).toBe(t('查看导入结果','View Results'));
    expect(p.openPath).not.toHaveBeenCalled();
    notices[0]?.click?.();notices[0]?.click?.();
    expect(p.openPath).toHaveBeenCalledExactlyOnceWith(path);
  });
  it.each(['replacement','lock','epoch','revision'])('blocks stale clicks after %s',scenario=>{
    const p=setup();
    if(scenario==='replacement')p.app.vault.getAbstractFileByPath.mockReturnValue(new TFile(path));
    if(scenario==='revision')p.app.vault.getAbstractFileByPath().stat.mtime++;
    if(scenario==='lock')p.lock.isLocked.mockReturnValue(true);
    if(scenario==='epoch')p.privacyEpoch++;
    notices[0]?.click?.();
    expect(p.openPath).not.toHaveBeenCalled();
    expect(JSON.stringify(notices)).not.toContain('_migration');
  });
  it('does not put the history backup path in a notification',()=>{
    const p=setup();
    locationNotice(p as never,'OK','Notes/_exports/Private.json');
    expect(notices[1]?.label).toBe(t('查看位置','Show location'));
    expect(notices[1]?.text).toBe('OK');
    p.lock.isLocked.mockReturnValue(true);
    locationNotice(p as never,'Hidden','Private.json');
    expect(notices).toHaveLength(2);
  });
  it('does not echo machine paths, scanner diagnostics or system codes',()=>{
    for(const name of names)expect(reportName(name,t)).not.toMatch(/secret/i);
    for(const message of ['unknown SecretPhrase','Could not read a: SecretPhrase','Content.xml could not be parsed: SecretPhrase',
      'Failed to execute SecretPhrase','ignored: SecretPhrase','Verification failed. Do not use SecretPhrase']){
      expect(importIssue(message,t)).not.toContain('SecretPhrase');
    }
    const doc=reportTable([{status:'failed',sourcePath:'a\nsecret',detail:'EACCES: SecretPhrase',destinationPath:path}],t).join('\n');
    expect(doc).not.toMatch(/secret|EACCES/i);
    expect(doc).toContain(path);
  });
});

import { scanDetails } from '../src/importer/report';
describe.each(['zh', 'en'])('import review in %s', lang => {
  const t = (zh:string, en:string) => lang === 'zh' ? zh : en;
  it('pairs only exact scanner messages and hides internal package paths', () => {
    const a='Example.ulbackup/Notes.ulstoragebackup/Content/Groups-ulgroup/A.ulysses';
    const b='Example.ulbackup/Archive.ulstoragebackup';
    const unrelated='Cannot read preview: another source';
    const result=scanDetails([a,b,'story.bin'],[
      'Storage was not listed in root orderedStorages and was not read: '+b,
      unrelated,'Sheet package has no Content.xml and was skipped: '+a,
    ],t);
    expect(result.other).toEqual([unrelated]);
    expect(result.rows).toHaveLength(3);
    expect(result.rows[0]?.detail).toMatch(/正文|sheet text/);
    expect(result.rows[1]?.detail).toMatch(/清单|backup list/);
    expect(result.rows[2]?.sourcePath).toBe('story.bin');
    expect(reportTable(result.rows,t).join(' ')).not.toMatch(/ulysses|ulstoragebackup|ulbackup|Content.xml/);
  });
  it('does not close the inline report view or navigate after a path is reused', async () => {
    const path='Notes/_migration/report.md';
    const get=vi.fn(()=>new TFile(path));
    const file=get();
    get.mockReturnValue(file);
    const plugin={app:{vault:{getAbstractFileByPath:get}},t,privacyEpoch:1,lock:{isLocked:()=>false},openPath:vi.fn()};
    const flow=new MigrationFlow(plugin as never) as any;
    const open=flow.reportAction(path);
    get.mockReturnValue(new TFile(path));
    expect(await open()).toBe(false);
    expect(plugin.openPath).not.toHaveBeenCalled();
    get.mockReturnValue(file);
    expect(await open()).toBe(true);
    expect(plugin.openPath).toHaveBeenCalledExactlyOnceWith(path);
  });
});
