import {useDialogFocus} from './useDialogFocus.jsx';
import React,{useState,useRef,useEffect} from 'react';
import {RuntimeContext as Context,useRuntime} from './runtime-context.js';
import {desktopApi,discoverDevices} from '../lib/desktop-api.js';
import {taskErrorState,taskResultState} from '../lib/production-tasks.mjs';
import {adbDeviceProblem} from '../lib/device-capabilities.mjs';
import {RISK_TEXT,ONBOARDING_KEY,isOnboardingRecordValid,createOnboardingRecord} from '../../shared/first-run.js';
import {FirstUseGuide} from './FirstUseGuide.jsx';

export {useRuntime};
export const modePage=device=>device?.mode==='adb'?'adb':device?.mode==='fastboot'?'fastboot':device?.mode==='edl'?'edl':'device';
export const deviceProblem=adbDeviceProblem;
export const resultState=taskResultState;
export function useDraft(key,initial) {
  const {drafts,setDrafts}=useRuntime();
  return [drafts[key]??initial,patch=>setDrafts(current=>({...current,[key]:{...(current[key]??initial),...(typeof patch==='function'?patch(current[key]??initial):patch)}}))];
}
export function RuntimeProvider({children}) {
  const api=desktopApi();
  const [onboarded,setOnboarded]=useState(()=>{try{return isOnboardingRecordValid(JSON.parse(localStorage.getItem(ONBOARDING_KEY)||'null'));}catch{return false;}});
  const [devices,setDevices]=useState([]),[selected,setSelected]=useState(null),[page,setPage]=useState('device');
  const [tasks,setTasks]=useState([]),[drafts,setDrafts]=useState({}),[dialog,setDialog]=useState(null),[error,setError]=useState('');
  const [refreshing,setRefreshing]=useState(false),[risk,setRisk]=useState(null),[system,setSystem]=useState(null);
  const [backendTasks,setBackendTasks]=useState([]);
  const devicesRef=useRef(devices);devicesRef.current=devices;
  const refreshLock=useRef(false),pending=useRef(new Set());
  const device=devices.find(d=>d.id===selected)||null;
  async function reloadSystem(){if(api)setSystem(await api.system.info());}
  useEffect(()=>{let alive=true,timer;async function poll(){if(!api)return;try{const value=await api.tasks.list();if(alive)setBackendTasks(value);}catch(e){if(alive)setError(`无法读取后台任务：${e.message}`);}if(alive)timer=setTimeout(poll,1000);}poll();return()=>{alive=false;clearTimeout(timer);};},[api]);
  useEffect(()=>{if(!api)return;let alive=true;Promise.all([api.system.info(),api.system.riskStatus()]).then(([info,consent])=>{if(alive){setSystem(info);setRisk(consent.valid);}}).catch(e=>alive&&setError(e.message));return()=>{alive=false;};},[api]);
  function selectDevice(device){setSelected(device.id);setPage('device');}
  function openTool(tool){
    if(tool.page==='adb'&&tool.tab)setDrafts(current=>({...current,'adb-page':{...(current['adb-page']||{}),tab:tool.tab}}));
    if(tool.page==='fastboot'&&tool.tab)setDrafts(current=>({...current,'fastboot-page':{...(current['fastboot-page']||{}),tab:tool.tab}}));
    if(tool.page==='payload'&&tool.tab)setDrafts(current=>({...current,'firmware-page':{...(current['firmware-page']||{}),tab:tool.tab}}));
    setPage(tool.page);
  }
  async function refresh({selectSingleDevice=false}={}){
    if(!api||refreshLock.current)return;
    refreshLock.current=true;setRefreshing(true);setError('');
    try {
      const response=await discoverDevices(api,{onPartial:partial=>setDevices(current=>[...current.filter(d=>d.mode!==partial.source),...partial.devices])});
      setDevices(response.devices);
      setDrafts(current=>Object.fromEntries(Object.entries(current).map(([key,value])=>key.startsWith('edl:')&&!response.devices.some(d=>key===`edl:${d.id}`&&d.online)?[key,{...value,verification:null,scan:null,selected:[]}]:[key,value])));
      if(response.errors.length)setError(response.errors.map(e=>`${e.source}: ${e.message}`).join('\n'));
      else if(selectSingleDevice&&response.devices.length===1)selectDevice(response.devices[0]);
    }
    catch(e){setError(e.message);}finally{refreshLock.current=false;setRefreshing(false);}
  }
  function notifyTask(task){
    if(!document.hidden||!api)return;
    api.system.notify({id:task.id,title:task.title,body:`${task.target?.name||'本地电脑'} · ${task.status==='success'?'完成':task.status==='cancelled'?'已取消':'请查看任务结果'}`,result:task}).catch(()=>{});
  }
  useEffect(()=>api?.system.onNotificationOpen?.(({result})=>{if(result?.id)setDialog({title:result.title,target:result.target,details:(result.logs||[]).join('\n')});}),[api]);
  async function run(title,target,operation,details='') {
    const snapshot=target?{...target}:null,id=crypto.randomUUID(),lock=snapshot?.id||`local:${title}`;
    if(pending.current.has(lock))throw new Error('当前目标已有任务执行中');
    pending.current.add(lock);
    const startedAt=new Date().toISOString();
    setTasks(current=>[{id,title,target:snapshot,status:'running',startedAt,details,logs:[details].filter(Boolean)},...current]);
    try {const result=await operation();const status=resultState(result);setTasks(current=>current.map(t=>t.id===id?{...t,status,result,endedAt:new Date().toISOString(),logs:[...t.logs,JSON.stringify(result,null,2)]}:t));notifyTask({id,title,target:snapshot,status,logs:[details,JSON.stringify(result,null,2)]});return result;}
    catch(e){setTasks(current=>current.map(t=>t.id===id?{...t,status:taskErrorState(e),endedAt:new Date().toISOString(),logs:[...t.logs,e.message,e.code&&`错误代码：${e.code}`,e.exitCode!=null&&`工具退出码：${e.exitCode}`,e.stdout&&`标准输出：${e.stdout}`,e.stderr&&`错误输出：${e.stderr}`,e.output,e.facts&&`检测到的硬件信息（不代表已获得读写授权）：${JSON.stringify(e.facts,null,2)}`,e.backup&&`备份结果与清单：${JSON.stringify(e.backup,null,2)}`,e.exportResult&&`脚本导出结果与保留文件：${JSON.stringify(e.exportResult,null,2)}`,e.planResult&&`批量刷写执行记录：${JSON.stringify(e.planResult,null,2)}`,e.writeResult&&`分区写入执行记录：${JSON.stringify(e.writeResult,null,2)}`,e.expansionResult&&`镜像展开结果：${JSON.stringify(e.expansionResult,null,2)}`,e.superResult&&`Super 处理结果：${JSON.stringify(e.superResult,null,2)}`,e.rotation&&`旋转设置与恢复记录：${JSON.stringify(e.rotation,null,2)}`,e.backupCleanup&&`不完整备份清理：${JSON.stringify(e.backupCleanup)}`].filter(Boolean)}:t));notifyTask({id,title,target:snapshot,status:taskErrorState(e),logs:[details,e.message,e.output,e.stdout,e.stderr,e.exportResult&&JSON.stringify(e.exportResult,null,2),e.planResult&&JSON.stringify(e.planResult,null,2),e.writeResult&&JSON.stringify(e.writeResult,null,2),e.expansionResult&&JSON.stringify(e.expansionResult,null,2),e.superResult&&JSON.stringify(e.superResult,null,2),e.rotation&&JSON.stringify(e.rotation,null,2)].filter(Boolean)});throw e;}
    finally{pending.current.delete(lock);}
  }
  function confirm({title,target=device,details,risk=false,operation,onSuccess,onSettled}) {
    const snapshot=target?{...target}:null;
    setDialog({title,target:snapshot,details,risk,execute:async()=>{
      if(snapshot){const current=devicesRef.current.find(d=>d.id===snapshot.id);if(!current||current.mode!==snapshot.mode||!current.online||(snapshot.state&&current.state!==snapshot.state))throw new Error('原目标设备已离线或模式变化，请重新检查');}
      const pendingResult=run(title,snapshot,operation,details);
      setDialog(null);
      pendingResult.then(async result=>{if(resultState(result)==='success')await onSuccess?.(result);})
        .catch(e=>setError(e.message)).finally(()=>onSettled?.());
    }});
  }
  async function pick({folder=false,multiple=false,extensions}={}) {
    if(!api)throw new Error('请使用桌面安装版');
    const response=await api.system.selectFile({properties:[folder?'openDirectory':'openFile',...(multiple?['multiSelections']:[])],filters:extensions?[{name:'文件',extensions}]:undefined});
    return response.canceled?[]:response.paths;
  }
  return <Context.Provider value={{api,devices,device,page,setPage,selectDevice,openTool,tasks,setTasks,drafts,setDrafts,dialog,setDialog,error,setError,refresh,refreshing,run,confirm,pick,system,reloadSystem,backendTasks,busy:tasks.some(t=>t.target?.id===device?.id&&t.status==='running')}}>{children}{api&&!onboarded&&<FirstUseGuide api={api} onDone={()=>{localStorage.setItem(ONBOARDING_KEY,JSON.stringify(createOnboardingRecord()));setOnboarded(true);}}/>}{api&&onboarded&&risk===false&&<RiskGate onDone={()=>setRisk(true)}/>}</Context.Provider>;
}
function RiskGate({onDone}) {
  const focusRef=useDialogFocus();
  const {api}=useRuntime();const [checked,setChecked]=useState(false),[phrase,setPhrase]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  return <div className="overlay"><section className="dialog" role="dialog" aria-modal="true" aria-label="首次使用风险确认" ref={focusRef} tabIndex={-1}><header><h2>首次使用 · 设备操作确认</h2></header><div className="dialog-content"><p>刷写、删除、清除数据或安装不匹配的文件可能造成数据丢失或设备无法启动。重要资料请先备份，刷写过程中不要断开设备。</p><label className="checkline"><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/>我已阅读并理解操作风险</label><label className="field"><span>{RISK_TEXT}</span><input value={phrase} onChange={e=>setPhrase(e.target.value)} placeholder="输入上方确认文本"/></label>{error&&<p role="alert">{error}</p>}</div><footer><button className="button" onClick={()=>api.system.quit()}>退出</button><button className="button primary" disabled={busy||!checked||phrase!==RISK_TEXT} onClick={async()=>{setBusy(true);try{await api.system.confirmRisk(checked,phrase);onDone();}catch(e){setError(e.message);}finally{setBusy(false);}}}>确认</button></footer></section></div>;
}
