import React,{useState} from 'react';
import {IconFolderOpen,IconListCheck,IconRefresh,IconTrash} from '@tabler/icons-react';
import {useRuntime,useDraft} from './runtime.jsx';
import {Button,Field,Notice,Empty,bytes} from './components.jsx';
import {MiuixCard} from './miuix.jsx';
import {createFastbootBatchDraft} from '../lib/fastboot-batch-draft.mjs';
import {isBatchStepSelectable as selectable,isBatchStepGroupSelectable,filterBatchStepIds,toggleBatchStep,directorySlotCandidates} from '../lib/fastboot-batch-selection.mjs';
import {DirectoryWipeOptions,WipeGroupResults} from './FastbootWipe.jsx';

const initial=createFastbootBatchDraft();
const fileName=value=>String(value||'').split(/[\\/]/).pop();
const phaseMode=mode=>({current:'当前模式',bootloader:'Bootloader',fastbootd:'Fastbootd'}[mode]||mode);
const stepName=step=>({flash:`刷入 ${step.partition||step.requestedPartition}`,erase:`擦除 ${step.partition||step.requestedPartition}`,format:step.wipeConstraint?.allowRawMetadata?'按设备类型处理 metadata（raw 仅擦除）':`格式化 ${step.partition||step.requestedPartition}`,'set-active':`切换至 ${String(step.slot||'').toUpperCase()} 槽`,reboot:`重启至 ${{system:'系统',bootloader:'Bootloader',fastbootd:'Fastbootd',recovery:'Recovery'}[step.target]||step.target}`,oem:`OEM ${step.operation}`,flashing:`Flashing ${step.operation}`}[step.action]||step.action);
function planSelection(plan){return {stepIds:plan.steps.filter(step=>step.selected).map(step=>step.id),includeDataWipe:false,includeRelock:false,unprotectedPartitions:[],acknowledgedExclusions:[]};}
function Diagnostics({items=[]}){return items.length?<ul className="batch-diagnostics">{items.map((item,index)=><li key={`${item.code}-${index}`} className={item.severity==='error'?'error':''}><strong>{item.severity==='error'?'需处理':item.severity==='warning'?'注意':'说明'}</strong>{item.line?` · 第 ${item.line} 行：`:' · '}{item.message}</li>)}</ul>:null;}
function SlotGroupResults({groups=[]}){return groups.length?<ul className="batch-steps">{groups.map(group=><li key={group.groupId}><strong>{group.sourcePartition} → {group.partitions.join(' / ')}</strong><span className="miuix-badge">{{completed:'双槽均完成',partial:'双槽部分完成',failed:'双槽写入失败',uncertain:'双槽写入结果未确认','not-started':'尚未写入',omitted:'整组未选择'}[group.status]||'未完成'}</span><p className="field-help">已确认完成：{group.completedSlots?.length?group.completedSlots.map(slot=>slot.toUpperCase()).join('、')+' 槽':'无'}{['partial','failed','uncertain'].includes(group.status)?'。已发送的写入可能改变分区，不能视作恢复原状。':''}</p></li>)}</ul>:null;}

export function FastbootBatch(){
  const {api,device,busy,pick,run,confirm}=useRuntime();
  const [form,setForm]=useDraft('fastboot-batch',initial);
  const [visit]=useState(()=>crypto.randomUUID());
  const locked=form.pending||busy,plan=form.plan,selection=form.selection;
  const problem=!device?'请先连接并选择 Fastboot 设备':device.mode!=='fastboot'?'请选择 Fastboot / Fastbootd 模式的设备':!device.online?'所选设备已离线':'';
  const inspection=form.inspection,matchingInspection=inspection&&form.inspectionVisit===visit&&device?.serial===inspection.serial&&device?.mode==='fastboot'&&device.online&&!form.selectionDirty;
  const selected=plan?.steps.filter(step=>selection?.stepIds.includes(step.id)&&selectable(step,selection))||[];
  const protectedPartitions=[...new Set(plan?.steps.map(step=>step.selectionRequired?.unprotectPartition).filter(Boolean)||[])];
  const requiresData=plan?.steps.some(step=>step.selectionRequired?.dataWipe),requiresRelock=plan?.steps.some(step=>step.selectionRequired?.relock);
  const directorySource=['directory','ota'].includes(form.source);
  const sourceReady=form.source==='script'?!!form.scriptPath:form.source==='images'?form.images.length>0&&!!form.rootDirectory:form.source==='rawprogram'?form.rawprogramPaths.length>0&&!!form.rootDirectory:!!form.imageDirectory;
  function edit(patch){setForm({...patch,plan:null,selection:null,inspection:null,inspectionTarget:null,result:null,exportResult:null,error:''});}
  function editSelection(patch){
    const next={...selection,...patch};
    next.stepIds=filterBatchStepIds(plan.steps,next);
    setForm({selection:next,selectionDirty:true,inspection:null,inspectionTarget:null,result:null,exportResult:null,error:''});
  }
  async function chooseScript(){setForm({pending:true,error:''});try{const paths=await pick({extensions:['bat']});if(paths[0])edit({scriptPath:paths[0]});}catch(error){setForm({error:error.message});}finally{setForm({pending:false});}}
  async function chooseImages(){setForm({pending:true,error:''});try{const paths=await pick({multiple:true,extensions:['img','bin']});if(paths.length)edit({rootDirectory:form.rootDirectory||paths[0].slice(0,Math.max(paths[0].lastIndexOf('/'),paths[0].lastIndexOf('\\'))+1),images:[...form.images,...paths.filter(imagePath=>!form.images.some(item=>item.imagePath===imagePath)).map(imagePath=>({id:crypto.randomUUID(),partition:fileName(imagePath).replace(/\.(img|bin)$/i,''),imagePath}))]});}catch(error){setForm({error:error.message});}finally{setForm({pending:false});}}
  async function chooseRoot(){setForm({pending:true,error:''});try{const paths=await pick({folder:true});if(paths[0])edit({rootDirectory:paths[0]});}catch(error){setForm({error:error.message});}finally{setForm({pending:false});}}
  async function chooseRawprogram(){
    setForm({pending:true,error:''});
    try{const paths=await pick({multiple:true,extensions:['xml']});if(paths.length)edit({rawprogramPaths:[...new Set([...form.rawprogramPaths,...paths])],rootDirectory:form.rootDirectory||paths[0].slice(0,Math.max(paths[0].lastIndexOf('/'),paths[0].lastIndexOf('\\'))+1)});}
    catch(error){setForm({error:error.message});}finally{setForm({pending:false});}
  }
  async function chooseDirectory(){
    setForm({pending:true,error:''});
    try{const paths=await pick({folder:true});if(paths[0])edit({imageDirectory:paths[0],rootDirectory:paths[0],directoryCandidates:[],directoryDualSlots:[],directoryWipe:false,directoryWipeFrp:false,directoryWipeCache:false});}
    catch(error){setForm({error:error.message});}finally{setForm({pending:false});}
  }
  async function chooseExportDirectory(){
    setForm({pending:true,error:''});
    try{const paths=await pick({folder:true});if(paths[0])setForm({exportDirectory:paths[0]});}
    catch(error){setForm({error:error.message});}finally{setForm({pending:false});}
  }
  function moveImage(index,direction){const images=[...form.images];[images[index],images[index+direction]]=[images[index+direction],images[index]];edit({images});}
  async function prepare(){
    const oldPlan=plan;
    const steps=form.images.map(item=>({...item,action:'flash'}));
    if(form.eraseUserdata)steps.push({id:'manual-erase-userdata',action:'erase',partition:'userdata'});
    if(form.setSlot)steps.push({id:'manual-set-slot',action:'set-active',slot:form.setSlot});
    if(form.reboot)steps.push({id:'manual-reboot',action:'reboot',target:'system'});
    const product=form.expectedProduct.trim();
    const payload=form.source==='script'?{scriptPath:form.scriptPath,...(product?{expectedProduct:product}:{})}:form.source==='rawprogram'?{rawprogramPaths:form.rawprogramPaths,rootDirectory:form.rootDirectory,...(product?{expectedProduct:product}:{})}:directorySource?{imageDirectory:form.imageDirectory,sourceKind:form.source==='ota'?'ota':'images',expectedProduct:product,directoryOptions:{dualSlotPartitions:form.directoryDualSlots||[],autoReboot:!!form.directoryAutoReboot,wipe:{enabled:!!form.directoryWipe,includeFrp:!!form.directoryWipeFrp,includeCache:!!form.directoryWipeCache}}}:{steps,rootDirectory:form.rootDirectory,expectedProduct:product,selection:{includeDataWipe:form.eraseUserdata}};
    setForm({pending:true,error:'',inspection:null,inspectionTarget:null,result:null,exportResult:null});
    try{
      const result=await run('整理批量刷写计划',null,()=>api.fastbootPlan.prepare(payload),'读取文件并计算校验值；不会运行 BAT 或写入设备');
      setForm({plan:result,selection:{...planSelection(result),includeDataWipe:form.source==='images'&&form.eraseUserdata},selectionDirty:false,...(result.directorySnapshot?{directoryCandidates:directorySlotCandidates(result.directorySnapshot.members)}:{})});
      if(oldPlan)await api.fastbootPlan.release({planId:oldPlan.planId});
    }catch(error){setForm({error:error.message});}finally{setForm({pending:false});}
  }
  async function applySelection(){
    const result=await run('整理批量刷写计划',null,()=>api.fastbootPlan.prepare({sourcePlanId:plan.planId,sourcePlanHash:plan.planHash,selection}),'更新选中的步骤与分区保护设置');
    setForm({plan:result,selection:{...selection,stepIds:result.steps.filter(step=>step.selected).map(step=>step.id)},selectionDirty:false,inspection:null,inspectionTarget:null});
    return result;
  }
  async function inspect(){
    const target={...device};setForm({pending:true,error:'',inspection:null,inspectionTarget:null,result:null});
    try{
      const current=form.selectionDirty?await applySelection():plan;
      if(!current.canInspect)return;
      const result=await run('核查批量刷写设备',target,()=>api.fastbootPlan.inspect({planId:current.planId,planHash:current.planHash,serial:target.serial}),'读取身份、锁状态、模式和每个目标分区容量，并复查镜像');
      setForm({inspection:result,inspectionTarget:target,inspectionVisit:visit});
    }catch(error){setForm({error:error.message});}finally{setForm({pending:false});}
  }
  async function exportScript(){
    const serial=form.exportSerial.trim(),outputDirectory=form.exportDirectory;
    setForm({pending:true,error:'',exportResult:null});
    try{
      const current=form.selectionDirty?await applySelection():plan;
      if(!current.canInspect)throw new Error('计划中仍有未处理的问题，请先修正或明确确认排除项。');
      const details=[`指定目标序列号：${serial}`,`固件 product：${current.checks.find(check=>check.kind==='product')?.value}`,`输出目录：${outputDirectory}`,`计划：${current.planHash}`,current.hasTransitions?'此计划包含模式切换。后续阶段的分区容量目前尚未核查，脚本进入对应模式后需完整核查才继续；若失败，先前写入不会撤销。':'单模式计划将在运行时核查全部目标。',`选中步骤：\n${current.steps.filter(step=>step.selected).map((step,index)=>`${index+1}. ${stepName(step)}`).join('\n')}`,'生成 flash.bat、检查脚本和来源清单，不立即运行。脚本固定到本机工具、镜像路径与指定序列号；运行时重新检查全部输入和目标，再要求确认。请保留原固件位置，不要把单独的 BAT 当作可携带的完整刷机包。'].join('\n\n');
      confirm({title:'导出批量刷写脚本',target:null,details,operation:async()=>{
        setForm({pending:true,error:'',exportResult:null});
        try{const result=await api.fastbootPlan.exportScript({planId:current.planId,planHash:current.planHash,serial,outputDirectory,confirmed:true});setForm({exportResult:result});return result;}
        catch(error){setForm({error:error.message,exportResult:error.exportResult||null});throw error;}
        finally{setForm({pending:false});}
      }});
    }catch(error){setForm({error:error.message});}finally{setForm({pending:false});}
  }
  function execute(){
    const target={...form.inspectionTarget};
    const payload={planId:plan.planId,planHash:plan.planHash,inspectionId:inspection.inspectionId,inspectionHash:inspection.inspectionHash,serial:target.serial,confirmed:true};
    const details=[`原目标：${target.name||target.serial} · ${target.serial}`,`设备标识：${inspection.identity.product} · ${inspection.identity.mode}`,`执行顺序：\n${selected.map((step,index)=>`${index+1}. ${stepName({...step,...inspection.steps.find(item=>item.stepId===step.id)})}${step.image?` ← ${fileName(step.image.path)}`:''}`).join('\n')}`,plan.excluded?.length?`未加入执行：\n${plan.excluded.map(item=>`${item.partition||item.label||item.filename||item.id}：${item.message||item.reason}`).join('\n')}`:'',inspection.requiresPhaseVerification?inspection.confirmationNotice||'仅当前阶段已完成分区核查。后续阶段要等原设备进入对应模式后，逐项确认容量和身份才能写入；无法确认会停止，已完成的写入不会撤销。':'',`计划校验值：${plan.planHash}`,'写入会覆盖目标分区。任一步失败会停止后续步骤；此前完成的写入不会自动撤销。任务栏的取消会等待当前写入结束，再停止后续步骤。'].filter(Boolean).join('\n\n');
    confirm({title:'执行批量刷写',target,details,risk:true,operation:async()=>{
      setForm({pending:true,error:'',result:null});
      try{const result=await api.fastbootPlan.execute(payload);setForm({result});return result;}
      catch(error){setForm({error:error.message,result:error.planResult||null});throw error;}
      finally{setForm({pending:false,inspection:null,inspectionTarget:null});}
    }});
  }
  return <div className="batch-flash-workspace">
    <MiuixCard title="批量刷写" description="先整理本地固件步骤，再连接设备核查。执行顺序、保护分区和检查结果都可查看。">
      <Field label="固件来源"><select value={form.source} disabled={locked} onChange={event=>edit({source:event.target.value})}><option value="script">从 BAT 刷写脚本读取</option><option value="rawprogram">从 Rawprogram XML 导入</option><option value="directory">扫描镜像文件夹</option><option value="ota">从 OTA 解包结果生成</option><option value="images">手动选择多个镜像</option></select></Field>
      {form.source==='script'?<>
        <Field label="BAT 文件"><div className="button-row"><input readOnly value={form.scriptPath} placeholder="选择解压后的 flash_all.bat 等脚本"/><Button icon={IconFolderOpen} disabled={!api||locked} onClick={chooseScript}>选择脚本</Button></div></Field>
        <p className="field-help">保留原固件目录结构。只读取支持的 Fastboot 命令与检查条件；遇到无法解释的控制语句会列出原因。</p>
        <Field label="补充固件 product 标识（脚本没有机型检查时填写）"><input value={form.expectedProduct} disabled={locked} placeholder="留空时使用脚本中的机型条件" onChange={event=>edit({expectedProduct:event.target.value})}/></Field>
      </>:form.source==='rawprogram'?<>
        <div className="button-row"><Button icon={IconFolderOpen} disabled={!api||locked} onClick={chooseRawprogram}>选择 Rawprogram XML</Button><span className="field-help">已选 {form.rawprogramPaths.length} 个文件</span></div>
        {form.rawprogramPaths.length>0&&<ul className="batch-source-files">{form.rawprogramPaths.map(sourcePath=><li key={sourcePath}><span className="ocdt-path">{sourcePath}</span><Button icon={IconTrash} disabled={locked} aria-label={`移除 ${fileName(sourcePath)}`} onClick={()=>edit({rawprogramPaths:form.rawprogramPaths.filter(item=>item!==sourcePath)})}/></li>)}</ul>}
        <Field label="固件根目录"><div className="button-row"><input readOnly value={form.rootDirectory} placeholder="XML 和镜像必须位于此目录内"/><Button icon={IconFolderOpen} disabled={!api||locked} onClick={chooseRoot}>选择目录</Button></div></Field>
        <p className="field-help">保留解压后的目录结构。导入会核对完整镜像与命名分区，不会将 GPT、物理盘地址或分段范围直接交给 Fastboot。</p>
      </>:directorySource?<>
        <Field label={form.source==='ota'?'OTA 镜像输出目录':'镜像文件夹'}><div className="button-row"><input readOnly value={form.imageDirectory} placeholder={form.source==='ota'?'选择 Payload 提取结果或已解包的镜像目录':'选择包含 img / bin 文件的文件夹'}/><Button icon={IconFolderOpen} disabled={!api||locked} onClick={chooseDirectory}>选择文件夹</Button></div></Field>
        <p className="field-help">{form.source==='ota'?'优先核对本工具的 extraction-report.json 与各镜像校验值。根据 super / modem 和其余镜像生成 Bootloader / Fastbootd 阶段，进入每个模式后重新核查目标。':'读取文件夹中的镜像并按文件名提供分区候选。请核对槽位、受保护分区和设备支持的模式；文件名不是机型兼容证明。'}</p>
        <details className="batch-options"><summary>双槽映射与收尾选项</summary>
          <p className="field-help">先整理一次目录，再选择确需用同一镜像写入 A、B 两槽的文件。仅勾选的来源会展开为两个目标，必须同时核实两槽容量；受保护分区仍需单独允许。</p>
          {form.directoryCandidates?.length?<div className="batch-slot-options">{form.directoryCandidates.map(name=><label className="checkline" key={name}><input type="checkbox" checked={form.directoryDualSlots?.includes(name)||false} disabled={locked} onChange={event=>edit({directoryDualSlots:event.target.checked?[...(form.directoryDualSlots||[]),name]:(form.directoryDualSlots||[]).filter(value=>value!==name)})}/><span>{name} <small>→ {name.replace(/_ab$/i,'')}_a / {name.replace(/_ab$/i,'')}_b</small></span></label>)}</div>:<p className="field-help">整理目录后，这里会列出可选择的镜像。已有 _a / _b 后缀的文件保留其明确目标。</p>}
          {(form.directoryDualSlots?.length||0)>0&&<Notice>已选 {form.directoryDualSlots.length} 个来源写入双槽，确认固件适用于两个目标后重新整理计划。不会自动切换活动槽位。</Notice>}
          <label className="checkline"><input type="checkbox" checked={!!form.directoryAutoReboot} disabled={locked} onChange={event=>edit({directoryAutoReboot:event.target.checked})}/>全部所选步骤成功后重启系统</label>
        </details>
        <DirectoryWipeOptions form={form} locked={locked} edit={edit}/>
      </>:<>
        <div className="button-row"><Button icon={IconFolderOpen} disabled={!api||locked} onClick={chooseImages}>添加镜像</Button><span className="field-help">{form.images.length} 个镜像，按下方顺序执行</span></div>
        {form.images.length?<div className="batch-image-list">{form.images.map((item,index)=><div key={item.id} className="batch-image-row"><span className="batch-order">{index+1}</span><div className="batch-image-fields"><Field label={`镜像 ${index+1} 的目标分区`}><input value={item.partition} disabled={locked} onChange={event=>edit({images:form.images.map(row=>row.id===item.id?{...row,partition:event.target.value}:row)})}/></Field><p title={item.imagePath}>{fileName(item.imagePath)}</p></div><div className="batch-image-actions"><Button disabled={locked||index===0} aria-label={`上移镜像 ${index+1}`} onClick={()=>moveImage(index,-1)}>↑</Button><Button disabled={locked||index===form.images.length-1} aria-label={`下移镜像 ${index+1}`} onClick={()=>moveImage(index,1)}>↓</Button><Button icon={IconTrash} disabled={locked} aria-label={`移除镜像 ${index+1}`} onClick={()=>edit({images:form.images.filter(row=>row.id!==item.id)})}/></div></div>)}</div>:<Empty title="尚未添加镜像" detail="选择 img 或 bin 文件后，可修改分区名和顺序。"/>}
        <p className="field-help">分区名默认取文件名，请核对完整名称与槽位后缀。不会自动将一个镜像扩展为 A/B 双槽写入。</p>
        <Field label="固件目录（所有镜像需位于此目录内）"><div className="button-row"><input readOnly value={form.rootDirectory} placeholder="默认采用首个镜像所在目录"/><Button icon={IconFolderOpen} disabled={!api||locked} onClick={chooseRoot}>选择目录</Button></div></Field>
        <Field label="固件要求的 product 标识"><input value={form.expectedProduct} disabled={locked} placeholder="填写固件对应的设备代号" onChange={event=>edit({expectedProduct:event.target.value})}/></Field>
        <p className="field-help">请从固件来源确认设备代号。核查时将与手机报告的 product 比对。</p>
        <details className="batch-options"><summary>收尾操作</summary>
          <Field label="刷写完成后切换槽位"><select value={form.setSlot} disabled={locked} onChange={event=>edit({setSlot:event.target.value})}><option value="">保持原槽位</option><option value="a">A 槽位</option><option value="b">B 槽位</option></select></Field>
          <label className="checkline"><input type="checkbox" checked={form.eraseUserdata} disabled={locked} onChange={event=>edit({eraseUserdata:event.target.checked})}/>追加擦除 userdata（清除用户数据）</label>
          <label className="checkline"><input type="checkbox" checked={form.reboot} disabled={locked} onChange={event=>edit({reboot:event.target.checked})}/>全部成功后重启系统</label>
        </details>
      </>}
      {['rawprogram','directory','ota'].includes(form.source)&&<><Field label="固件要求的 product 标识"><input value={form.expectedProduct} disabled={locked} placeholder="从固件资料确认设备代号" onChange={event=>edit({expectedProduct:event.target.value})}/></Field><p className="field-help">来源没有机型条件时必须补充，不能直接用当前连接手机的代号代替。</p></>}
      <div className="button-row"><Button icon={IconListCheck} tone="primary" disabled={!api||locked||!sourceReady||(!['script','rawprogram'].includes(form.source)&&!form.expectedProduct.trim())} onClick={prepare}>{form.pending?'正在处理…':plan?'重新读取来源':'整理计划'}</Button></div>
      {!api&&<p className="field-help">请在桌面版中选择本地固件并整理计划。</p>}
    </MiuixCard>
    {form.error&&<Notice><span role="alert">{form.error}</span></Notice>}
    {plan&&<MiuixCard title="核对执行步骤" description="取消勾选可跳过步骤；保留的步骤按来源顺序执行。修改选择后会重新生成计划。">
      <div className="batch-summary"><span className="miuix-badge">选中 {selected.length} / {plan.steps.length} 步</span><span className="miuix-badge">镜像展开合计 {bytes(selected.reduce((sum,step)=>sum+(step.image?.expandedSize||0),0))}</span></div>
      {plan.slotGroups?.length>0&&<div className="batch-exclusions"><h3>明确的双槽映射</h3><p className="field-help">同一来源的 A/B 两步一起选择或取消。写入前检查两槽，成功只按实际完成的槽位记录。</p><ul className="batch-steps">{plan.slotGroups.map(group=><li key={group.groupId}><strong>{group.sourcePartition} → {group.partitions.join(' / ')}</strong><span className="miuix-badge">{group.stepIds.every(id=>selection.stepIds.includes(id))?'A/B 均已选择':group.stepIds.some(id=>selection.stepIds.includes(id))?'选择不完整':'整组未选择'}</span></li>)}</ul></div>}
      {plan.wipeGroups?.length>0&&<div className="batch-exclusions"><h3>本次清数据范围</h3><p className="field-help">先在下方高级选项中允许清数据；包含 FRP 时，还需解除 FRP 保护。随后勾选组内任一步，会一起选择完整流程。未选择的组不会执行。</p><ul className="batch-steps">{plan.wipeGroups.map(group=><li key={group.groupId}><strong>{group.partitions.join('、')}</strong><span className="miuix-badge">{group.stepIds.every(id=>selection.stepIds.includes(id))?'整组已选择':'整组未选择'}</span><p>userdata 创建空文件系统；metadata 为 raw 时只擦除。cache 与 FRP 仅在上方明确加入时处理。</p></li>)}</ul></div>}
      {plan.sourceFiles?.length>0&&<details className="selection-summary"><summary>查看来源文件与校验值（{plan.sourceFiles.length}）</summary><ul className="batch-steps">{plan.sourceFiles.map(file=><li key={file.path}><strong>{fileName(file.path)}</strong><p className="ocdt-path">{file.path}</p><p className="ocdt-hash">{file.sha256}</p></li>)}</ul></details>}
      {plan.excluded?.length>0&&<div className="batch-exclusions"><h3>未加入执行的内容（{plan.excluded.length}）</h3><p className="field-help">这里只展示来源中被排除的内容。需要确认的项目逐项勾选；无法解释的来源仍需修正后重新导入。</p><ul className="batch-steps">{plan.excluded.map((item,index)=><li key={item.id||index}><strong>{item.partition||item.label||item.filename||fileName(item.sourcePath)||item.id}</strong><p>{item.message||item.reason}</p>{item.sourcePath&&<p className="ocdt-path">{item.sourcePath}{item.line?` · 第 ${item.line} 行`:''}</p>}{item.acknowledgeable&&<label className="checkline"><input type="checkbox" checked={selection.acknowledgedExclusions?.includes(item.id)||false} disabled={locked} onChange={event=>editSelection({acknowledgedExclusions:event.target.checked?[...(selection.acknowledgedExclusions||[]),item.id]:(selection.acknowledgedExclusions||[]).filter(id=>id!==item.id)})}/>确认本次不处理此项</label>}</li>)}</ul></div>}
      {plan.hasTransitions&&<Notice>计划包含模式切换：{plan.phases?.map(phase=>phaseMode(phase.mode)).join(' → ')}。切换后会重新核对原设备身份，再检查该阶段的全部目标分区。</Notice>}
      <div className="button-row"><Button disabled={locked} onClick={()=>editSelection({stepIds:plan.steps.filter(step=>step.action==='reboot'&&['bootloader','fastbootd'].includes(step.target)||step.action==='flash'&&!step.selectionRequired?.dataWipe&&!step.selectionRequired?.relock&&!step.selectionRequired?.unprotectPartition).map(step=>step.id)})}>选择普通镜像及模式切换</Button><Button disabled={locked||!selected.length} onClick={()=>editSelection({stepIds:[]})}>清除选择</Button></div>
      {(protectedPartitions.length>0||requiresData||requiresRelock)&&<details className="batch-options"><summary>受保护步骤与高级选项</summary>
        <p className="field-help">启用后仍需逐项勾选下表。来源中的这些步骤默认不会执行。</p>
        {requiresData&&<label className="checkline"><input type="checkbox" disabled={locked} checked={selection.includeDataWipe} onChange={event=>editSelection({includeDataWipe:event.target.checked})}/>允许选择清除数据的步骤</label>}
        {requiresRelock&&<label className="checkline"><input type="checkbox" disabled={locked} checked={selection.includeRelock} onChange={event=>editSelection({includeRelock:event.target.checked})}/>允许选择锁状态修改步骤（可能清除数据或无法启动）</label>}
        {protectedPartitions.map(partition=><label className="checkline" key={partition}><input type="checkbox" disabled={locked} checked={selection.unprotectedPartitions.includes(partition)} onChange={event=>editSelection({unprotectedPartitions:event.target.checked?[...selection.unprotectedPartitions,partition]:selection.unprotectedPartitions.filter(value=>value!==partition)})}/>解除 {partition} 的分区保护</label>)}
      </details>}
      <ol className="batch-steps">{plan.steps.map((step,index)=><li key={step.id} className={selection.stepIds.includes(step.id)?'selected':''}><label className="batch-step-select"><input type="checkbox" aria-label={`步骤 ${index+1}：${stepName(step)}`} checked={selection.stepIds.includes(step.id)} disabled={locked||!isBatchStepGroupSelectable(plan.steps,step,selection)} onChange={event=>editSelection({stepIds:toggleBatchStep(plan.steps,selection,step.id,event.target.checked)})}/><span className="batch-order">{index+1}</span><strong>{stepName(step)}</strong>{step.line&&<small>脚本第 {step.line} 行</small>}</label>
        {step.image&&<div className="batch-step-details"><p title={step.image.path}>{fileName(step.image.path)} · {bytes(step.image.expandedSize)} · {step.image.format}</p><details><summary>文件路径与 SHA-256</summary><p className="ocdt-path">{step.image.path}</p><p className="ocdt-hash">{step.image.sha256}</p></details></div>}
        {step.imageError&&<p className="batch-step-reason">镜像不可用：{step.imageError.message}</p>}
        {step.wipeConstraint&&<p className="batch-step-details">属于同一清数据流程，整组选择或取消。{step.action==='format'?'本阶段首次擦除前生成并校验空文件系统镜像。':''}</p>}
        {step.provenance&&<details className="batch-step-details"><summary>查看分区映射来源</summary><p className="ocdt-path">{step.provenance.sourcePath||step.provenance.xmlPath||step.image?.path||step.imagePath}</p><p>{step.provenance.sourceLine?`来源第 ${step.provenance.sourceLine} 行 · `:''}{step.requiredMode?`指定模式：${phaseMode(step.requiredMode)}`:''}</p>{step.provenance.startSector!=null&&<p>来源起始扇区：{String(step.provenance.startSector)}；该物理地址仅用于核对来源，不作为 Fastboot 写入偏移。</p>}</details>}
        {!selectable(step,selection)&&<p className="batch-step-reason">需在高级选项中允许此步骤{step.reasons?.length?`：${step.reasons.join('；')}`:''}</p>}
      </li>)}</ol>
      <Diagnostics items={plan.diagnostics}/>
      {plan.checks?.length>0&&<div className="batch-checks"><strong>来源要求的检查</strong><ul>{plan.checks.map((check,index)=><li key={index}>{check.kind==='product'?`设备 product：${check.value}`:check.kind==='anti'?`设备防回滚值 ≤ ${check.maximum??'由 anti_version.txt 读取'}`:`设备 ${check.kind}：${check.value}`}</li>)}</ul></div>}
      {form.selectionDirty&&<p className="field-help">选择已修改，先前设备核查已失效。下一次核查会使用新计划。</p>}
      <div className="button-row"><Button icon={IconRefresh} tone="primary" disabled={!api||locked||!selected.some(step=>step.action==='flash')||!!problem||(!form.selectionDirty&&!plan.canInspect)} onClick={inspect}>{form.selectionDirty?'更新计划并核查设备':'核查设备与镜像'}</Button></div>
      {problem&&<p className="field-help">{problem}，本地计划可以继续查看。</p>}
    </MiuixCard>}
    {plan&&<MiuixCard title="保存可运行的刷写脚本" description="离线生成本机使用的 BAT 和检查脚本；此处不会连接手机或执行写入。">
      <Field label="脚本固定的设备序列号"><div className="button-row"><input value={form.exportSerial} disabled={locked} placeholder="填写要使用该脚本的 Fastboot 序列号" onChange={event=>setForm({exportSerial:event.target.value,exportResult:null})}/><Button disabled={locked||device?.mode!=='fastboot'||!device?.serial} onClick={()=>setForm({exportSerial:device.serial,exportResult:null})}>使用所选设备</Button></div></Field>
      <Field label="脚本保存目录"><div className="button-row"><input readOnly value={form.exportDirectory} placeholder="在此新建独立脚本文件夹"/><Button icon={IconFolderOpen} disabled={!api||locked} onClick={chooseExportDirectory}>选择保存目录</Button></div></Field>
      <p className="field-help">支持镜像写入、Bootloader / Fastbootd 模式切换及末尾重启。后续阶段的容量需进入对应模式后核查；含清数据流程、擦除、格式化、切槽或锁状态修改的计划需在应用内执行。要导出纯刷写脚本，请先关闭清数据流程并重新整理计划。</p>
      <Button icon={IconFolderOpen} disabled={!api||locked||!form.exportDirectory||!form.exportSerial.trim()||!selected.some(step=>step.action==='flash')||!form.selectionDirty&&!plan.canInspect} onClick={exportScript}>核对并导出脚本</Button>
    </MiuixCard>}
    {form.exportResult&&<MiuixCard title={form.exportResult.status==='complete'?'刷写脚本已保存':form.exportResult.cancelled?'脚本导出已取消':'脚本导出未完成'}><p className="ocdt-path">{form.exportResult.directoryChanged?'原输出路径（当前位置未验证）：':''}{form.exportResult.directory}</p>{form.exportResult.batPath&&<p className="ocdt-path">BAT：{form.exportResult.batPath}</p>}{form.exportResult.runnerPath&&<p className="ocdt-path">检查脚本：{form.exportResult.runnerPath}</p>}{form.exportResult.manifestPath&&<p className="ocdt-path">来源清单：{form.exportResult.manifestPath}</p>}<p className="field-help">指定序列号：{form.exportResult.serial||form.exportSerial}。脚本没有自动运行。</p>{form.exportResult.status!=='complete'&&<Notice>{form.exportResult.directoryChanged?'原输出目录已被移动或替换，下列记录路径已失效，无法确认文件的当前位置。请不要运行这些文件，处理错误后重新导出。':'输出未完整生成，已创建的文件保留在上述目录供检查；请不要运行这些文件，处理错误后重新导出。'}{form.exportResult.cleanup?.reason&&<p>{form.exportResult.cleanup.reason}</p>}</Notice>}<Diagnostics items={form.exportResult.warnings?.map(item=>typeof item==='string'?{severity:'warning',message:item}:item)}/></MiuixCard>}
    {inspection&&<MiuixCard title={inspection.canExecute?(inspection.requiresPhaseVerification?'当前阶段核查通过':'设备核查通过'):'设备核查未通过'}>
      <dl className="ocdt-facts"><dt>目标序列号</dt><dd>{inspection.serial}</dd><dt>设备标识</dt><dd>{inspection.identity?.product||'未知'}</dd><dt>运行模式</dt><dd>{inspection.identity?.mode||'未知'}</dd><dt>锁状态</dt><dd>{inspection.identity?.unlocked==='yes'?'已解锁':inspection.identity?.unlocked==='no'?'已锁定':'未知'}</dd></dl>
      {inspection.phases?.length>1&&<ol className="batch-steps">{inspection.phases.map((phase,index)=><li key={phase.phaseId}><strong>阶段 {index+1} · {phaseMode(phase.mode)}</strong><span className="miuix-badge">{{verified:'已核查',pending:'切换后核查',blocked:'未通过'}[phase.status]||phase.status}</span><Diagnostics items={phase.diagnostics}/></li>)}</ol>}
      {inspection.steps?.some(step=>step.partition||step.requestedPartition)&&<div className="table-scroll"><table className="partition-table"><thead><tr><th>目标分区 / 操作</th><th>设备容量</th><th>所需模式</th><th>文件系统</th><th>核查状态</th></tr></thead><tbody>{inspection.steps.filter(step=>step.partition||step.requestedPartition).map(step=><tr key={step.stepId}><td>{stepName({...plan.steps.find(item=>item.id===step.stepId),...step})}</td><td>{Number.isFinite(step.capacity)?bytes(step.capacity):'未确认'}</td><td>{step.requiredMode||phaseMode(inspection.phases?.find(phase=>phase.phaseId===step.phaseId)?.mode)||'未确认'}</td><td>{step.formatDisposition==='raw-erase-only'?'raw · 仅擦除':step.fsType||(['erase','format'].includes(step.action)?'未确认':'—')}</td><td>{step.verification==='pending-phase'?'等待进入对应模式':step.verification==='blocked'?'未通过':Number.isFinite(step.capacity)?'已核查':'未确认'}</td></tr>)}</tbody></table></div>}
      {inspection.requiresPhaseVerification&&<Notice>{inspection.confirmationNotice||'后续阶段的分区容量尚未核实。进入对应模式并重新关联原设备后，必须通过该阶段全部检查才能继续写入。'}</Notice>}
      <Diagnostics items={inspection.diagnostics}/>
      {!matchingInspection&&<Notice>已重新打开此页面，或当前设备、步骤与本次核查不匹配。请重新核查后执行。</Notice>}
      <Notice>确认仅限本次计划与设备，有效期 5 分钟且只能执行一次。开始前与每一步前都会复查；未知或不匹配的分区容量不能跳过。</Notice>
      <Button tone="danger" disabled={locked||!matchingInspection||!inspection.canExecute} onClick={execute}>核对完成，确认执行</Button>
    </MiuixCard>}
    {form.result&&<MiuixCard title={form.result.status==='success'?'批量刷写步骤已完成':form.result.cancelled?'已停止后续步骤':'批量刷写已停止'}>
      <p className="field-help">原设备：{form.result.serial} · 完成 {form.result.completed} / {form.result.total} 步。已执行的写入不会自动撤销。</p>
      <SlotGroupResults groups={form.result.slotGroups}/>
      <WipeGroupResults groups={form.result.wipeGroups} preparations={form.result.formatPreparation} cleanupWarnings={form.result.cleanupWarnings}/>
      {form.result.phases?.length>1&&<ol className="batch-steps">{form.result.phases.map((phase,index)=><li key={phase.phaseId}><strong>阶段 {index+1} · {phaseMode(phase.mode)}</strong><span className="miuix-badge">{{pending:'未进入',verified:'已核查',failed:'未通过'}[phase.status]||phase.status}</span><Diagnostics items={phase.diagnostics}/></li>)}</ol>}
      <ol className="batch-steps">{form.result.results.map((result,index)=><li key={result.stepId}><strong>{index+1}. {stepName({...plan?.steps.find(step=>step.id===result.stepId),...result})}</strong><span className="miuix-badge">{{success:'完成',failed:'失败',skipped:'未执行','not-applicable':'不适用'}[result.status]||result.status}</span>{result.effect==='raw-erase-only'&&<p>设备报告 raw，本项不创建文件系统；擦除结果单独记录。</p>}{result.reason&&<p>{result.reason}</p>}{result.error&&<p>{typeof result.error==='string'?result.error:result.error.message}</p>}{result.output&&<details><summary>工具返回</summary><pre>{result.output}</pre></details>}</li>)}</ol>
    </MiuixCard>}
  </div>;
}
