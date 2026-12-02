import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {lstat,stat,realpath,mkdir,rename,unlink} from 'node:fs/promises';
import {requireSerial,requireReadableFile,requireWritableDirectory} from './validators.mjs';

export function shellQuote(value) {
  const text=String(value);
  if(text.includes('\0')) throw new Error('参数包含无效字符');
  return `'${text.replaceAll("'", "'\\''")}'`;
}

export function devicePath(value,{allowRoot=true}={}) {
  if(typeof value!=='string'||!value.startsWith('/')||/[\0\r\n]/.test(value)) throw new Error('设备路径无效');
  if(value.split('/').includes('..')) throw new Error('设备路径不能包含上级目录跳转');
  const normalized=path.posix.normalize(value).replace(/\/$/,'');
  if(normalized!=='/sdcard'&&!normalized.startsWith('/sdcard/')) throw new Error('文件管理仅操作内部共享存储 /sdcard');
  if(!allowRoot&&normalized==='/sdcard') throw new Error('不能修改内部共享存储根目录');
  return normalized;
}

export function requireDeviceFilename(value) {
  if(typeof value!=='string'||!value||/[\/\0\r\n]/.test(value)||['.','..'].includes(value)) throw new Error('文件名称无效');
  return value;
}

export function requireWindowsFilename(value) {
  requireDeviceFilename(value);
  if(/[\\<>:"|?*\x00-\x1f]/.test(value)||/[ .]$/.test(value)||/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(value)) {
    throw new Error(`文件名不能保存到 Windows：${value}`);
  }
  return value;
}

export function resolveFileConflict(name,names,decision,{caseInsensitive=false}={}) {
  if(!['rename','replace','skip'].includes(decision)) throw new Error('同名文件处理方式无效');
  requireDeviceFilename(name);
  const existing=new Set(names.map(n=>caseInsensitive?n.toLowerCase():n));
  const exists=n=>existing.has(caseInsensitive?n.toLowerCase():n);
  if(!exists(name)) return {name,action:'create'};
  if(decision!=='rename') return {name,action:decision};
  const dot=name.lastIndexOf('.'), base=dot>0?name.slice(0,dot):name, extension=dot>0?name.slice(dot):'';
  let index=1, candidate;
  do {candidate=`${base} (${index++})${extension}`;} while(exists(candidate));
  return {name:candidate,action:'create'};
}

export function parseDirectoryRecords(output,directory) {
  if(!output) return [];
  const tokens=output.split('\0');
  if(tokens.pop()!==''||tokens.length%2) throw new Error('设备目录结果不完整，无法安全读取');
  const entries=[];
  for(let i=0;i<tokens.length;i+=2) {
    const match=/^([0-9a-f]+)\|([0-9]+)\|([0-9]+)$/i.exec(tokens[i]);
    const name=requireDeviceFilename(tokens[i+1]);
    if(!match) throw new Error('设备目录元数据无效');
    const mode=Number.parseInt(match[1],16)&0xf000;
    const bytes=Number(match[2]), seconds=Number(match[3]);
    if(!Number.isSafeInteger(bytes)||!Number.isSafeInteger(seconds)) throw new Error('文件元数据超出可用范围');
    entries.push({name,path:`${directory}/${name}`,type:mode===0x4000?'folder':mode===0xa000?'symlink':mode===0x8000?'file':'other',size:bytes,modifiedAt:new Date(seconds*1000).toISOString()});
  }
  return entries;
}

function guard(directory) {
  // Resolve both the root and operation path on Android to reject symlink escapes.
  return `root=$(readlink -f /sdcard) || exit 71; resolved=$(readlink -f ${shellQuote(directory)}) || exit 72; [ -n "$root" ] && [ -n "$resolved" ] || exit 72; case "$resolved" in "$root"|"$root"/*) ;; *) echo 'Path outside shared storage' >&2; exit 73;; esac; `;
}

const safeTreeScript=String.raw`
safe_tree() {
  [ ! -L "$1" ] || { echo 'Symbolic links are not supported' >&2; return 1; }
  if [ -f "$1" ]; then return 0; fi
  [ -d "$1" ] || { echo 'Special files are not supported' >&2; return 1; }
  [ -r "$1" ] && [ -x "$1" ] || return 1
  for entry in "$1"/* "$1"/.[!.]* "$1"/..?*; do
    [ -e "$entry" ] || [ -L "$entry" ] || continue
    safe_tree "$entry" || return 1
  done
}
same_tree() {
  [ ! -L "$1" ] && [ ! -L "$2" ] || return 1
  if [ -f "$1" ]; then
    [ -f "$2" ] || return 1
    [ "$(stat -c %s "$1")" = "$(stat -c %s "$2")" ] || return 1
    first=$(sha256sum "$1") || return 1
    second=$(sha256sum "$2") || return 1
    [ "\${first%% *}" = "\${second%% *}" ] || return 1
  else
    [ -d "$1" ] && [ -d "$2" ] || return 1
    for entry in "$1"/* "$1"/.[!.]* "$1"/..?*; do
      [ -e "$entry" ] || [ -L "$entry" ] || continue
      same_tree "$entry" "$2/\${entry##*/}" || return 1
    done
    for entry in "$2"/* "$2"/.[!.]* "$2"/..?*; do
      [ -e "$entry" ] || [ -L "$entry" ] || continue
      [ -e "$1/\${entry##*/}" ] || return 1
    done
  fi
}
`.replaceAll('\\$','$');

function requireFileOperationSuccess(result) {
  const output=`${result?.stdout||''}\n${result?.stderr||''}`;
  if(result?.exitCode!==undefined&&result.exitCode!==0||/permission denied|permission denial|not permitted|(?:^|\n)\s*(?:error:|failure|exception)|\bfailed\b/i.test(output)||!/^LSADH_FILE_OPERATION_OK\s*$/m.test(result?.stdout||''))throw new Error(`文件操作未通过验证：${output.trim()||'设备未返回完成结果'}`);
}

export function buildFileOperationScript({action,source,directory,name,replace=false,content='',temporaryId=randomUUID()}) {
  if(!['rename','copy','move','create-text'].includes(action))throw new Error('不支持的文件操作');
  const dir=devicePath(directory),leaf=requireDeviceFilename(name);
  if(!/^[a-f0-9-]{36}$/.test(temporaryId))throw new Error('临时文件标识无效');
  const lines=['set -e',safeTreeScript,guard(dir),'[ -d "$resolved" ] && [ -w "$resolved" ] || exit 1','parent="$resolved"',`target="$parent"/${shellQuote(leaf)}`];
  if(action!=='create-text') {
    const sourcePath=devicePath(source,{allowRoot:false});
    lines.push(`[ ! -L ${shellQuote(sourcePath)} ] || { echo 'Source is a symbolic link' >&2; exit 1; }`,guard(sourcePath),'source="$resolved"',
      '[ "$source" != "$root" ] && [ "$source" != "$target" ] || { echo "Source and destination are identical" >&2; exit 1; }',
      'case "$target/" in "$source/"*) echo "Destination is inside source" >&2; exit 1;; esac',
      'safe_tree "$source"');
  }
  lines.push('[ ! -L "$target" ] && [ ! -d "$target" ] || { echo "Destination is a directory or link" >&2; exit 1; }');
  if(replace) {
    lines.push('[ ! -e "$target" ] || [ -f "$target" ] || exit 1');
    if(action!=='create-text')lines.push('[ ! -d "$source" ] || { echo "Directory replacement is not supported" >&2; exit 1; }');
  } else lines.push('[ ! -e "$target" ] || { echo "Destination changed" >&2; exit 1; }');
  if(action==='copy'||action==='create-text') {
    lines.push(`work="$parent/.androiddevicehelper-${temporaryId}.work"`,'owned_work=0',
      'cleanup() { if [ "$owned_work" = 1 ] && [ ! -L "$work" ] && [ "$(readlink -f "$work")" = "$work" ]; then rm -rf "$work"; fi; }',
      'trap cleanup EXIT', 'mkdir "$work"','owned_work=1','temp="$work/payload"');
    if(action==='copy') {
      lines.push('cp -R "$source" "$temp"','safe_tree "$temp"','same_tree "$source" "$temp" || { echo "Copy verification failed" >&2; exit 1; }');
    } else {
      if(typeof content!=='string'||content.includes('\0')||Buffer.byteLength(content)>1024*1024)throw new Error('文本内容必须为不超过 1 MiB 的有效文本');
      const bytes=Buffer.from(content,'utf8'),hash=createHash('sha256').update(bytes).digest('hex');
      lines.push(`printf '%s' ${shellQuote(bytes.toString('base64'))} | base64 -d > "$temp"`,
        `[ "$(stat -c %s "$temp")" = ${bytes.length} ] || exit 1`,
        `actual=$(sha256sum "$temp"); [ "\${actual%% *}" = ${shellQuote(hash)} ] || { echo 'Text verification failed' >&2; exit 1; }`);
    }
    lines.push('[ ! -L "$target" ] && [ ! -d "$target" ] || exit 1',`mv -T ${replace?'-f':'-n'} "$temp" "$target"`,
      '[ ! -e "$temp" ] && [ ! -L "$temp" ] || { echo "Destination changed" >&2; exit 1; }');
  } else {
    lines.push(`mv -T ${replace?'-f':'-n'} "$source" "$target"`,
      '[ ! -e "$source" ] && [ ! -L "$source" ] || { echo "Move did not complete" >&2; exit 1; }');
  }
  lines.push('safe_tree "$target"','echo LSADH_FILE_OPERATION_OK');
  return lines.join('\n');
}

export class AdbFilesService {
  constructor({adb}) {this.adb=adb;}
  async shell(serial,script,options={}) {
    return this.adb.execute(['-s',requireSerial(serial),'shell',`sh -c ${shellQuote(script)}`],{timeoutMs:30_000,...options});
  }
  async list({serial,directory='/sdcard',signal}) {
    const dir=devicePath(directory);
    const result=await this.shell(serial,guard(dir)+`[ -d "$resolved" ] && [ -r "$resolved" ] && [ -x "$resolved" ] || { echo 'Directory unavailable or permission denied' >&2; exit 74; }; for item in ${shellQuote(dir)}/* ${shellQuote(dir)}/.[!.]* ${shellQuote(dir)}/..?*; do [ -e "$item" ] || [ -L "$item" ] || continue; meta=$(stat -c '%f|%s|%Y' "$item") || exit 75; printf '%s\\0%s\\0' "$meta" "\${item##*/}"; done`,{signal});
    return {directory:dir,entries:parseDirectoryRecords(result.stdout,dir)};
  }
  async mkdir({serial,directory,name}) {
    const parent=devicePath(directory), leaf=requireDeviceFilename(name), target=`${parent}/${leaf}`;
    await this.shell(serial,guard(parent)+`[ -d "$resolved" ] || exit 74; mkdir ${shellQuote(target)}`);
    return {path:target};
  }
  async act({serial,action,paths,directory,name,content='',decision='rename',confirmed=false,signal,onProgress}) {
    const targetSerial=requireSerial(serial);
    if(!['rename','copy','move','create-text'].includes(action))throw new Error('不支持的文件操作');
    if(confirmed!==true)throw new Error('文件修改需要明确确认');
    if(!['rename','replace','skip'].includes(decision))throw new Error('同名文件处理方式无效');
    const creating=action==='create-text';
    if(!creating&&(!Array.isArray(paths)||!paths.length||paths.length>1000||action==='rename'&&paths.length!==1))throw new Error('文件选择数量无效');
    const selected=creating?[null]:[...new Set(paths.map(value=>devicePath(value,{allowRoot:false})))];
    const dir=action==='rename'?path.posix.dirname(selected[0]):devicePath(directory);
    if(creating||action==='rename')requireDeviceFilename(name);
    if(creating&&(typeof content!=='string'||content.includes('\0')||Buffer.byteLength(content)>1024*1024))throw new Error('文本内容必须为不超过 1 MiB 的有效文本');
    const results=[];
    for(const source of selected) {
      if(signal?.aborted)break;
      if(source&&selected.some(parent=>parent!==source&&source.startsWith(parent+'/')))continue;
      try {
        let entry;
        if(source) {
          if(dir===source||dir.startsWith(source+'/'))throw new Error('不能将目录复制或移动到自身内部');
          entry=(await this.list({serial:targetSerial,directory:path.posix.dirname(source),signal})).entries.find(item=>item.path===source);
          if(!entry)throw new Error('源文件不存在');
          if(!['file','folder'].includes(entry.type))throw new Error('不处理符号链接或特殊文件');
        }
        const entries=(await this.list({serial:targetSerial,directory:dir,signal})).entries;
        const leaf=creating||action==='rename'?name:entry.name;
        if(action==='rename'&&source===`${dir}/${leaf}`)throw new Error('新名称与原名称相同');
        const chosen=resolveFileConflict(leaf,entries.map(item=>item.name),decision);
        const resultPath=`${dir}/${chosen.name}`;
        if(chosen.action==='skip') {results.push({source,path:resultPath,status:'skipped'});continue;}
        const existing=entries.find(item=>item.name===chosen.name);
        if(existing&&existing.type!=='file'||existing&&entry?.type==='folder')throw new Error('不能覆盖目录、链接或以目录覆盖文件，请选择保留两份');
        const script=buildFileOperationScript({action,source,directory:dir,name:chosen.name,replace:chosen.action==='replace',content});
        const result=await this.adb.execute(['-s',targetSerial,'shell','sh -s'],{stdin:script+'\n',timeoutMs:60*60_000,signal});
        requireFileOperationSuccess(result);
        results.push({source,path:resultPath,status:'success',action});
      } catch(error) {results.push({source,status:signal?.aborted?'cancelled':'failed',message:error.message});}
      onProgress?.({completed:results.length,total:selected.length});
    }
    return {serial:targetSerial,action,results,cancelled:Boolean(signal?.aborted)};
  }
  async remove({serial,paths,confirmed}) {
    if(confirmed!==true) throw new Error('删除文件需要明确确认');
    if(!Array.isArray(paths)||!paths.length||paths.length>1000) throw new Error('删除文件数量无效');
    const targets=[...new Set(paths.map(p=>devicePath(p,{allowRoot:false})))];
    const results=[];
    for(const target of targets) {
      if(targets.some(p=>p!==target&&target.startsWith(p+'/'))) continue;
      try {
        // Validate the parent; deleting a link removes the link rather than following it.
        await this.shell(serial,guard(path.posix.dirname(target))+`rm -rf ${shellQuote(target)}`);
        results.push({path:target,status:'success'});
      } catch(error) {results.push({path:target,status:'failed',message:error.message});}
    }
    return {results};
  }
  async push({serial,directory,files,decision='rename',confirmed=false,signal,onProgress,beforeDeviceOperation,afterDeviceOperation}) {
    requireSerial(serial); const dir=devicePath(directory);
    if(!Array.isArray(files)||!files.length||files.length>1000) throw new Error('传入文件数量无效');
    if(decision==='replace'&&confirmed!==true) throw new Error('覆盖文件需要确认');
    for(const hook of [beforeDeviceOperation,afterDeviceOperation])if(hook!==undefined&&typeof hook!=='function')throw new Error('内部文件操作检查器无效');
    const results=[];
    for(const input of files) {
      if(signal?.aborted) break;
      let temp,published;
      const operation=async(stage,run,details={})=>{
        const context={stage,serial,source:input,directory:dir,temporaryPath:temp,...details};
        await beforeDeviceOperation?.(context);
        const result=await run();
        if(result?.exitCode!==undefined&&result.exitCode!==0)throw new Error(`文件操作退出码：${result.exitCode}`);
        if(stage==='publish') {published={source:input,path:details.path,bytes:details.bytes};temp=null;}
        await afterDeviceOperation?.(context);
        return result;
      };
      try {
        const source=await requireReadableFile(input);
        const {entries}=await operation('list',()=>this.list({serial,directory:dir,signal}));
        const chosen=resolveFileConflict(path.basename(source.path),entries.map(e=>e.name),decision);
        const target=`${dir}/${chosen.name}`;
        if(chosen.action==='skip') {results.push({source:source.path,path:target,status:'skipped'});continue;}
        if(entries.some(e=>e.name===chosen.name&&e.type!=='file')) throw new Error('不能以文件覆盖目录或链接');
        temp=`${dir}/.androiddevicehelper-${randomUUID()}.part`;
        await operation('push',()=>this.adb.execute(['-s',serial,'push',source.path,temp],{timeoutMs:60*60*1000,signal}),{path:target,bytes:source.size});
        const overwrite=chosen.action==='replace';
        await operation('publish',()=>this.shell(serial,guard(dir)+`[ "$(stat -c '%s' ${shellQuote(temp)})" = ${shellQuote(source.size)} ] || { echo 'Size mismatch' >&2; exit 76; }; [ ! -L ${shellQuote(target)} ] && [ ! -d ${shellQuote(target)} ] || exit 77; ${overwrite?'':`[ ! -e ${shellQuote(target)} ] || { echo 'Destination changed' >&2; exit 78; }; `}mv -T ${overwrite?'-f':'-n'} ${shellQuote(temp)} ${shellQuote(target)} || exit 79; [ ! -e ${shellQuote(temp)} ] && [ ! -L ${shellQuote(temp)} ] || { echo 'Destination changed' >&2; exit 78; };`,{signal}),{path:target,bytes:source.size});
        temp=null; results.push({source:source.path,path:target,status:'success',bytes:source.size});
      } catch(error) {results.push({source:input,...published,...(published?{transferCompleted:true,identityVerified:false}:{}),status:signal?.aborted?'cancelled':'failed',message:error.message,...(error.code?{code:error.code}:{})});}
      finally {if(temp) await operation('cleanup',()=>this.shell(serial,guard(dir)+`rm -f ${shellQuote(temp)}`)).catch(error=>{if(beforeDeviceOperation||afterDeviceOperation)Object.assign(results.at(-1)||{},{temporaryPath:temp,cleanupWarning:error.message});});}
      onProgress?.({completed:results.length,total:files.length});
    }
    return {results,cancelled:Boolean(signal?.aborted)};
  }
  async pull({serial,paths,destination,decision='rename',confirmed=false,signal,onProgress}) {
    requireSerial(serial);
    if(!Array.isArray(paths)||!paths.length||paths.length>1000) throw new Error('传出文件数量无效');
    if(decision==='replace'&&confirmed!==true) throw new Error('覆盖电脑文件需要确认');
    const root=await realpath(await requireWritableDirectory(destination));
    const results=[]; let visited=0;
    const {readdir}=await import('node:fs/promises');
    const localGuard=async directory=>{
      const resolved=await realpath(directory), relative=path.relative(root,resolved);
      if(relative.startsWith('..'+path.sep)||relative==='..'||path.isAbsolute(relative)) throw new Error('输出目录越界');
    };
    const copy=async (entry,parent)=>{
      if(signal?.aborted) return;
      if(++visited>100_000) throw new Error('文件数量过多，请分批传出');
      let temp;
      try {
        await localGuard(parent);
        if(!['file','folder'].includes(entry.type)) throw new Error('不传出符号链接或特殊文件');
        const name=requireWindowsFilename(entry.name);
        const chosen=resolveFileConflict(name,await readdir(parent),decision,{caseInsensitive:true});
        const target=path.join(parent,chosen.name);
        if(chosen.action==='skip') {results.push({path:entry.path,status:'skipped'});return;}
        const prior=await lstat(target).catch(error=>{if(error.code==='ENOENT') return null;throw error;});
        if(prior?.isSymbolicLink()||prior?.isDirectory()) throw new Error('目标是目录或链接，请选择保留两份');
        if(entry.type==='folder') {
          if(prior) throw new Error('不能用目录覆盖文件');
          await mkdir(target);
          const {entries}=await this.list({serial,directory:entry.path,signal});
          for(const child of entries) await copy(child,target);
          results.push({path:entry.path,destination:target,status:'directory'});
        } else {
          temp=path.join(parent,`.androiddevicehelper-${randomUUID()}.part`);
          // Recheck the remote entry after enumeration before following it through adb pull.
          await this.shell(serial,guard(entry.path)+`[ ! -L ${shellQuote(entry.path)} ] && [ -f "$resolved" ] || exit 77;`,{signal});
          await this.adb.execute(['-s',serial,'pull',entry.path,temp],{timeoutMs:60*60*1000,signal});
          if((await stat(temp)).size!==entry.size) throw new Error('文件大小发生变化，传出结果未保存');
          await localGuard(parent);
          if(chosen.action!=='replace') {
            // Hard-link creation fails if another writer created the destination meanwhile.
            const {link}=await import('node:fs/promises'); await link(temp,target); await unlink(temp);
          } else {await rename(temp,target);}
          temp=null;results.push({path:entry.path,destination:target,status:'success',bytes:entry.size});
        }
      } catch(error) {results.push({path:entry.path,status:signal?.aborted?'cancelled':'failed',message:error.message});}
      finally {if(temp) await unlink(temp).catch(()=>{});}
      onProgress?.({completed:results.filter(r=>r.status==='success').length,visited});
    };
    const selectedPaths=[...new Set(paths.map(value=>devicePath(value,{allowRoot:false})))];
    for(const target of selectedPaths) {
      if(signal?.aborted) break;
      if(selectedPaths.some(parent=>parent!==target&&target.startsWith(parent+'/'))) continue;
      const {entries}=await this.list({serial,directory:path.posix.dirname(target),signal});
      const entry=entries.find(e=>e.path===target);
      if(!entry) {results.push({path:target,status:'failed',message:'设备文件不存在'});continue;}
      await copy(entry,root);
    }
    return {results,cancelled:Boolean(signal?.aborted)};
  }
}
