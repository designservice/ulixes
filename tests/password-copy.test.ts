import {expect,it} from 'vitest';
import {passwordDescription} from '../src/password-copy';

const en = (_:string,english:string) => english;
const zh = (chinese:string) => chinese;
it('explains the local lock on each device and only warns about real side effects',()=>{
  expect(passwordDescription(en,'enable',true,false,false)).toBe('');
  expect(passwordDescription(en,'enable',false,false,false)).toContain('computer');
  expect(passwordDescription(zh,'enable',true,false,false)).toBe('');
  expect(passwordDescription(en,'enable',false,true,false)).toBe(passwordDescription(en,'enable',false,false,false));
  expect(passwordDescription(zh,'enable',false,true,false)).not.toContain('触控 ID');
  expect(passwordDescription(zh,'change',true,false,false)).toBe('');
  expect(passwordDescription(en,'change',false,false,false)).not.toMatch(/hint|Touch ID/);
  expect(passwordDescription(en,'change',false,true,true)).toMatch(/hint.*Touch ID/);
  expect(passwordDescription(zh,'disable',false,true,true)).toContain('触控 ID');
});

it('keeps setup focused on the moment the library locks',()=>{
  for(const mobile of [true,false]){
    expect(passwordDescription(en,'enable',mobile,false,false)).not.toMatch(/sync|encrypt/i);
    expect(passwordDescription(zh,'enable',mobile,false,false)).not.toMatch(/同步|加密/);
  }
});
