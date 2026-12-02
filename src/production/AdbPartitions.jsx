import React,{useState} from 'react';
import {IconDatabase,IconFolderOpen,IconRefresh} from '@tabler/icons-react';
import {useRuntime,useDraft} from './runtime.jsx';
import {isRecoveryDevice,partitionAccessProblem} from '../lib/device-capabilities.mjs';
import {Button,Field,Notice,Empty,bytes} from './components.jsx';
import {MiuixCard,MiuixSearch} from './miuix.jsx';
import {AdbPartitionWrite} from './AdbPartitionWrite.jsx';
import {RecoveryZip} from './RecoveryZip.jsx';
import {AdbGpt} from './AdbGpt.jsx';

export function AdbPartitions(){
  const {device}=useRuntime();
  const [access,setAccess]=useDraft(`partition-access:${device?.id||'none'}:${device?.state||''}`,{accessMode:isRecoveryDevice(device)?'recovery':'su'});
  return <PartitionWorkspace key={`${device?.id}:${device?.state}:${access.accessMode}`} accessMode={access.accessMode} onAccessModeChange={accessMode=>setAccess({accessMode})}/>;
}
function PartitionWorkspace({accessMode,onAccessModeChange}){
  const {api,device,busy,run,pick,confirm}=useRuntime();
  const draftKey=`root-partitions:${device?.id||'none'}:${device?.state||''}:${accessMode}`;
  const [form,setForm]=useDraft(draftKey,{scan:null,selected:[],query:'',output:'',format:'img',includeRawprogram:false,action:'backup',pending:false,result:null});
  const [error,setError]=useState('');
  const problem=partitionAccessProblem(device,accessMode),locked=!api||!!problem||busy||form.pending;
  const modeName=accessMode==='recovery'?'Recovery':'Root';
  const partitions=form.scan?.partitions||[],selected=partitions.filter(part=>form.selected.includes(part.id));
  const rows=partitions.filter(part=>`${part.name} ${part.blockPath} ${part.aliases.join(' ')}`.toLowerCase().includes(form.query.trim().toLowerCase()));
  const total=selected.reduce((sum,part)=>sum+part.size,0);
  const withoutUserdata=partitions.filter(part=>![part.name,...part.aliases].some(name=>/^(?:userdata|userdata_[ab])$/i.test(String(name).split('/').pop())));
  const rawprogram=form.result?.rawprogram;
  async function scan(){
    const target={...device},oldScan=form.scan?.scanId;
    setError('');setForm({pending:true,scan:null,selected:[]});
    try{
      const result=await run('读取 Root / Recovery 分区',target,()=>api.partitions.scan({serial:target.serial,accessMode}),'检查访问模式、块节点、容量、挂载关系与设备启动身份');
      setForm({scan:result});if(oldScan)await api.partitions.release({scanId:oldScan});
    }catch(e){setError(e.message);}finally{setForm({pending:false});}
  }
  async function output(){try{const paths=await pick({folder:true});if(paths[0])setForm({output:paths[0]});}catch(e){setError(e.message);}}
  async function review(){
    const target={...device},outputDirectory=form.output;
    const input={serial:target.serial,accessMode,scanId:form.scan.scanId,partitionIds:[...form.selected],format:form.format,includeRawprogram:!!form.includeRawprogram};
    setError('');setForm({pending:true});
    try{
      const plan=await api.partitions.inspectBackup(input);
      const details=[`访问方式：${modeName}\n设备启动身份：${plan.identity.bootId}`,`分区：${plan.partitions.map(part=>`${part.name} · ${bytes(part.size)}${part.mounted?' · 已挂载':''}`).join('\n')}`,`合计：${bytes(plan.totalBytes)}\n输出：${outputDirectory}\n格式：.${plan.format}`,plan.includeRawprogram?'同时生成 Rawprogram：只包含能与真实物理磁盘、LUN、GPT 位置唯一匹配的分区，并保存相关 GPT 主备文件。无法映射的分区会单独列出。':'本次只保存镜像与来源清单。',plan.notice,'会在输出目录中新建独立备份文件夹，包含每个镜像及来源清单。活动分区可能在读取期间变化；此备份不是同一时间点的一致性快照。'].join('\n\n');
      confirm({title:'备份 Root / Recovery 分区',target,details,operation:async()=>{
        setForm({pending:true,result:null});setError('');
        try{const result=await api.partitions.backup({serial:target.serial,accessMode,planId:plan.planId,snapshotHash:plan.snapshotHash,outputDirectory});setForm({result});return result;}
        catch(e){if(e.backup)setForm({result:e.backup});setError(e.message);throw e;}
        finally{setForm({pending:false});}
      }});
    }catch(e){setError(e.message);}finally{setForm({pending:false});}
  }
  return <div className="root-partitions-workspace">
    <MiuixCard title="Root / Recovery 分区工具" description="选择访问方式与操作，再核对分区和输入。每项任务固定到原设备。">
      <Field label="访问方式"><select value={accessMode} disabled={busy||form.pending} onChange={event=>onAccessModeChange(event.target.value)}><option value="su">Android 系统 · su 授权</option><option value="recovery">Recovery · ADB 连接</option></select></Field>
      <Field label="操作"><select value={form.action} disabled={busy||form.pending} onChange={event=>{setForm({action:event.target.value});setError('');}}><option value="backup">备份分区到电脑</option><option value="gpt">备份物理盘 GPT 主备表</option><option value="write">写入镜像到分区</option><option value="erase">擦除分区内容</option>{accessMode==='recovery'&&<option value="zip">传入 ZIP 到 /sdcard</option>}</select></Field>
      <p className="field-help">{accessMode==='recovery'?(form.action==='zip'?'需要设备处于 Recovery，并允许 ADB 访问共享存储。':'分区操作需要 Recovery 提供 ADB 管理员 Shell；扫描时会检查实际连接状态和权限。'):'请在手机的 Root 管理器中向 ADB Shell 授予 su 权限。'}</p>
      {!['zip','gpt'].includes(form.action)&&<div className="button-row"><Button icon={IconRefresh} tone="primary" disabled={locked} onClick={scan}>{form.pending?'正在处理…':'扫描分区'}</Button><span className="miuix-badge">ADB · {modeName}</span></div>}
      {problem&&<p className="field-help">{problem}</p>}
      {form.action==='backup'&&<Notice>读取中的系统或数据分区可能继续变化。文件校验值用于检查输出完整性，不代表可以直接还原整台手机。</Notice>}
      {form.scan&&!['zip','gpt'].includes(form.action)&&<p className="field-help">已识别 {partitions.length} 个块分区 · {form.scan.identity.productDevice||'机型标识未知'} · {new Date(form.scan.scannedAt).toLocaleTimeString()} 扫描。计划有效期为 5 分钟，过期后请重新扫描。</p>}
    </MiuixCard>
    {error&&<Notice>{error}</Notice>}
    {form.action==='zip'?<RecoveryZip/>:form.action==='gpt'?<AdbGpt accessMode={accessMode}/>:<>
    <MiuixCard title="选择分区">
      <MiuixSearch value={form.query} onChange={query=>setForm({query})} label="搜索分区" placeholder="搜索分区名称或块节点"/>
      <div className="button-row"><Button disabled={locked||!rows.length} onClick={()=>setForm({selected:[...new Set([...form.selected,...rows.map(part=>part.id)])]})}>选中筛选结果</Button><Button disabled={locked||!form.selected.length} onClick={()=>setForm({selected:[]})}>清除选择</Button><span className="field-help">已选 {selected.length} 项 · {bytes(total)}</span></div>
      {form.action==='backup'&&<div className="button-row"><Button disabled={locked||!withoutUserdata.length} onClick={()=>setForm({selected:withoutUserdata.map(part=>part.id)})}>备份整套分区 · 跳过 userdata</Button><span className="field-help">替换当前选择，包含扫描到的全部其他分区，不受搜索筛选影响。</span></div>}
      {rows.length?<div className="table-scroll"><table className="partition-table"><thead><tr><th>选择</th><th>分区</th><th>容量</th><th>块节点</th><th>挂载关系</th></tr></thead><tbody>{rows.map(part=><tr key={part.id}><td><input type="checkbox" aria-label={`选择 ${part.name}`} checked={form.selected.includes(part.id)} disabled={locked} onChange={e=>setForm({selected:e.target.checked?[...form.selected,part.id]:form.selected.filter(id=>id!==part.id)})}/></td><td>{part.name}</td><td>{bytes(part.size)}</td><td>{part.blockPath}</td><td>{part.mounted?'已直接挂载':part.relatedMounts?.length?'关联节点已挂载':!part.topologyComplete?'关系未完整确认':'未发现挂载'}</td></tr>)}</tbody></table></div>:<Empty title={form.scan?'没有匹配分区':'请先扫描分区'} detail={form.scan?'修改筛选条件后重试。':'会检查设备身份、真实块节点及容量，再展示可操作内容。'}/>}
      {selected.length>0&&<details className="selection-summary"><summary>查看全部已选分区（{selected.length}）</summary><p>{selected.map(part=>`${part.name} · ${bytes(part.size)}`).join('，')}</p></details>}
    </MiuixCard>
    {form.action==='backup'?<MiuixCard title="保存备份" description="备份前重新核对设备和分区；容量、块节点或启动会话变化时会停止。">
      <Field label="输出目录"><div className="button-row"><input readOnly value={form.output} placeholder="选择电脑上的文件夹"/><Button icon={IconFolderOpen} disabled={!api||form.pending||busy} onClick={output}>选择目录</Button></div></Field>
      <Field label="镜像扩展名"><select value={form.format} disabled={form.pending||busy} onChange={e=>setForm({format:e.target.value})}><option value="img">.img · 原始分区镜像</option><option value="bin">.bin · 原始分区镜像</option></select></Field>
      <label className="checkline"><input type="checkbox" checked={!!form.includeRawprogram} disabled={form.pending||busy} onChange={e=>setForm({includeRawprogram:e.target.checked})}/>同时生成 Rawprogram 刷写描述与 GPT 主备文件</label>
      <p className="field-help">仅使用设备实际报告并通过校验的物理盘、LUN 和扇区位置；无法确定位置的分区仍保存镜像，但不会加入 XML。动态逻辑分区通常不能直接映射。</p>
      <Button icon={IconDatabase} tone="primary" disabled={locked||!selected.length||!form.output} onClick={review}>核对并备份</Button>
      <p className="field-help">支持在任务栏取消。失败或取消的文件保留在本次目录，清单会注明未完成状态。</p>
    </MiuixCard>:<AdbPartitionWrite key={`${draftKey}:${form.action}`} draftKey={`${draftKey}:${form.action}`} accessMode={accessMode} action={form.action} scan={form.scan} selected={selected} locked={locked}/>}
    {form.scan?.warnings?.filter(item=>item.code==='skipped-alias').map((item,index)=><Notice key={index}>已跳过：{item.alias} · {item.reason}</Notice>)}
    {form.result&&<MiuixCard title={form.result.complete?(rawprogram?.requested&&rawprogram.status!=='generated'?'镜像已保存，Rawprogram 未全部生成':'所选分区已读取完成'):form.result.cancelled?'备份已取消':'备份未完成'}>
      <p className="ocdt-path">{form.result.directory}</p><p className="field-help">{form.result.manifestPath?`清单：${form.result.manifestPath}`:'未能保存最终清单，请保留任务日志和本次目录。'}</p>
      <div className="table-scroll"><table className="partition-table"><thead><tr><th>分区</th><th>状态</th><th>已校验大小</th></tr></thead><tbody>{form.result.results?.map(result=><tr key={result.id}><td>{result.name}</td><td>{{completed:'读取完成',pending:'未开始',reading:'读取中',incomplete:'不完整',cancelled:'已取消'}[result.status]||result.status}</td><td>{bytes(result.size)}</td></tr>)}</tbody></table></div>
      {form.result.results?.flatMap(result=>(result.warnings||[]).map((warning,index)=><Notice key={`${result.id}-${index}`}>{result.name}：{warning.message}</Notice>))}
      {rawprogram?.requested&&<section className="gpt-disk"><h3>Rawprogram 导出结果</h3><p>{{generated:'全部所选分区已映射，并生成 XML 与相关 GPT 文件。',partial:'仅部分分区完成映射，XML 只包含下方已确认的内容。','not-applicable':'没有可核实物理位置的分区，未生成 XML。',unavailable:'未能完成核查，未发布有效的 Rawprogram。'}[rawprogram.status]||rawprogram.status}</p>
        {rawprogram.reason&&<Notice>{rawprogram.reason}</Notice>}
        {rawprogram.files?.length>0&&<details className="selection-summary"><summary>查看导出文件与校验值（{rawprogram.files.length}）</summary><ul className="batch-steps">{rawprogram.files.map(file=><li key={file.fileName}><strong>{file.fileName}</strong><p>{bytes(file.size)}</p><p className="ocdt-hash">{file.sha256}</p></li>)}</ul></details>}
        {rawprogram.excluded?.length>0&&<ul className="batch-diagnostics">{rawprogram.excluded.map((item,index)=><li key={item.partitionId||index}>{item.name||item.partitionId}：{item.reason}</li>)}</ul>}
        {rawprogram.retainedXml?.length>0&&<Notice>以下 XML 未能撤回，不能用于刷写：{rawprogram.retainedXml.map(item=>typeof item==='string'?item:item.fileName||item.path).join('，')}</Notice>}
      </section>}
      <Notice>本地校验值只证明输出文件完整性；活动分区的内容仍可能来自读取期间的不同时间点。</Notice>
    </MiuixCard>}
    </>}
  </div>;
}
