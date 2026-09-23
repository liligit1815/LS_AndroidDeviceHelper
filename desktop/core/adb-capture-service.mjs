import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,stat,link,rm} from 'node:fs/promises';
import {requireSerial,requireWritableDirectory} from './validators.mjs';
import {shellQuote} from './adb-files-service.mjs';
export class AdbCaptureService{
  constructor({adb}){this.adb=adb;}
  async screenshot({serial,outputRoot}){
    const target=requireSerial(serial);if(typeof outputRoot!=='string'||!path.isAbsolute(outputRoot))throw new Error('请选择截图保存目录');const directory=await requireWritableDirectory(outputRoot);
    const id=randomUUID(),remote=`/data/local/tmp/lsadh-screenshot-${id}.png`,temporary=await mkdtemp(path.join(directory,'.lsadh-screenshot-')),local=path.join(temporary,'screen.png');
    try{
      await this.adb.execute(['-s',target,'shell',`screencap -p ${shellQuote(remote)}`],{timeoutMs:30000});
      const remoteSize=await this.adb.execute(['-s',target,'shell',`stat -c %s ${shellQuote(remote)}`],{timeoutMs:15000});
      await this.adb.execute(['-s',target,'pull',remote,local],{timeoutMs:60000});
      const info=await stat(local);if(info.size!==Number(remoteSize.stdout.trim())||info.size<45||info.size>128*1024**2)throw new Error('截图大小校验失败');
      const data=await readFile(local);if(data.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||data.subarray(-12).toString('hex')!=='0000000049454e44ae426082')throw new Error('设备返回的 PNG 截图不完整');
      const destination=path.join(directory,`Screenshot_${new Date().toISOString().replace(/[:.]/g,'-')}_${id.slice(0,8)}.png`);await link(local,destination);return {serial:target,path:destination,size:info.size};
    }finally{await this.adb.execute(['-s',target,'shell',`rm -f ${shellQuote(remote)}`],{timeoutMs:15000}).catch(()=>{});await rm(temporary,{recursive:true,force:true});}
  }
}
