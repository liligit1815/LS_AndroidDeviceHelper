import test from 'node:test';
import assert from 'node:assert/strict';
import {rebootAndWait} from '../../src/lib/reboot-workflow.mjs';
function association(){return {begin:async()=>({token:'test',windowMs:5000}),resolve:async({candidates})=>candidates.length===1?{status:'matched',candidate:candidates[0],evidence:['test']}:{status:'waiting'},cancel:async()=>({canceled:true})};}
test('reboot waits for the original ADB device to disappear before accepting reconnection',async()=>{
  let time=0,index=0;const scans=[[{serial:'A',state:'device'}],[{serial:'A',state:'device'}],[],[{serial:'A',state:'device'}]],calls=[];
  const api={association:association(),adb:{info:async()=>({}),list:async()=>({devices:scans[Math.min(index++,scans.length-1)]}),reboot:async(...args)=>calls.push(args)}};
  const result=await rebootAndWait(api,{serial:'A',mode:'adb'},'system',{now:()=>time,delay:async ms=>{time+=ms;}});
  assert.equal(index,4);assert.equal(result.device.serial,'A');assert.equal(calls[0][0],'A');
});
test('already connected other-mode devices are not mistaken for the reboot target',async()=>{
  let time=0,index=0;const api={association:association(),adb:{info:async()=>({}),reboot:async()=>{}},fastboot:{list:async()=>index++===0?[{serial:'B'}]:[{serial:'B'},{serial:'A'}],info:async()=>({mode:'bootloader'})}};
  const result=await rebootAndWait(api,{serial:'A',mode:'adb'},'fastboot',{now:()=>time,delay:async ms=>{time+=ms;}});assert.equal(result.device.serial,'A');
});
test('unauthorized ADB return reports the missing phone authorization rather than success',async()=>{
  let time=0,index=0;const api={association:association(),adb:{info:async()=>({}),reboot:async()=>{},list:async()=>({devices:index++===0?[{serial:'A',state:'device'}]:[{serial:'A',state:'unauthorized'}]})}};
  await assert.rejects(rebootAndWait(api,{serial:'A',mode:'adb'},'system',{now:()=>time,delay:async ms=>{time+=ms;}}),/授权/);
});

test('Recovery to system does not accept the old Recovery transport as successful Android boot',async()=>{
  let time=0,index=0;
  const states=['recovery','recovery','device'];
  const api={association:association(),adb:{info:async()=>{throw Error('No Android services in Recovery');},list:async()=>({devices:[{serial:'A',state:states[Math.min(index++,2)]}]}),reboot:async()=>{}}};
  const result=await rebootAndWait(api,{serial:'A',mode:'adb',state:'recovery'},'system',{now:()=>time,delay:async ms=>{time+=ms;}});
  assert.equal(index,3);assert.equal(result.device.state,'device');assert.equal(result.device.online,true);
});

test('Android to Recovery requires a Recovery state and marks the returned device connected',async()=>{
  let time=0,index=0;
  const states=['device',null,'device','recovery'];
  const api={association:association(),adb:{info:async()=>({}),list:async()=>{const state=states[Math.min(index++,3)];return {devices:state?[{serial:'A',state}]:[]};},reboot:async()=>{}}};
  const result=await rebootAndWait(api,{serial:'A',mode:'adb',state:'device'},'recovery',{now:()=>time,delay:async ms=>{time+=ms;}});
  assert.equal(index,4);assert.equal(result.device.state,'recovery');assert.equal(result.device.online,true);
});

test('ADB to 9008 accepts a five-second QIL enumeration and preserves the selected model', async () => {
  let time = 0;
  let scanCount = 0;
  const rebootCalls = [];
  const scanBudgets = [];
  const api = {
    association: { ...association(), begin: async () => ({ token: 'edl-slow', windowMs: 60_000 }) },
    adb: {
      info: async () => ({ model: 'NX809J' }),
      reboot: async (...args) => { rebootCalls.push(args); },
    },
    edl: {
      list: async ({ timeoutMs }) => {
        scanBudgets.push(timeoutMs);
        time += Math.min(5100, timeoutMs);
        if (timeoutMs < 5100) {
          throw Object.assign(new Error(`命令执行超过 ${timeoutMs} ms`), { code: 'COMMAND_TIMEOUT', timedOut: true });
        }
        return scanCount++ === 0 ? [] : [{ id: 'EDL-A', port: 'COM3' }];
      },
    },
  };

  const result = await rebootAndWait(api, { serial: 'ADB-A', mode: 'adb' }, 'edl', {
    modelCode: 'NX809J', now: () => time, delay: async ms => { time += ms; },
  });

  assert.equal(result.target, 'edl');
  assert.equal(result.device.id, 'edl:EDL-A');
  assert.equal(result.device.mode, 'edl');
  assert.deepEqual(rebootCalls, [['ADB-A', 'edl', { modelCode: 'NX809J' }]]);
  assert.equal(scanBudgets.length, 2);
  assert.ok(scanBudgets.every(timeoutMs => timeoutMs >= 5100));
});

test('ADB to 9008 waits for a new EDL device instead of accepting an existing one', async () => {
  let time = 0;
  let scanCount = 0;
  const candidatesSeen = [];
  const existing = { id: 'EDL-B', port: 'COM4' };
  const api = {
    association: {
      ...association(),
      resolve: async ({ candidates }) => {
        candidatesSeen.push(candidates.map(device => device.serial));
        return candidates.length === 1
          ? { status: 'matched', candidate: candidates[0], evidence: ['test'] }
          : { status: 'waiting' };
      },
    },
    adb: { info: async () => ({}), reboot: async () => {} },
    edl: { list: async () => ++scanCount < 3 ? [existing] : [existing, { id: 'EDL-A', port: 'COM3' }] },
  };

  const result = await rebootAndWait(api, { serial: 'ADB-A', mode: 'adb' }, 'edl', {
    modelCode: 'NX809J', now: () => time, delay: async ms => { time += ms; },
  });

  assert.equal(result.device.serial, 'EDL-A');
  assert.deepEqual(candidatesSeen, [[], ['EDL-A']]);
});

test('failed pre-reboot discovery explicitly reports that no reboot command was sent', async () => {
  const calls = [];
  const original = Object.assign(new Error('QIL 枚举失败'), {
    code: 'COMMAND_TIMEOUT', stdout: 'QIL discovery output', stderr: 'enumeration timeout', timedOut: true,
  });
  const api = {
    association: { ...association(), begin: async () => { calls.push('association'); } },
    adb: {
      info: async () => { calls.push('info'); return {}; },
      reboot: async () => { calls.push('reboot'); },
    },
    edl: { list: async () => { throw original; } },
  };

  await assert.rejects(rebootAndWait(api, { serial: 'ADB-A', mode: 'adb' }, 'edl', { modelCode: 'NX809J' }), error => {
    assert.match(error.message, /(?:未.*(?:发送|下发|执行).*重启命令|重启命令.*未)/);
    assert.match(error.message, /QIL 枚举失败/);
    assert.equal(error.code, original.code);
    assert.equal(error.stdout, original.stdout);
    assert.equal(error.stderr, original.stderr);
    return true;
  });
  assert.deepEqual(calls, []);
});

test('9008 waiting scans share the remaining transition budget and preserve the last command error', async () => {
  let time = 0;
  let scanCount = 0;
  let deadline;
  let canceled = false;
  const windowMs = 9000;
  const waitingScans = [];
  const original = Object.assign(new Error('QIL polling timed out'), {
    code: 'COMMAND_TIMEOUT', stdout: 'partial QIL discovery', stderr: 'USB enumeration stalled', timedOut: true, exitCode: 1,
  });
  const existing = { id: 'EDL-B', port: 'COM4' };
  const api = {
    association: {
      ...association(),
      begin: async () => { deadline = time + windowMs; return { token: 'edl-timeout', windowMs }; },
      cancel: async token => { assert.equal(token, 'edl-timeout'); canceled = true; },
    },
    adb: { info: async () => ({}), reboot: async () => {} },
    edl: {
      list: async ({ timeoutMs }) => {
        if (scanCount++ === 0) return [existing];
        waitingScans.push({ timeoutMs, remainingMs: deadline - time });
        if (scanCount === 2) { time += 4000; return [existing]; }
        time += timeoutMs;
        throw original;
      },
    },
  };

  await assert.rejects(rebootAndWait(api, { serial: 'ADB-A', mode: 'adb' }, 'edl', {
    modelCode: 'NX809J', now: () => time, delay: async ms => { time += ms; },
  }), error => {
    assert.match(error.message, /重启命令已发送/);
    assert.match(error.message, /QIL polling timed out/);
    assert.equal(error.code, original.code);
    assert.equal(error.stdout, original.stdout);
    assert.equal(error.stderr, original.stderr);
    assert.equal(error.timedOut, original.timedOut);
    assert.equal(error.exitCode, original.exitCode);
    return true;
  });
  assert.ok(waitingScans.length >= 2);
  assert.ok(waitingScans.every(({ timeoutMs, remainingMs }) => timeoutMs > 0 && timeoutMs <= remainingMs));
  assert.ok(waitingScans.at(-1).remainingMs < windowMs);
  assert.ok(time <= deadline);
  assert.equal(canceled, true);
});
