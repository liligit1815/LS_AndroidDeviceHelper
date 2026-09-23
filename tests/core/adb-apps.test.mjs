import test from 'node:test';
import assert from 'node:assert/strict';
import {AdbAppsService,parsePackageList,parsePackageDetails,requireUser,requireAppId} from '../../desktop/core/adb-apps-service.mjs';

test('package list rejects error text and package/user argument injection',()=>{
  assert.deepEqual(parsePackageList('package:com.example.app\npackage:android\n'),['com.example.app','android']);
  assert.throws(()=>parsePackageList('Error: unknown user'));
  for(const value of ['x;id','a b','--user','a/b'])assert.throws(()=>requireAppId(value));
  for(const value of ['-1','all','0;id','1.2'])assert.throws(()=>requireUser(value));
});
test('package details select the requested user state',()=>{
  const output='versionName=2.0\nversionCode=20 minSdk=26\nUser 0: installed=true stopped=false enabled=0\nUser 10: installed=true stopped=true enabled=3';
  assert.equal(parsePackageDetails(output,0).enabled,true);
  assert.equal(parsePackageDetails(output,10).enabled,false);
  assert.equal(parsePackageDetails(output,11).enabled,null);
});
function fixture() {
  const calls=[];let operationOutput='Success';
  const service=new AdbAppsService({adb:{execute:async args=>{
    calls.push(args);
    if(args.includes('list'))return {stdout:args.includes('-s',3)?'package:com.android.settings':args.includes('-d')?'':'package:com.example.app\npackage:com.android.settings'};
    if(args.includes('resolve-activity'))return {stdout:'com.example.app/.MainActivity'};
    if(args.includes('start'))return {stdout:'Status: ok\nActivity: com.example.app/.MainActivity'};
    return {stdout:operationOutput};
  }},apk:{}});
  return {service,calls,setOutput:value=>operationOutput=value};
}
test('application list and commands preserve serial and Android user',async()=>{
  const {service,calls}=fixture();
  const list=await service.list({serial:'A',user:10});
  assert.equal(list.apps[1].system,true);assert.equal(list.user,10);
  await service.act({serial:'A',user:10,packages:['com.example.app'],action:'uninstall',confirmed:true});
  const command=calls.find(a=>a.includes('uninstall'));
  assert.deepEqual(command,['-s','A','shell','pm','uninstall','--user','10','com.example.app']);
});
test('system app preflight stops entire destructive batch and requires consent',async()=>{
  const {service,calls}=fixture();
  await assert.rejects(service.act({serial:'A',packages:['com.example.app'],action:'clear'}),/确认/);
  await assert.rejects(service.act({serial:'A',packages:['com.example.app','com.android.settings'],action:'uninstall',confirmed:true}),/系统应用/);
  assert.equal(calls.some(a=>a.includes('uninstall')),false);
});
test('exit-zero failure text never becomes an application success',async()=>{
  const {service,setOutput}=fixture();setOutput('Failure [DELETE_FAILED_INTERNAL_ERROR]');
  const result=await service.act({serial:'A',packages:['com.example.app'],action:'uninstall',confirmed:true});
  assert.equal(result.results[0].status,'failed');
});
test('application launch resolves and targets an explicit component and user',async()=>{
  const {service,calls}=fixture();
  const result=await service.act({serial:'A',user:10,packages:['com.example.app'],action:'launch'});
  assert.equal(result.results[0].status,'success');
  assert.deepEqual(calls.find(a=>a.includes('start')),['-s','A','shell','am','start','-W','--user','10','-n','com.example.app/.MainActivity']);
});
