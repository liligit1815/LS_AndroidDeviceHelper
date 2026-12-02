import React,{useState} from 'react';
import {IconFolderOpen,IconRefresh,IconDatabase} from '@tabler/icons-react';
import {useRuntime,useDraft} from './runtime.jsx';
import {partitionAccessProblem} from '../lib/device-capabilities.mjs';
import {Button,Field,Notice,Empty,bytes} from './components.jsx';
import {MiuixCard} from './miuix.jsx';

const kindName=kind=>kind==='primary'?'主 GPT':'备 GPT';
export function AdbGpt({accessMode}){
  const {api,device,busy,run,pick,confirm}=useRuntime();
  const [form,setForm]=useDraft(`gpt:${device?.id||'none'}:${device?.state||''}:${accessMode}`,{scan:null,target:null,visit:null,outputDirectory:'',pending:false,error:'',result:null});
  const [visit]=useState(()=>crypto.randomUUID());
  const problem=partitionAccessProblem(device,accessMode),locked=!api||!!problem||busy||form.pending,scan=form.scan;
  const verified=scan?.disks.filter(disk=>disk.status==='verified')||[];
  const matching=scan&&form.visit===visit&&scan.serial===device?.serial&&form.target?.id===device?.id&&form.target?.state===device?.state&&scan.accessMode===accessMode;
  async function read(){
    const target={...device},old=scan?.scanId;
    setForm({pending:true,error:'',scan:null,target:null,visit:null,result:null});
    try{
      const result=await run('核查物理磁盘 GPT',target,()=>api.gpt.scan({serial:target.serial,accessMode}),'读取物理磁盘身份、容量、主备 GPT 及分区项，并核查 CRC 与几何');
      setForm({scan:result,target,visit});if(old)await api.gpt.release({scanId:old});
    }catch(error){setForm({error:error.message});}finally{setForm({pending:false});}
  }
  async function choose(){try{const paths=await pick({folder:true});if(paths[0])setForm({outputDirectory:paths[0]});}catch(error){setForm({error:error.message});}}
  function backup(){
    const target={...form.target},payload={serial:scan.serial,accessMode,scanId:scan.scanId,snapshotHash:scan.snapshotHash,outputDirectory:form.outputDirectory};
    const details=[`原设备：${target.name||target.serial} · ${scan.serial}\n访问方式：${accessMode==='recovery'?'Recovery':'Android su'}\n启动身份：${scan.identity.bootId}`,verified.map(disk=>`${disk.blockPath} · ${bytes(disk.size)} · 扇区 ${disk.sectorSize} B · ${disk.lun==null?'LUN 未确认':`LUN ${disk.lun}`}\n${disk.artifacts.map(item=>`${kindName(item.kind)}：起始 LBA ${item.startLba}，${item.sectorCount} 个扇区，${bytes(item.byteLength)}`).join('\n')}`).join('\n\n'),`输出目录：${form.outputDirectory}`,'只保存通过核查的物理盘主备 GPT 范围及清单。GPT 文件描述分区布局，不包含分区中的完整系统或用户数据，也不会在设备上修复或写入。'].join('\n\n');
    confirm({title:'备份 GPT 主备表',target,details,operation:async()=>{
      setForm({pending:true,error:'',result:null});
      try{const result=await api.gpt.backup(payload);setForm({result});return result;}
      catch(error){setForm({error:error.message,result:error.backup||null});throw error;}
      finally{setForm({pending:false,visit:null});}
    }});
  }
  return <div className="gpt-workspace">
    <MiuixCard title="物理磁盘 GPT 备份" description="检查主表、备表和分区项的 CRC、位置与磁盘容量，保存完整的 GPT 区域。">
      <Button icon={IconRefresh} tone="primary" disabled={locked} onClick={read}>{form.pending?'正在处理…':'读取并核查 GPT'}</Button>
      {problem&&<p className="field-help">{problem}</p>}
      <Notice>GPT 备份仅包含分区布局。需要保存系统或数据内容时，请另选分区备份；不会自动修复有问题的 GPT。</Notice>
      {form.error&&<Notice><span role="alert">{form.error}</span></Notice>}
    </MiuixCard>
    {scan?<MiuixCard title={`GPT 检查结果 · ${verified.length} 个磁盘通过核查`}>
      <dl className="ocdt-facts"><dt>原设备</dt><dd>{scan.serial}</dd><dt>产品标识</dt><dd>{scan.identity.productDevice||'未提供'}</dd><dt>启动身份</dt><dd className="ocdt-path">{scan.identity.bootId}</dd></dl>
      {scan.disks.map(disk=><section className="gpt-disk" key={disk.id}>
        <div className="partition-write-heading"><strong>{disk.blockPath}</strong><span className="miuix-badge">{{verified:'主备核查通过','not-gpt':'未识别为 GPT',invalid:'GPT 未通过核查'}[disk.status]||disk.status}</span></div>
        <p className="field-help">{bytes(disk.size)} · 逻辑扇区 {disk.sectorSize} B · {disk.lun==null?'LUN 未确认':`LUN ${disk.lun}（设备报告）`}</p>
        {disk.status==='verified'&&<>
          <div className="table-scroll"><table className="partition-table"><thead><tr><th>备份区域</th><th>起始 LBA</th><th>扇区数</th><th>大小</th></tr></thead><tbody>{disk.artifacts.map(item=><tr key={item.kind}><td>{kindName(item.kind)}</td><td>{item.startLba}</td><td>{item.sectorCount}</td><td>{bytes(item.byteLength)}</td></tr>)}</tbody></table></div>
          <details className="selection-summary"><summary>查看 GPT 分区布局与来源</summary><p className="ocdt-path">{disk.sysfsPath}</p>{disk.lunEvidence&&<p>LUN 证据：{disk.lunEvidence.address} · {disk.lunEvidence.devicePath}</p>}<div className="table-scroll"><table className="partition-table"><thead><tr><th>分区</th><th>起始 LBA</th><th>末尾 LBA</th></tr></thead><tbody>{disk.gpt?.partitions?.map((entry,index)=><tr key={entry.uniqueGuid||index}><td>{entry.name||`分区 ${index+1}`}</td><td>{entry.firstLba}</td><td>{entry.lastLba}</td></tr>)}</tbody></table></div></details>
          {disk.lun==null&&<p className="field-help">可以保存 GPT 原始文件，但未确认的 LUN 不能用于生成刷写描述。</p>}
        </>}
        {disk.reason&&<Notice>{disk.reason}</Notice>}
      </section>)}
      {scan.diagnostics?.length>0&&<ul className="batch-diagnostics">{scan.diagnostics.map((item,index)=><li key={index} className={item.severity==='error'?'error':''}>{item.message}</li>)}</ul>}
      {!matching&&<Notice>本次页面或设备选择已变化。请重新读取 GPT，再确认备份。</Notice>}
      <Field label="备份保存目录"><div className="button-row"><input readOnly value={form.outputDirectory} placeholder="选择电脑上的文件夹"/><Button icon={IconFolderOpen} disabled={!api||form.pending||busy} onClick={choose}>选择目录</Button></div></Field>
      <Button icon={IconDatabase} tone="primary" disabled={locked||!matching||!scan.canBackup||!verified.length||!form.outputDirectory} onClick={backup}>备份所有已核查 GPT</Button>
      <p className="field-help">新建独立目录，保存主备镜像、校验值和来源清单。备份前后会重新核对设备与 GPT。</p>
    </MiuixCard>:<Empty title="尚未读取 GPT" detail="使用上方读取操作核查物理磁盘；系统权限不足或设备证据不完整时会给出原因。"/>}
    {form.result&&<MiuixCard title={form.result.complete?'GPT 主备文件已保存':form.result.cancelled?'GPT 备份已取消':'GPT 备份未完成'}>
      <p className="ocdt-path">{form.result.directory}</p>{form.result.manifestPath&&<p className="ocdt-path">清单：{form.result.manifestPath}</p>}
      <ul className="batch-steps">{form.result.results?.map((item,index)=><li key={item.id||index}><strong>{item.name||item.filename||item.path||kindName(item.kind)}</strong><span className="miuix-badge">{{completed:'保存完成',incomplete:'不完整',cancelled:'已取消',pending:'未开始',reading:'读取中',writing:'保存中',failed:'失败'}[item.status]||item.status}</span>{Number.isFinite(item.size)&&<p>{bytes(item.size)}</p>}{item.error&&<p>{item.error.message||String(item.error)}</p>}</li>)}</ul>
      {!form.result.complete&&<Notice>请保留本次目录和清单，未完成文件不能当作完整备份使用。</Notice>}
      {form.result.results?.filter(item=>item.warning).map(item=><Notice key={item.id}>{item.warning}{item.retainedPartialFile&&` · ${item.retainedPartialFile}`}</Notice>)}
      {form.result.diagnostics?.length>0&&<ul className="batch-diagnostics">{form.result.diagnostics.map((item,index)=><li key={index} className={item.severity==='error'?'error':''}>{item.message}</li>)}</ul>}
    </MiuixCard>}
  </div>;
}
