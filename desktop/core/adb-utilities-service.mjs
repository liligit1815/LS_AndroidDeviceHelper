import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {XMLParser,XMLValidator} from 'fast-xml-parser';
import {ADB_KEY_EVENTS, ANDROID_SETTINGS, USB_MODES, SCREEN_ROTATIONS, getAdbUtility} from '../../shared/adb-utilities.js';
import {requireSerial} from './validators.mjs';
import {shellQuote} from './adb-files-service.mjs';
import {parsePackageList, parsePackageDetails} from './adb-apps-service.mjs';
import {parseGetprop} from './parsers.mjs';
import {requireAdbLaunchSuccess} from './adb-service.mjs';

const UPDATER='com.android.updater';
const MIUI_PREFS='/data/data/com.miui.securitycenter/shared_prefs/remote_provider_preferences.xml';
const MIUI_BACKUP='/data/local/lsadh-miui-usb-backup';
const MIUI_PROPERTIES=['persist.security.adbinput','persist.fastboot.enable'];
const failurePattern=/\b(?:permission denied|permission denial|securityexception|not allowed|operation not permitted|not found|unknown command|unknown option|unsupported|failed|failure)\b|(?:^|\n)\s*(?:error(?:\s*\d+)?\s*:|exception|usage:)/i;

function failure(message,code='ADB_UTILITY_FAILED',extra={}) {
  return Object.assign(new Error(message),{code,...extra});
}

export function requireUtilitySuccess(result) {
  const output=`${result?.stdout||''}\n${result?.stderr||''}`.trim();
  if((result?.exitCode!==undefined&&result.exitCode!==0)||failurePattern.test(output)) {
    throw failure(output||'设备命令执行失败','ADB_UTILITY_FAILED',{output});
  }
  return output;
}

export function parseOnePlusDdr(value) {
  const raw=String(value||'').trim();
  const type=raw==='0'?'DDR4':raw==='1'?'DDR5':null;
  return {raw,type,supported:type!==null,message:type?`设备属性报告 ${type}`:raw?`未识别的 DDR 属性：${raw}`:'设备未提供 DDR 类型属性'};
}

// Preserve all unrelated preference bytes; never serialize an entire vendor XML file.
export function updateMiuiUsbPreferences(source) {
  if(typeof source!=='string'||Buffer.byteLength(source,'utf8')>1024*1024||/<!DOCTYPE|<!ENTITY/i.test(source)||XMLValidator.validate(source)!==true) {
    throw failure('安全中心配置不是受支持的 XML 文件','MIUI_CONFIG_UNSUPPORTED');
  }
  const expanded=source.replace(/<map\s*\/>/,'<map>\n</map>');
  if(!/^\s*(?:<\?xml[^?]*\?>\s*)?<map(?:\s[^>]*)?>[\s\S]*<\/map>\s*$/.test(expanded)) {
    throw failure('安全中心配置缺少 map 根节点','MIUI_CONFIG_UNSUPPORTED');
  }
  const parsed=new XMLParser({ignoreAttributes:false,parseAttributeValue:false,processEntities:false}).parse(expanded);
  const directBooleans=parsed.map?.boolean===undefined?[]:Array.isArray(parsed.map.boolean)?parsed.map.boolean:[parsed.map.boolean];
  let output=expanded;
  for(const [key,value] of [['security_adb_install_enable','true'],['permcenter_install_intercept_enabled','false']]) {
    const keyMentions=[...output.matchAll(new RegExp(`\\bname\\s*=\\s*(["'])${key}\\1`,'g'))];
    const elements=[...output.matchAll(/<boolean\b[^>]*\/\s*>/g)].filter(match=>new RegExp(`\\bname\\s*=\\s*(["'])${key}\\1`).test(match[0]));
    if(keyMentions.length>1||elements.length!==keyMentions.length||directBooleans.filter(item=>item?.['@_name']===key).length!==elements.length) throw failure(`安全中心配置项格式不受支持：${key}`,'MIUI_CONFIG_UNSUPPORTED');
    if(elements.length) {
      const element=elements[0];
      if(!/\bvalue\s*=\s*(["'])(?:true|false)\1/.test(element[0])) throw failure(`安全中心配置项无效：${key}`,'MIUI_CONFIG_UNSUPPORTED');
      const replacement=element[0].replace(/(\bvalue\s*=\s*)(["'])(?:true|false)\2/,`$1$2${value}$2`);
      output=output.slice(0,element.index)+replacement+output.slice(element.index+element[0].length);
    } else {
      output=output.replace(/<\/map>\s*$/,`    <boolean name="${key}" value="${value}" />\n</map>\n`);
    }
  }
  if(XMLValidator.validate(output)!==true) throw failure('修改后的安全中心配置校验失败','MIUI_CONFIG_UNSUPPORTED');
  return output;
}

function sha256(value) {return createHash('sha256').update(value).digest('hex');}
function option(items,value,label) {
  const selected=items.find(item=>item.id===value);
  if(!selected)throw failure(`不支持的${label}`,'ADB_UTILITY_ARGUMENT');
  return selected;
}

export class AdbUtilitiesService {
  constructor({adb,sleep=delay}) {
    if(!adb||typeof adb.execute!=='function') throw new Error('缺少 ADB 服务');
    this.adb=adb;
    this.sleep=sleep;
    this.rotationJobs=new Set();
  }

  async command(serial,args,timeoutMs=30_000) {
    const result=await this.adb.execute(['-s',requireSerial(serial),'shell',...args],{timeoutMs});
    requireUtilitySuccess(result);
    return result;
  }

  async root(serial,script) {
    // Stream the program over stdin: preference files can exceed Windows'
    // process command-line limit, and their bytes must never become arguments.
    const result=await this.adb.execute(['-s',requireSerial(serial),'shell',`su -c ${shellQuote('sh -s')}`],{timeoutMs:30_000,stdin:`${script}\n`});
    requireUtilitySuccess(result);
    return result;
  }

  async requireRoot(serial) {
    const uid=(await this.root(serial,'id -u')).stdout?.trim();
    if(uid!=='0') throw failure('ADB Shell 未取得 Root 权限，请先在手机管理器中授权','ADB_ROOT_REQUIRED');
  }

  async properties(serial) {
    return parseGetprop((await this.command(serial,['getprop'])).stdout);
  }

  async requireBrand(serial,brand) {
    const props=await this.properties(serial);
    const names=[props['ro.product.brand'],props['ro.product.manufacturer'],props['ro.product.vendor.brand']].filter(Boolean).join(' ').toLowerCase();
    const matches=brand==='oneplus'?/\boneplus\b/.test(names):/\b(?:xiaomi|redmi|poco)\b/.test(names)&&Boolean(props['ro.miui.ui.version.name']||props['ro.mi.os.version.name']);
    if(!matches)throw failure(brand==='oneplus'?'此功能仅适用于可识别的一加设备':'未检测到受支持的小米 MIUI / HyperOS 系统','ADB_UTILITY_UNSUPPORTED');
    return props;
  }

  async execute({serial,action,value,user,confirmed=false}={}) {
    const operation=getAdbUtility(action);
    if(!operation)throw failure('不支持的 ADB 辅助操作','ADB_UTILITY_ARGUMENT');
    if(operation.confirmation&&confirmed!==true)throw failure('请核对目标设备、操作影响后确认','ADB_UTILITY_CONFIRMATION_REQUIRED');
    // A host server restart is the only operation without a target serial.
    if(action==='repair-adb') {
      if(typeof this.adb.restartServer!=='function')throw failure('当前 ADB 服务不支持重启');
      return {action,scope:'host',...await this.adb.restartServer({confirmed:true}),message:'电脑 ADB 服务已重启，请重新发现设备'};
    }
    const target=requireSerial(serial);
    // Validate all closed-enumeration input before any device interaction.
    const selected=action==='key-event'?option(ADB_KEY_EVENTS,value,'按键'):action==='open-settings'?option(ANDROID_SETTINGS,value,'设置页'):action==='usb-mode'?option(USB_MODES,value,'USB 功能'):action==='screen-rotation'?option(SCREEN_ROTATIONS,value,'旋转偏好'):null;
    if(action==='screen-rotation'&&(!Number.isInteger(user)||user<0||user>2147483647))throw failure('请明确指定有效的 Android 用户编号','ADB_UTILITY_ARGUMENT');
    const props=operation.brand?await this.requireBrand(target,operation.brand):null;
    if(operation.requiresRoot)await this.requireRoot(target);
    const base={serial:target,action};
    if(action==='screen-rotation')return {...base,...await this.setScreenRotation(target,selected.id,user)};
    if(action==='read-ddr')return {...base,...parseOnePlusDdr(props['ro.boot.ddr_type'])};
    if(action==='key-event') {
      const result=await this.command(target,['input','keyevent',String(selected.code)]);
      return {...base,key:selected.id,output:result.stdout,sent:true,message:`已发送${selected.label}；请以手机响应为准`};
    }
    if(action==='open-settings') {
      const result=await this.command(target,['am','start','-W','-a',selected.action]);
      try { requireAdbLaunchSuccess('component',result); }
      catch(error) {
        throw failure('手机没有确认打开设置页，请检查该系统是否提供此页面', 'ADB_SETTINGS_LAUNCH_FAILED', {
          stdout:result.stdout, stderr:result.stderr, output:error.output,
        });
      }
      return {...base,page:selected.id,output:result.stdout,opened:true,message:`已打开${selected.label}`};
    }
    if(action==='usb-mode')return {...base,...await this.setUsbMode(target,selected)};
    if(action==='diag-enable'||action==='diag-disable')return {...base,...await this.setDiagnostic(target,action==='diag-enable')};
    if(action==='updater-freeze'||action==='updater-restore')return {...base,...await this.changeUpdater(target,action==='updater-freeze')};
    if(action==='miui-usb-security')return {...base,...await this.enableMiuiUsb(target,props)};
    if(action==='miui-usb-security-restore')return {...base,...await this.restoreMiuiUsb(target)};
    if(action==='repair-adb-tmp')return {...base,...await this.repairTmp(target)};
    throw failure('未实现的 ADB 辅助操作','ADB_UTILITY_UNSUPPORTED');
  }

  async setScreenRotation(serial,mode,user) {
    const job=`${serial}:${user}`;
    if(this.rotationJobs.has(job))throw failure('该设备用户的旋转设置正在处理','ADB_UTILITY_BUSY');
    this.rotationJobs.add(job);
    const keys=['accelerometer_rotation','user_rotation'];
    // All reads, writes, verification and rollback use the confirmed numeric user.
    const command=async args=>{
      const result=await this.command(serial,args);
      if(result.exitCode!==0||result.stderr?.trim())throw failure('旋转设置命令未正常完成','ADB_ROTATION_COMMAND_FAILED');
      return String(result.stdout??'').trim();
    };
    const read=async()=>{
      const state={};
      for(const key of keys) {
        const text=await command(['settings','--user',String(user),'get','system',key]);
        if(text==='null')state[key]=null;
        else if((key==='accelerometer_rotation'?/^[01]$/:/^[0-3]$/).test(text))state[key]=Number(text);
        else throw failure(`无法可靠读取原始旋转设置：${key}`,'ADB_ROTATION_READ_FAILED');
      }
      return state;
    };
    const write=(key,value)=>command(['settings','--user',String(user),value===null?'delete':'put','system',key,...(value===null?[]:[String(value)])]);
    try {
      const users=await command(['pm','list','users']);
      if(![...users.matchAll(/^\s*UserInfo\{(\d+):[^\r\n}]*\}[^\r\n]*$/gm)].some(match=>Number(match[1])===user))throw failure('指定 Android 用户不存在或无法确认','ADB_UTILITY_UNSUPPORTED');
      const previous=await read();
      let naturalOrientation=null,rotation=null;
      if(mode!=='auto') {
        const dimensions=await command(['wm','size']);
        const size=dimensions.match(/^\s*Physical size:\s*(\d+)x(\d+)\s*$/m);
        if(!size||!size.slice(1).every(v=>Number.isSafeInteger(Number(v))&&Number(v)>0&&Number(v)<=65535)||size[1]===size[2])throw failure('无法确认屏幕自然方向，未修改旋转设置','ADB_ROTATION_ORIENTATION_UNKNOWN');
        naturalOrientation=Number(size[1])<Number(size[2])?'portrait':'landscape';
        rotation=mode===naturalOrientation?0:1;
      }
      const requested={...previous,accelerometer_rotation:mode==='auto'?1:0,...(rotation===null?{}:{user_rotation:rotation})};
      const attempted=[];
      try {
        for(const key of keys) if(requested[key]!==previous[key]) {attempted.push(key);await write(key,requested[key]);}
        const observed=await read();
        if(keys.some(key=>observed[key]!==requested[key]))throw failure('旋转设置回读与请求不符','ADB_UTILITY_VERIFY_FAILED');
        return {mode,user,previous,requested,observed,naturalOrientation,verified:true,verification:'settings-only',
          message:`用户 ${user} 的旋转设置已回读确认；应用或系统策略仍可能覆盖方向偏好`};
      } catch(error) {
        const rollback={attempted:attempted.length>0,verified:false,errors:[],observed:null};
        for(const key of [...attempted].reverse())try{await write(key,previous[key]);}catch(restoreError){rollback.errors.push({key,message:restoreError.message});}
        try {rollback.observed=await read();rollback.verified=keys.every(key=>rollback.observed[key]===previous[key]);}
        catch(readError){rollback.errors.push({key:'verification',message:readError.message});}
        throw failure(`旋转设置未完成：${error.message}。${rollback.verified?'已回读确认原值恢复':'无法确认原值完整恢复，请在手机显示设置中检查'}（用户 ${user}）。`,
          'ADB_ROTATION_FAILED',{serial,user,mode,previous,requested,rollback});
      }
    } finally {this.rotationJobs.delete(job);}
  }

  async verifyUsb(serial,expected) {
    // Device functions can change asynchronously. Do not report success merely
    // because setprop/svc returned zero, and do not interpret disconnection as success.
    let current='';
    for(let attempt=0;attempt<3;attempt++) {
      if(attempt)await this.sleep(500);
      current=(await this.command(serial,['getprop','sys.usb.state'])).stdout.trim();
      const functions=current.split(',').map(x=>x.trim()).filter(Boolean);
      const actual=functions.filter(x=>x!=='adb'&&x!=='none');
      const wanted=expected.filter(x=>x!=='adb');
      if(current&&actual.length===wanted.length&&wanted.every(x=>actual.includes(x))&&(!expected.includes('adb')||functions.includes('adb')))return current;
    }
    throw failure(`USB 请求已发送，但设备尚未确认目标功能（当前：${current||'未知'}）。请重新发现设备后检查。`,'ADB_UTILITY_VERIFY_FAILED',{requested:true,current});
  }

  async setUsbMode(serial,selected) {
    const args=['svc','usb','setFunctions'];
    if(selected.functions)args.push(selected.functions);
    await this.command(serial,args);
    const state=await this.verifyUsb(serial,selected.functions?[selected.functions]:[]);
    return {mode:selected.id,state,verified:true,message:`设备已确认 ${selected.label}`};
  }

  async setDiagnostic(serial,enabled) {
    const functions=enabled?'diag,adb':'mtp,adb';
    await this.root(serial,`setprop sys.usb.config ${functions}`);
    const state=await this.verifyUsb(serial,functions.split(','));
    return {enabled,state,verified:true,message:enabled?'设备已确认 DIAG + ADB；电脑驱动和诊断通信仍需单独验证':'设备已确认 MTP + ADB，诊断接口已关闭'};
  }

  async changeUpdater(serial,freeze) {
    const known=parsePackageList((await this.command(serial,['pm','list','packages','-s','-u',UPDATER])).stdout);
    if(!known.includes(UPDATER))throw failure('系统中不存在可恢复的小米更新器','ADB_UTILITY_UNSUPPORTED');
    let output;
    if(freeze) {
      output=requireUtilitySuccess(await this.command(serial,['pm','uninstall','-k','--user','0',UPDATER]));
      if(!/^Success\s*$/m.test(output))throw failure('设备没有确认更新器移除成功');
    } else {
      output=requireUtilitySuccess(await this.command(serial,['cmd','package','install-existing','--user','0',UPDATER]));
      if(!/^Success\s*$|Package com\.android\.updater installed for user: 0/m.test(output))throw failure('设备没有确认更新器恢复成功');
      const enabled=await this.command(serial,['pm','enable','--user','0',UPDATER]);
      if(!/new state: enabled\s*$/.test(enabled.stdout.trim()))throw failure('更新器已安装，但设备没有确认启用成功');
    }
    const dump=(await this.command(serial,['dumpsys','package',UPDATER])).stdout;
    if(!/^\s*User 0:.*\binstalled=(?:true|false)\b/m.test(dump))throw failure('未能读取更新器主用户安装状态','ADB_UTILITY_VERIFY_FAILED',{requested:true});
    const detail=parsePackageDetails(dump,0);
    if(freeze?detail.installed:!detail.installed||detail.enabled!==true)throw failure('更新器命令已执行，但主用户状态校验未通过','ADB_UTILITY_VERIFY_FAILED',{requested:true});
    return {packageName:UPDATER,user:0,frozen:freeze,verified:true,output,message:freeze?'主用户的系统更新器已冻结；应用数据保留':'主用户的系统更新器已恢复并启用'};
  }

  async readMiuiPreferences(serial) {
    const script=`[ -f ${shellQuote(MIUI_PREFS)} ] && [ ! -L ${shellQuote(MIUI_PREFS)} ] || { echo 'Unsupported security preferences' >&2; exit 1; }; head -c 1048577 ${shellQuote(MIUI_PREFS)}`;
    return (await this.root(serial,script)).stdout;
  }

  async enableMiuiUsb(serial,props) {
    const original=await this.readMiuiPreferences(serial);
    const updated=updateMiuiUsbPreferences(original);
    const propertyValues=MIUI_PROPERTIES.map(key=>String(props[key]||''));
    if(propertyValues.some(value=>value.length>128||/[\r\n\0]/.test(value)))throw failure('现有调试属性无效');
    // Only encoded XML, hashes and shell-quoted device properties enter this fixed
    // script. Existing backups are never overwritten by repeated enable requests.
    const script=[
      'set -e',`source=${shellQuote(MIUI_PREFS)}`,`backup=${shellQuote(MIUI_BACKUP)}`,
      '[ ! -e "$backup" ] && [ ! -L "$backup" ] || { echo "Existing backup: restore before enabling again" >&2; exit 1; }',
      'am force-stop com.miui.securitycenter',
      `[ "$(sha256sum "$source" | cut -d ' ' -f 1)" = ${shellQuote(sha256(original))} ] || { echo 'Security preferences changed; retry' >&2; exit 1; }`,
      'umask 077', 'mkdir "$backup"', 'chmod 700 "$backup"',
      'cp -p "$source" "$backup/preferences.xml"',
      ...propertyValues.map((value,index)=>`printf '%s' ${shellQuote(value)} > "$backup/property-${index}"`),
      'printf lsadh-miui-usb-v1 > "$backup/format"',
      `printf '%s' ${shellQuote(Buffer.from(updated).toString('base64'))} | base64 -d > "$source"`,
      `[ "$(sha256sum "$source" | cut -d ' ' -f 1)" = ${shellQuote(sha256(updated))} ] || { echo 'Security preferences write verification failed' >&2; exit 1; }`,
      ...MIUI_PROPERTIES.map(key=>`setprop ${key} 1`),
      ...MIUI_PROPERTIES.map(key=>`[ "$(getprop ${key})" = 1 ] || { echo 'Property verification failed: ${key}' >&2; exit 1; }`),
      'echo LSADH_MIUI_USB_CONFIGURED',
    ].join('\n');
    try {
      const result=await this.root(serial,script);
      if(!/^LSADH_MIUI_USB_CONFIGURED\s*$/m.test(result.stdout))throw failure('未收到完整 USB 安全设置修改结果');
      return {configured:true,verified:true,rebootRequired:true,backupPath:MIUI_BACKUP,message:'USB 调试和安装配置已写入并校验；请手动重启手机后验证系统行为'};
    } catch(error) {
      error.message=`小米 USB 安全设置未完成：${error.message}。若已创建备份，请使用恢复小米 USB 安全设置检查并还原。`;
      error.backupPath=MIUI_BACKUP;
      throw error;
    }
  }

  async restoreMiuiUsb(serial) {
    const script=[
      'set -e',`source=${shellQuote(MIUI_PREFS)}`,`backup=${shellQuote(MIUI_BACKUP)}`,
      '[ -d "$backup" ] && [ ! -L "$backup" ] && [ "$(stat -c %u "$backup")" = 0 ] && [ "$(stat -c %a "$backup")" = 700 ] || { echo "Invalid backup directory" >&2; exit 1; }',
      'for name in format preferences.xml property-0 property-1; do [ -f "$backup/$name" ] && [ ! -L "$backup/$name" ] || { echo "Incomplete backup" >&2; exit 1; }; done',
      '[ "$(cat "$backup/format")" = lsadh-miui-usb-v1 ] || { echo "Invalid backup format" >&2; exit 1; }',
      '[ -f "$source" ] && [ ! -L "$source" ] || { echo "Invalid preferences path" >&2; exit 1; }',
      'am force-stop com.miui.securitycenter',
      'cat "$backup/preferences.xml" > "$source"',
      '[ "$(sha256sum "$source" | cut -d " " -f 1)" = "$(sha256sum "$backup/preferences.xml" | cut -d " " -f 1)" ] || { echo "Preferences restore verification failed" >&2; exit 1; }',
      ...MIUI_PROPERTIES.flatMap((key,index)=>[`value=$(cat "$backup/property-${index}")`,`setprop ${key} "$value"`,`[ "$(getprop ${key})" = "$value" ] || { echo "Property restore verification failed" >&2; exit 1; }`]),
      'rm "$backup/format" "$backup/preferences.xml" "$backup/property-0" "$backup/property-1"', 'rmdir "$backup"',
      'echo LSADH_MIUI_USB_RESTORED',
    ].join('\n');
    const result=await this.root(serial,script);
    if(!/^LSADH_MIUI_USB_RESTORED\s*$/m.test(result.stdout))throw failure('未收到完整 USB 安全设置恢复结果');
    return {restored:true,verified:true,rebootRequired:true,message:'已还原原始配置和调试属性；请手动重启手机后验证'};
  }

  async repairTmp(serial) {
    const script=String.raw`set -e
target=/data/local/tmp
[ ! -L "$target" ] || { echo 'Unsafe temporary directory link' >&2; exit 1; }
mkdir -p "$target"
[ "$(readlink -f "$target")" = "$target" ] || { echo 'Unsafe temporary directory path' >&2; exit 1; }
chown 2000:2000 "$target"
chmod 771 "$target"
restorecon "$target"
[ "$(stat -c %u "$target")" = 2000 ] && [ "$(stat -c %g "$target")" = 2000 ] && [ "$(stat -c %a "$target")" = 771 ] || { echo 'Directory permission verification failed' >&2; exit 1; }
ls -Zd "$target"
echo LSADH_TMP_REPAIRED`;
    const result=await this.root(serial,script);
    if(!/^LSADH_TMP_REPAIRED\s*$/m.test(result.stdout)||!result.stdout.includes('u:object_r:shell_data_file:s0'))throw failure('设备临时目录已处理，但 SELinux 标签或权限未通过校验','ADB_UTILITY_VERIFY_FAILED',{requested:true});
    return {verified:true,output:result.stdout,message:'临时目录权限和 SELinux 标签已验证；请重新尝试原先失败的操作'};
  }
}
