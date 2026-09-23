import {randomUUID} from 'node:crypto';
import yauzl from 'yauzl';
import {requireSerial,requireReadableFile} from './validators.mjs';
import {shellQuote} from './adb-files-service.mjs';

export const MANAGERS=Object.freeze({
  magisk:{name:'Magisk',binary:'magisk',version:['-v'],packageName:'com.topjohnwu.magisk'},
  kernelsu:{name:'KernelSU',binary:'/data/adb/ksud',version:['--version'],packageName:'me.weishu.kernelsu'},
  apatch:{name:'APatch',binary:'/data/adb/apd',version:['--version'],packageName:'me.bmax.apatch'},
});
export function requireModuleId(value){if(typeof value!=='string'||!/^[A-Za-z][A-Za-z0-9._-]{1,127}$/.test(value))throw new Error('模块 ID 无效');return value;}
export function parseModuleProperties(text){
  const fields=Object.create(null);
  for(const line of String(text).split(/\r?\n/)){if(!line.trim()||line.trimStart().startsWith('#'))continue;const at=line.indexOf('=');if(at<1)continue;const key=line.slice(0,at).trim();if(['id','name','version','versionCode','author','description'].includes(key))fields[key]=line.slice(at+1).trim();}
  requireModuleId(fields.id);return {id:fields.id,name:fields.name||fields.id,version:fields.version||null,versionCode:/^\d+$/.test(fields.versionCode||'')?fields.versionCode:null,author:fields.author||null,description:fields.description||''};
}
export function parseModuleRecords(output){
  const chunks=String(output).split('\0');if(chunks.at(-1)==='')chunks.pop();
  if(chunks.length%3)throw new Error('模块列表格式不完整');
  const result=[];
  for(let i=0;i<chunks.length;i+=3){const [pathId,flags,props]=chunks.slice(i,i+3),item=parseModuleProperties(props);if(requireModuleId(pathId)!==item.id)throw new Error('模块目录与 ID 不匹配');result.push({...item,enabled:!flags.includes('D'),pendingRemoval:flags.includes('R'),pendingUpdate:flags.includes('U'),pendingInstallation:flags.includes('N'),webUI:flags.includes('W')});}
  return result;
}
export async function inspectModuleZip(filePath){
  const file=await requireReadableFile(filePath,['.zip']);if(file.size>2*1024**3)throw new Error('模块压缩包超过 2 GB');
  return new Promise((resolve,reject)=>yauzl.open(file.path,{lazyEntries:true,autoClose:true},(error,zip)=>{
    if(error){reject(error);return;}let metadata=null,settled=false,count=0,total=0;
    const fail=e=>{if(!settled){settled=true;zip.close();reject(e);}};
    zip.on('error',fail);zip.on('entry',entry=>{
      const name=entry.fileName;total+=entry.uncompressedSize;
      if(++count>100000||total>8*1024**3||name.startsWith('/')||name.includes('\\')||name.split('/').includes('..')||/^[A-Za-z]:/.test(name)){fail(new Error('模块压缩包包含无效路径或超出容量限制'));return;}
      if(name!=='module.prop'){zip.readEntry();return;}
      if(metadata!==null||entry.uncompressedSize>65536){fail(new Error('模块描述重复或过大'));return;}
      zip.openReadStream(entry,(streamError,stream)=>{if(streamError){fail(streamError);return;}const pieces=[];let size=0;stream.on('data',chunk=>{size+=chunk.length;if(size>65536){stream.destroy(new Error('模块描述过大'));return;}pieces.push(chunk);});stream.on('error',fail);stream.on('end',()=>{if(settled)return;try{metadata=parseModuleProperties(Buffer.concat(pieces).toString('utf8'));zip.readEntry();}catch(e){fail(e);}});});
    });
    zip.on('end',()=>{if(settled)return;if(!metadata){fail(new Error('ZIP 根目录没有有效 module.prop'));return;}settled=true;resolve({file,...metadata});});zip.readEntry();
  }));
}
const listScript=String.raw`set -e
root=/data/adb/modules
[ ! -d "$root" ] || [ "$(readlink -f "$root")" = "$root" ] || { echo 'Invalid module root' >&2; exit 1; }
for dir in "$root"/*; do
  [ -d "$dir" ] || continue
  [ ! -L "$dir" ] || continue
  [ -f "$dir/module.prop" ] && [ ! -L "$dir/module.prop" ] || continue
  flags=
  [ ! -f "$dir/disable" ] || flags="\${flags}D"
  [ ! -f "$dir/remove" ] || flags="\${flags}R"
  [ ! -d "/data/adb/modules_update/\${dir##*/}" ] || flags="\${flags}U"
  [ ! -f "$dir/webroot/index.html" ] || flags="\${flags}W"
  printf '%s\0%s\0' "\${dir##*/}" "$flags"
  head -c 65536 "$dir/module.prop"
  printf '\0'
done
updates=/data/adb/modules_update
[ -d "$updates" ] || exit 0
[ "$(readlink -f "$updates")" = "$updates" ] || exit 1
for dir in "$updates"/*; do
  [ -d "$dir" ] && [ ! -L "$dir" ] || continue
  [ ! -d "$root/\${dir##*/}" ] || continue
  [ -f "$dir/module.prop" ] && [ ! -L "$dir/module.prop" ] || continue
  printf '%s\0UN\0' "\${dir##*/}"
  head -c 65536 "$dir/module.prop"
  printf '\0'
done`.replaceAll('\\$', '$');
export class AdbModulesService{
  constructor({adb,apps}){this.adb=adb;this.apps=apps;}
  async root(serial,script,timeoutMs=30000){return this.adb.execute(['-s',requireSerial(serial),'shell',`su -c ${shellQuote(script)}`],{timeoutMs});}
  async check({serial}){
    const uid=await this.root(serial,'id -u');if(uid.stdout.trim()!=='0')throw new Error('ADB Shell 尚未获得 Root 权限，请在手机管理器中授权');
    const managers=[];
    for(const [id,manager] of Object.entries(MANAGERS)){try{const result=await this.root(serial,[manager.binary,...manager.version].map(shellQuote).join(' '),10000);const version=result.stdout.trim();if(version&&!/not found|permission denied|error:/i.test(version))managers.push({id,name:manager.name,version});}catch{}}
    return {serial,root:true,managers,supported:managers.length>0};
  }
  async requireManager(serial,id){const manager=MANAGERS[id];if(!manager)throw new Error('未支持的 Root 管理器');const check=await this.check({serial});if(!check.managers.some(m=>m.id===id))throw new Error('所选模块管理器不可用');return manager;}
  async list({serial,manager}){await this.requireManager(serial,manager);const result=await this.root(serial,listScript);return {serial,manager,modules:parseModuleRecords(result.stdout)};}
  async act({serial,manager,ids,action,confirmed=false}){
    if(!['enable','disable','remove'].includes(action))throw new Error('不支持的模块操作');
    if(confirmed!==true)throw new Error('模块修改需要核对并确认');
    if(!Array.isArray(ids)||!ids.length||ids.length>500)throw new Error('请选择模块');const selected=[...new Set(ids.map(requireModuleId))];
    const engine=await this.requireManager(serial,manager),list=parseModuleRecords((await this.root(serial,listScript)).stdout);
    for(const id of selected){const module=list.find(m=>m.id===id);if(!module)throw new Error(`模块不存在：${id}`);if(module.pendingInstallation)throw new Error(`模块 ${id} 尚待重启完成安装`);if(module.pendingRemoval&&action!=='remove')throw new Error(`模块 ${id} 已标记待删除，请先重启或在手机管理器中撤销删除`);}
    const results=[];
    for(const id of selected){try{
      const dir=`/data/adb/modules/${id}`;
      const guard=`[ -d ${shellQuote(dir)} ] && [ "$(readlink -f ${shellQuote(dir)})" = ${shellQuote(dir)} ] || exit 1; `;
      let command;
      if(manager==='magisk'){
        const marker=shellQuote(dir+(action==='remove'?'/remove':'/disable'));
        command=action==='enable'?`rm -f ${marker}`:`[ ! -L ${marker} ] && { [ ! -e ${marker} ] || [ -f ${marker} ]; } && touch ${marker}`;
      }
      else command=[engine.binary,'module',action==='remove'?'uninstall':action,id].map(shellQuote).join(' ');
      const output=await this.root(serial,guard+command,120000);
      const after=parseModuleRecords((await this.root(serial,listScript)).stdout).find(m=>m.id===id);
      if(action==='remove'?(after&&!after.pendingRemoval):!after||after.enabled!==(action==='enable'))throw new Error('管理器未确认模块状态变化');
      results.push({id,status:'success',output:output.stdout});
    }catch(e){results.push({id,status:'failed',message:e.message});}}
    return {serial,manager,action,rebootRequired:true,results};
  }
  async install({serial,manager,zipPath,confirmed=false}){
    if(confirmed!==true)throw new Error('安装 Root 模块需要核对并确认');
    const engine=await this.requireManager(serial,manager),module=await inspectModuleZip(zipPath);
    const remote=`/data/local/tmp/lsadh-module-${randomUUID()}.zip`;
    try{
      await this.adb.execute(['-s',requireSerial(serial),'push',module.file.path,remote],{timeoutMs:10*60_000});
      const size=await this.adb.execute(['-s',serial,'shell',`stat -c %s ${shellQuote(remote)}`],{timeoutMs:15000});
      if(Number(size.stdout.trim())!==module.file.size)throw new Error('模块传输大小校验失败');
      const args=manager==='magisk'?[engine.binary,'--install-module',remote]:[engine.binary,'module','install',remote];
      const result=await this.root(serial,args.map(shellQuote).join(' '),10*60_000);
      if(/(?:^|\n)\s*(?:Error:|!.*(?:failed|failure)|Installation failed)/i.test(`${result.stdout}\n${result.stderr}`))throw new Error(result.stdout||result.stderr||'模块安装失败');
      const active=shellQuote('/data/adb/modules/'+module.id+'/module.prop'),staged=shellQuote('/data/adb/modules_update/'+module.id+'/module.prop');
      const installed=await this.root(serial,`if [ -f ${staged} ]; then head -c 65536 ${staged}; else head -c 65536 ${active}; fi`);
      const actual=parseModuleProperties(installed.stdout);
      if(actual.id!==module.id||actual.versionCode!==module.versionCode||actual.version!==module.version)throw new Error('安装后的模块身份或版本与所选文件不一致');
      return {serial,manager,id:module.id,installed:true,rebootRequired:true,output:result.stdout};
    }finally{await this.adb.execute(['-s',requireSerial(serial),'shell',`rm -f ${shellQuote(remote)}`],{timeoutMs:15000}).catch(()=>{});}
  }
  async openManager({serial,manager}){const engine=await this.requireManager(serial,manager);return this.apps.act({serial,user:0,packages:[engine.packageName],action:'launch'});}
}
