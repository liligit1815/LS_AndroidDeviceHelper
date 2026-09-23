export const initialDevices = [
  { id: 'nx', name: 'NX809J', brand: 'REDMAGIC', serial: 'DEMO-NX809J', mode: 'ADB', state: 'online', memory: 14.88, usedMemory: 6.88, disk: 453.93, usedDisk: 75.75, battery: 59 },
  { id: 'test', name: '测试设备', brand: '演示设备', serial: 'DEMO-FASTBOOT', mode: 'Fastboot', state: 'online', memory: 7.5, usedMemory: 3.2, disk: 225, usedDisk: 48, battery: 76 },
  { id: 'com', name: '9008', brand: 'Qualcomm', serial: 'COM3', mode: '9008', state: 'communication', memory: null, usedMemory: null, disk: null, usedDisk: null, battery: null },
];
export const states = { online: '已连接', unauthorized: '等待 USB 授权', offline: '设备离线', driver: '驱动缺失', switching: '模式切换中', communication: '通信未建立' };
export const reasons = { unauthorized: '请在手机上允许这台电脑进行 USB 调试。', offline: '设备当前离线，请检查连接后重新刷新。', driver: 'Windows 已发现 USB 接口，但尚未安装匹配驱动。', switching: '正在等待同一台设备以目标模式重新连接。', communication: 'Windows 已枚举 COM3，但尚未建立 9008 通信。请检查驱动与设备模式。' };
export function deviceWorkspace(device) {
  if (device?.mode === 'ADB') return 'adb';
  if (['Fastboot', 'Fastbootd'].includes(device?.mode)) return 'fastboot';
  if (device?.mode === '9008') return 'edl';
  return 'device';
}
export const rebootTargets = [
  {id:'system',label:'系统',mode:'ADB'},
  {id:'recovery',label:'Recovery',mode:'ADB'},
  {id:'bootloader',label:'Bootloader / Fastboot',mode:'Fastboot'},
  {id:'fastbootd',label:'Fastbootd',mode:'Fastbootd'},
  {id:'edl',label:'9008 / EDL',mode:'9008'},
];
export function blockedReason(device, mode) {
  if (!device) return '请先在顶部选择设备。';
  if (device.state !== 'online') return reasons[device.state] || '设备当前不可用。';
  if (mode === 'ADB' && device.mode !== 'ADB') return '此功能需要已授权的 ADB 设备。';
  if (mode === 'Fastboot' && !['Fastboot', 'Fastbootd'].includes(device.mode)) return '请先选择 Fastboot 或 Fastbootd 设备。';
  if (mode === '9008' && device.mode !== '9008') return '请先选择 9008 设备并完成硬件校验。';
  return '';
}
export function makeTask(id, title, device, details = '', failed = false) {
  return { id, title, deviceId: device?.id ?? null, deviceName: device ? `${device.name} · ${device.serial}` : '本地任务', status: 'running', progress: 0, details, failed, time: new Date().toLocaleTimeString('zh-CN', { hour12: false }), logs: ['已创建模拟任务', details || '等待模拟处理'] };
}
export function advanceTasks(tasks, devices) {
  if (!tasks.some(t=>t.status==='running')) return tasks;
  return tasks.map(task=>{
    if (task.status!=='running') return task;
    const current=devices.find(d=>d.id===task.deviceId);
    if(task.requiresDevice && (!current || current.state!=='online' || current.mode!==task.mode)) {
      return {...task,status:'failed',progress:100,logs:[...task.logs,'原目标设备连接或模式已变化，模拟任务已终止']};
    }
    const progress=Math.min(100,task.progress+20);
    return {...task,progress,status:progress===100?(task.failed?'failed':'success'):'running',logs:progress===100?[...task.logs,task.failed?'模拟执行失败：已保留错误信息':'模拟任务完成']:task.logs};
  });
}
export const initialModules = [
  { id: 'zygisk_next', name: 'Zygisk Next', description: '独立 Zygisk 实现', version: '1.2.0', author: '演示作者', enabled: true, web: false },
  { id: 'systemless_hosts', name: 'Systemless Hosts', description: '系统 hosts 配置模块', version: '1.0', author: '演示作者', enabled: true, web: false },
  { id: 'demo_webui', name: '设备配置面板', description: '用于演示模块 WebUI 入口', version: '2.1.0', author: 'Demo', enabled: false, web: true },
];
export const partitions = [ {name:'boot_a',size:'96 MB'}, {name:'init_boot_a',size:'8 MB'}, {name:'vendor_boot_a',size:'96 MB'}, {name:'vbmeta_a',size:'64 KB'}, {name:'super',size:'12 GB'}, {name:'userdata',size:'420 GB'} ];
