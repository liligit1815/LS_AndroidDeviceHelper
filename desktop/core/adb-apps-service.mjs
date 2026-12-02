import path from 'node:path';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdtemp,realpath,lstat,writeFile,unlink,rmdir} from 'node:fs/promises';
import {requireSerial,requireWritableDirectory} from './validators.mjs';
import {requireAdbLaunchSuccess} from './adb-service.mjs';
import {shellQuote,requireWindowsFilename} from './adb-files-service.mjs';

export function requireUser(value=0) {
  const user=String(value);
  if(!/^\d{1,6}$/.test(user))throw new Error('用户空间无效');
  return user;
}
export function requireAppId(value) {
  if(typeof value!=='string'||!/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*$/.test(value)) throw new Error('应用包名无效');
  return value;
}
export function parsePackageList(text) {
  const names=[];
  for(const line of String(text).split(/\r?\n/).map(s=>s.trim()).filter(Boolean)) {
    if(!line.startsWith('package:')) throw new Error(`读取应用列表失败：${line}`);
    names.push(requireAppId(line.slice(8)));
  }
  return [...new Set(names)];
}
export function parsePackageDetails(text,user) {
  const source=String(text);
  const versionName=source.match(/^\s*versionName=([^\r\n]+)/m)?.[1]?.trim()||null;
  const versionCode=source.match(/^\s*versionCode=(\d+)/m)?.[1]||null;
  const userLine=source.match(new RegExp(`^\\s*User ${requireUser(user)}:([^\\r\\n]*)`,'m'))?.[1]||'';
  const state=userLine.match(/\benabled=(\d+)/)?.[1];
  return {versionName,versionCode,installed:/\binstalled=true\b/.test(userLine),enabled:state===undefined?null:!['2','3','4'].includes(state),stopped:/\bstopped=true\b/.test(userLine)};
}
function checkCommand(result) {
  const text=`${result.stdout||''}\n${result.stderr||''}`;
  if(/(?:^|\n)\s*(?:Error:|Failure\s*\[|Exception|SecurityException)|Permission Denial|not allowed/i.test(text)) throw new Error(text.trim());
  return text.trim();
}

export function requireInstalledApkPath(value) {
  if(typeof value!=='string'||value.length>4096||!/^\/[A-Za-z0-9_+~=.\/-]+\.apk$/.test(value)||value.includes('//')||value.split('/').some(part=>part==='.'||part==='..'))throw new Error('已安装 APK 路径无效');
  if(!/^\/(?:data\/(?:app|app-private)\/|(?:system|system_ext|product|vendor|odm|oem|apex)\/|mnt\/expand\/[A-Za-z0-9-]+\/app\/)/.test(value))throw new Error('APK 路径不在可信安装目录');
  requireWindowsFilename(path.posix.basename(value));
  return value;
}

export function parseInstalledApkPaths(output) {
  const lines=String(output||'').split(/\r?\n/).filter(line=>line.trim());
  if(!lines.length||lines.length>512)throw new Error('设备没有返回有效的 APK 文件列表');
  const paths=lines.map(line=>{
    if(!line.startsWith('package:'))throw new Error(`APK 路径查询失败：${line}`);
    return requireInstalledApkPath(line.slice(8));
  });
  if(new Set(paths).size!==paths.length)throw new Error('设备返回了重复的 APK 路径');
  if(new Set(paths.map(value=>path.posix.basename(value).toLowerCase())).size!==paths.length)throw new Error('APK 文件名冲突，无法保持原始文件名导出');
  const base=paths.find(value=>path.posix.basename(value)==='base.apk')||paths[0];
  return [base,...paths.filter(value=>value!==base)];
}

export function parseApkSnapshot(output) {
  const fields=String(output||'').split('\0');
  if(fields.length!==4||fields[3]!==''||!/^\d+\|\d+\|\d+$/.test(fields[1])||!/^[0-9a-f]{64}$/.test(fields[2]))throw new Error('APK 文件校验信息不完整');
  const resolvedPath=requireInstalledApkPath(fields[0]),[size,modifiedAt,inode]=fields[1].split('|');
  if(!Number.isSafeInteger(Number(size))||Number(size)<1)throw new Error('APK 文件大小无效');
  return {resolvedPath,size:Number(size),modifiedAt,inode,sha256:fields[2]};
}

async function localSha256(file) {
  const digest=createHash('sha256');
  for await(const data of createReadStream(file))digest.update(data);
  return digest.digest('hex');
}

export class AdbAppsService {
  constructor({adb,apk}) {this.adb=adb;this.apk=apk;}
  async command(serial,args,timeoutMs=30_000) {
    const result=await this.adb.execute(['-s',requireSerial(serial),'shell',...args],{timeoutMs});
    checkCommand(result);return result;
  }
  async list({serial,user=0}) {
    const userId=requireUser(user);
    const [all,system,disabled]=await Promise.all([[],['-s'],['-d']].map(flags=>this.command(serial,['cmd','package','list','packages','--user',userId,...flags])));
    const systems=new Set(parsePackageList(system.stdout)),off=new Set(parsePackageList(disabled.stdout));
    return {serial,user:Number(userId),apps:parsePackageList(all.stdout).map(id=>({id,name:null,system:systems.has(id),enabled:!off.has(id),versionName:null,size:null,metadataStatus:'not-loaded'}))};
  }
  async detail({serial,user=0,packageName}) {
    const userId=requireUser(user),id=requireAppId(packageName);
    const list=await this.list({serial,user:userId}),entry=list.apps.find(a=>a.id===id);
    if(!entry)throw new Error('当前用户未安装此应用');
    const dump=await this.command(serial,['dumpsys','package',id]);
    const details=parsePackageDetails(dump.stdout,userId);
    const installed=await this.apk.inspectInstalled({serial,packageName:id,user:userId,includeMetadata:true});
    return {...entry,...details,name:installed.metadata?.appName||null,icon:installed.metadata?.icon||null,size:installed.metadata?.fileSize??null,sizeKind:'base-apk',metadataStatus:installed.metadata?'available':'unavailable',metadataError:installed.signatureError||null,signature:installed.signature||null,user:Number(userId),serial};
  }
  async apkSnapshot(serial,remotePath,signal) {
    const source=requireInstalledApkPath(remotePath);
    const script=`set -e; source=${shellQuote(source)}; [ -f "$source" ] && [ -r "$source" ] && [ ! -L "$source" ] || { echo 'APK is not a regular readable file' >&2; exit 1; }; resolved=$(readlink -f "$source"); case "$resolved" in /data/app/*|/data/app-private/*|/system/*|/system_ext/*|/product/*|/vendor/*|/odm/*|/oem/*|/apex/*|/mnt/expand/*/app/*) ;; *) echo 'APK outside trusted installation paths' >&2; exit 1;; esac; meta=$(stat -c '%s|%Y|%i' "$resolved"); hash=$(sha256sum "$resolved"); hash=\${hash%% *}; printf '%s\\0%s\\0%s\\0' "$resolved" "$meta" "$hash"`;
    const result=await this.adb.execute(['-s',requireSerial(serial),'shell',`sh -c ${shellQuote(script)}`],{timeoutMs:120_000,signal});
    checkCommand(result);
    return parseApkSnapshot(result.stdout);
  }
  async exportApks({serial,packages,user=0,destination,signal,onProgress}) {
    const target=requireSerial(serial),userId=requireUser(user);
    if(!Array.isArray(packages)||!packages.length||packages.length>500)throw new Error('请选择有效的应用列表');
    const ids=[...new Set(packages.map(requireAppId))];
    const root=await realpath(await requireWritableDirectory(destination));
    const installed=parsePackageList((await this.command(target,['pm','list','packages','--user',userId])).stdout);
    for(const id of ids)if(!installed.includes(id))throw new Error(`当前用户未安装 ${id}`);
    const results=[];
    for(const id of ids) {
      if(signal?.aborted)break;
      let outputDirectory;
      const ownedFiles=new Set();
      try {
        const dump=(await this.command(target,['dumpsys','package',id])).stdout;
        const details=parsePackageDetails(dump,userId);
        if(!details.installed)throw new Error('所选用户的应用安装状态已发生变化');
        const remotePaths=parseInstalledApkPaths((await this.command(target,['pm','path','--user',userId,id])).stdout);
        outputDirectory=await mkdtemp(path.join(root,`${id}-`));
        const validateOutput=async()=>{
          const info=await lstat(outputDirectory);
          if(info.isSymbolicLink()||!info.isDirectory()||await realpath(outputDirectory)!==outputDirectory||path.dirname(outputDirectory)!==root)throw new Error('APK 输出目录发生变化');
        };
        const files=[];
        for(const [index,remotePath] of remotePaths.entries()) {
          if(signal?.aborted)throw new Error('导出已取消');
          await validateOutput();
          const before=await this.apkSnapshot(target,remotePath,signal);
          const name=requireWindowsFilename(path.posix.basename(remotePath));
          const temporary=path.join(outputDirectory,`.${name}.part`),finalPath=path.join(outputDirectory,name);
          await writeFile(temporary,'',{flag:'wx'});
          ownedFiles.add(temporary);
          const pulled=await this.adb.execute(['-s',target,'pull',before.resolvedPath,temporary],{timeoutMs:60*60_000,signal});
          checkCommand(pulled);
          const info=await lstat(temporary);
          if(info.isSymbolicLink()||!info.isFile()||info.size!==before.size||await localSha256(temporary)!==before.sha256)throw new Error(`APK 文件校验失败：${name}`);
          const after=await this.apkSnapshot(target,remotePath,signal);
          if(JSON.stringify(before)!==JSON.stringify(after))throw new Error(`应用在导出期间发生变化：${name}`);
          await validateOutput();
          // The directory is newly created for this export; never replace a file.
          const {link}=await import('node:fs/promises');
          await link(temporary,finalPath);ownedFiles.add(finalPath);await unlink(temporary);ownedFiles.delete(temporary);
          files.push({name,role:index===0?'base':'split',sourcePath:remotePath,...before});
          onProgress?.({packageName:id,completed:files.length,total:remotePaths.length});
        }
        const finalPaths=parseInstalledApkPaths((await this.command(target,['pm','path','--user',userId,id])).stdout);
        const finalDetails=parsePackageDetails((await this.command(target,['dumpsys','package',id])).stdout,userId);
        if(JSON.stringify(finalPaths)!==JSON.stringify(remotePaths)||!finalDetails.installed||finalDetails.versionName!==details.versionName||finalDetails.versionCode!==details.versionCode)throw new Error('应用在导出期间更新，未发布本次结果');
        await validateOutput();
        const manifest={schemaVersion:1,tool:'LS_AndroidDeviceHelper',exportedAt:new Date().toISOString(),serial:target,user:Number(userId),packageName:id,versionName:details.versionName,versionCode:details.versionCode,files};
        const manifestPath=path.join(outputDirectory,'manifest.json');
        await writeFile(manifestPath,JSON.stringify(manifest,null,2)+'\n',{encoding:'utf8',flag:'wx'});ownedFiles.add(manifestPath);
        results.push({packageName:id,status:'success',destination:outputDirectory,manifestPath,files:files.length,bytes:files.reduce((sum,file)=>sum+file.size,0)});
        outputDirectory=null;
      } catch(error) {
        results.push({packageName:id,status:signal?.aborted?'cancelled':'failed',message:error.message});
      } finally {
        if(outputDirectory) {
          // Delete only files created by this attempt. Unknown entries are preserved.
          const safe=await realpath(outputDirectory).then(value=>value===outputDirectory&&path.dirname(value)===root).catch(()=>false);
          if(safe) {
            for(const file of ownedFiles)await unlink(file).catch(()=>{});
            await rmdir(outputDirectory).catch(()=>{});
          }
        }
      }
    }
    return {serial:target,user:Number(userId),results,cancelled:Boolean(signal?.aborted)};
  }
  async act({serial,user=0,packages,action,confirmed=false,allowSystemApps=false}) {
    const userId=requireUser(user);
    if(!['launch','stop','enable','disable','clear','uninstall'].includes(action))throw new Error('不支持的应用操作');
    if(!Array.isArray(packages)||!packages.length||packages.length>500)throw new Error('请选择有效的应用列表');
    const ids=[...new Set(packages.map(requireAppId))];
    if(action==='launch'&&ids.length!==1)throw new Error('每次只能启动一个应用');
    if(['disable','clear','uninstall'].includes(action)&&confirmed!==true)throw new Error('此应用操作需要确认');
    const current=await this.list({serial,user:userId});
    // Preflight the entire selection before changing any package.
    for(const id of ids) {
      const app=current.apps.find(a=>a.id===id);
      if(!app)throw new Error(`当前用户未安装 ${id}`);
      if(app.system&&['disable','clear','uninstall'].includes(action)&&(allowSystemApps!==true||confirmed!==true))throw new Error(`系统应用需要额外授权后才能操作：${id}`);
      if(action==='launch'&&!app.enabled)throw new Error('请先启用应用');
    }
    const results=[];
    for(const id of ids) {
      try {
        let result;
        if(action==='launch') {
          const resolved=await this.command(serial,['cmd','package','resolve-activity','--brief','--user',userId,'-a','android.intent.action.MAIN','-c','android.intent.category.LAUNCHER',id]);
          const component=resolved.stdout.trim().split(/\r?\n/).find(s=>/^[\w.]+\/[\w.$]+$/.test(s));
          if(!component||component.split('/')[0]!==id)throw new Error('此应用没有可启动的桌面入口');
          result=await this.command(serial,['am','start','-W','--user',userId,'-n',component]);
          requireAdbLaunchSuccess('component',result);
        } else {
          const commands={stop:['am','force-stop','--user',userId,id],enable:['pm','enable','--user',userId,id],disable:['pm','disable-user','--user',userId,id],clear:['pm','clear','--user',userId,id],uninstall:['pm','uninstall','--user',userId,id]};
          result=await this.command(serial,commands[action],120_000);
          if(['clear','uninstall'].includes(action)&&!/^Success\s*$/m.test(result.stdout))throw new Error(result.stdout||'设备未确认操作成功');
          if(['enable','disable'].includes(action)) {
            const expected=action==='enable'?'enabled':'disabled-user';
            if(!result.stdout.includes(`new state: ${expected}`))throw new Error(result.stdout||'设备未确认应用状态');
          }
        }
        results.push({packageName:id,status:'success',output:result.stdout});
      }catch(error){results.push({packageName:id,status:'failed',message:error.message});}
    }
    return {serial,user:Number(userId),action,results};
  }
}
