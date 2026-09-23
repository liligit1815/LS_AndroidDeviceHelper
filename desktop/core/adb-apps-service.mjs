import {requireSerial} from './validators.mjs';
import {requireAdbLaunchSuccess} from './adb-service.mjs';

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
  async act({serial,user=0,packages,action,confirmed=false}) {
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
      if(app.system&&['disable','clear','uninstall'].includes(action))throw new Error(`系统应用不开放此操作：${id}`);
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
