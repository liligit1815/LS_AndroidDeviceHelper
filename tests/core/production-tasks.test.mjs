import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeRunningTasks} from '../../src/lib/production-tasks.mjs';
test('backend mirror remains visible after the start action finishes and retains its original device',()=>{
  const tasks=mergeRunningTasks([{id:'start',title:'启动投屏',status:'success',target:{serial:'PHONE'}}],[{id:'mirror',type:'mirror',deviceKey:'PHONE',title:'投屏',startedAt:'2026-09-10'}]);
  assert.equal(tasks.filter(t=>t.status==='running').length,1);assert.equal(tasks[0].target.serial,'PHONE');
});
test('a tracked operation is not duplicated but another device remains visible',()=>{
  const local=[{id:'local',title:'传出文件',status:'running',target:{serial:'A'}}],backend=[{id:'one',deviceKey:'A',type:'adb-files-read'},{id:'two',deviceKey:'B',type:'adb-files-read'}];
  const merged=mergeRunningTasks(local,backend);assert.equal(merged.length,2);assert.equal(merged[0].target.serial,'B');
});
