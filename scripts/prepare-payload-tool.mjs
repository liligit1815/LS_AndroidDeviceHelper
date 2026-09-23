import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {runCommand} from '../desktop/core/command-runner.mjs';
export const PAYLOAD_VERSION='2.0.2';
export const PAYLOAD_EXE_SHA256='4111db087c8f84446d90477b45fdbf5f49c7f512df6494934525d71884e679ef';
export const PAYLOAD_ARCHIVE_SHA256='7ed78485afcb23a7f9ef7d1bbd8429ee11d87d69173b0c23e32cd8de2250e57b';
const url=`https://github.com/ssut/payload-dumper-go/releases/download/${PAYLOAD_VERSION}/payload-dumper-go_${PAYLOAD_VERSION}_windows_amd64.tar.gz`;
const sha=data=>createHash('sha256').update(data).digest('hex');
export async function preparePayloadTool(projectRoot){
  const target=path.join(projectRoot,'tool/win32-x64/payload-dumper');
  let ready=false;try{ready=sha(await readFile(path.join(target,'payload-dumper-go.exe')))===PAYLOAD_EXE_SHA256&&(await readFile(path.join(target,'LICENSE'),'utf8')).includes('Apache License');}catch{}
  if(!ready){const temporary=await mkdtemp(path.join(os.tmpdir(),'lsadh-payload-tool-'));try{
    const response=await fetch(url,{signal:AbortSignal.timeout(120000)});if(!response.ok)throw new Error(`Payload 工具下载失败：${response.status}`);const archive=Buffer.from(await response.arrayBuffer());if(sha(archive)!==PAYLOAD_ARCHIVE_SHA256)throw new Error('Payload 工具下载校验失败');
    const archivePath=path.join(temporary,'payload.tar.gz');await writeFile(archivePath,archive);await mkdir(target,{recursive:true});await runCommand('tar',['-xzf',archivePath,'-C',target,'payload-dumper-go.exe','LICENSE'],{timeoutMs:30000});if(sha(await readFile(path.join(target,'payload-dumper-go.exe')))!==PAYLOAD_EXE_SHA256)throw new Error('Payload 可执行文件校验失败');
  }finally{await rm(temporary,{recursive:true,force:true});}}
  await writeFile(path.join(target,'SOURCE.json'),JSON.stringify({project:'ssut/payload-dumper-go',version:PAYLOAD_VERSION,url,archiveSha256:PAYLOAD_ARCHIVE_SHA256,executableSha256:PAYLOAD_EXE_SHA256,license:'Apache-2.0'},null,2));
}
