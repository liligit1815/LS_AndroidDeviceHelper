import React,{useEffect,useState} from 'react';
import {IconCpu,IconDeviceSdCard,IconBattery3,IconDeviceDesktop} from '@tabler/icons-react';
import {useRuntime,modePage} from './runtime.jsx';
import {loadDeviceDetails} from '../lib/desktop-api.js';
import {Button,Panel,Notice,Empty,bytes} from './components.jsx';
import {RebootMenu} from './RebootMenu.jsx';
const missing='不可读取';
export function Overview(){
  const {api,device,setPage,setDialog}=useRuntime();const [data,setData]=useState(null),[error,setError]=useState('');
  useEffect(()=>{let alive=true;setData(null);setError('');if(api&&device?.online)loadDeviceDetails(device,api).then(value=>alive&&setData({id:device.id,value})).catch(e=>alive&&setError(e.message));return()=>{alive=false;};},[api,device?.id,device?.online]);
  if(!device)return <Panel title="设备总览"><Empty title="尚未选择设备" detail="连接设备后，点击右上角刷新。仅一台设备时自动进入总览，多台设备时点击顶部标签选择。"/></Panel>;
  const info=data?.id===device.id?data.value:null,p=info?.rawProperties||{},adb=device.mode==='adb',unsupported=adb?missing:'当前模式不支持';
  const rows=[['品牌',info?.brand||unsupported],['型号',info?.model||device.name],['Android / API',info?.androidVersion?`${info.androidVersion} / ${info.apiLevel??missing}`:unsupported],['SoC',info?.soc||unsupported],['架构',p['ro.product.cpu.abi']||unsupported],['设备代号',info?.deviceCode||unsupported],['产品代号',info?.product||unsupported],['系统版本',p['ro.build.display.id']||unsupported],['序列号 / 端口',device.serial],['存储类型',info?.storageType||unsupported],['槽位',info?.slot||info?.currentSlot||unsupported],['Bootloader',info?.bootloader==='unlocked'?'已解锁':info?.bootloader==='locked'?'已锁定':unsupported],['安全补丁',p['ro.build.version.security_patch']||unsupported],['构建编号',p['ro.build.fingerprint']||unsupported],['主板',info?.board||unsupported],['连接状态',device.state],['分辨率',info?.extraInfo?.screen?.value||info?.extraInfo?.screen?.reason||unsupported],['屏幕密度',info?.extraInfo?.density?.value?info.extraInfo.density.value+' dpi':info?.extraInfo?.density?.reason||unsupported],['内核版本',info?.extraInfo?.kernel?.value||info?.extraInfo?.kernel?.reason||unsupported],['构建时间',p['ro.build.date']||unsupported]];
  return <><section className="device-hero"><div><span className={`badge ${device.online?'success':'warning'}`}>{device.mode==='edl'?'已发现 COM 接口':device.online?'已连接':device.state} · {device.mode==='edl'?'9008':device.mode.toUpperCase()}</span><h1>{info?.model||device.name}<span>{info?.brand}</span></h1><p>{device.mode==='edl'?'COM 端口存在不代表已建立 9008 通信，请在工作台完成硬件校验。':`序列号 ${device.serial}`}</p></div><div className="hero-actions"><RebootMenu/><Button tone="primary" onClick={()=>setPage(modePage(device))}>打开对应工作台</Button></div></section>{error&&<Notice>{error}</Notice>}<Resources key={device.id}/><div className="overview-columns device-information"><Panel title="设备信息"><div className="device-info-columns">{[rows.slice(0,Math.ceil(rows.length/2)),rows.slice(Math.ceil(rows.length/2))].map((group,index)=><dl className="info-rows" key={index}>{group.map(([name,value])=><div key={name}><dt>{name}</dt><dd title={String(value)}>{value}</dd></div>)}</dl>)}</div><Button className="panel-bottom" disabled={!info} onClick={()=>setDialog({title:'全部设备信息',target:{...device},body:<pre className="log-output">{JSON.stringify(info,null,2)}</pre>})}>查看全部信息</Button></Panel></div></>;
}
function Resources(){
  const {api,device}=useRuntime();const [data,setData]=useState(null),[paused,setPaused]=useState(false),[error,setError]=useState('');
  useEffect(()=>{let alive=true,timer;const available=api&&device?.mode==='adb'&&device.online;if(!available){setData(null);return;}if(paused)return;
    async function sample(){if(!alive)return;if(document.hidden){timer=setTimeout(sample,2000);return;}try{const result=await api.adb.resources(device.serial);if(alive){setData(result);setError('');}}catch(e){if(alive){setData(null);setError(e.message);}}if(alive)timer=setTimeout(sample,2000);}
    sample();return()=>{alive=false;clearTimeout(timer);};
  },[api,device?.id,device?.mode,device?.online,paused]);
  const absent=device.mode!=='adb'?'当前模式不支持':!device.online?'设备不可用':error?'读取失败':data?'不可读取':'正在读取';
  const value=(metric,format=String)=>metric?.status==='available'?format(metric.value):metric?.reason||absent;
  const battery=data?.battery?.value, batteryFallback=data?.battery?.status!=='available'?data?.battery:undefined;
  return <section className="resource-strip"><div className="resource-toolbar"><Button disabled={device.mode!=='adb'||!device.online} onClick={()=>setPaused(v=>!v)}>{paused?'恢复更新':'暂停更新'}</Button><small>最后更新 {data?new Date(data.sampledAt).toLocaleTimeString():'—'}</small></div><div className="resource-grid">{[
    [IconCpu,'CPU',value(data?.cpu,n=>`${n}%`),data?.cores?.status==='available'?data.cores.value.map(c=>`${c.id}: ${value(c.frequencyMHz,n=>`${n} MHz`)}`).join(' · '):data?.cores?.reason||absent],
    [IconDeviceDesktop,'运行内存',value(data?.memory,m=>`${bytes(m.used)} / ${bytes(m.total)}`),value(data?.uptime,s=>`运行 ${Math.floor(s/3600)} 小时 ${Math.floor(s%3600/60)} 分钟`)],
    [IconDeviceSdCard,'存储空间',value(data?.storage,s=>`${bytes(s.used)} / ${bytes(s.total)}`),value(data?.storage,s=>`剩余 ${bytes(s.free)}`)],
    [IconBattery3,'电池',value(battery?.level||batteryFallback,n=>`${n}%`),`${value(battery?.temperature||batteryFallback,n=>`${n}°C`)} · ${value(battery?.charging||batteryFallback,v=>v?'充电中':battery?.status===5?'已充满':'未充电')}`]
  ].map(([Icon,label,main,detail])=><div className="metric" key={label}><h3><Icon size={19}/>{label}</h3><div className="metric-value"><strong>{main}</strong></div><small>{detail}</small></div>)}</div></section>;
}
