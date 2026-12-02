const localTarget=key=>/^(?:system|local|host):/.test(key);
export function taskResultState(result){
  const records=Array.isArray(result?.results)?result.results:[];
  if(records.some(record=>record.status==='uncertain'))return 'partial';
  if(result?.cancelled)return 'cancelled';
  if(result?.operation==='postprocess'&&result.status==='partial')return 'partial';
  if(result?.canExecute===false||result?.canInspect===false||result?.canBackup===false||result?.canExpand===false||result?.canExtract===false||result?.canBuild===false)return 'failed';
  if(result?.rawprogram?.requested&&result.rawprogram.status!=='generated')return 'partial';
  const failed=records.filter(record=>['failed','cancelled','incomplete'].includes(record.status));
  if(failed.length)return failed.length===records.length?'failed':'partial';
  return result?.status==='failed'?'failed':'success';
}
function sameTask(task,backend){
  if(task.status!=='running'||backend.type==='mirror')return false;
  return task.target?.serial?task.target.serial===backend.deviceKey:localTarget(backend.deviceKey)&&task.title===backend.title;
}
export function taskErrorState(error){
  if(error?.code==='SUPER_POSTPROCESS_CANCELLED'||error?.postprocessResult?.cancelled)return 'cancelled';
  if(error?.postprocessResult?.status==='partial')return 'partial';
  if(error?.writeResult?.results?.some(item=>item.status==='uncertain'))return 'partial';
  if(error?.name==='AbortError'||error?.planResult?.cancelled||error?.writeResult?.cancelled||error?.expansionResult?.cancelled||error?.exportResult?.cancelled||error?.superResult?.cancelled||['COMMAND_ABORTED','PAYLOAD_CANCELLED','OCDT_CANCELLED','ADB_PARTITIONS_CANCELLED','ADB_PARTITION_WRITE_CANCELLED','ADB_RECOVERY_FILES_CANCELLED','ADB_GPT_CANCELLED','SPARSE_IMAGE_CANCELLED','SUPER_IMAGE_CANCELLED','FASTBOOT_PLAN_CANCELLED','FASTBOOT_EXPORT_CANCELLED'].includes(error?.code))return 'cancelled';
  return error?.code==='ADB_AUTO_LAUNCH_FAILED'||error?.backup?.results?.some(item=>item.status==='completed')||error?.superResult?.results?.some(item=>item.status==='completed')||error?.planResult?.results?.some(item=>item.status==='success')||error?.writeResult?.results?.some(item=>item.status==='success')?'partial':'failed';
}
export function taskProgressText(progress){
  if(!progress)return '正在执行';
  if(progress.phase==='waiting-for-current-step')return '已请求停止，等待当前步骤结束';
  if(progress.phase==='waiting-for-mode')return `等待原设备进入 ${(progress.targetMode??progress.mode)==='fastbootd'?'Fastbootd':'Bootloader'}`;
  if(progress.phase==='verifying-phase')return '正在核查新模式下的目标分区';
  if(progress.phase==='preparing-format-images')return '正在准备本阶段空文件系统，尚未开始擦除';
  if(progress.phase==='generating-filesystem')return `正在准备 ${progress.partition||''} 空文件系统，本阶段尚未擦除`;
  if(progress.phase==='verifying-generated-filesystem')return `正在校验 ${progress.partition||''} 空文件系统镜像`;
  if(progress.phase==='filesystem-ready')return progress.partition?`${progress.partition} 空文件系统镜像已准备`:'空文件系统镜像已准备，等待设备复核';
  if(progress.phase==='verifying-write')return '正在回读并校验刚写入的内容';
  const phaseLabel={'hashing-source':'校验来源文件','verifying-sparse':'校验 Sparse 内容','reading-metadata':'读取并校验元数据','preparing-build':'核查构造方案','extracting-partition':'提取分区','building-super':'构造 Super','verifying-output':'回读并校验输出','verifying-partition':'核对分区内容','publishing':'保存校验结果'}[progress.phase];
  if(Number.isFinite(progress.bytes)){
    const size=value=>value>=1024**3?`${(value/1024**3).toFixed(2)} GB`:value>=1024**2?`${(value/1024**2).toFixed(1)} MB`:value>=1024?`${(value/1024).toFixed(1)} KB`:`${value} B`;
    return `${phaseLabel?`${phaseLabel} · `:''}${progress.partition?`${progress.partition} · `:''}${size(progress.bytes)}${Number.isFinite(progress.totalBytes)?` / ${size(progress.totalBytes)}`:''}`;
  }
  return Number.isFinite(progress.completed)?`${phaseLabel?`${phaseLabel} · `:''}已处理 ${progress.completed}${Number.isFinite(progress.total)?` / ${progress.total}`:' 个文件'}`:phaseLabel||'正在执行';
}
export function mergeRunningTasks(local,backend){
  const additions=backend.filter(b=>!local.some(t=>sameTask(t,b))).map(b=>({
    id:`backend:${b.id}`,title:b.title||b.type,status:'running',startedAt:b.startedAt,details:'后台任务仍在运行',
    target:localTarget(b.deviceKey)?null:{serial:b.deviceKey,name:b.deviceKey,mode:b.type.startsWith('edl-')?'edl':b.type.startsWith('fastboot-')?'fastboot':'adb'},
    progress:b.progress,cancelId:b.cancellable?b.id:null,
    logs:[`任务类型：${b.type}`,`原目标：${b.deviceKey}`],backend:true,
  }));return [...additions,...local.map(task=>{const current=backend.find(b=>sameTask(task,b));return current?{...task,progress:current.progress,cancelId:current.cancellable?current.id:null}:task;})];
}
