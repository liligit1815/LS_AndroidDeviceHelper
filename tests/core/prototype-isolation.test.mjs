import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { initialDevices, makeTask, advanceTasks, blockedReason, deviceWorkspace, rebootTargets } from '../../src/prototype/model.mjs';
import { uniqueFileName, parentPath } from '../../src/prototype/management-model.mjs';

test('file import collision naming preserves extensions and existing names',()=>{
  assert.equal(uniqueFileName('demo.apk',['demo.apk','demo (1).apk']),'demo (2).apk');
  assert.equal(uniqueFileName('notes',['notes']),'notes (1)');
  assert.equal(uniqueFileName('.hidden',['.hidden']),'.hidden (1)');
  assert.equal(uniqueFileName('new.apk',['demo.apk']),'new.apk');
  assert.equal(parentPath('/sdcard/DCIM/Camera'),'/sdcard/DCIM');
});

test('prototype task snapshots remain bound to the initiating device',()=>{
  const device={...initialDevices[0]};
  const task=makeTask('test','安装 APK',device,'demo.apk');
  device.name='另一台设备';device.id='other';device.serial='OTHER';
  assert.equal(task.deviceId,'nx');
  assert.equal(task.deviceName,'NX809J · DEMO-NX809J');
});
test('prototype distinguishes missing selection, authorization, modes and COM communication',()=>{
  assert.match(blockedReason(null,'ADB'),/选择设备/);
  assert.match(blockedReason({...initialDevices[0],state:'unauthorized'},'ADB'),/允许/);
  assert.match(blockedReason(initialDevices[1],'ADB'),/ADB/);
  assert.match(blockedReason(initialDevices[2],'9008'),/COM3.*尚未建立/);
  assert.equal(blockedReason(initialDevices[0],'ADB'),'');
  assert.equal(blockedReason(initialDevices[1],'Fastboot'),'');
});
test('device task ends on target disconnect; local tasks are independent of phone selection',()=>{
  const remote={...makeTask('remote','安装 APK',initialDevices[0]),requiresDevice:true,mode:'ADB'};
  const local=makeTask('local','提取镜像',null);
  const result=advanceTasks([remote,local],initialDevices.map(d=>({...d,state:'offline'})));
  assert.equal(result[0].status,'failed');assert.match(result[0].logs.at(-1),/原目标设备/);
  assert.equal(result[1].status,'running');assert.equal(result[1].progress,20);
});
test('device tab destinations follow actual mode, including disconnected COM and Fastbootd',()=>{
  assert.equal(deviceWorkspace(initialDevices[0]),'adb');
  assert.equal(deviceWorkspace(initialDevices[1]),'fastboot');
  assert.equal(deviceWorkspace({...initialDevices[1],mode:'Fastbootd'}),'fastboot');
  assert.equal(deviceWorkspace(initialDevices[2]),'edl');
  assert.equal(deviceWorkspace(null),'device');
  for(const destination of rebootTargets) assert.notEqual(deviceWorkspace({mode:destination.mode}),'device');
});
test('prototype entry builds independently without a production or desktop service import',async()=>{
  const root=path.resolve(import.meta.dirname,'../..');
  const result=await build({absWorkingDir:root,entryPoints:['src/prototype/main.jsx'],bundle:true,write:false,outdir:'ignored',metafile:true,logLevel:'silent'});
  const inputs=Object.keys(result.metafile.inputs).filter(p=>!p.includes('node_modules/'));
  assert.ok(inputs.includes('src/prototype/Prototype.jsx'));
  assert.ok(inputs.every(p=>p.startsWith('src/prototype/')||p==='package.json'),inputs.join('\n'));
  for(const p of inputs.filter(p=>/\.(jsx|mjs)$/.test(p))){
    const source=fs.readFileSync(path.join(root,p),'utf8');
    assert.doesNotMatch(source,/window\.(?:desktop|electron|api)|ipcRenderer|child_process|\bfetch\s*\(/);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(root,'src/main.jsx'),'utf8'),/prototype/);
});
