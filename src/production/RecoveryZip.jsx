import React from 'react';
import {IconFolderOpen,IconUpload,IconTrash} from '@tabler/icons-react';
import {useRuntime,useDraft} from './runtime.jsx';
import {partitionAccessProblem} from '../lib/device-capabilities.mjs';
import {Button,Notice,Empty,bytes} from './components.jsx';
import {MiuixCard} from './miuix.jsx';

const fileName=value=>String(value||'').split(/[\\/]/).pop();
export function RecoveryZip(){
  const {api,device,busy,pick,confirm}=useRuntime();
  const [form,setForm]=useDraft(`recovery-zip:${device?.id||'none'}:${device?.state||''}`,{files:[],pending:false,error:'',result:null});
  const problem=partitionAccessProblem(device,'recovery'),locked=!api||busy||form.pending;
  async function choose(){
    setForm({pending:true,error:''});
    try{const paths=await pick({multiple:true,extensions:['zip']});if(paths.length)setForm(current=>({files:[...new Set([...current.files,...paths])],result:null}));}
    catch(error){setForm({error:error.message});}finally{setForm({pending:false});}
  }
  function transfer(){
    const target={...device},files=[...form.files];
    confirm({title:'传入 Recovery ZIP',target,details:`原设备：${target.serial}\n保存位置：/sdcard\n\n${files.join('\n')}\n\n同名文件会另存新名称。完成后需要在手机的 Recovery 中自行选择文件安装；本次操作只传输，不安装或刷写。`,operation:async()=>{
      setForm({pending:true,error:'',result:null});
      try{const result=await api.recovery.pushZip({serial:target.serial,files});setForm({result});return result;}
      catch(error){setForm({error:error.message});throw error;}
      finally{setForm({pending:false});}
    }});
  }
  return <MiuixCard title="传入 Recovery ZIP" description="把本地 ZIP 放到手机的 /sdcard，方便随后在 Recovery 中选择。无需先扫描分区。">
    <div className="button-row"><Button icon={IconFolderOpen} disabled={locked} onClick={choose}>选择 ZIP</Button><span className="field-help">已选 {form.files.length} 个</span></div>
    {form.files.length?<ul className="recovery-zip-files">{form.files.map(file=><li key={file}><span title={file}>{fileName(file)}</span><Button icon={IconTrash} disabled={locked} aria-label={`移除 ${fileName(file)}`} onClick={()=>setForm({files:form.files.filter(path=>path!==file),result:null})}/></li>)}</ul>:<Empty title="尚未选择 ZIP" detail="可一次传输多个文件；相同名称会自动另存，不覆盖已有文件。"/>}
    <div className="button-row"><Button icon={IconUpload} tone="primary" disabled={locked||!!problem||!form.files.length} onClick={transfer}>确认传入 /sdcard</Button></div>
    {problem&&<p className="field-help">{problem}</p>}
    <p className="field-help">需要 Recovery 的 ADB 可访问 /sdcard；加密或未挂载时会返回原因。不会改变挂载状态或自动安装 ZIP。</p>
    {form.error&&<Notice><span role="alert">{form.error}</span></Notice>}
    {form.result&&<div className="ocdt-report">
      <strong>{form.result.cancelled?'传输已取消':form.result.results.every(row=>row.status==='success')?'ZIP 已传入手机':'请查看逐项传输结果'}</strong>
      <p className="field-help">原设备：{form.result.serial} · {form.result.notice}</p>
      {form.result.stopped&&<Notice>{form.result.stopped.message}</Notice>}
      <ul className="batch-steps">{form.result.results.map((row,index)=><li key={index}><strong>{row.name||fileName(row.source||row.path||form.files[index])}</strong><span className="miuix-badge">{{success:'已传入',failed:'失败',cancelled:'已取消',skipped:'未传输'}[row.status]||row.status}</span>{row.path&&<p className="ocdt-path">{row.path}</p>}{Number.isFinite(row.bytes)&&<p>{bytes(row.bytes)}</p>}{row.message&&<p>{row.message}</p>}{row.error&&<p>{row.error.message||String(row.error)}</p>}{row.identityVerified===false&&<Notice>文件可能已传完，但设备身份复核未通过；请在原设备上确认文件状态。</Notice>}{row.cleanupWarning&&<Notice>暂存文件可能仍保留：{row.temporaryPath}。{row.cleanupWarning}</Notice>}</li>)}</ul>
    </div>}
  </MiuixCard>;
}
