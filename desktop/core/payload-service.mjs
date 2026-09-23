import path from 'node:path';
import os from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {mkdtemp,stat,lstat,mkdir,rm,rename,writeFile} from 'node:fs/promises';
import {Readable,Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import yauzl from 'yauzl';
import {readPayloadMetadata} from './payload-metadata.mjs';
import {requireWritableDirectory} from './validators.mjs';
import {runCommand} from './command-runner.mjs';

const MAX_SOURCE=128*1024**3;
function jobId(value){if(typeof value!=='string'||!/^[a-f0-9-]{36}$/i.test(value))throw new Error('任务标识无效');return value;}
async function digest(file,signal){const hash=createHash('sha256');for await(const chunk of createReadStream(file)){signal?.throwIfAborted();hash.update(chunk);}return hash.digest('hex');}
async function extractPayloadZip(file,destination,signal){
  return new Promise((resolve,reject)=>yauzl.open(file,{lazyEntries:true,autoClose:true},(error,zip)=>{
    if(error){reject(error);return;}let entryFound=null,settled=false,count=0;
    const finish=e=>{if(settled)return;settled=true;signal?.removeEventListener('abort',abort);zip.close();e?reject(e):resolve(destination);};
    const abort=()=>finish(new Error('已取消读取压缩包'));signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted){abort();return;}
    zip.on('error',finish);zip.on('entry',entry=>{if(++count>100000){finish(new Error('压缩包项目过多'));return;}if(entry.fileName==='payload.bin'){if(entryFound||entry.uncompressedSize>MAX_SOURCE){finish(new Error('压缩包内 Payload 重复或过大'));return;}entryFound=entry;}zip.readEntry();});
    // Keep the archive open until the selected stream has finished.
    zip.autoClose=false;
    zip.on('end',()=>{if(settled)return;if(!entryFound){finish(new Error('ZIP 根目录没有 payload.bin'));return;}zip.openReadStream(entryFound,(streamError,stream)=>{if(streamError){finish(streamError);return;}pipeline(stream,createWriteStream(destination,{flags:'wx'}),{signal}).then(()=>finish(),finish);});});zip.readEntry();
  }));
}
export class PayloadService{
  constructor({executable,runner=runCommand,fetcher=fetch,temporaryRoot=os.tmpdir()}={}){this.executable=executable;this.runner=runner;this.fetcher=fetcher;this.temporaryRoot=temporaryRoot;this.sessions=new Map();this.jobs=new Map();}
  status(id){const job=this.jobs.get(jobId(id));if(!job)return null;const {controller,...publicJob}=job;return {...publicJob};}
  cancel(id){const job=this.jobs.get(jobId(id));if(job?.status==='running')job.controller.abort();return {requested:job?.status==='running'};}
  async job(id,operation){jobId(id);if(this.jobs.has(id))throw new Error('任务标识已使用，请重新开始');const controller=new AbortController(),state={id,status:'running',phase:'准备中',controller,startedAt:new Date().toISOString()};this.jobs.set(id,state);try{const result=await operation(controller.signal,patch=>Object.assign(state,patch));state.status='success';return result;}catch(e){state.status=controller.signal.aborted?'cancelled':'failed';state.error=e.message;if(controller.signal.aborted){const cancelled=new Error('固件任务已取消');cancelled.code='PAYLOAD_CANCELLED';throw cancelled;}throw e;}finally{state.endedAt=new Date().toISOString();if(this.jobs.size>200){const old=[...this.jobs.values()].find(j=>j.status!=='running'&&j.id!==id);if(old)this.jobs.delete(old.id);}}}
  async prepare({source,requestId}){return this.job(requestId,async(signal,progress)=>{
    if(typeof source!=='string'||!source.trim())throw new Error('请选择 Payload 来源');const cache=await mkdtemp(path.join(this.temporaryRoot,'lsadh-payload-'));let owned=false,file;
    try{
      if(/^https?:\/\//i.test(source)){
        const url=new URL(source);if(url.username||url.password)throw new Error('在线来源不接受内嵌用户名和密码');progress({phase:'下载来源文件',bytes:0,total:null});
        const response=await this.fetcher(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(2*60*60_000)])});if(!response.ok||!response.body)throw new Error(`下载失败：HTTP ${response.status}`);
        const declared=response.headers.get('content-encoding')?0:Number(response.headers.get('content-length'));if(declared>MAX_SOURCE)throw new Error('来源文件超过容量限制');let received=0;
        const meter=new Transform({transform(chunk,encoding,callback){received+=chunk.length;if(received>MAX_SOURCE){callback(new Error('来源文件超过容量限制'));return;}progress({bytes:received,total:declared>0?declared:null});callback(null,chunk);}});
        file=path.join(cache,'source.download');await pipeline(Readable.fromWeb(response.body),meter,createWriteStream(file,{flags:'wx'}),{signal});if(declared>0&&received!==declared)throw new Error('下载内容不完整');owned=true;
      }else{file=path.resolve(source);if((await stat(file)).isDirectory())file=path.join(file,'payload.bin');}
      const details=await stat(file);if(!details.isFile()||details.size>MAX_SOURCE)throw new Error('来源不是有效文件或超过容量限制');
      const head=await import('node:fs/promises').then(async fs=>{const h=await fs.open(file,'r');try{const buffer=Buffer.alloc(4);await h.read(buffer,0,4,0);return buffer.toString('hex');}finally{await h.close();}});
      if(head.startsWith('504b')){progress({phase:'读取压缩包中的 Payload',bytes:null,total:null});const unpacked=path.join(cache,'payload.bin');await extractPayloadZip(file,unpacked,signal);file=unpacked;owned=true;}
      progress({phase:'读取分区信息'});const metadata=await readPayloadMetadata(file);signal.throwIfAborted();
      const token=randomUUID();this.sessions.set(token,{file,cache:owned?cache:null,metadata,createdAt:Date.now()});if(!owned)await rm(cache,{recursive:true,force:true});
      return {token,...metadata};
    }catch(e){await rm(cache,{recursive:true,force:true});throw e;}
  });}
  async extract({token,names,outputRoot,requestId}){return this.job(requestId,async(signal,progress)=>{
    const session=this.sessions.get(token);if(!session)throw new Error('来源读取记录已失效，请重新读取');
    if(!Array.isArray(names)||!names.length||names.length>1024)throw new Error('请选择要提取的分区');const unique=[...new Set(names)],selected=unique.map(name=>session.metadata.partitions.find(p=>p.name===name));if(selected.some(p=>!p))throw new Error('选择范围包含不存在的分区');
    const current=await stat(session.file);if(current.size!==session.metadata.sourceSize||current.mtimeMs!==session.metadata.modifiedAt)throw new Error('来源文件已变化，请重新读取');
    if(typeof outputRoot!=='string'||!path.isAbsolute(outputRoot))throw new Error('请选择绝对路径的输出目录');const directory=await requireWritableDirectory(outputRoot),root=typeof directory==='string'?directory:directory.path;
    const temporary=await mkdtemp(path.join(root,'.lsadh-payload-')),finalDirectory=path.join(root,`Payload_${new Date().toISOString().replace(/[:.]/g,'-')}_${randomUUID().slice(0,8)}`);let published=false;
    try{
      progress({phase:'提取分区镜像',completed:0,total:selected.length});
      await this.runner(this.executable,['-m','-c','2','-p',unique.join(','),'-o',temporary,session.file],{signal,timeoutMs:2*60*60_000});
      const results=[];
      for(const partition of selected){signal.throwIfAborted();progress({phase:`校验 ${partition.name}`,completed:results.length,total:selected.length});const image=path.join(temporary,partition.name+'.img'),info=await lstat(image);if(!info.isFile()||info.isSymbolicLink()||info.size!==partition.size)throw new Error(`${partition.name} 镜像大小校验失败`);const sha256=await digest(image,signal);if(partition.sha256&&sha256!==partition.sha256)throw new Error(`${partition.name} 镜像 SHA-256 校验失败`);results.push({name:partition.name,size:info.size,sha256,verifiedAgainstSource:!!partition.sha256});}
      const after=await stat(session.file);if(after.size!==current.size||after.mtimeMs!==current.mtimeMs)throw new Error('提取过程中来源文件发生变化');
      await writeFile(path.join(temporary,'extraction-report.json'),JSON.stringify({createdAt:new Date().toISOString(),partitions:results},null,2));signal.throwIfAborted();await rename(temporary,finalDirectory);published=true;progress({phase:'提取与校验完成',completed:results.length,total:results.length});return {directory:finalDirectory,partitions:results};
    }finally{if(!published)await rm(temporary,{recursive:true,force:true});}
  });}
  async release(token){const session=this.sessions.get(token);if(!session)return;if([...this.jobs.values()].some(j=>j.status==='running'))throw new Error('请等待固件任务结束再释放缓存');this.sessions.delete(token);if(session.cache)await rm(session.cache,{recursive:true,force:true});return {released:true};}
  abortAll(){for(const job of this.jobs.values())if(job.status==='running')job.controller.abort();}
  async dispose(){if([...this.jobs.values()].some(j=>j.status==='running'))throw new Error('固件任务清理尚未结束');for(const token of [...this.sessions.keys()])await this.release(token);}
}
