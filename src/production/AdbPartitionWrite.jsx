import React,{useState} from 'react';
import {IconFolderOpen,IconShieldCheck} from '@tabler/icons-react';
import {useRuntime,useDraft} from './runtime.jsx';
import {Button,Field,Notice,Empty,bytes} from './components.jsx';
import {MiuixCard} from './miuix.jsx';

const initial={images:{},unprotected:[],inspection:null,binding:null,target:null,pending:false,error:'',result:null};
const fileName=value=>String(value||'').split(/[\\/]/).pop();
const actionName=action=>action==='erase'?'擦除':'写入';

export function AdbPartitionWrite({draftKey,accessMode,action,scan,selected,locked}){
  const {api,device,busy,pick,run,confirm}=useRuntime();
  const [form,setForm]=useDraft(`${draftKey}:write-plan`,initial);
  const [visit]=useState(()=>crypto.randomUUID());
  const pending=locked||busy||form.pending,inspection=form.inspection;
  const selectedIds=selected.map(part=>part.id);
  const unprotected=form.unprotected.filter(id=>selectedIds.includes(id));
  const binding=JSON.stringify({visit,scanId:scan?.scanId,accessMode,action,items:selected.map(part=>[part.id,action==='write'?form.images[part.id]||'':'']),unprotected});
  const matching=inspection&&form.binding===binding&&form.target?.id===device?.id&&form.target?.state===device?.state&&inspection.serial===device?.serial;
  const ready=selected.length>0&&(action==='erase'||selected.every(part=>form.images[part.id]));
  async function chooseImage(part){
    setForm({pending:true,error:''});
    try{const paths=await pick({extensions:['img','bin','simg','sparse']});if(paths[0])setForm(current=>({images:{...current.images,[part.id]:paths[0]},binding:null,result:null}));}
    catch(error){setForm({error:error.message});}finally{setForm({pending:false});}
  }
  async function inspect(){
    const target={...device},old=form.inspection?.inspectionId;
    const input={serial:target.serial,accessMode,items:selected.map(part=>({partitionId:part.id,action,...(action==='write'?{imagePath:form.images[part.id]}:{})})),unprotectedPartitionIds:unprotected};
    setForm({pending:true,error:'',inspection:null,binding:null,target:null,result:null});
    try{
      const result=await run('核查分区写入计划',target,()=>api.partitions.inspectWrite(input),'重新核对设备、分区关系、挂载状态、容量与镜像校验值');
      setForm({inspection:result,binding,target});
      if(old)await api.partitions.releaseWrite({inspectionId:old});
    }catch(error){setForm({error:error.message});}finally{setForm({pending:false});}
  }
  function execute(){
    const target={...form.target};
    const payload={serial:inspection.serial,accessMode:inspection.accessMode,inspectionId:inspection.inspectionId,inspectionHash:inspection.inspectionHash,confirmed:true};
    const details=[`原设备：${target.name||target.serial} · ${inspection.serial}\n访问方式：${inspection.accessMode==='recovery'?'Recovery 管理员 Shell':'Android su'}\n启动身份：${inspection.identity.bootId}`,
      `执行顺序：\n${inspection.items.map((item,index)=>`${index+1}. ${actionName(item.action)} ${item.partition.name}\n${item.partition.blockPath} · 容量 ${bytes(item.partition.size)} · 操作 ${bytes(item.bytes)}${item.image?`\n镜像：${item.image.path}\n输入 SHA-256：${item.image.sha256}${item.image.format==='android-sparse'?`\nSparse 展开后 SHA-256：${item.image.expandedSha256}\n留空区块将填零并覆盖对应范围`:''}`:''}${item.protected?'\n本次已明确解除分区保护':''}`).join('\n\n')}`,
      action==='erase'?'将整个所选分区写零，原内容会丢失。这不是文件系统格式化，也不保证安全销毁闪存中的历史数据。':'将镜像内容写入所选块分区，覆盖对应范围；镜像小于分区时，不会自动清空剩余区域。',
      '每一步发送前会重新核查。任一步失败或无法确认会停止后续操作；已经写入的内容不会回退。取消会等待当前写入及回读校验结束，再停止下一步。'].join('\n\n');
    confirm({title:`确认${actionName(action)}分区`,target,details,risk:true,operation:async()=>{
      setForm({pending:true,error:'',result:null});
      try{const result=await api.partitions.write(payload);setForm({result});return result;}
      catch(error){setForm({error:error.message,result:error.writeResult||null});throw error;}
      finally{setForm({pending:false,inspection:null,binding:null,target:null});}
    }});
  }
  return <>
    <MiuixCard title={action==='write'?'为每个分区选择镜像':'核对要擦除的分区'} description="按照下方顺序逐项处理。已挂载、关系不明或正在被其他块设备使用的分区不会进入写入。">
      {selected.length?<ol className="partition-write-items">{selected.map((part,index)=><li key={part.id}>
        <div className="partition-write-heading"><strong>{index+1}. {part.name}</strong><span className="miuix-badge">{bytes(part.size)}</span></div>
        <p className="ocdt-path">{part.blockPath}</p>
        {action==='write'&&<Field label={`${part.name} 的镜像`}><div className="button-row"><input readOnly value={form.images[part.id]||''} placeholder="选择对应的 raw 或 Android Sparse 镜像"/><Button icon={IconFolderOpen} disabled={pending} onClick={()=>chooseImage(part)}>选择镜像</Button></div></Field>}
      </li>)}</ol>:<Empty title="尚未选择分区" detail="扫描设备后，在上方列表中选择目标分区。"/>}
      <Notice>{action==='erase'?'擦除会向整个分区写零，不能撤销，也不会自动创建文件系统。':'支持 raw 和 Android Sparse 镜像。Sparse 会先在电脑上展开并校验；留空区块将写零，需要留有展开空间。压缩包请先解压，设备兼容性仍需从固件来源确认。'}</Notice>
      <div className="button-row"><Button icon={IconShieldCheck} tone="primary" disabled={pending||!ready} onClick={inspect}>{form.pending?'正在核查…':action==='erase'?'核查设备与分区':'核查设备、分区与镜像'}</Button></div>
      {form.error&&<Notice><span role="alert">{form.error}</span></Notice>}
    </MiuixCard>
    {inspection&&<MiuixCard title={inspection.canExecute&&matching?'分区核查通过':'查看分区核查结果'}>
      <dl className="ocdt-facts"><dt>原设备</dt><dd>{inspection.serial}</dd><dt>访问方式</dt><dd>{inspection.accessMode==='recovery'?'Recovery 管理员 Shell':'Android su'}</dd><dt>启动身份</dt><dd className="ocdt-path">{inspection.identity.bootId}</dd><dt>确认有效期</dt><dd>{new Date(inspection.expiresAt).toLocaleTimeString()} 前，仅可使用一次</dd></dl>
      <ol className="batch-steps">{inspection.items.map(item=><li key={item.id}>
        <strong>{actionName(item.action)} {item.partition.name}</strong><span className="miuix-badge">{bytes(item.bytes)}</span>
        <p className="ocdt-path">{item.partition.blockPath}</p>
        {item.image&&<details><summary>{fileName(item.image.path)} · {item.image.format==='android-sparse'?'Sparse → raw':'原始镜像'} · 查看路径与校验值</summary><p className="ocdt-path">{item.image.path}</p><p className="ocdt-hash">输入：{item.image.sha256}</p>{item.image.format==='android-sparse'&&<><p className="ocdt-hash">展开内容：{item.image.expandedSha256}</p><p>展开后 {bytes(item.image.expandedSize)}；留空区块将填零。</p></>}</details>}
        {item.protected&&<label className="checkline"><input type="checkbox" disabled={pending} checked={unprotected.includes(item.id)} onChange={event=>setForm({unprotected:event.target.checked?[...unprotected,item.id]:unprotected.filter(id=>id!==item.id),binding:null})}/>解除 {item.partition.name} 的本次保护</label>}
        {item.protectionReasons?.length>0&&<p className="field-help">{item.protectionReasons.join('；')}</p>}
      </li>)}</ol>
      {inspection.diagnostics?.length>0&&<ul className="batch-diagnostics">{inspection.diagnostics.map((item,index)=><li key={index} className={item.severity==='error'?'error':''}>{item.message}</li>)}</ul>}
      {!matching&&<Notice>已重新打开此操作，或分区、镜像、保护设置、设备选择已有变化。请重新核查后确认。</Notice>}
      <p className="field-help">写入前会再次读取身份和分区关系。请保持设备连接，勿在手机或其他工具中同时更改挂载和分区。</p>
      <div className="button-row"><Button disabled={pending||!ready} onClick={inspect}>重新核查</Button><Button tone="danger" disabled={pending||!matching||!inspection.canExecute} onClick={execute}>确认{actionName(action)}所选分区</Button></div>
    </MiuixCard>}
    {form.result&&<MiuixCard title={form.result.status==='success'?'分区操作已完成':form.result.cancelled?'已停止后续操作':'分区操作已停止'}>
      <p className="field-help">原设备：{form.result.serial} · 已完成 {form.result.completed} / {form.result.total} 项。此前的写入不会自动撤销。</p>
      <ol className="batch-steps">{form.result.results.map(row=><li key={row.id}>
        <strong>{actionName(row.action)} {row.partition?.name||row.partitionId}</strong><span className="miuix-badge">{{success:'已写入并核验',failed:'失败',uncertain:'写入结果待确认',skipped:'未执行'}[row.status]||row.status}</span>
        <p className="field-help">{row.commandSent?'已向设备发送命令':'未发送写入命令'}{row.verified?' · 回读校验通过':''}</p>
        {row.reason&&<p>{row.reason}</p>}{row.error&&<p>{row.error.message||String(row.error)}</p>}
        {row.status==='uncertain'&&<Notice>可能已改变分区内容。请保留本次日志，确认设备状态后再操作。</Notice>}
      </li>)}</ol>
      {form.result.cleanup?.status==='deferred'&&<Notice>暂存文件尚未清理：{form.result.cleanup.directory}。{form.result.cleanup.reason}</Notice>}
      {form.result.hostCleanup?.status==='deferred'&&<Notice>电脑上的展开临时文件尚未清理：{form.result.hostCleanup.directory}。{form.result.hostCleanup.reason}</Notice>}
    </MiuixCard>}
  </>;
}
