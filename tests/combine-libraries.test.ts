import {it,expect} from 'vitest';
import {combineLibraries} from '../src/importer/combine-libraries';
import type {BackupImportPlan} from '../src/importer/ulysses-backup';
function source(id:string) {
  return {name:'Novel.zip',plan:{notes:['Groups/Ideas','Trash/Old'].map(groupPath=>({groupPath,sourceId:id+groupPath,assets:[],markdown:'abc'})),
  projects:[{name:'Book',sourceId:id,candidates:[]}],groupAppearances:[{scope:'project',projectName:'Book',groupPath:'Draft'}],
  skipped:[],warnings:[]} as unknown as BackupImportPlan};
}
const limits={maxEntries:20,maxReadBytes:500};
const t=(zh:string)=>zh;
it('keeps a single backup unchanged, separates names and trash, and leaves the originals intact',()=>{
 const a=source('a'),b=source('b');
 expect(combineLibraries([a],limits,t)).toBe(a.plan);
 const result=combineLibraries([a,b],limits,t);
 expect(result.notes.map(c=>c.groupPath)).toEqual(['Groups/Novel/Ideas','Trash/Novel/Old','Groups/Novel 2/Ideas','Trash/Novel 2/Old']);
 expect(result.projects.map(p=>p.name)).toEqual(['Book (Novel)','Book (Novel 2)']);
 expect(result.groupAppearances[1]?.projectName).toBe('Book (Novel 2)');
 expect(a.plan.notes[0]?.groupPath).toBe('Groups/Ideas');
});
it('stops on overlapping identities or an oversized selection before writing',()=>{
 expect(()=>combineLibraries([source('a'),source('a')],limits,t)).toThrow(/相同/);
 expect(()=>combineLibraries([source('a'),source('b')],{...limits,maxReadBytes:5},t)).toThrow(/过大/);
});
