import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {ServiceRegistry} from '../../desktop/core/service-registry.mjs';

const fakeAdb=()=>({execute:async()=>{throw new Error('No hardware in lifecycle tests');}});
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};

test('offline Super service is shared without hardware and discarded on tool change and shutdown',async()=>{
  const registry=new ServiceRegistry();registry.executable=async()=>{throw new Error('No hardware tools allowed');};
  const [first,second]=await Promise.all([registry.superImage(),registry.superImage()]);assert.equal(first,second);
  assert.deepEqual([...registry.cache.keys()],['superImage']);
  await registry.setToolRoot(path.join(os.tmpdir(),'lsadh-super-tools'));
  assert.equal(first.disposed,true);assert.equal(registry.cache.has('superImage'),false);
  const replacement=await registry.superImage();assert.notEqual(replacement,first);
  await registry.shutdown();assert.equal(replacement.disposed,true);assert.equal(registry.cache.has('superImage'),false);
});

test('a later migration failure cannot leave a disposed offline service cached as usable',async()=>{
  const registry=new ServiceRegistry(),originalRoot=registry.toolRoot;
  const [superImage,sparseImage]=await Promise.all([registry.superImage(),registry.sparseImage()]);
  registry.cache.set('payload',{dispose:async()=>{throw Object.assign(new Error('正在提取 Payload'),{code:'PAYLOAD_BUSY'});}});
  await assert.rejects(registry.setToolRoot(path.join(os.tmpdir(),'lsadh-rejected-super-tools')),{code:'PAYLOAD_BUSY'});
  assert.equal(registry.toolRoot,originalRoot);assert.equal(registry.transitioning,false);assert.equal(registry.coordinator.acceptingTasks,true);
  assert.equal(superImage.disposed,true);assert.equal(sparseImage.disposed,true);
  assert.equal(registry.cache.has('superImage'),false);assert.equal(registry.cache.has('sparseImage'),false);
  const replacement=await registry.superImage();assert.notEqual(replacement,superImage);assert.equal(replacement.disposed,false);
  registry.cache.delete('payload');await registry.shutdown();
});

test('concurrent GPT callers share the same partition service and retain each scan token',async()=>{
  const registry=new ServiceRegistry();registry.cache.set('adb',fakeAdb());
  const [first,second,partitions]=await Promise.all([registry.gpt(),registry.gpt(),registry.partitions()]);
  assert.equal(first,second);assert.equal(first.partitions,partitions);assert.equal(first,registry.cache.get('gpt'));
  first.scans.set('first-phone',{serial:'PHONE-A'});second.scans.set('second-phone',{serial:'PHONE-B'});
  assert.equal((await registry.gpt()).scans.size,2);
  await registry.setToolRoot(path.join(os.tmpdir(),'lsadh-next-tools'));
  assert.equal(first.disposed,true);assert.equal(first.scans.size,0);assert.equal(registry.initializing.size,0);
});

test('failed concurrent initialization can retry without caching a rejection',async()=>{
  const registry=new ServiceRegistry();let attempts=0;
  registry.executable=async()=>{attempts++;throw new Error('missing adb fixture');};
  const results=await Promise.allSettled([registry.adb(),registry.adb()]);
  assert.ok(results.every(result=>result.status==='rejected'));assert.equal(attempts,1);
  assert.equal(registry.cache.has('adb'),false);assert.equal(registry.initializing.size,0);
  await assert.rejects(registry.adb(),/missing adb fixture/);assert.equal(attempts,2);
});

test('tool directory change disposes an in-flight instance and prevents old cache refill',async()=>{
  const registry=new ServiceRegistry(),started=deferred(),release=deferred();let disposed=0;
  const pending=registry.service('delayed',async()=>{started.resolve();await release.promise;return {dispose:async()=>{disposed++;}};});
  const rejected=assert.rejects(pending,{code:'SERVICE_REGISTRY_CHANGED'});
  await started.promise;
  registry.coordinator.pauseNewTasks();
  const change=registry.setToolRoot(path.join(os.tmpdir(),'lsadh-other-tools'));
  await assert.rejects(registry.sparseImage(),{code:'SERVICE_REGISTRY_CHANGED'});
  release.resolve();await rejected;await change;
  assert.equal(disposed,1);assert.equal(registry.cache.size,0);assert.equal(registry.initializing.size,0);
  assert.equal(registry.coordinator.pauseDepth,1);registry.coordinator.resumeNewTasks();
  assert.equal((await registry.sparseImage()).disposed,false);
});

test('shutdown also waits for and discards in-flight services',async()=>{
  const registry=new ServiceRegistry(),started=deferred(),release=deferred();let disposed=false;
  const pending=registry.service('delayed',async()=>{started.resolve();await release.promise;return {dispose:async()=>{disposed=true;}};});
  const rejected=assert.rejects(pending,{code:'SERVICE_REGISTRY_CHANGED'});
  await started.promise;const shutdown=registry.shutdown({graceMs:10,forceMs:10});
  await assert.rejects(registry.gpt(),{code:'SERVICE_REGISTRY_CHANGED'});
  release.resolve();await rejected;const result=await shutdown;
  assert.deepEqual(result.pendingTasks,[]);assert.equal(disposed,true);assert.equal(registry.cache.size,0);
  assert.equal(registry.coordinator.acceptingTasks,false);
});

test('tool migration cannot dispose a current device write or consume its state',async()=>{
  const registry=new ServiceRegistry();let disposed=false;
  registry.cache.set('partitionWrites',{running:new Map([['PHONE',{}]]),dispose:()=>{disposed=true;}});
  await assert.rejects(registry.setToolRoot(path.join(os.tmpdir(),'lsadh-other-tools')),{code:'ACTIVE_DEVICE_WRITE'});
  assert.equal(disposed,false);assert.equal(registry.transitioning,false);assert.equal(registry.coordinator.acceptingTasks,true);
});
