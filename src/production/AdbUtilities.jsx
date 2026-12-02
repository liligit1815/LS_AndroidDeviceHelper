import React,{useState} from 'react';
import {IconDeviceMobile,IconUsb,IconTool,IconShield} from '@tabler/icons-react';
import {ADB_UTILITIES} from '../../shared/adb-utilities.js';
import {useRuntime,useDraft,deviceProblem} from './runtime.jsx';
import {Button,Field,Notice,Empty} from './components.jsx';
import {MiuixCard,MiuixSearch} from './miuix.jsx';
const groups=[['日常操作',['open-settings','key-event','screen-rotation','usb-mode','read-ddr'],IconDeviceMobile],['品牌与诊断',['diag-enable','diag-disable','miui-usb-security','miui-usb-security-restore','updater-freeze','updater-restore'],IconShield],['连接修复',['repair-adb','repair-adb-tmp'],IconTool]];
function rotationState(value){return value?`${value.accelerometer_rotation===1?'自动旋转':value.accelerometer_rotation===0?'系统锁定':'自动旋转未设置'} · ${value.user_rotation===null?'锁定角度未设置':`相对自然方向 ${value.user_rotation*90}°`}`:'未读取';}
export function AdbUtilities(){
  const {api,device,busy,run,confirm,refresh}=useRuntime();
  const [form,setForm]=useDraft(`utilities:${device?.id||'local'}`,{query:'',values:{},result:null});
  const [working,setWorking]=useState(false),[error,setError]=useState('');
  const problem=deviceProblem(device);
  async function launch(definition){
    const target=definition.scope==='host'?null:{...device};
    const option=definition.options?.find(item=>item.id===(form.values[definition.id]||definition.options[0].id));
    const userText=form.rotationUser??'0';
    if(definition.id==='screen-rotation'&&(!/^(?:0|[1-9]\d*)$/.test(userText)||Number(userText)>2147483647)){setError('请输入有效的 Android 用户编号，主用户通常为 0。');return;}
    const payload={serial:target?.serial,action:definition.id,value:option?.id,confirmed:true,...(definition.id==='screen-rotation'?{user:Number(userText)}:{})};
    const details=[definition.description,option&&`选择：${option.label}`,definition.id==='screen-rotation'&&`Android 用户：${payload.user}（操作和恢复均绑定此编号）`,`前提：${definition.prerequisite}`,`影响：${definition.risk}`,`恢复：${definition.reversibility}`].filter(Boolean).join('\n');
    const done=async result=>{setForm({result:{label:definition.label,...result}});if(definition.scope==='host'||['usb-mode','diag-enable','diag-disable'].includes(definition.id))await refresh();};
    setError('');
    if(['read-ddr','key-event','open-settings'].includes(definition.id)){
      setWorking(true);try{await done(await run(definition.label,target,()=>api.adb.utility(payload),details));}catch(e){setError(e.message);}finally{setWorking(false);}
    }else confirm({title:definition.label,target,details,risk:true,operation:async()=>{try{return await api.adb.utility(payload);}catch(e){if(e.rotation)setForm({result:{label:definition.label,action:'screen-rotation',failed:true,message:e.message,...e.rotation}});throw e;}},onSuccess:done});
  }
  const filtered=ADB_UTILITIES.filter(item=>`${item.label} ${item.description} ${item.prerequisite}`.toLowerCase().includes(form.query.trim().toLowerCase()));
  return <div className="utility-workspace"><MiuixSearch value={form.query} onChange={query=>setForm({query})} label="搜索设备快捷工具" placeholder="搜索 DDR、USB、旋转、按键、小米、连接修复"/>
    {problem&&<div className="connection-hint"><IconUsb size={19}/><span>{problem}。可先查看各项操作的条件。</span></div>}
    {error&&<Notice>{error}</Notice>}
    {groups.map(([title,ids,Icon])=>{const entries=filtered.filter(item=>ids.includes(item.id));return entries.length>0&&<MiuixCard key={title} title={title}><div className="utility-list">{entries.map(item=><article className="utility-row" key={item.id}><span className="miuix-preference-icon"><Icon size={21}/></span><div className="utility-copy"><div className="utility-title"><h3>{item.label}</h3>{item.requiresRoot&&<span className="miuix-badge">Root</span>}{item.brand&&<span className="miuix-badge">{item.brand==='xiaomi'?'小米 / Redmi':'一加'}</span>}</div><p>{item.description}</p><small>{item.prerequisite}</small>{item.options&&<Field label={`${item.label}选项`}><select disabled={busy||working} value={form.values[item.id]||item.options[0].id} onChange={e=>setForm({values:{...form.values,[item.id]:e.target.value}})}>{item.options.map(option=><option key={option.id} value={option.id}>{option.label}</option>)}</select></Field>}{item.id==='screen-rotation'&&<><Field label="Android 用户编号"><input inputMode="numeric" value={form.rotationUser??'0'} disabled={busy||working} onChange={e=>setForm({rotationUser:e.target.value})}/></Field><small>主用户通常为 0。横竖方向按屏幕自然尺寸计算；应用可能忽略此偏好。</small></>}</div><Button disabled={!api||busy||working||(item.scope!=='host'&&!!problem)} onClick={()=>launch(item)}>{item.id==='read-ddr'?'读取':item.id==='open-settings'?'打开':item.id==='key-event'?'发送':'配置'}</Button></article>)}</div></MiuixCard>;})}
    {!filtered.length&&<Empty title="没有找到相关操作" detail="试试 USB、DDR 或小米。"/>}
    {form.result&&<MiuixCard title={`最近结果 · ${form.result.label}`}>{form.result.action==='screen-rotation'?<><p>{form.result.message}</p><p>设备：{form.result.serial} · Android 用户：{form.result.user}</p><p>原设置：{rotationState(form.result.previous)}</p><p>{form.result.failed?'恢复后回读':'回读设置'}：{rotationState(form.result.failed?form.result.rollback?.observed:form.result.observed)}</p>{form.result.failed?<Notice>{form.result.rollback?.verified?'已确认原设置恢复。':'无法确认原设置完整恢复，请在手机显示设置中检查。'}</Notice>:<small>设置回读成功不表示所有应用必然旋转。</small>}</>:<pre className="log-output">{JSON.stringify(form.result,null,2)}</pre>}</MiuixCard>}
  </div>;
}
