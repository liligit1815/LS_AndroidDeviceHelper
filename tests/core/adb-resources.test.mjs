import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCpuTicks,cpuUsage,parseMemory,parseBattery,parseStorage,parseCoreFrequencies,AdbResourcesService} from '../../desktop/core/adb-resources-service.mjs';

test('CPU sampling excludes double-counted guest ticks and resets stale samples',()=>{
  assert.deepEqual(parseCpuTicks('cpu 100 10 20 800 10 2 3 5 30 0'),{total:950,idle:810});
  assert.equal(cpuUsage(null,{total:100,idle:50}).status,'warming');
  assert.equal(cpuUsage({total:100,idle:50},{total:200,idle:125}).value,25);
  assert.equal(cpuUsage({total:200,idle:125},{total:100,idle:50}).value,null);
});
test('memory and storage preserve real zeros but reject missing or malformed values',()=>{
  assert.deepEqual(parseMemory('MemTotal: 100 kB\nMemAvailable: 0 kB'),{total:102400,available:0,used:102400});
  assert.throws(()=>parseMemory('MemTotal: 100 kB'));
  assert.equal(parseMemory('MemTotal: 100 kB\r\nMemAvailable: 50 kB\r\n').used,51200);
  assert.deepEqual(parseStorage('Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/fuse 1000 250 750 25% /storage/emulated'),{total:1024000,used:256000,free:768000});
  assert.throws(()=>parseStorage('Permission denied'));
});
test('battery and per-core readings distinguish missing values from zero',()=>{
  const battery=parseBattery('  level: 0\n  scale: 100\n  temperature: 330\n  status: 2');
  assert.equal(battery.level.value,0);assert.equal(battery.temperature.value,33);assert.equal(battery.charging.value,true);
  assert.equal(parseBattery('').level.value,null);
  assert.deepEqual(parseCoreFrequencies('cpu0=1800000\ncpu1=unavailable').map(c=>c.frequencyMHz.value),[1800,null]);
  assert.throws(()=>parseCoreFrequencies(''));
});
test('resource snapshots are serial-scoped, coalesce overlapping reads and cache storage only',async()=>{
  let time=1000,ticks=0;const calls=[];
  const service=new AdbResourcesService({now:()=>time,adb:{execute:async args=>{
    calls.push(args);const script=args[3];
    if(script.includes('/proc/stat'))return {stdout:`cpu ${++ticks*20} 0 0 ${ticks*80} 0 0 0 0`};
    if(script.includes('meminfo'))return {stdout:'MemTotal: 100 kB\nMemAvailable: 50 kB'};
    if(script.includes('df -k'))return {stdout:'/dev/fuse 1000 250 750 25% /sdcard'};
    if(script.includes('uptime'))return {stdout:'100.2 12.3'};
    if(script.includes('dumpsys'))return {stdout:'level: 50\nscale: 100'};
    return {stdout:'cpu0=1200000'};
  }}});
  const one=service.snapshot({serial:'A'}),same=service.snapshot({serial:'A'});
  assert.equal(one,same);assert.equal((await one).cpu.status,'warming');
  time=3000;assert.equal((await service.snapshot({serial:'A'})).cpu.value,20);
  assert.equal(calls.filter(a=>a[3].includes('df -k')).length,1);
  assert.ok(calls.every(a=>a[1]==='A'));
  assert.equal((await service.snapshot({serial:'B'})).cpu.status,'warming');
  time=30000;assert.equal((await service.snapshot({serial:'A'})).cpu.status,'warming');
});
test('permission failures remain unavailable while other metrics succeed',async()=>{
  const service=new AdbResourcesService({adb:{execute:async()=>{throw new Error('Permission denied');}}});
  const result=await service.snapshot({serial:'A'});
  assert.equal(result.cpu.value,null);assert.equal(result.memory.reason,'无权限');
});
