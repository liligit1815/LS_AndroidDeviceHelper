import React,{useState} from 'react';
import {useRuntime,useDraft} from './runtime.jsx';
import {Button,Panel,Field,Notice,bytes,Tabs} from './components.jsx';
import {FastbootPartitions,FastbootAdvanced} from './FastbootAdvanced.jsx';
import {FastbootBatch} from './FastbootBatch.jsx';
export function Fastboot(){
  const {device,setDrafts}=useRuntime();
  const [page,setPage]=useDraft('fastboot-page',{tab:'flash'});
  function selectPartition(partition){setDrafts(current=>({...current,[`fastboot:${device?.id}`]:{...(current[`fastboot:${device?.id}`]||{}),partition,custom:true,slot:'current',path:''}}));setPage({tab:'flash'});}
  return <><Tabs items={[["flash","镜像刷写"],["batch","批量刷写"],["partitions","分区列表"],["advanced","高级操作"]]} value={page.tab} onChange={tab=>setPage({tab})}/>{page.tab==='batch'?<FastbootBatch/>:page.tab==='partitions'?<FastbootPartitions onFlash={selectPartition}/>:page.tab==='advanced'?<FastbootAdvanced/>:<FlashImage/>}</>;
}
function FlashImage(){
  const {api,device,busy,pick,confirm,setDialog}=useRuntime();
  const [form,setForm]=useDraft(`fastboot:${device?.id}`,{partition:'boot',custom:false,slot:'current',path:''});const [checking,setChecking]=useState(false),[error,setError]=useState('');
  const reason=!device?'请先选择 Fastboot 设备':device.mode!=='fastboot'?'此功能需要 Fastboot / Fastbootd 设备':!device.online?'设备已离线':'';
  async function inspect(){const target={...device},payload={serial:device.serial,partition:form.partition.trim(),slot:/_[ab]$/i.test(form.partition.trim())?'current':form.slot,imagePath:form.path};setChecking(true);setError('');try{const result=await api.fastboot.inspectFlash(payload);setDialog({title:'核对分区刷写',target,body:<FlashReview target={target} payload={payload} inspection={result}/>});}catch(e){setError(e.message);}finally{setChecking(false);}}
  return <Panel title="刷入分区镜像"><div className="form-grid"><Field label="目标分区">{form.custom?<input value={form.partition} onChange={e=>setForm({partition:e.target.value})} placeholder="输入分区名称"/>:<select value={form.partition} onChange={e=>setForm({partition:e.target.value})}>{['boot','init_boot','vendor_boot','recovery','dtbo','vbmeta','system','vendor','product'].map(p=><option key={p}>{p}</option>)}</select>}</Field><Field label="目标槽位"><select disabled={/_[ab]$/i.test(form.partition.trim())} value={/_[ab]$/i.test(form.partition.trim())?'current':form.slot} onChange={e=>setForm({slot:e.target.value})}><option value="current">当前槽位 / 无槽位分区</option><option value="a">A 槽位</option><option value="b">B 槽位</option><option value="both">A 与 B 双槽位</option></select></Field></div>{ /_[ab]$/i.test(form.partition.trim())&&<small>已检测到完整分区后缀，槽位选择已禁用。</small>}<label className="checkline"><input type="checkbox" checked={form.custom} onChange={e=>setForm({custom:e.target.checked,partition:'boot'})}/>手动输入分区名称（高级）</label><Field label="镜像文件"><div className="button-row"><input readOnly value={form.path} placeholder="选择 img 镜像"/><Button disabled={!!reason||busy||checking} onClick={async()=>{try{const paths=await pick({extensions:['img','bin']});if(paths[0])setForm({path:paths[0]});}catch(e){setError(e.message);}}}>浏览</Button></div></Field><Notice>刷写将覆盖目标分区。执行前核对设备、分区、槽位及镜像展开后的容量。</Notice>{(reason||error)&&<p role="status">{reason||error}</p>}<Button tone="primary" disabled={!!reason||busy||checking||!form.path||!form.partition.trim()} onClick={inspect}>{checking?'正在检查镜像与分区…':'检查并刷写'}</Button></Panel>;
}
function FlashReview({target,payload,inspection}){
  const {api,confirm}=useRuntime();const [phrase,setPhrase]=useState(''),warnings=inspection.warnings||[];
  const details=`文件：${inspection.image.path}\n格式：${inspection.image.format}\n展开容量：${bytes(inspection.image.expandedSize)}\n${inspection.targets.map(t=>`${t.partition} · 分区容量 ${bytes(t.capacity)}`).join('\n')}`;
  return <><p style={{whiteSpace:'pre-wrap'}}>{details}</p>{warnings.length>0&&<><Notice>{warnings.map(w=>w.message).join('\n')}</Notice><Field label={`仍需继续时，输入分区名称 ${payload.partition}`}><input value={phrase} onChange={e=>setPhrase(e.target.value)}/></Field></>}<Button tone="danger" disabled={warnings.length>0&&phrase!==payload.partition} onClick={()=>confirm({title:'确认刷写分区',target,details:details+(warnings.length?'\n已确认镜像超出分区容量的风险。':''),risk:true,operation:()=>api.fastboot.flash({...payload,warningsConfirmed:warnings.length>0})})}>核对完成，继续确认</Button></>;
}
