import React,{useState} from 'react';
import {IconFolderOpen,IconFileSearch} from '@tabler/icons-react';
import {useRuntime,useDraft} from './runtime.jsx';
import {Button,Field,Notice,bytes} from './components.jsx';
import {MiuixCard} from './miuix.jsx';

const initial={cleanup:false,filterXml:false,xmlOutputDirectory:'',plan:null,planVisit:null,pending:false,error:'',result:null,consumed:false};
const actions={'delete-file':'永久删除文件','delete-directory':'删除空目录','move-xml':'移动 XML'};
const states={pending:'未执行',deleted:'已删除',moved:'已移动',copied:'已复制，来源保留',failed:'失败'};
const text=value=>typeof value==='string'?value:value?.message||value?.code;

function Result({result}){
  const title=result.status==='complete'?'文件整理已完成':result.cancelled?'文件整理已取消':result.status==='partial'?'文件整理部分完成':'文件整理未完成';
  return <MiuixCard title={title}>
    <p className="field-help">构造的 Super 与本次整理分别记录。已经删除的文件无法撤销；已移动、仅复制和未执行的条目见下表。</p>
    {result.directory&&<p className="ocdt-path">{result.directoryChanged?'原记录目录':'整理记录目录'}：{result.directory}</p>}
    {result.directoryChanged&&<Notice>结果目录已变化，请核实清单和文件当前位置，旧路径不能证明当前内容。</Notice>}
    {result.manifestPath&&<p className="ocdt-path">执行清单：{result.manifestPath}</p>}
    {result.manifestError&&<Notice>清单保存失败：{result.manifestError}</Notice>}
    {(result.warnings||[]).map((item,index)=><Notice key={index}>{text(item)}</Notice>)}
    <div className="table-scroll"><table className="data-table super-table super-postprocess-table"><thead><tr><th>操作 / 状态</th><th>容量</th><th>来源与结果</th></tr></thead><tbody>{(result.results||[]).map(item=><tr key={item.id}><td>{actions[item.action]}<small>{states[item.status]||item.status}</small></td><td>{bytes(item.sizeBytes)}{item.bytesCopied!=null&&<small>已复制 {bytes(item.bytesCopied)}</small>}</td><td><span className="ocdt-path">{item.path}</span>{item.destinationPath&&<p className="ocdt-path">{item.destinationVerified?'已校验的副本':'待核实目标'}：{item.destinationPath}</p>}{item.partialPath&&<p className="ocdt-path">保留临时文件：{item.partialPath}</p>}{item.sha256&&<details><summary>来源 SHA-256</summary><span className="ocdt-hash">{item.sha256}</span></details>}</td></tr>)}</tbody></table></div>
  </MiuixCard>;
}

export function SuperPostprocess({build,onBusyChange=()=>{}}){
  const {api,pick,run,confirm}=useRuntime();
  const [form,setForm]=useDraft(`super-postprocess:${build.buildId}`,initial),[visit]=useState(()=>crypto.randomUUID());
  const plan=form.plan,available=build.postprocessAvailable&&!form.consumed,locked=form.pending||!api||!available;
  const ready=plan?.canExecute&&form.planVisit===visit&&!locked;
  function busy(value){setForm({pending:value});onBusyChange(value);}
  function edit(patch){
    const old=plan?.postprocessId;
    setForm({...patch,plan:null,planVisit:null,error:''});
    if(old)api?.superImage.release({postprocessId:old}).catch(()=>{});
  }
  async function choose(){
    busy(true);setForm({error:''});
    try{const paths=await pick({folder:true});if(paths[0])edit({xmlOutputDirectory:paths[0]});}
    catch(error){setForm({error:error.message});}finally{busy(false);}
  }
  async function prepare(){
    const payload={buildId:build.buildId,buildHash:build.buildHash,cleanup:form.cleanup,filterXml:form.filterXml,xmlOutputDirectory:form.xmlOutputDirectory};
    busy(true);setForm({error:'',plan:null,planVisit:null});
    try{const value=await run('核查构造后整理方案',null,()=>api.superImage.preparePostprocess(payload),'核对成功构造凭据、来源快照和每一个待处理文件');setForm({plan:value,planVisit:visit});}
    catch(error){setForm({error:error.message,consumed:error.code==='SUPER_POSTPROCESS_TOKEN'});}finally{busy(false);}
  }
  function execute(){
    if(!ready)return;
    const payload={postprocessId:plan.postprocessId,postprocessHash:plan.postprocessHash,confirmDelete:plan.cleanup,confirmMove:plan.filterXml};
    const summary=plan.summary;
    confirm({title:'整理 Super 构造来源',target:null,risk:true,details:[
      `来源目录：${plan.imagesDirectory}`,
      plan.cleanup?`永久删除 ${summary.deleteFiles} 个文件（${bytes(summary.deleteBytes)}）和 ${summary.deleteDirectories} 个空目录。删除不会进入回收站。`:'本次不删除构造来源。',
      plan.filterXml?`移动 ${summary.moveFiles} 个 XML（${bytes(summary.moveBytes)}），保存到 ${plan.xmlOutputDirectory} 下新建的独立目录。`:'本次不移动 XML。',
      '仅执行刚才审阅的文件清单；取消不会撤销已经完成的删除或移动。执行凭据使用一次，失败或取消后也不能重放。',
    ].join('\n\n'),operation:async()=>{
      busy(true);setForm({error:'',result:null,planVisit:null});
      try {
        const result=await api.superImage.executePostprocess(payload);
        setForm({result,consumed:true});
        return result;
      } catch(error) {
        const result=error.postprocessResult||null;
        setForm({error:error.message,result,consumed:Boolean(result),plan:null});
        throw error;
      } finally {
        busy(false);
      }
    }});
  }
  return <>
    <MiuixCard title="构造后整理文件" description="两项均默认关闭。先查看精确清单，确认后再整理电脑上的来源文件。">
      {!build.postprocessAvailable&&(build.postprocessDiagnostics||[]).map((item,index)=><Notice key={index}>{text(item)}</Notice>)}
      {!build.postprocessAvailable&&!(build.postprocessDiagnostics||[]).length&&<Notice>当前成功构造没有可用的来源整理凭据。</Notice>}
      <label className="checkline"><input type="checkbox" checked={form.cleanup} disabled={locked} onChange={event=>edit({cleanup:event.target.checked})}/>清理构造来源（永久删除）</label>
      <p className="field-help">范围为 IMAGES 顶层名称以 my 开头的文件及整个目录，以及名称匹配已处理分区的文件和目录；可能包含未参与构造的文件。顶层 super.img 与本次成功输出受保护。</p>
      <label className="checkline"><input type="checkbox" checked={form.filterXml} disabled={locked} onChange={event=>edit({filterXml:event.target.checked})}/>另存擦除与重构 LUN 的 XML</label>
      <p className="field-help">移动 IMAGES 顶层的 rawprogram*_BLANK_GPT.xml 和 rawprogram*_WIPE_PARTITIONS.xml。只按文件名筛选，不改变 XML 内容。</p>
      {form.filterXml&&<Field label="XML 保存目录"><div className="button-row"><input readOnly value={form.xmlOutputDirectory} placeholder="选择固件来源目录之外的文件夹"/><Button icon={IconFolderOpen} disabled={locked} onClick={choose}>选择目录</Button></div><small>会新建独立结果目录，保留已有同名文件。</small></Field>}
      <Button icon={IconFileSearch} disabled={locked||!form.cleanup&&!form.filterXml||form.filterXml&&!form.xmlOutputDirectory} onClick={prepare}>{form.pending?'正在处理…':'查看整理方案'}</Button>
      {form.consumed&&<p className="field-help">当前构造凭据已用或已失效。再次整理需要重新构造 Super。</p>}
      {form.error&&<Notice><span role="alert">{form.error}</span></Notice>}
    </MiuixCard>
    {plan&&!form.consumed&&<MiuixCard title="核对待整理清单" description={`方案有效至 ${new Date(plan.expiresAt).toLocaleTimeString()}，仅可执行一次。`}>
      <p className="ocdt-path">来源：{plan.imagesDirectory}</p>
      <dl className="ocdt-facts"><dt>删除文件</dt><dd>{plan.summary.deleteFiles} 个 · {bytes(plan.summary.deleteBytes)}</dd><dt>删除空目录</dt><dd>{plan.summary.deleteDirectories} 个</dd><dt>移动 XML</dt><dd>{plan.summary.moveFiles} 个 · {bytes(plan.summary.moveBytes)}</dd></dl>
      {(plan.diagnostics||[]).map((item,index)=><Notice key={index}>{text(item)}</Notice>)}
      {plan.items.length>0?<div className="table-scroll"><table className="data-table super-table super-postprocess-table"><thead><tr><th>操作</th><th>容量</th><th>IMAGES 中的路径</th></tr></thead><tbody>{plan.items.map(item=><tr key={item.id}><td>{actions[item.action]}</td><td>{item.kind==='directory'?'目录':bytes(item.sizeBytes)}</td><td>{item.relativePath}{item.sha256&&<details><summary>来源 SHA-256</summary><span className="ocdt-hash">{item.sha256}</span></details>}</td></tr>)}</tbody></table></div>:<p className="field-help">没有匹配的文件，无需整理。</p>}
      {!ready&&plan.canExecute&&!form.pending&&<Notice>页面已重新打开，请再次查看整理方案后确认。</Notice>}
      <Button tone="danger" disabled={!ready||!plan.items.length} onClick={execute}>确认整理范围…</Button>
    </MiuixCard>}
    {form.result&&<Result result={form.result}/>}
  </>;
}
