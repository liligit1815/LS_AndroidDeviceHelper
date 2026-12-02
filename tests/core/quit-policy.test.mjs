import test from "node:test";
import assert from "node:assert/strict";
import { evaluateQuitPolicy } from "../../desktop/core/quit-policy.mjs";
import {ServiceRegistry} from '../../desktop/core/service-registry.mjs';

test("driver installation blocks tray exit until the independent installer finishes", () => {
  assert.deepEqual(evaluateQuitPolicy([
    { id: "driver-1", type: "driver-install" },
    { id: "apk-1", type: "apk-install" },
  ]), {
    action: "wait-for-driver-install",
    count: 1,
    message: "驱动安装仍在进行，无法退出，请等待任务结束",
  });
});

test("non-driver active tasks preserve the explicit high-risk force-quit confirmation", () => {
  assert.deepEqual(evaluateQuitPolicy([{ id: "flash-1", type: "fastboot-flash" }]), {
    action: "confirm-force-quit",
    count: 1,
  });
});

test("an idle application can quit without another prompt", () => {
  assert.deepEqual(evaluateQuitPolicy([]), { action: "quit", count: 0 });
  assert.deepEqual(evaluateQuitPolicy(null), { action: "quit", count: 0 });
});

test('non-interruptible partition and batch writes wait at app exit instead of killing a current step',()=>{
  for(const type of ['adb-partitions-write','fastboot-plan'])assert.deepEqual(evaluateQuitPolicy([{id:'writing',type}]),{
    action:'wait-for-device-write',count:1,message:'设备写入或切换仍在进行，请等待当前步骤完成后退出',
  });
});

test('registry rejects shutdown before disposing or terminating a protected device write',async()=>{
  for(const type of ['adb-partitions-write','fastboot-plan']){
    const registry=new ServiceRegistry();let disposed=false;
    registry.cache.set('partitions',{dispose(){disposed=true;}});
    registry.coordinator.start({id:'write',deviceKey:'PHONE',type});
    await assert.rejects(registry.shutdown(),{code:'ACTIVE_DEVICE_WRITE'});
    assert.equal(disposed,false);assert.equal(registry.coordinator.acceptingTasks,true);
    assert.equal(registry.coordinator.list().length,1);
  }
  const registry=new ServiceRegistry();registry.cache.set('partitionWrites',{running:new Map([['PHONE',Promise.resolve()]])});
  await assert.rejects(registry.shutdown(),{code:'ACTIVE_DEVICE_WRITE'});
  assert.equal(registry.coordinator.acceptingTasks,true);
});
