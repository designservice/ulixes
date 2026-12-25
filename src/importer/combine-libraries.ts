import type {BackupImportPlan} from './ulysses-backup';
import {sanitizeName} from '../utils';
import {pathKey,validRoot} from '../library-paths';
export type LibrarySource={name:string; plan:BackupImportPlan};
export function combineLibraries(sources:LibrarySource[],limits:{maxEntries:number;maxReadBytes:number},
  t:(zh:string,en:string)=>string):BackupImportPlan {
  if (!sources.length) throw Error('Missing library');
  if (sources.length===1) return sources[0]!.plan;
  const result:BackupImportPlan={...sources[0]!.plan,notes:[],projects:[],warnings:[],skipped:[],unlistedStorages:[],groupAppearances:[]};
  const used=new Set<string>(),projects=new Set<string>(),projectIds=new Set<string>(),sheetIds=new Set<string>();
  let count=0,size=0;
  const unique=(name:string,taken:Set<string>)=>{
    const safe=sanitizeName(name,'Library');
    const stem=validRoot(safe)&&!safe.includes('/')?safe:'Library';
    let label=stem;
    for(let i=2;taken.has(pathKey(label));i++) label=stem+' '+i;
    taken.add(pathKey(label));
    return label;
  };
  const repeated=()=>new Error(t('多份备份含有相同的文稿或项目编号，请分别导入并核对差异。',
    'The backups share sheet or project IDs. Import them individually and compare changes.'));
  for(const {name,plan} of sources) {
    const folder=unique(name.replace(/(?:\.ulbackup)?\.zip$|\.ulbackup$/iu,''),used);
    const group=(path:string)=>{
      const parts=path.split('/').filter(Boolean);
      if(parts[0]?.toLowerCase()==='trash') return ['Trash',folder,...parts.slice(1)].join('/');
      if(parts[0]?.toLowerCase()==='groups') parts.shift();
      return ['Groups',folder,...parts].join('/');
    };
    const projectNames=new Map<string,string>();
    for(const p of plan.projects) {
      if(p.sourceId && projectIds.has(p.sourceId)) throw repeated();
      if(p.sourceId) projectIds.add(p.sourceId);
      const label=unique(p.name+' ('+folder+')',projects);
      projectNames.set(p.name,label);
      result.projects.push({...p,name:label});
    }
    const previous=new Set<string>();
    for(const c of [...plan.notes,...plan.projects.flatMap(p=>p.candidates)]) {
      if(c.sourceId && sheetIds.has(c.sourceId)) throw repeated();
      if(c.sourceId) previous.add(c.sourceId);
      count+=1+c.assets.length;
      size+=new TextEncoder().encode(c.markdown).length+c.assets.reduce((sum,x)=>sum+x.data.byteLength,0);
      if(count>limits.maxEntries || size>limits.maxReadBytes) throw Error(t('文库合计过大，请分批导入。','Import these libraries separately to stay within the size limit.'));
    }
    for(const id of previous)sheetIds.add(id);
    for(const c of plan.notes) result.notes.push({...c,groupPath:group(c.groupPath)});
    for(const a of plan.groupAppearances) result.groupAppearances.push(a.scope==='notes'?{...a,groupPath:group(a.groupPath)}:
      {...a,projectName:projectNames.get(a.projectName??'')});
    const marker='Storage was not listed in root orderedStorages and was not read: ';
    for(const msg of plan.warnings)result.warnings.push(msg.startsWith(marker)
      ? marker+folder+' · '+msg.slice(marker.length) : folder+' · '+msg);
    for(const item of plan.unlistedStorages??[]) result.unlistedStorages!.push({
      ...item,path:folder+' · '+item.path,name:folder+' · '+item.name,
    });
    for(const msg of plan.skipped)result.skipped.push(folder+' · '+msg);
  }
  return result;
}
