export const isRecoveryDevice=device=>device?.mode==='adb'&&device.state==='recovery';
export const deviceModeLabel=device=>device?.mode==='edl'?'9008':isRecoveryDevice(device)?'Recovery':String(device?.mode||'未知').toUpperCase();

export function adbDeviceProblem(device,{allowRecovery=false}={}){
  if(!device)return '请先选择设备';
  if(device.mode!=='adb')return '此功能需要 ADB 模式的设备';
  if(!device.online)return '设备未授权或已离线，请检查连接状态';
  if(isRecoveryDevice(device)&&!allowRecovery)return '当前为 Recovery，请使用 Root / Recovery 分区工具；此操作需要进入 Android 系统';
  return '';
}

export function partitionAccessProblem(device,accessMode){
  const problem=adbDeviceProblem(device,{allowRecovery:true});
  if(problem)return problem;
  if(accessMode==='recovery'&&!isRecoveryDevice(device))return '请先将设备重启到 Recovery，再刷新设备';
  if(accessMode==='su'&&isRecoveryDevice(device))return '设备当前为 Recovery，请选择 Recovery 访问方式';
  if(!['su','recovery'].includes(accessMode))return '请选择分区访问方式';
  return '';
}
