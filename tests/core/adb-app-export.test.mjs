import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,writeFile,readFile,readdir} from 'node:fs/promises';
import {AdbAppsService,parseInstalledApkPaths,requireInstalledApkPath,parseApkSnapshot} from '../../desktop/core/adb-apps-service.mjs';

const packageName='com.example.app';
const sourceRoot='/data/app/~~random==/com.example.app-x==';
const paths=[`${sourceRoot}/base.apk`,`${sourceRoot}/split_config.arm64_v8a.apk`,`${sourceRoot}/split_config.zh.apk`];
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const data=new Map(paths.map((source,index)=>[source,Buffer.from(`APK fixture ${index}`)]));
const snapshot=source=>`${source}\0${data.get(source).length}|100|12\0${digest(data.get(source))}\0`;
function fixture({wrongBytes=false,changed=false,unsafe=false}={}) {
  const calls=[];let queries=0;
  const service=new AdbAppsService({adb:{execute:async(args,options)=>{
    calls.push({args,options});
    if(args[2]==='pull') {await writeFile(args[4],wrongBytes?'broken':data.get(args[3]));return {stdout:'1 file pulled'};}
    if(args.includes('list'))return {stdout:`package:${packageName}`};
    if(args.includes('dumpsys'))return {stdout:'versionName=2.0\nversionCode=20 minSdk=26\nUser 10: installed=true enabled=0'};
    if(args.includes('path')) {
      queries++;
      return {stdout:(unsafe?['/data/user/0/private.apk']:changed&&queries>1?[paths[0]]:paths).map(source=>`package:${source}`).join('\n')};
    }
    const source=paths.find(source=>args[3]?.includes(source));
    if(source)return {stdout:snapshot(source)};
    throw new Error('Unexpected ADB command');
  }},apk:{}});
  return {service,calls};
}

test('APK listing keeps all split filenames and rejects unsafe paths or ambiguous names',()=>{
  assert.deepEqual(parseInstalledApkPaths(paths.map(value=>`package:${value}`).join('\n')),paths);
  for(const value of ['/sdcard/base.apk','/data/user/0/base.apk','/data/app/../user/base.apk','/data/app/./base.apk','/data/app//base.apk','/data/app/a.apk;id','/data/app/a b.apk','/data/app/CON.apk','/data/app\\base.apk'])assert.throws(()=>requireInstalledApkPath(value));
  for(const output of ['',`package:${paths[0]}\nerror: denied`,`package:${paths[0]}\npackage:${paths[0]}`,`package:${paths[0]}\npackage:/system/app/Demo/base.apk`])assert.throws(()=>parseInstalledApkPaths(output));
  assert.equal(requireInstalledApkPath('/system/priv-app/Settings/Settings.apk'),'/system/priv-app/Settings/Settings.apk');
  assert.equal(requireInstalledApkPath('/mnt/expand/1234-abcd/app/x/base.apk'),'/mnt/expand/1234-abcd/app/x/base.apk');
  assert.throws(()=>parseApkSnapshot('/data/app/base.apk\0broken\0fake\0'));
});

test('split APK export preserves base/splits and records hashes, versions, serial and user',async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'lsadh-apk-export-'));
  try {
    await writeFile(path.join(directory,'existing.apk'),'keep');
    const {service,calls}=fixture();
    const output=await service.exportApks({serial:'device-B',user:10,packages:[packageName],destination:directory});
    assert.equal(output.results[0].status,'success');
    const result=output.results[0],manifest=JSON.parse(await readFile(result.manifestPath,'utf8'));
    assert.equal(manifest.serial,'device-B');assert.equal(manifest.user,10);assert.equal(manifest.versionName,'2.0');assert.equal(manifest.versionCode,'20');
    assert.equal(manifest.files.length,3);assert.deepEqual(manifest.files.map(file=>file.role),['base','split','split']);
    for(const file of manifest.files) {
      assert.deepEqual(await readFile(path.join(result.destination,file.name)),data.get(file.sourcePath));
      assert.equal(file.sha256,digest(data.get(file.sourcePath)));
    }
    assert.ok(calls.every(call=>call.args[0]==='-s'&&call.args[1]==='device-B'));
    assert.ok(calls.filter(call=>call.args.includes('path')).every(call=>call.args.includes('10')));
    assert.equal(await readFile(path.join(directory,'existing.apk'),'utf8'),'keep');
    const again=await service.exportApks({serial:'device-B',user:10,packages:[packageName],destination:directory});
    assert.notEqual(again.results[0].destination,result.destination);
  } finally {await rm(directory,{recursive:true,force:true});}
});

test('corrupt pulls, changed split sets and unsafe package paths leave no partial export',async()=>{
  for(const scenario of [{wrongBytes:true},{changed:true},{unsafe:true}]) {
    const directory=await mkdtemp(path.join(os.tmpdir(),'lsadh-apk-fail-'));
    try {
      await writeFile(path.join(directory,'keep.txt'),'keep');
      const {service,calls}=fixture(scenario);
      const result=await service.exportApks({serial:'A',user:10,packages:[packageName],destination:directory});
      assert.equal(result.results[0].status,'failed');
      assert.deepEqual(await readdir(directory),['keep.txt']);
      if(scenario.unsafe)assert.equal(calls.filter(call=>call.args[2]==='pull').length,0);
    } finally {await rm(directory,{recursive:true,force:true});}
  }
});

test('APK exports validate selected user/package and honor cancellation without pulling files',async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'lsadh-apk-selection-'));
  try {
    const {service,calls}=fixture();
    for(const input of [{serial:'',user:10,packages:[packageName]},{serial:'A',user:'10;id',packages:[packageName]},{serial:'A',user:10,packages:['com.example;id']},{serial:'A',user:10,packages:['com.other.app']}])await assert.rejects(service.exportApks({...input,destination:directory}));
    const controller=new AbortController();controller.abort();
    const result=await service.exportApks({serial:'A',user:10,packages:[packageName],destination:directory,signal:controller.signal});
    assert.equal(result.cancelled,true);assert.deepEqual(result.results,[]);
    assert.equal(calls.filter(call=>call.args[2]==='pull').length,0);
  } finally {await rm(directory,{recursive:true,force:true});}
});

test('system app writes retain default protection and require both advanced authorization and confirmation',async()=>{
  const calls=[];
  const service=new AdbAppsService({adb:{execute:async args=>{calls.push(args);return {stdout:'Success'};}},apk:{}});
  service.list=async()=>({apps:[{id:'com.android.settings',system:true,enabled:true}]});
  for(const payload of [{confirmed:true},{allowSystemApps:true},{confirmed:true,allowSystemApps:'true'}])await assert.rejects(service.act({serial:'A',user:10,packages:['com.android.settings'],action:'uninstall',...payload}));
  assert.equal(calls.length,0);
  const result=await service.act({serial:'A',user:10,packages:['com.android.settings'],action:'uninstall',allowSystemApps:true,confirmed:true});
  assert.equal(result.results[0].status,'success');
  assert.deepEqual(calls[0],['-s','A','shell','pm','uninstall','--user','10','com.android.settings']);
  service.adb.execute=async()=>({stdout:'Failure [DELETE_FAILED_INTERNAL_ERROR]'});
  assert.equal((await service.act({serial:'A',packages:['com.android.settings'],action:'uninstall',allowSystemApps:true,confirmed:true})).results[0].status,'failed');
});
