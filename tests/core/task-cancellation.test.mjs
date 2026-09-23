import test from 'node:test';
import assert from 'node:assert/strict';
import {TaskCoordinator} from '../../desktop/core/task-coordinator.mjs';

test('transfer cancellation retains task until cleanup and forbids cancelling flash',async()=>{
  const coordinator=new TaskCoordinator();let release;
  const cleanup=new Promise(resolve=>release=resolve);
  const transfer=coordinator.run({id:'transfer',deviceKey:'one',type:'adb-files-write',cancellable:true},async({signal,onProgress})=>{
    onProgress({completed:1,total:3});
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    await cleanup;
    return {cancelled:signal.aborted};
  });
  await Promise.resolve();
  assert.deepEqual(coordinator.list()[0].progress,{completed:1,total:3});
  coordinator.cancel('transfer');
  assert.equal(coordinator.list().length,1);
  release();assert.equal((await transfer).cancelled,true);
  assert.equal(coordinator.list().length,0);
  assert.throws(()=>coordinator.cancel('transfer'),/不支持取消/);
  coordinator.start({id:'flash',deviceKey:'two',type:'fastboot-flash'});
  assert.throws(()=>coordinator.cancel('flash'),/不支持取消/);
});
