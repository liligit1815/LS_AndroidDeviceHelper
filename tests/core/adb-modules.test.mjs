import test from 'node:test';
import assert from 'node:assert/strict';
import {parseModuleProperties,parseModuleRecords,requireModuleId,AdbModulesService} from '../../desktop/core/adb-modules-service.mjs';
const props='id=test.module\nname=Test Module\nversion=1.0\nversionCode=1\nauthor=Author\ndescription=hello';
test('module properties stay data and module identifiers cannot become paths or shell code',()=>{
  assert.equal(parseModuleProperties(props+'\nname=$(touch /bad)').name,'$(touch /bad)');
  for(const id of ['../test','x/y','$(id)','x;id',''])assert.throws(()=>requireModuleId(id));
  const records=parseModuleRecords(`test.module\0DRUW\0${props}\0`);
  assert.equal(records[0].enabled,false);assert.equal(records[0].pendingRemoval,true);assert.equal(records[0].pendingUpdate,true);assert.equal(records[0].webUI,true);
  assert.throws(()=>parseModuleRecords(`wrong.id\0\0${props}\0`));
  assert.throws(()=>parseModuleRecords('truncated\0'));
});
test('root refusal blocks module discovery',async()=>{
  const calls=[];const service=new AdbModulesService({adb:{execute:async args=>{calls.push(args);return {stdout:'2000'};}}});
  await assert.rejects(service.check({serial:'PHONE'}),/Root/);assert.equal(calls.length,1);assert.equal(calls[0][1],'PHONE');
});
test('module changes require confirmation and preflight the complete selection',async()=>{
  const calls=[];const service=new AdbModulesService({adb:{execute:async args=>{calls.push(args);return {stdout:`test.module\0\0${props}\0`};}}});
  service.requireManager=async()=>({binary:'magisk'});
  await assert.rejects(service.act({serial:'PHONE',manager:'magisk',ids:['test.module'],action:'remove'}),/确认/);
  assert.equal(calls.length,0);
  await assert.rejects(service.act({serial:'PHONE',manager:'magisk',ids:['test.module','missing.module'],action:'remove',confirmed:true}),/不存在/);
  assert.equal(calls.length,1);assert.ok(!calls[0][3].includes('touch '));
});
test('module operation verifies the resulting marker rather than exit code alone',async()=>{
  const calls=[];const service=new AdbModulesService({adb:{execute:async args=>{calls.push(args);return {stdout:args[3].includes('touch ')?'':`test.module\0\0${props}\0`};}}});
  service.requireManager=async()=>({binary:'magisk'});
  const result=await service.act({serial:'PHONE',manager:'magisk',ids:['test.module'],action:'disable',confirmed:true});
  assert.equal(result.results[0].status,'failed');assert.ok(calls.every(a=>a[1]==='PHONE'));
  assert.ok(calls[0][3].includes('${flags}'));assert.ok(!calls[0][3].includes('\\${flags}'));
});
