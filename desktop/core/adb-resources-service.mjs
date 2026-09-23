import {requireSerial} from './validators.mjs';
import {shellQuote} from './adb-files-service.mjs';

export const unavailable = (reason='读取失败',status='unavailable')=>({value:null,status,reason});
const available=value=>({value,status:'available',reason:null});
export function parseCpuTicks(output) {
  const line=String(output).split(/\r?\n/).find(row=>/^cpu\s/.test(row));
  if(!line) throw new Error('CPU 统计不可读取');
  const fields=line.trim().split(/\s+/).slice(1).map(Number);
  if(fields.length<4||fields.some(n=>!Number.isFinite(n)||n<0)) throw new Error('CPU 统计无效');
  // guest/guest_nice are included in user/nice and must not be counted twice.
  return {total:fields.slice(0,8).reduce((a,b)=>a+b,0),idle:fields[3]+(fields[4]||0)};
}
export function cpuUsage(previous,current) {
  if(!previous) return unavailable('正在采样','warming');
  const total=current.total-previous.total, idle=current.idle-previous.idle;
  if(total<=0||idle<0||idle>total) return unavailable('统计已重置，等待下一次采样','warming');
  return available(Math.round((total-idle)*1000/total)/10);
}
export function parseMemory(output) {
  const values=Object.fromEntries([...String(output).matchAll(/^(\w+):[ \t]+(\d+)[ \t]+kB\r?$/gm)].map(m=>[m[1],Number(m[2])*1024]));
  if(!(values.MemTotal>0)||!Number.isFinite(values.MemAvailable)||values.MemAvailable>values.MemTotal) throw new Error('内存统计不可读取');
  return {total:values.MemTotal,available:values.MemAvailable,used:values.MemTotal-values.MemAvailable};
}
export function parseStorage(output) {
  const line=String(output).trim().split(/\r?\n/).at(-1);
  const match=/^\S+\s+(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s+/.exec(line);
  if(!match) throw new Error('存储统计不可读取');
  const [total,used,free]=match.slice(1).map(n=>Number(n)*1024);
  if(!(total>0)||used>total||free>total) throw new Error('存储统计无效');
  return {total,used,free};
}
export function parseBattery(output) {
  const text=String(output), number=key=>{const m=new RegExp(`^\\s*${key}:\\s*(-?\\d+)\\s*$`,'m').exec(text);return m?Number(m[1]):null;};
  const level=number('level'),scale=number('scale'),temperature=number('temperature'),status=number('status');
  return {level:level!==null&&scale>0&&level>=0&&level<=scale?available(Math.round(level*100/scale)):unavailable(),temperature:temperature===null?unavailable():available(temperature/10),charging:status===null?unavailable():available(status===2),status};
}
export function parseCoreFrequencies(output) {
  if (!String(output).trim()) throw new Error('CPU 核心列表不可读取');
  return String(output).trim().split(/\r?\n/).filter(Boolean).map(line=>{
    const [id,value]=line.split('=');
    if(!/^cpu\d+$/.test(id)) throw new Error('CPU 核心标识无效');
    return {id,frequencyMHz:/^\d+$/.test(value)&&Number(value)>0?available(Number(value)/1000):unavailable('当前核心频率不可读取')};
  });
}

export class AdbResourcesService {
  constructor({adb,now=()=>Date.now()}) {this.adb=adb;this.now=now;this.cpu=new Map();this.storage=new Map();this.inflight=new Map();}
  async read(serial,script) {
    const result=await this.adb.execute(['-s',serial,'shell',`sh -c ${shellQuote(script)}`],{timeoutMs:8000});
    return result.stdout;
  }
  async metric(serial,script,parse) {
    try {return available(parse(await this.read(serial,script)));}
    catch(error){return unavailable(/permission denied|not permitted/i.test(`${error.message} ${error.stderr}`)?'无权限':'读取失败');}
  }
  reset(serial){this.cpu.delete(requireSerial(serial));this.storage.delete(serial);}
  snapshot({serial}) {
    const target=requireSerial(serial);
    if(this.inflight.has(target)) return this.inflight.get(target);
    const request=this.collect(target).finally(()=>this.inflight.delete(target));
    this.inflight.set(target,request);return request;
  }
  async collect(serial) {
    const started=this.now(),cached=this.storage.get(serial);
    const [cpu,memory,battery,cores,uptime,storage]=await Promise.all([
      this.metric(serial,'cat /proc/stat',parseCpuTicks),
      this.metric(serial,'cat /proc/meminfo',parseMemory),
      this.metric(serial,'dumpsys battery',parseBattery),
      this.metric(serial,'for dir in /sys/devices/system/cpu/cpu[0-9]*; do [ -d "$dir" ] || continue; freq=$(cat "$dir/cpufreq/scaling_cur_freq" 2>/dev/null) || freq=unavailable; printf "%s=%s\\n" "${dir##*/}" "$freq"; done',parseCoreFrequencies),
      this.metric(serial,'cat /proc/uptime',text=>{const seconds=Number(text.trim().split(/\s+/)[0]);if(!Number.isFinite(seconds)||seconds<0)throw new Error('运行时间无效');return seconds;}),
      cached&&started-cached.time<10_000?cached.metric:this.metric(serial,'df -k /sdcard',parseStorage),
    ]);
    const previous=this.cpu.get(serial);
    const percent=cpu.status==='available'?cpuUsage(previous&&started-previous.at<10_000?previous.ticks:null,cpu.value):cpu;
    if(cpu.status==='available')this.cpu.set(serial,{ticks:cpu.value,at:started});else this.cpu.delete(serial);
    if(!cached||started-cached.time>=10_000)this.storage.set(serial,{time:started,metric:storage});
    return {serial,sampledAt:new Date(this.now()).toISOString(),cpu:percent,memory,battery,cores,uptime,storage};
  }
}
