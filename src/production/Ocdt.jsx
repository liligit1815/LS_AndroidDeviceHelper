import React,{useState} from 'react';
import {IconFileSearch,IconFolderOpen} from '@tabler/icons-react';
import {useRuntime,useDraft} from './runtime.jsx';
import {Button,Field,Notice,Tabs,bytes} from './components.jsx';
import {MiuixCard} from './miuix.jsx';

const layouts={'qcom-128k':'128 KiB · 高通布局','mtk-8m':'8 MiB · 联发布局'};
const variants={standard:'标准配置',fill02:'fill02 配置',geyixue_fill:'geyixue_fill 配置','preserve-config':'保留来源配置'};
const osigLabels={none:'不带 OSIG',unsigned:'创建无签名 OSIG',preserve:'保留来源 OSIG'};
const initial={mode:'analyze',source:'',analysis:null,layout:'qcom-128k',projectId:'',variant:'standard',osigMode:'unsigned',output:'',fileName:'',pending:false,result:null};

export function Ocdt(){
  const {api,pick,run,confirm}=useRuntime();
  const [form,setForm]=useDraft('ocdt',initial),[error,setError]=useState('');
  const source=form.analysis,validSource=!!source?.structurallyValid;
  const preserveConfig=form.variant==='preserve-config';
  const needsSource=form.mode==='backup'||preserveConfig||form.osigMode==='preserve';
  const projectValid=/^[1-9]\d{0,4}$/.test(form.projectId)&&Number(form.projectId)<=65535;
  const osigMismatch=form.mode==='generate'&&form.osigMode==='preserve'&&validSource&&(form.layout!==source.layout||!preserveConfig&&(source.tdco.variant!==form.variant||source.tdco.projectIds.some(id=>id!==Number(form.projectId))));
  const blocked=!api?'本地文件处理需要桌面应用。':form.pending?'正在处理文件，请等待任务结束。':!form.output?'请先选择输出目录。':needsSource&&!validSource?'请先分析结构有效的来源镜像。':form.mode==='generate'&&!preserveConfig&&!projectValid?'请输入 1–65535 的十进制 Project ID。':osigMismatch?'保留 OSIG 时，文件布局、项目号和配置必须与来源相同。':form.fileName.trim()&&!form.fileName.trim().toLowerCase().endsWith('.img')?'输出文件名须以 .img 结尾。':'';
  async function chooseSource(){
    try{const files=await pick({extensions:['img','bin']});if(files[0]){setForm({source:files[0],analysis:null});setError('');}}
    catch(e){setError(e.message);}
  }
  async function chooseOutput(){try{const files=await pick({folder:true});if(files[0])setForm({output:files[0]});}catch(e){setError(e.message);}}
  async function analyze(){
    const inputPath=form.source;setError('');setForm({pending:true,analysis:null});
    try{const analysis=await run('分析 OCDT 镜像',null,()=>api.ocdt.analyze({inputPath}),inputPath);setForm({analysis});}
    catch(e){setError(e.message);}finally{setForm({pending:false});}
  }
  function reviewOutput(){
    if(blocked)return;
    const backup=form.mode==='backup';
    const payload={outputDirectory:form.output,...(form.fileName.trim()?{fileName:form.fileName.trim()}:{})};
    if(backup)Object.assign(payload,{inputPath:source.path,expectedSourceSha256:source.sha256});
    else Object.assign(payload,{layout:form.layout,variant:form.variant,osigMode:form.osigMode,
      ...(preserveConfig?{expectedProjectIds:[...source.tdco.projectIds]}:{projectId:form.projectId}),
      ...(needsSource?{sourcePath:source.path,expectedSourceSha256:source.sha256}:{})});
    const title=backup?'完整备份 OCDT':'生成 OCDT 镜像';
    const details=[backup?'逐字节保留来源文件，包含未知区域。':`布局：${layouts[form.layout]}\n配置：${variants[form.variant]}\n项目号：${preserveConfig?source.tdco.projectIds.join(' / '):form.projectId}\nOSIG：${osigLabels[form.osigMode]}`,
      ...(needsSource?[`来源：${source.path}\nSHA-256：${source.sha256}`]:[]),
      `输出目录：${form.output}\n文件名：${form.fileName.trim()||'自动生成唯一名称'}`,
      backup?'输出校验值须与原文件一致。':'生成模式构造已知字段，未定义区域清零。项目号与文件结构不能证明设备兼容，签名未经验证。',
      '已有文件会保留；同名输出将被拒绝。'].join('\n\n');
    confirm({title,target:null,details,operation:async()=>{
      setError('');setForm({pending:true,result:null});
      try{return await (backup?api.ocdt.clone(payload):api.ocdt.generate(payload));}
      catch(e){setError(e.message);throw e;}
      finally{setForm({pending:false});}
    },onSuccess:result=>setForm({result})});
  }
  return <div className="ocdt-workspace">
    <header className="page-heading"><h1>OCDT 镜像工具</h1><p>分析原镜像，核对项目配置，保存可追溯的新文件。</p></header>
    <Tabs label="OCDT 操作" items={[["analyze","分析镜像"],["generate","生成镜像"],["backup","完整备份"]]} value={form.mode} onChange={mode=>{if(!form.pending)setForm({mode});}}/>
    {(form.mode!=='generate'||needsSource)&&<MiuixCard title="来源镜像" description={form.mode==='generate'?'保留配置或 OSIG 时需先分析原文件。':'选择本机 OCDT 镜像。分析过程只读原文件。'}>
      <Field label="镜像文件"><div className="button-row"><input readOnly value={form.source} placeholder="选择 .img 或 .bin 文件"/><Button icon={IconFolderOpen} disabled={!api||form.pending} onClick={chooseSource}>选择文件</Button></div></Field>
      <Button icon={IconFileSearch} disabled={!api||form.pending||!form.source} onClick={analyze}>分析镜像</Button>
      {source&&<OcdtReport report={source}/>}
    </MiuixCard>}
    {form.mode==='generate'&&<MiuixCard title="生成设置" description="请按已核实的固件资料填写；不会根据名称推测设备型号。">
      <div className="ocdt-fields">
        <Field label="文件布局"><select value={form.layout} disabled={form.pending} onChange={e=>setForm({layout:e.target.value,...(e.target.value==='qcom-128k'&&form.osigMode==='none'?{osigMode:'unsigned'}:{})})}>{Object.entries(layouts).map(([id,name])=><option value={id} key={id}>{name}</option>)}</select></Field>
        <Field label="配置类型"><select value={form.variant} disabled={form.pending} onChange={e=>setForm({variant:e.target.value})}>{Object.entries(variants).map(([id,name])=><option value={id} key={id}>{name}</option>)}</select></Field>
      </div>
      {preserveConfig?<div className="connection-hint">{validSource?`保留来源项目号：${source.tdco.projectIds.join(' / ')}`:'请先分析来源镜像，才能保留其配置。'}</div>:<Field label="Project ID（十进制项目号）"><input inputMode="numeric" value={form.projectId} placeholder="1–65535" maxLength={5} disabled={form.pending} onChange={e=>setForm({projectId:e.target.value})}/></Field>}
      <Field label="OSIG 处理方式"><select value={form.osigMode} disabled={form.pending} onChange={e=>setForm({osigMode:e.target.value})}>{Object.entries(osigLabels).map(([id,name])=><option value={id} key={id} disabled={id==='none'&&form.layout==='qcom-128k'}>{name}</option>)}</select></Field>
      <Notice>{form.osigMode==='unsigned'?'无 RSA 签名，设备是否接受未知。':form.osigMode==='preserve'?'保留 OSIG 要求目标布局和配置与来源完全相同；不会生成或验证厂商签名。':'此模式不包含 OSIG，仅适用于 8 MiB 布局。'} 生成镜像仅保留选定的已知字段；需要保留原文件全部内容时请选择“完整备份”。</Notice>
    </MiuixCard>}
    {form.mode!=='analyze'&&<MiuixCard title={form.mode==='backup'?'保存完整备份':'保存新镜像'} description="选择支持硬链接的本地目录，例如 NTFS 磁盘。已有文件不会被覆盖。">
      <Field label="输出目录"><div className="button-row"><input readOnly value={form.output} placeholder="选择电脑上的文件夹"/><Button icon={IconFolderOpen} disabled={!api||form.pending} onClick={chooseOutput}>选择目录</Button></div></Field>
      <Field label="文件名（可选，须以 .img 结尾）"><input value={form.fileName} maxLength={180} disabled={form.pending} placeholder="留空则自动生成唯一名称" onChange={e=>setForm({fileName:e.target.value})}/></Field>
      <Button tone="primary" disabled={!!blocked} onClick={reviewOutput}>{form.mode==='backup'?'核对并备份':'核对并生成'}</Button>
      {blocked&&<p className="field-help">{blocked}</p>}
    </MiuixCard>}
    {error&&<Notice>{error}</Notice>}
    {form.pending&&<div className="notice info" role="status">正在读取或校验文件…</div>}
    {form.result&&<MiuixCard title={form.result.operation==='clone'?'完整备份已保存':'新镜像已保存'}>
      <p className="ocdt-path">{form.result.path}</p><p className="field-help">文件已回读校验。此结果不代表设备可接受刷入。</p>
      <OcdtReport report={form.result.analysis}/>
    </MiuixCard>}
  </div>;
}

function OcdtReport({report}){
  return <div className="ocdt-report">
    <div className={`ocdt-status ${report.structurallyValid?'valid':'invalid'}`}>{report.structurallyValid?'已识别已知 OCDT 结构':'未通过已知结构检查'}</div>
    <dl className="ocdt-facts"><dt>大小与布局</dt><dd>{bytes(report.size)} · {layouts[report.layout]||'未知布局'}</dd>
      <dt>项目号</dt><dd>{report.tdco?.projectIds?.join(' / ')||'不可读取'}</dd><dt>配置</dt><dd>{variants[report.tdco?.variant]||report.tdco?.variant||'不可读取'}</dd>
      <dt>SHA-256</dt><dd className="ocdt-hash">{report.sha256}</dd>
    </dl>
    {report.osig?.length>0&&<div className="ocdt-signatures">{report.osig.map(block=><p key={block.offset}>OSIG · 0x{block.offset.toString(16)}：{!block.present?'未识别到 OSIG':block.signaturePresent?'含签名字节，尚未验签':'无 RSA 签名'}</p>)}</div>}
    {report.errors?.map((issue,index)=><Notice key={`e${index}`}>{issue.message}</Notice>)}
    {report.warnings?.map((issue,index)=><Notice key={`w${index}`}>{issue.message}</Notice>)}
    <p className="field-help">项目号不证明机型匹配。签名状态和设备兼容性需另行核实。</p>
  </div>;
}
