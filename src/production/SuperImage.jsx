import React,{useState} from 'react';
import {IconFolderOpen,IconFileSearch,IconFileExport} from '@tabler/icons-react';
import {useRuntime,useDraft} from './runtime.jsx';
import {Button,Field,Notice,Tabs,bytes} from './components.jsx';
import {MiuixCard} from './miuix.jsx';
import {SuperPostprocess} from './SuperPostprocess.jsx';

const initial={mode:'extract',imagePath:'',slotNumber:0,inspection:null,inspectionVisit:null,selected:[],definitionPath:'',rootDirectory:'',plan:null,planVisit:null,format:'sparse',outputDirectory:'',pending:false,error:'',result:null};
const message=value=>typeof value==='string'?value:value?.message||value?.code||'请查看任务记录';
function Diagnostics({items=[]}){return items.length>0&&<div className="super-diagnostics">{items.map((item,index)=>item?.severity==='info'?<p className="field-help" key={index}>{message(item)}</p>:<Notice key={index}>{message(item)}</Notice>)}</div>;}
function FileChoice({label,value,placeholder,disabled,onClick,button='选择文件'}){return <Field label={label}><div className="button-row"><input readOnly value={value} placeholder={placeholder}/><Button icon={IconFolderOpen} disabled={disabled} onClick={onClick}>{button}</Button></div></Field>;}
function Groups({groups=[]}){return groups.length>0&&<details className="selection-summary"><summary>分组容量与限制</summary><dl className="ocdt-facts">{groups.map(group=><React.Fragment key={group.name}><dt>{group.name}</dt><dd>{group.maximumSize===0?'不另设组容量上限':bytes(group.maximumSize)}</dd></React.Fragment>)}</dl></details>;}
function Result({result}){
  const done=result.status==='complete',verb=result.operation==='build'?'Super 构造':'分区提取';
  return <MiuixCard title={`${verb}${done?'已完成':result.cancelled?'已取消':'未完成'}`}>
    {result.directory&&<p className="ocdt-path">{result.directoryChanged?'原保存目录':'保存目录'}：{result.directory}</p>}
    {result.directoryChanged&&<Notice>输出目录已变化，记录中的旧路径不能证明文件当前位置；请结合任务清单核查保留文件。</Notice>}
    {result.manifestPath&&<p className="ocdt-path">来源与结果清单：{result.manifestPath}</p>}
    {result.manifestError&&<Notice>清单保存未完成：{result.manifestError}</Notice>}
    <Diagnostics items={result.warnings}/>
    {result.partitionVerification?.length>0&&<details className="selection-summary"><summary>逐分区回读校验（{result.partitionVerification.length}）</summary>{result.partitionVerification.map(item=><div key={item.name}><p>{item.name} · {bytes(item.sizeBytes)} · 补零 {bytes(item.paddingBytes)} · {item.verified?'校验通过':'校验未通过'}</p><p className="ocdt-hash">SHA-256：{item.sha256}</p></div>)}</details>}
    {result.results?.length>0&&<div className="table-scroll"><table className="data-table super-table super-results-table"><thead><tr><th>输出</th><th>状态</th><th>实际写入</th><th>文件与校验</th></tr></thead><tbody>{result.results.map((item,index)=><tr key={`${item.name}-${index}`}><td>{item.partition||item.name}</td><td>{{completed:'已完成',incomplete:'未完成',cancelled:'已取消',pending:'未开始'}[item.status]||item.status}</td><td>{bytes(item.bytesWritten??item.sizeBytes)}</td><td><span className="ocdt-path">{item.path||item.partialPath||'尚未生成'}</span>{item.sha256&&<details><summary>SHA-256</summary><span className="ocdt-hash">{item.sha256}</span></details>}</td></tr>)}</tbody></table></div>}
    {!done&&result.directory&&<Notice>保留目录可能包含未完成文件；请按清单中的状态区分，未完成文件不能用于刷写。{result.cleanup?.reason}</Notice>}
    {done&&<p className="field-help">输出已校验。镜像结构有效不代表适配当前手机，刷写时仍需核对设备与分区容量。</p>}
  </MiuixCard>;
}

export function SuperImage(){
  const {api,pick,run}=useRuntime();
  const [form,setForm]=useDraft('super-image',initial),[visit]=useState(()=>crypto.randomUUID());
  const inspection=form.inspection,plan=form.plan,extractMode=form.mode==='extract';
  const readyExtract=inspection?.canExtract&&form.inspectionVisit===visit,readyBuild=plan?.canBuild&&form.planVisit===visit;
  const selectedBytes=(inspection?.partitions||[]).filter(item=>form.selected.includes(item.name)).reduce((sum,item)=>sum+item.sizeBytes,0);
  async function release(value){if(value)await api.superImage.release(value);}
  async function choose(key){
    setForm({pending:true,error:''});
    try{
      const paths=await pick(key==='outputDirectory'||key==='rootDirectory'?{folder:true}:{extensions:key==='definitionPath'?['json']:['img','simg','sparse','bin']});
      if(!paths[0])return;
      if(key==='imagePath'){await release(inspection&&{inspectionId:inspection.inspectionId});setForm({imagePath:paths[0],slotNumber:0,inspection:null,inspectionVisit:null,selected:[],result:null});}
      else if(key==='definitionPath'||key==='rootDirectory'){await release(plan&&{planId:plan.planId});setForm({[key]:paths[0],plan:null,planVisit:null,result:null});}
      else setForm({[key]:paths[0]});
    }catch(error){setForm({error:error.message});}finally{setForm({pending:false});}
  }
  async function inspect(){
    const payload={imagePath:form.imagePath,slotNumber:Number(form.slotNumber)};
    setForm({pending:true,error:'',inspection:null,inspectionVisit:null,selected:[],result:null});
    try{await release(inspection&&{inspectionId:inspection.inspectionId});const value=await run('分析 Super 镜像',null,()=>api.superImage.inspect(payload),'校验输入文件、LP 元数据副本和分区范围');setForm({inspection:value,inspectionVisit:visit,selected:value.canExtract?value.partitions.filter(item=>item.sizeBytes>0).map(item=>item.name):[]});}
    catch(error){setForm({error:error.message});}finally{setForm({pending:false});}
  }
  async function prepare(){
    const payload={definitionPath:form.definitionPath,rootDirectory:form.rootDirectory};
    setForm({pending:true,error:'',plan:null,planVisit:null,result:null});
    try{await release(plan&&{planId:plan.planId});const value=await run('核查 Super 构造方案',null,()=>api.superImage.prepareBuild(payload),'检查定义文件、全部来源镜像、分组容量和布局');setForm({plan:value,planVisit:visit});}
    catch(error){setForm({error:error.message});}finally{setForm({pending:false});}
  }
  async function save(){
    const payload=extractMode?{inspectionId:inspection.inspectionId,inspectionHash:inspection.inspectionHash,partitions:[...form.selected],outputDirectory:form.outputDirectory}:{planId:plan.planId,planHash:plan.planHash,outputDirectory:form.outputDirectory,format:form.format};
    setForm({pending:true,error:'',result:null});
    try{const value=await run(extractMode?'提取 Super 分区':'构造 Super 镜像',null,()=>extractMode?api.superImage.extract(payload):api.superImage.build(payload),'在独立目录生成文件，并回读校验输出内容');setForm({result:value});}
    catch(error){setForm({error:error.message,result:error.superResult||null});}
    finally{setForm({pending:false,...(extractMode?{inspectionVisit:null}:{planVisit:null})});}
  }
  function toggle(name){setForm({selected:form.selected.includes(name)?form.selected.filter(value=>value!==name):[...form.selected,name]});}
  return <div className="super-image-workspace">
    <Tabs label="Super 操作" items={[["extract","分析与提取"],["build","构造 Super"]]} value={form.mode} onChange={mode=>{if(!form.pending)setForm({mode,error:'',result:null});}}/>
    <MiuixCard title={extractMode?'分析 Super 镜像':'从 super_def 构造镜像'} description={extractMode?'读取 raw 或 Android Sparse 格式的 Super，按逻辑分区提取原始镜像。':'选择固件的 super_def 定义文件与固件根目录，核对实际来源后生成 Super。'}>
      {extractMode?<>
        <FileChoice label="Super 镜像" value={form.imagePath} placeholder="选择完整 Super 镜像" disabled={!api||form.pending} onClick={()=>choose('imagePath')} button="选择镜像"/>
        <details className="selection-summary"><summary>元数据槽位</summary><Field label="元数据槽位编号"><select value={form.slotNumber} disabled={form.pending} onChange={event=>setForm({slotNumber:Number(event.target.value),inspectionVisit:null,selected:[]})}>{Array.from({length:inspection?.geometry?.metadataSlotCount||8},(_,index)=><option key={index} value={index}>槽位 {index}{index===0?'（默认）':''}</option>)}</select></Field><p className="field-help">这是镜像内部的元数据编号，与手机当前 A/B 槽位不同。更改后需重新分析；超出镜像实际范围的编号会被拒绝。</p></details>
        <Button tone="primary" icon={IconFileSearch} disabled={!api||form.pending||!form.imagePath} onClick={inspect}>{form.pending?'正在处理…':'分析镜像与分区'}</Button>
      </>:<>
        <FileChoice label="super_def 定义文件" value={form.definitionPath} placeholder="选择固件 META 中的 super_def JSON" disabled={!api||form.pending} onClick={()=>choose('definitionPath')}/>
        <FileChoice label="固件根目录" value={form.rootDirectory} placeholder="选择包含 META、IMAGES 的固件文件夹" disabled={!api||form.pending} onClick={()=>choose('rootDirectory')} button="选择目录"/>
        <Button tone="primary" icon={IconFileSearch} disabled={!api||form.pending||!form.definitionPath||!form.rootDirectory} onClick={prepare}>{form.pending?'正在处理…':'核查来源与构造方案'}</Button>
      </>}
      <p className="field-help">仅处理电脑上的文件，无需连接手机。检查可能读取完整镜像，可在任务栏查看进度或取消。</p>
      {!api&&<p className="field-help">请在桌面版中选择本地文件。</p>}
    </MiuixCard>
    {form.error&&<Notice><span role="alert">{form.error}</span></Notice>}
    {extractMode&&inspection&&<MiuixCard title="选择需要提取的分区" description={`已分析元数据槽位 ${inspection.selectedSlot}；各槽位与备份副本分别校验。`}>
      <dl className="ocdt-facts"><dt>输入格式</dt><dd>{inspection.source.format==='sparse'?'Android Sparse':'原始 raw'}</dd><dt>输入文件大小</dt><dd>{bytes(inspection.source.fileSize)}</dd><dt>逻辑镜像容量</dt><dd>{bytes(inspection.source.expandedSize)}</dd><dt>检查有效期</dt><dd>{new Date(inspection.expiresAt).toLocaleTimeString()} 前，仅可使用一次</dd></dl>
      <Diagnostics items={inspection.diagnostics}/><Groups groups={inspection.groups}/>
      <div className="button-row"><Button disabled={form.pending||!readyExtract} onClick={()=>setForm({selected:inspection.partitions.map(item=>item.name)})}>全选</Button><Button disabled={form.pending||!readyExtract} onClick={()=>setForm({selected:[]})}>清空选择</Button><span className="field-help">已选 {form.selected.length} 项 · {bytes(selectedBytes)}</span></div>
      <div className="table-scroll"><table className="data-table super-table"><thead><tr><th>选择</th><th>分区</th><th>分组</th><th>提取容量</th></tr></thead><tbody>{inspection.partitions.map(item=><tr key={item.name}><td><input type="checkbox" aria-label={`提取 ${item.name}`} checked={form.selected.includes(item.name)} disabled={form.pending||!readyExtract} onChange={()=>toggle(item.name)}/></td><td>{item.name}</td><td>{item.groupName}</td><td>{bytes(item.sizeBytes)}{item.sizeBytes===0?' · 空分区':''}</td></tr>)}</tbody></table></div>
      <details className="selection-summary"><summary>查看来源校验值</summary><p className="ocdt-path">{inspection.source.path}</p><p className="ocdt-hash">SHA-256：{inspection.source.sha256}</p></details>
      {!readyExtract&&<Notice>{inspection.canExtract?'本次检查已使用、槽位已更改或页面已重新打开，请再次分析后提取。':'当前镜像不满足提取条件，请查看上方检查结果。'}</Notice>}
    </MiuixCard>}
    {!extractMode&&plan&&<MiuixCard title="核对构造方案" description="各分区使用定义中的容量；较短的来源会补零，空分区保留在元数据中。">
      <dl className="ocdt-facts"><dt>Super 逻辑容量</dt><dd>{bytes(plan.layout?.imageSize)}</dd><dt>动态分区数</dt><dd>{plan.layout?.partitions?.length??0}</dd><dt>检查有效期</dt><dd>{new Date(plan.expiresAt).toLocaleTimeString()} 前，仅可使用一次</dd></dl>
      <Diagnostics items={plan.diagnostics}/><Groups groups={plan.layout?.groups||plan.layout?.metadata?.groups}/>
      <div className="table-scroll"><table className="data-table super-table super-build-table"><thead><tr><th>分区 / 分组</th><th>分区容量</th><th>来源与补零</th></tr></thead><tbody>{(plan.layout?.partitions||[]).map(item=>{const input=plan.images?.find(image=>image.partition===item.name);return <tr key={item.name}><td>{item.name}<small>{item.groupName}</small></td><td>{bytes(item.sizeBytes)}</td><td>{input?.path?<><span className="ocdt-path">{input.path}</span><small>{input.format==='sparse'?'Sparse':'raw'} · 内容 {bytes(input.expandedSize)} · 补零 {bytes(input.paddingBytes)}</small></>:item.sizeBytes===0?'空分区，无来源镜像':'缺少来源镜像'}</td></tr>;})}</tbody></table></div>
      {plan.excluded?.length>0&&<details className="selection-summary"><summary>未参与构造的条目（{plan.excluded.length}）</summary>{plan.excluded.map((item,index)=><p key={index}>{item.name||item.partition} · {item.reason||message(item)}</p>)}</details>}
      {!readyBuild&&<Notice>{plan.canBuild?'本次方案已使用或页面已重新打开，请重新核查后构造。':'构造条件未通过，请查看上方检查结果。'}</Notice>}
    </MiuixCard>}
    {(extractMode?inspection:plan)&&<MiuixCard title={extractMode?'保存分区镜像':'保存 Super 镜像'} description="将在所选位置新建独立结果目录，并保存来源与校验清单。">
      {!extractMode&&<Field label="输出格式"><select value={form.format} disabled={form.pending} onChange={event=>setForm({format:event.target.value})}><option value="sparse">Android Sparse 镜像</option><option value="raw">原始 raw 镜像</option></select></Field>}
      <FileChoice label="保存目录" value={form.outputDirectory} placeholder="选择电脑上的文件夹" disabled={!api||form.pending} onClick={()=>choose('outputDirectory')} button="选择目录"/>
      <Button icon={IconFileExport} tone="primary" disabled={!api||form.pending||!form.outputDirectory||(extractMode?!readyExtract||!form.selected.length:!readyBuild)} onClick={save}>{extractMode?'提取所选分区':'构造并校验 Super'}</Button>
      <p className="field-help">保留原文件与已有输出。生成前检查磁盘空间，保存后重新读取内容并校验。</p>
    </MiuixCard>}
    {form.result&&<Result result={form.result}/>}
    {form.result?.operation==='build'&&form.result.status==='complete'&&form.result.buildId&&<SuperPostprocess key={form.result.buildId} build={form.result} onBusyChange={pending=>setForm({pending})}/>}
  </div>;
}
