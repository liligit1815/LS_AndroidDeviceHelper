import test from 'node:test';
import assert from 'node:assert/strict';
import {TaskCoordinator} from '../../desktop/core/task-coordinator.mjs';

test('Super operations stay exclusive through cancellation cleanup while other offline work can continue',async()=>{
  const coordinator=new TaskCoordinator();let started,cleanup;
  const ready=new Promise(resolve=>{started=resolve;}),held=new Promise(resolve=>{cleanup=resolve;});
  const pending=coordinator.run({id:'super',deviceKey:'local:super-image',type:'firmware-super',cancellable:true},async({signal})=>{
    const aborted=new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));started();await aborted;await held;return {cancelled:signal.aborted};
  });
  await ready;coordinator.start({id:'sparse',deviceKey:'local:sparse-image',type:'firmware-sparse'});
  assert.throws(()=>coordinator.start({id:'another',deviceKey:'local:super-image',type:'firmware-super'}),{code:'TASK_CONFLICT'});
  coordinator.cancel('super');await Promise.resolve();assert.equal(coordinator.controllers.size,1);
  assert.throws(()=>coordinator.start({id:'cancel-not-finished',deviceKey:'local:super-image',type:'firmware-super'}),{code:'TASK_CONFLICT'});
  cleanup();assert.equal((await pending).cancelled,true);assert.equal(coordinator.controllers.size,0);
  assert.deepEqual(coordinator.list().map(task=>task.id),['sparse']);
  assert.doesNotThrow(()=>coordinator.start({id:'next',deviceKey:'local:super-image',type:'firmware-super'}));
});

test('global ADB repair excludes all device transfers and mirroring in both directions',()=>{
  for(const type of ['adb-files-write','adb-files-read','adb-partitions-read','adb-partitions-write','adb-apps-write','adb-modules-write','adb-utility','adb-reboot','apk-install','mirror']){
    const c=new TaskCoordinator();
    c.start({id:'device-task',deviceKey:'PHONE-A',type});
    assert.throws(()=>c.start({id:'repair',deviceKey:'host:adb',type:'adb-server-change'}),/重启 ADB/);
    c.finish('device-task');c.start({id:'repair',deviceKey:'host:adb',type:'adb-server-change'});
    assert.throws(()=>c.start({id:'other-phone',deviceKey:'PHONE-B',type}),/重启 ADB/);
    c.finish('repair');assert.doesNotThrow(()=>c.start({id:'other-phone',deviceKey:'PHONE-B',type}));
  }
});
test('partition mutations exclude all same-device transfers, reboots and mirrors and occupy one slot',()=>{
  for(const type of ['adb-files-read','adb-files-write','adb-partitions-read','adb-partitions-write','adb-reboot','apk-install','adb-apps-write','adb-modules-write','adb-utility','mirror']){
    const c=new TaskCoordinator();c.start({id:'write',deviceKey:'A',type:'adb-partitions-write'});
    assert.throws(()=>c.start({id:'same',deviceKey:'A',type}));
    c.start({id:'other',deviceKey:'B',type});c.finish('write');
    c.start({id:'same',deviceKey:'A',type});
    assert.throws(()=>c.start({id:'new-write',deviceKey:'A',type:'adb-partitions-write'}));
  }
  const c=new TaskCoordinator({maxParallel:1});c.start({id:'write',deviceKey:'A',type:'adb-partitions-write'});
  assert.throws(()=>c.start({id:'other-write',deviceKey:'B',type:'adb-partitions-write'}),/上限/);
  assert.throws(()=>c.start({id:'flash',deviceKey:'C',type:'fastboot-plan'}),/上限/);
});
test('raw partition reads exclude same-device mutations and mirror but allow another device',()=>{
  for(const type of ['adb-files-write','adb-apps-write','adb-utility','adb-reboot','mirror']){
    const c=new TaskCoordinator();c.start({id:'backup',deviceKey:'A',type:'adb-partitions-read'});
    assert.throws(()=>c.start({id:'same',deviceKey:'A',type}));
    c.start({id:'other',deviceKey:'B',type});c.finish('backup');
    c.start({id:'same',deviceKey:'A',type});
    assert.throws(()=>c.start({id:'new-backup',deviceKey:'A',type:'adb-partitions-read'}));
  }
});
test('connection-changing utilities exclude same-device mirror but keep unrelated work independent',()=>{
  const c=new TaskCoordinator();c.start({id:'mirror',deviceKey:'A',type:'mirror'});
  assert.throws(()=>c.start({id:'utility',deviceKey:'A',type:'adb-utility'}),/投屏/);
  c.start({id:'other',deviceKey:'B',type:'adb-utility'});
  assert.throws(()=>c.start({id:'mirror-b',deviceKey:'B',type:'mirror'}),/投屏/);
  c.start({id:'firmware',deviceKey:'local:payload',type:'payload-read'});
});
test('advanced Fastboot actions cannot overlap an ongoing flash or partition read for the same device',()=>{
  for(const type of ['fastboot-read','fastboot-flash','fastboot-reboot','fastboot-plan']){
    const c=new TaskCoordinator();c.start({id:'first',deviceKey:'A',type});
    assert.throws(()=>c.start({id:'action',deviceKey:'A',type:'fastboot-action'}),/Fastboot/);
    c.start({id:'other',deviceKey:'B',type:'fastboot-action'});
  }
});

test('batch flash uses a parallel device slot while offline plan parsing is serialized independently',()=>{
  const c=new TaskCoordinator({maxParallel:1});
  c.start({id:'batch',deviceKey:'A',type:'fastboot-plan'});
  assert.throws(()=>c.start({id:'flash',deviceKey:'B',type:'fastboot-flash'}),/上限/);
  c.start({id:'prepare',deviceKey:'local:fastboot-plan',type:'firmware-fastboot-plan'});
  assert.throws(()=>c.start({id:'other-prepare',deviceKey:'local:fastboot-plan',type:'firmware-fastboot-plan'}),/整理/);
  c.finish('prepare');c.start({id:'new-prepare',deviceKey:'local:fastboot-plan',type:'firmware-fastboot-plan'});
});
test('OCDT read and write share a cancellable local task without blocking unrelated firmware work',async()=>{
  const c=new TaskCoordinator();let started;
  const ready=new Promise(resolve=>{started=resolve;});
  const pending=c.run({id:'ocdt',deviceKey:'local:ocdt',type:'ocdt-write',cancellable:true},({signal})=>new Promise((resolve,reject)=>{
    signal.addEventListener('abort',()=>reject(Object.assign(new Error('cancelled'),{name:'AbortError'})),{once:true});started();
  }));
  await ready;assert.throws(()=>c.start({id:'read',deviceKey:'local:ocdt',type:'ocdt-read'}),/OCDT/);
  c.start({id:'payload',deviceKey:'local:payload',type:'payload-read'});
  c.cancel('ocdt');await assert.rejects(pending,{name:'AbortError'});
  assert.doesNotThrow(()=>c.start({id:'next',deviceKey:'local:ocdt',type:'ocdt-read'}));
});
test('Sparse expansion serializes its own work and releases cancellation without stopping a device task',async()=>{
  const c=new TaskCoordinator();let started;
  const ready=new Promise(resolve=>{started=resolve;});
  c.start({id:'backup',deviceKey:'PHONE',type:'adb-partitions-read'});
  const pending=c.run({id:'sparse',deviceKey:'local:sparse-image',type:'firmware-sparse',cancellable:true},({signal})=>new Promise((resolve,reject)=>{
    signal.addEventListener('abort',()=>reject(Object.assign(new Error('cancelled'),{name:'AbortError'})),{once:true});started();
  }));
  await ready;
  assert.throws(()=>c.start({id:'another-sparse',deviceKey:'local:sparse-image',type:'firmware-sparse'}),/Sparse/);
  c.start({id:'ocdt',deviceKey:'local:ocdt',type:'ocdt-read'});
  c.cancel('sparse');await assert.rejects(pending,{name:'AbortError'});
  assert.deepEqual(c.list().map(task=>task.id).sort(),['backup','ocdt']);
  assert.doesNotThrow(()=>c.start({id:'next-sparse',deviceKey:'local:sparse-image',type:'firmware-sparse'}));
});
