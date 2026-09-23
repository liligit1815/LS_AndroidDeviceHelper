export function mergeRunningTasks(local,backend){
  const additions=backend.filter(b=>!local.some(t=>t.status==='running'&&(t.title===b.title||b.type!=='mirror'&&t.target?.serial===b.deviceKey))).map(b=>({
    id:`backend:${b.id}`,title:b.title||b.type,status:'running',startedAt:b.startedAt,details:'后台任务仍在运行',
    target:b.deviceKey.startsWith('system:')||b.deviceKey.startsWith('local:')?null:{serial:b.deviceKey,name:b.deviceKey,mode:b.type.startsWith('edl-')?'edl':b.type.startsWith('fastboot-')?'fastboot':'adb'},
    logs:[`任务类型：${b.type}`,`原目标：${b.deviceKey}`],backend:true,
  }));return [...additions,...local.map(task=>{const current=task.status==='running'?backend.find(b=>b.type!=='mirror'&&task.target?.serial===b.deviceKey):null;return current?{...task,progress:current.progress,cancelId:current.cancellable?current.id:null}:task;})];
}
