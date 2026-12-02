import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeRunningTasks,taskErrorState,taskProgressText,taskResultState} from '../../src/lib/production-tasks.mjs';

test('Super postprocessing reports cancellation and preserves partial outcomes in task history',()=>{
  const partial={operation:'postprocess',status:'partial',results:[{status:'deleted'},{status:'pending'}]};
  assert.equal(taskResultState(partial),'partial');
  assert.equal(taskErrorState({postprocessResult:partial}),'partial');
  assert.equal(taskErrorState({postprocessResult:{...partial,status:'cancelled',cancelled:true}}),'cancelled');
  assert.equal(taskErrorState({code:'SUPER_POSTPROCESS_CANCELLED'}),'cancelled');
  assert.equal(taskErrorState({postprocessResult:{status:'failed',deletedCount:0}}),'failed');
});

test('Super outcomes distinguish blocked plans, completed partitions, cancellation and verification progress',()=>{
  assert.equal(taskResultState({canExtract:false}),'failed');
  assert.equal(taskResultState({canBuild:false}),'failed');
  assert.equal(taskResultState({canBuild:true}),'success');
  assert.equal(taskErrorState({code:'SUPER_IMAGE_CANCELLED'}),'cancelled');
  assert.equal(taskErrorState({superResult:{cancelled:true,results:[{status:'completed'}]}}),'cancelled');
  assert.equal(taskErrorState({superResult:{results:[{status:'completed'},{status:'incomplete'}]}}),'partial');
  assert.equal(taskErrorState({superResult:{results:[{status:'incomplete',bytesWritten:512}]}}),'failed');
  assert.equal(taskProgressText({phase:'reading-metadata'}),'读取并校验元数据');
  assert.equal(taskProgressText({phase:'verifying-partition',partition:'system_a',bytes:1024,totalBytes:4096}),'核对分区内容 · system_a · 1.0 KB / 4.0 KB');
});
test('backend mirror remains visible after the start action finishes and retains its original device',()=>{
  const tasks=mergeRunningTasks([{id:'start',title:'启动投屏',status:'success',target:{serial:'PHONE'}}],[{id:'mirror',type:'mirror',deviceKey:'PHONE',title:'投屏',startedAt:'2026-09-10'}]);
  assert.equal(tasks.filter(t=>t.status==='running').length,1);assert.equal(tasks[0].target.serial,'PHONE');
});
test('a tracked operation is not duplicated but another device remains visible',()=>{
  const local=[{id:'local',title:'传出文件',status:'running',target:{serial:'A'}}],backend=[{id:'one',deviceKey:'A',type:'adb-files-read'},{id:'two',deviceKey:'B',type:'adb-files-read'}];
  const merged=mergeRunningTasks(local,backend);assert.equal(merged.length,2);assert.equal(merged[0].target.serial,'B');
});
test('offline task retains backend cancellation and another device with the same title remains separate',()=>{
  const local=[{id:'ui',title:'分析 OCDT 镜像',status:'running',target:null}];
  const backend=[{id:'ocdt',deviceKey:'local:ocdt',type:'ocdt-read',title:'分析 OCDT 镜像',cancellable:true},{id:'phone',deviceKey:'PHONE',type:'adb-files-read',title:'分析 OCDT 镜像',cancellable:true}];
  const merged=mergeRunningTasks(local,backend);
  assert.equal(merged.length,2);assert.equal(merged.find(t=>t.id==='ui').cancelId,'ocdt');
  assert.equal(merged.find(t=>t.id==='backend:phone').target.serial,'PHONE');
  assert.equal(merged.find(t=>t.id==='backend:phone').cancelId,'phone');
});
test('same title never hides a different target and host repair is shown as a local task',()=>{
  const local=[{id:'ui',title:'传出',status:'running',target:{serial:'A'}}];
  const backend=[{id:'b',deviceKey:'B',type:'adb-files-read',title:'传出'},{id:'repair',deviceKey:'host:adb',type:'adb-server-change',title:'修复'}];
  const merged=mergeRunningTasks(local,backend);assert.equal(merged.length,3);
  assert.equal(merged.find(t=>t.id==='backend:repair').target,null);
});
test('cancellation remains distinct from partial and failed operations',()=>{
  assert.equal(taskErrorState({code:'OCDT_CANCELLED'}),'cancelled');
  assert.equal(taskErrorState({name:'AbortError'}),'cancelled');
  assert.equal(taskErrorState({code:'COMMAND_ABORTED'}),'cancelled');
  assert.equal(taskErrorState({code:'ADB_AUTO_LAUNCH_FAILED'}),'partial');
  assert.equal(taskErrorState({code:'EIO'}),'failed');
  assert.equal(taskErrorState({backup:{results:[{status:'completed'},{status:'incomplete'}]}}),'partial');
  assert.equal(taskErrorState({code:'ADB_PARTITIONS_CANCELLED',backup:{results:[{status:'completed'}]}}),'cancelled');
  assert.equal(taskErrorState({code:'FASTBOOT_PLAN_CANCELLED',planResult:{results:[{status:'success'}]}}),'cancelled');
  assert.equal(taskErrorState({planResult:{results:[{status:'success'},{status:'failed'},{status:'skipped'}]}}),'partial');
  assert.equal(taskErrorState({planResult:{results:[{status:'failed'},{status:'skipped'}]}}),'failed');
  assert.equal(taskErrorState({code:'ADB_PARTITION_WRITE_CANCELLED',writeResult:{results:[{status:'success'},{status:'skipped'}]}}),'cancelled');
  assert.equal(taskErrorState({writeResult:{results:[{status:'success'},{status:'failed'}]}}),'partial');
  assert.equal(taskErrorState({code:'ADB_PARTITION_WRITE_CANCELLED',writeResult:{results:[{status:'uncertain'}]}}),'partial');
});
test('an unconfirmed write never becomes success or a clean cancellation',()=>{
  assert.equal(taskResultState({status:'success',results:[{status:'success'}]}),'success');
  assert.equal(taskResultState({results:[{status:'uncertain'}]}),'partial');
  assert.equal(taskResultState({cancelled:true,results:[{status:'uncertain'}]}),'partial');
  assert.equal(taskResultState({cancelled:true,results:[{status:'success'},{status:'skipped'}]}),'cancelled');
  assert.equal(taskResultState({results:[{status:'failed'}]}),'failed');
  assert.equal(taskResultState({canExecute:false,diagnostics:[{severity:'error',message:'容量未通过'}]}),'failed');
  assert.equal(taskResultState({canInspect:false}),'failed');
  assert.equal(taskResultState({canExecute:true,requiresPhaseVerification:true}),'success');
});
test('task progress uses reported bytes or item counts and never invents unknown totals',()=>{
  assert.equal(taskProgressText({bytes:1024,totalBytes:4096,partition:'boot_a'}),'boot_a · 1.0 KB / 4.0 KB');
  assert.equal(taskProgressText({bytes:0}),'0 B');
  assert.equal(taskProgressText({completed:2,total:5}),'已处理 2 / 5');
  assert.equal(taskProgressText({phase:'hashing'}),'正在执行');
  assert.equal(taskProgressText({phase:'waiting-for-current-step'}),'已请求停止，等待当前步骤结束');
  assert.equal(taskProgressText({phase:'waiting-for-mode',mode:'fastbootd'}),'等待原设备进入 Fastbootd');
  assert.equal(taskProgressText({phase:'waiting-for-mode',targetMode:'fastbootd'}),'等待原设备进入 Fastbootd');
  assert.equal(taskProgressText({phase:'waiting-for-mode',targetMode:'bootloader'}),'等待原设备进入 Bootloader');
  assert.equal(taskProgressText({phase:'verifying-phase'}),'正在核查新模式下的目标分区');
  assert.equal(taskProgressText({phase:'preparing-format-images',completed:4,total:12}),'正在准备本阶段空文件系统，尚未开始擦除');
  assert.equal(taskProgressText({phase:'generating-filesystem',partition:'userdata',completed:0,total:2}),'正在准备 userdata 空文件系统，本阶段尚未擦除');
  assert.equal(taskProgressText({phase:'verifying-generated-filesystem',partition:'userdata',bytes:4096,totalBytes:8192}),'正在校验 userdata 空文件系统镜像');
  assert.equal(taskProgressText({phase:'filesystem-ready'}),'空文件系统镜像已准备，等待设备复核');
  assert.equal(taskProgressText({phase:'filesystem-ready',partition:'userdata',completed:1,total:2}),'userdata 空文件系统镜像已准备');
  assert.equal(taskProgressText({phase:'verifying-write'}),'正在回读并校验刚写入的内容');
});
test('requested Rawprogram failures stay partial even when every image completed',()=>{
  for(const status of ['partial','not-applicable','unavailable']){
    assert.equal(taskResultState({complete:true,results:[{status:'completed'}],rawprogram:{requested:true,status}}),'partial');
  }
  assert.equal(taskResultState({complete:true,results:[{status:'completed'}],rawprogram:{requested:true,status:'generated'}}),'success');
  assert.equal(taskResultState({complete:true,results:[{status:'completed'}],rawprogram:{requested:false,status:'not-requested'}}),'success');
});
test('GPT and Sparse checks and cancellation report actionable state',()=>{
  assert.equal(taskResultState({canBackup:false,disks:[{status:'invalid'}]}),'failed');
  assert.equal(taskResultState({canExpand:false}),'failed');
  assert.equal(taskErrorState({code:'ADB_GPT_CANCELLED',backup:{results:[{status:'completed'}]}}),'cancelled');
  assert.equal(taskErrorState({code:'SPARSE_IMAGE_CANCELLED',expansionResult:{cancelled:true,partialPath:'partial.img.part'}}),'cancelled');
  assert.equal(taskErrorState({expansionResult:{cancelled:true}}),'cancelled');
  assert.equal(taskErrorState({expansionResult:{status:'failed',bytesWritten:512}}),'failed');
  const merged=mergeRunningTasks([{id:'local',title:'展开 Sparse 镜像',status:'running',target:null}],[{id:'sparse',deviceKey:'local:sparse-image',type:'firmware-sparse',title:'展开 Sparse 镜像',cancellable:true}]);
  assert.equal(merged.length,1);assert.equal(merged[0].cancelId,'sparse');assert.equal(merged[0].target,null);
});
test('script export cancellation and retained incomplete files are never successful exports',()=>{
  assert.equal(taskResultState({status:'complete',files:[{name:'flash.bat'}]}),'success');
  assert.equal(taskResultState({status:'failed',files:[{name:'flash.bat'}]}),'failed');
  assert.equal(taskErrorState({code:'FASTBOOT_EXPORT_CANCELLED'}),'cancelled');
  assert.equal(taskErrorState({exportResult:{cancelled:true,files:[{name:'flash.bat'}]}}),'cancelled');
  assert.equal(taskErrorState({code:'EIO',exportResult:{status:'failed',files:[{name:'flash.bat'}],cleanup:{status:'retained'}}}),'failed');
});
