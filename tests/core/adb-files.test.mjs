import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {AdbFilesService,shellQuote,devicePath,requireWindowsFilename,resolveFileConflict,parseDirectoryRecords} from '../../desktop/core/adb-files-service.mjs';
import {TaskCoordinator} from '../../desktop/core/task-coordinator.mjs';

test('file tasks block conflicting operations on the same device without blocking another device',()=>{
  const coordinator=new TaskCoordinator();
  coordinator.start({id:'copy',deviceKey:'A',type:'adb-files-read'});
  for(const type of ['adb-reboot','apk-install','adb-files-write']) assert.throws(()=>coordinator.start({id:type,deviceKey:'A',type}),/当前设备/);
  assert.doesNotThrow(()=>coordinator.start({id:'other',deviceKey:'B',type:'adb-files-write'}));
  coordinator.finish('copy');
  assert.doesNotThrow(()=>coordinator.start({id:'restart',deviceKey:'A',type:'adb-reboot'}));
});

test('remote paths reject traversal/root deletion and quote shell metacharacters',()=>{
  assert.equal(devicePath('/sdcard//Download/'),'/sdcard/Download');
  for(const p of ['/data/local','/sdcard/../data','/sdcardish/x','/sdcard/a\0b'])assert.throws(()=>devicePath(p));
  assert.throws(()=>devicePath('/sdcard',{allowRoot:false}));
  assert.equal(shellQuote("a'b;$(id)"),"'a'\\''b;$(id)'");
});
test('Windows export rejects reserved names, separators and trailing dots',()=>{
  for(const name of ['CON.txt','com1','a:b','a\\b','a.','a ','..'])assert.throws(()=>requireWindowsFilename(name));
  assert.equal(requireWindowsFilename('中文 空格.txt'),'中文 空格.txt');
});
test('conflict names are unique and honor case-insensitive Windows destinations',()=>{
  assert.deepEqual(resolveFileConflict('demo.apk',['DEMO.apk','demo (1).apk'],'rename',{caseInsensitive:true}),{name:'demo (2).apk',action:'create'});
  assert.equal(resolveFileConflict('x',['x'],'skip').action,'skip');
  assert.throws(()=>resolveFileConflict('x',[],'unknown'));
});
test('NUL directory records handle spaces, quotes and pipes without column splitting',()=>{
  const entries=parseDirectoryRecords(['41ed|0|100','folder','81a4|42|100',"a | 'b.txt",'a1ff|8|100','link',''].join('\0'),'/sdcard');
  assert.deepEqual(entries.map(e=>[e.name,e.type,e.size]),[['folder','folder',0],["a | 'b.txt",'file',42],['link','symlink',8]]);
  assert.throws(()=>parseDirectoryRecords('81a4|42|100\0truncated','/sdcard'));
  assert.throws(()=>parseDirectoryRecords('81a4|42|100\0../escape\0','/sdcard'));
});
test('directory query is serial-bound and includes a remote canonical-path guard',async()=>{
  let command;
  const service=new AdbFilesService({adb:{execute:async args=>{command=args;return {stdout:''};}}});
  await service.list({serial:'DEVICE-A',directory:"/sdcard/a'b"});
  assert.deepEqual(command.slice(0,3),['-s','DEVICE-A','shell']);
  assert.match(command[3],/readlink -f/);assert.match(command[3],/Path outside shared storage/);
});
test('push skip never starts transfer and successful rename uses a temporary remote file',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'adh-push-'));
  try {
    const source=path.join(root,'demo.txt');await writeFile(source,'abc');
    const calls=[];
    const service=new AdbFilesService({adb:{execute:async args=>{calls.push(args);return {stdout:''};}}});
    service.list=async()=>({entries:[{name:'demo.txt',type:'file'}]});
    const skipped=await service.push({serial:'A',directory:'/sdcard/Download',files:[source],decision:'skip'});
    assert.equal(skipped.results[0].status,'skipped');assert.equal(calls.length,0);
    const result=await service.push({serial:'A',directory:'/sdcard/Download',files:[source],decision:'rename'});
    assert.equal(result.results[0].path,'/sdcard/Download/demo (1).txt');
    assert.match(calls[0][4],/\.androiddevicehelper-.*\.part$/);assert.equal(calls[0][2],'push');
    assert.match(calls[1][3],/Size mismatch/);assert.match(calls[1][3],/Destination changed/);
    await assert.rejects(service.push({serial:'A',directory:'/sdcard',files:[source],decision:'replace'}),/确认/);
  } finally {await rm(root,{recursive:true,force:true});}
});
test('pull preserves existing files and verifies bytes before publishing output',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'adh-pull-'));
  try {
    await writeFile(path.join(root,'demo.txt'),'original');
    const service=new AdbFilesService({adb:{execute:async args=>{if(args[2]==='pull')await writeFile(args[4],'abc');return {stdout:''};}}});
    service.list=async()=>({entries:[{name:'demo.txt',path:'/sdcard/demo.txt',type:'file',size:3}]});
    const result=await service.pull({serial:'A',paths:['/sdcard/demo.txt'],destination:root});
    assert.equal(result.results[0].status,'success');
    assert.equal(await readFile(path.join(root,'demo.txt'),'utf8'),'original');
    assert.equal(await readFile(path.join(root,'demo (1).txt'),'utf8'),'abc');
    service.list=async()=>({entries:[{name:'bad.txt',path:'/sdcard/bad.txt',type:'file',size:10}]});
    const failed=await service.pull({serial:'A',paths:['/sdcard/bad.txt'],destination:root});
    assert.equal(failed.results[0].status,'failed');
    assert.deepEqual((await readdir(root)).sort(),['demo (1).txt','demo.txt']);
  } finally {await rm(root,{recursive:true,force:true});}
});
test('pull refuses symlinks and reports partial failure without following targets',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'adh-link-'));
  try {
    let calls=0;
    const service=new AdbFilesService({adb:{execute:async()=>{calls++;return {stdout:''};}}});
    service.list=async()=>({entries:[{name:'link',path:'/sdcard/link',type:'symlink',size:3}]});
    const result=await service.pull({serial:'A',paths:['/sdcard/link'],destination:root});
    assert.equal(result.results[0].status,'failed');assert.equal(calls,0);
  }finally {await rm(root,{recursive:true,force:true});}
});
test('delete requires consent and removes redundant descendants from the command set',async()=>{
  const calls=[];const service=new AdbFilesService({adb:{execute:async args=>{calls.push(args);return {stdout:''};}}});
  await assert.rejects(service.remove({serial:'A',paths:['/sdcard/x']}),/确认/);
  await service.remove({serial:'A',paths:['/sdcard/x','/sdcard/x/y'],confirmed:true});
  assert.equal(calls.length,1);assert.match(calls[0][3],/rm -rf/);
});
