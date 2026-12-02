import React,{useState} from 'react';
import {IconFolderOpen,IconFileSearch,IconFileExport} from '@tabler/icons-react';
import {useRuntime,useDraft} from './runtime.jsx';
import {Button,Field,Notice,bytes} from './components.jsx';
import {MiuixCard} from './miuix.jsx';

const initial={imagePath:'',outputDirectory:'',inspection:null,inspectionVisit:null,pending:false,error:'',result:null};
export function SparseImage(){
  const {api,pick,run}=useRuntime();
  const [form,setForm]=useDraft('sparse-image',initial),[visit]=useState(()=>crypto.randomUUID());
  const inspection=form.inspection,ready=inspection?.canExpand&&form.inspectionVisit===visit;
  async function choose(folder){
    setForm({pending:true,error:''});
    try{const paths=await pick(folder?{folder:true}:{extensions:['img','simg','sparse','bin']});if(paths[0])setForm(folder?{outputDirectory:paths[0]}:{imagePath:paths[0],inspection:null,inspectionVisit:null,result:null});}
    catch(error){setForm({error:error.message});}finally{setForm({pending:false});}
  }
  async function inspect(){
    const imagePath=form.imagePath,old=form.inspection?.inspectionId;
    setForm({pending:true,error:'',inspection:null,inspectionVisit:null,result:null});
    try{
      const value=await run('检查 Sparse 镜像',null,()=>api.sparseImage.inspect({imagePath}),'读取全部数据块，验证长度和校验信息，并计算展开内容的 SHA-256');
      setForm({inspection:value,inspectionVisit:visit});
      if(old)await api.sparseImage.release({inspectionId:old});
    }catch(error){setForm({error:error.message});}finally{setForm({pending:false});}
  }
  async function expand(){
    const payload={inspectionId:inspection.inspectionId,inspectionHash:inspection.inspectionHash,outputDirectory:form.outputDirectory};
    setForm({pending:true,error:'',result:null});
    try{const value=await run('展开 Sparse 镜像',null,()=>api.sparseImage.expand(payload),'在独立目录保存原始镜像与来源清单，已有文件保持原样');setForm({result:value});}
    catch(error){setForm({error:error.message,result:error.expansionResult||null});}
    finally{setForm({pending:false,inspection:null,inspectionVisit:null});}
  }
  return <div className="sparse-image-workspace">
    <MiuixCard title="Sparse 镜像展开" description="把 Android Sparse 镜像还原为原始块数据，供分区写入或后续镜像工具使用。此操作只处理电脑上的文件。">
      <Field label="Sparse 镜像"><div className="button-row"><input readOnly value={form.imagePath} placeholder="选择 Android Sparse 格式的镜像"/><Button icon={IconFolderOpen} disabled={!api||form.pending} onClick={()=>choose(false)}>选择镜像</Button></div></Field>
      <Button icon={IconFileSearch} tone="primary" disabled={!api||form.pending||!form.imagePath} onClick={inspect}>{form.pending?'正在处理…':'检查格式与展开容量'}</Button>
      <p className="field-help">检查会读取完整镜像；较大文件需要一定时间，可在任务栏取消。普通 raw 镜像无需展开。</p>
      {!api&&<p className="field-help">请在桌面版中选择本地镜像。</p>}
    </MiuixCard>
    {form.error&&<Notice><span role="alert">{form.error}</span></Notice>}
    {inspection&&<MiuixCard title="核对展开结果" description="输入文件和还原后的内容分别计算摘要；保存时还会重新检查源文件。">
      <dl className="ocdt-facts"><dt>输入文件</dt><dd className="ocdt-path">{inspection.source.path}</dd><dt>输入大小</dt><dd>{bytes(inspection.source.fileSize)}</dd><dt>展开后大小</dt><dd>{bytes(inspection.expandedSize)}</dd><dt>块大小</dt><dd>{bytes(inspection.blockSize)}</dd><dt>数据块数量</dt><dd>{inspection.totalBlocks?.toLocaleString()}</dd><dt>检查有效期</dt><dd>{new Date(inspection.expiresAt).toLocaleTimeString()} 前，仅可使用一次</dd></dl>
      <details className="selection-summary"><summary>查看输入与展开内容的 SHA-256</summary><p>输入：<span className="ocdt-hash">{inspection.source.sha256}</span></p><p>展开内容：<span className="ocdt-hash">{inspection.expandedSha256}</span></p></details>
      <Notice>Sparse 中的留空区块会在原始镜像中填零。保存后写入分区时，这些范围也会被零覆盖。展开成功不代表镜像适配当前手机。</Notice>
      {!ready&&<Notice>页面已经重新打开，请再次检查镜像后保存。</Notice>}
      <Field label="保存目录"><div className="button-row"><input readOnly value={form.outputDirectory} placeholder="选择电脑上的文件夹"/><Button icon={IconFolderOpen} disabled={!api||form.pending} onClick={()=>choose(true)}>选择目录</Button></div></Field>
      <Button icon={IconFileExport} tone="primary" disabled={!api||form.pending||!ready||!form.outputDirectory} onClick={expand}>展开并保存原始镜像</Button>
      <p className="field-help">将在所选目录下新建独立文件夹，包含原始镜像和来源清单；需留有足够可用空间。</p>
    </MiuixCard>}
    {form.result&&<MiuixCard title={form.result.status==='complete'?'原始镜像已保存':form.result.cancelled?'镜像展开已取消':'镜像展开未完成'}>
      {form.result.directory&&<p className="ocdt-path">{form.result.directory}</p>}
      {form.result.manifestError&&<Notice>来源清单未能完整保存：{form.result.manifestError}</Notice>}
      {form.result.warnings?.map((warning,index)=><Notice key={index}>{typeof warning==='string'?warning:warning.message}</Notice>)}
      {form.result.status==='complete'&&form.result.partialPath&&<Notice>原始镜像完整，临时文件仍保留：{form.result.partialPath}。{form.result.cleanup?.reason}</Notice>}
      {form.result.status==='complete'?<><dl className="ocdt-facts"><dt>原始镜像</dt><dd className="ocdt-path">{form.result.imagePath}</dd><dt>实际大小</dt><dd>{bytes(form.result.expandedSize)}</dd><dt>SHA-256</dt><dd className="ocdt-hash">{form.result.sha256}</dd><dt>来源清单</dt><dd className="ocdt-path">{form.result.manifestPath}</dd></dl><p className="field-help">可在分区写入页面选择此原始镜像，并重新核对设备、目标分区与容量。</p></>:<><p className="field-help">已写入 {bytes(form.result.bytesWritten||0)} / {bytes(form.result.expandedSize||0)}。</p>{form.result.partialPath&&<p className="ocdt-path">未完成文件：{form.result.partialPath}</p>}{form.result.manifestPath&&<p className="ocdt-path">清单：{form.result.manifestPath}</p>}<Notice>本次目录可能保留未完成文件，不能当作完整镜像使用。{form.result.cleanup?.reason}</Notice></>}
    </MiuixCard>}
  </div>;
}
