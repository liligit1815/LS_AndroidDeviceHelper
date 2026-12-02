import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {FastbootService} from '../../desktop/core/fastboot-service.mjs';
import {FastbootPlanService} from '../../desktop/core/fastboot-plan-service.mjs';

const SERIAL='PLAN-DEVICE-ONLY';
const ok=(stderr='OKAY [0.001s]\nFinished. Total time: 0.001s')=>({exitCode:0,stdout:'',stderr});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const codes=value=>value.diagnostics.filter(item=>item.severity==='error').map(item=>item.code);
const productGuard='fastboot %* getvar product 2>&1 | findstr /r /c:"^product: *device$" || exit /B 1';
const antiRead=String.raw`for /f "tokens=2 delims=: " %%i in ('fastboot %* getvar anti 2^>^&1 ^| findstr /r /c:"anti:"') do (set version=%%i)`;
const antiFile=String.raw`if exist %~dp0images\anti_version.txt (for /f "delims==" %%a in (%~dp0images\anti_version.txt) do (set CURRENT_ANTI_VER=%%a))`;
const raw=Buffer.alloc(128,0x31);
const baseSteps=()=>[{action:'flash',partition:'logo',imagePath:'images/logo.img'}];

async function fixture(t,options={}) {
  const owned=await mkdtemp(path.join(os.tmpdir(),'lsadh-fastboot-plan-'));
  const root=path.join(owned,'firmware'),images=path.join(root,'images'),outside=path.join(owned,'outside');
  await mkdir(images,{recursive:true});await mkdir(outside);
  const files={};
  for(const name of ['logo','boot','next','system','persist','userdata','crclist']) {
    files[name]=path.join(images,`${name}.img`);await writeFile(files[name],raw);
  }
  t.after(()=>rm(owned,{recursive:true,force:true}));
  const state={serialno:SERIAL,product:'device','is-userspace':'no',unlocked:'yes',anti:'3',crc:'1','slot-count':'2','has-slot:boot':'yes','current-slot':'a'};
  for(const name of ['logo','next','persist','userdata','crclist']) {
    state[`has-slot:${name}`]='no';state[`is-logical:${name}`]='no';state[`partition-size:${name}`]='0x10000';
  }
  for(const name of ['boot','system']) {
    state[`has-slot:${name}`]='yes';
    for(const slot of ['a','b']) {state[`is-logical:${name}_${slot}`]=name==='system'?'yes':'no';state[`partition-size:${name}_${slot}`]='0x10000';}
  }
  Object.assign(state,options.state);
  const reads=[],mutations=[];let factoryCalls=0,clock=1000;
  const runtime={state,reads,mutations,files,root,images,outside,owned,devices:`${SERIAL}\tfastboot usb:1-1\n`};
  const fastboot=new FastbootService({executable:'fake-fastboot.exe',runner:async(executable,args,runOptions)=>{
    reads.push({executable,args:[...args],options:runOptions});
    if(args[0]==='devices') return {exitCode:0,stdout:runtime.devices,stderr:''};
    assert.equal(args[0],'-s');assert.equal(args[1],SERIAL);assert.equal(args[2],'getvar','read service must not perform a mutation');
    await options.onRead?.({args,state,runtime});
    const value=state[args[3]];
    return value==null?ok(`(bootloader) unrelated: unknown`):ok(`(bootloader) ${args[3]}: ${value}`);
  }});
  const service=new FastbootPlanService({getFastbootService:async()=>{factoryCalls++;if(options.factoryError)throw options.factoryError;return fastboot;},now:()=>clock,
    runner:async(executable,args,runOptions)=>{
      mutations.push({executable,args:[...args],options:runOptions});
      assert.deepEqual(runOptions,{mutation:true},'mutations must not receive AbortSignal or kill timeouts');
      assert.equal(args[0],'-s');assert.equal(args[1],SERIAL);
      if(options.reflectState!==false) {
        if(args[2]==='set_active')state['current-slot']=args[3];
        if(args[2]==='reboot'&&['fastboot','bootloader'].includes(args[3]))state['is-userspace']=args[3]==='fastboot'?'yes':'no';
        if(['oem','flashing'].includes(args[2])&&args[3]==='lock')state.unlocked='no';
        if(['oem','flashing'].includes(args[2])&&args[3]==='unlock')state.unlocked='yes';
      }
      return await options.onMutation?.({args,state,runtime,index:mutations.length-1,options:runOptions})??ok();
    }});
  return Object.assign(runtime,{service,fastboot,get factoryCalls(){return factoryCalls;},factoryCount:()=>factoryCalls,advance:amount=>{clock+=amount;},
    prepare:(steps=baseSteps(),extra={})=>service.prepare({rootDirectory:root,expectedProduct:'device',steps,...extra}),
    script:async(text,name='flash_all.bat')=>{const scriptPath=path.join(root,name);await writeFile(scriptPath,text);return service.prepare({scriptPath});},
  });
}
async function inspected(f,plan) {
  assert.equal(plan.canInspect,true,JSON.stringify(plan.diagnostics));
  const inspection=await f.service.inspect({planId:plan.planId,planHash:plan.planHash,serial:SERIAL});
  assert.equal(inspection.canExecute,true,JSON.stringify(inspection.diagnostics));
  return {inspection,args:{planId:plan.planId,planHash:plan.planHash,inspectionId:inspection.inspectionId,inspectionHash:inspection.inspectionHash,serial:SERIAL,confirmed:true}};
}
async function caught(promise,code) {
  try {await promise;assert.fail('Expected operation to fail');}
  catch(error){if(error.code==='ERR_ASSERTION')throw error;if(code)assert.equal(error.code,code,error.message);return error;}
}

test('offline prepare is lazy, hashes actual manual/BAT sources and does not load Fastboot',async t=>{
  const f=await fixture(t,{factoryError:new Error('tools are deliberately absent')});
  const plan=await f.prepare();
  assert.equal(plan.canInspect,true);assert.equal(f.factoryCount(),0);assert.equal(f.reads.length,0);
  assert.equal(plan.steps[0].image.sha256,sha(raw));assert.equal(plan.steps[0].image.expandedSize,raw.length);
  assert.match(plan.planHash,/^[a-f0-9]{64}$/);assert.equal(plan.source,null);
  const script=`${productGuard}\nfastboot %* flash logo "%~dp0images\\logo.img"\nfastboot reboot`;
  const bat=await f.script(script);assert.equal(bat.canInspect,true,JSON.stringify(bat.diagnostics));
  assert.equal(bat.source.sha256,sha(Buffer.from(script)));assert.equal(bat.steps[0].id,'line-2');
  assert.equal(f.factoryCount(),0);assert.equal(f.mutations.length,0);
});

test('prepare requires unambiguous source/product and blocks unsupported script control flow',async t=>{
  const f=await fixture(t);
  await assert.rejects(()=>f.service.prepare({rootDirectory:f.root}),{code:'FASTBOOT_PLAN_SOURCE_REQUIRED'});
  await assert.rejects(()=>f.service.prepare({rootDirectory:f.root,scriptPath:path.join(f.root,'x.bat'),steps:baseSteps()}),{code:'FASTBOOT_PLAN_SOURCE_REQUIRED'});
  const missing=await f.service.prepare({rootDirectory:f.root,steps:baseSteps()});
  assert.ok(codes(missing).includes('FASTBOOT_PLAN_PRODUCT_REQUIRED'));assert.equal(missing.canInspect,false);
  const bat=await f.script(`${productGuard}\ngoto done\nfastboot flash logo images/logo.img\n:done`);
  assert.equal(bat.canInspect,false);assert.ok(codes(bat).includes('SCRIPT_COMMAND_UNSUPPORTED'));
  const report=await f.service.inspect({planId:bat.planId,planHash:bat.planHash,serial:SERIAL});
  assert.equal(report.canExecute,false);assert.equal(f.reads.length,0);assert.equal(f.mutations.length,0);
});

test('image path traversal, absolute BAT paths and real Windows junction escapes are rejected',async t=>{
  const f=await fixture(t);const foreign=path.join(f.outside,'foreign.img');await writeFile(foreign,raw);
  for(const imagePath of ['../outside/foreign.img',foreign]) {
    const plan=await f.prepare([{action:'flash',partition:'logo',imagePath}]);
    assert.equal(plan.canInspect,false);assert.ok(codes(plan).includes('FASTBOOT_PLAN_PATH_OUTSIDE'));
  }
  const junction=path.join(f.root,'linked-outside');await symlink(f.outside,junction,process.platform==='win32'?'junction':'dir');
  const linked=await f.prepare([{action:'flash',partition:'logo',imagePath:'linked-outside/foreign.img'}]);
  assert.equal(linked.canInspect,false);assert.ok(codes(linked).includes('FASTBOOT_PLAN_PATH_OUTSIDE'));
  const absoluteBat=await f.script(`${productGuard}\nfastboot flash logo "${f.files.logo}"`);
  assert.equal(absoluteBat.canInspect,false);assert.ok(codes(absoluteBat).includes('FASTBOOT_PLAN_PATH_OUTSIDE'));
  const doubled=await f.script(`${productGuard}\nfastboot flash logo %~dp0\\images\\logo.img`,'extra-slash.bat');
  assert.equal(doubled.canInspect,true,JSON.stringify(doubled.diagnostics));
});

test('protected/data/lock steps are deselected by default and only explicit derived selection enables them',async t=>{
  const f=await fixture(t);
  const steps=[...baseSteps(),{action:'flash',partition:'persist',imagePath:'images/persist.img'},{action:'erase',partition:'userdata'},{action:'flash',partition:'userdata',imagePath:'images/userdata.img'},{action:'oem',operation:'lock'},{action:'reboot',target:'system'}];
  const plan=await f.prepare(steps);
  assert.deepEqual(plan.steps.map(step=>step.selected),[true,false,false,false,false,true]);
  assert.equal(plan.steps[1].protected,true);assert.equal(plan.canInspect,true);
  const derived=await f.service.prepare({sourcePlanId:plan.planId,sourcePlanHash:plan.planHash,selection:{unprotectedPartitions:['persist'],includeDataWipe:true,includeRelock:true}});
  assert.equal(derived.canInspect,true);assert.ok(derived.steps.every(step=>step.selected));
  assert.notEqual(derived.planId,plan.planId);assert.notEqual(derived.planHash,plan.planHash);
  assert.equal(plan.steps[1].selected,false,'original public plan remains immutable');
  const subset=await f.service.prepare({sourcePlanId:plan.planId,sourcePlanHash:plan.planHash,selection:{stepIds:['manual-1']}});
  assert.deepEqual(subset.steps.filter(step=>step.selected).map(step=>step.id),['manual-1']);
  await assert.rejects(()=>f.service.prepare({sourcePlanId:plan.planId,sourcePlanHash:plan.planHash,selection:{stepIds:['not-in-plan']}}),{code:'FASTBOOT_PLAN_SELECTION_INVALID'});
});

test('missing protected images do not block unselected work but cannot be enabled without a valid image',async t=>{
  const f=await fixture(t);
  const plan=await f.prepare([...baseSteps(),{action:'flash',partition:'ocdt',imagePath:'images/missing.img'}]);
  assert.equal(plan.canInspect,true);assert.ok(plan.steps[1].imageError);assert.equal(plan.steps[1].selected,false);
  const derived=await f.service.prepare({sourcePlanId:plan.planId,sourcePlanHash:plan.planHash,selection:{unprotectedPartitions:['ocdt']}});
  assert.equal(derived.canInspect,false);assert.ok(derived.diagnostics.some(item=>item.stepId==='manual-2'&&item.severity==='error'));
});

test('vendor _ab aliases, intermediate system/recovery, no-flash plans and lock-before-flash cannot pass prepare',async t=>{
  const f=await fixture(t);
  for(const [steps,extra,code] of [
    [[{action:'flash',partition:'boot_ab',imagePath:'images/boot.img'}],{},'FASTBOOT_PLAN_AB_ALIAS_UNSUPPORTED'],
    [[{action:'reboot',target:'system'},...baseSteps()],{},'FASTBOOT_PLAN_CROSS_MODE_UNSUPPORTED'],
    [[{action:'reboot',target:'recovery'},...baseSteps()],{},'FASTBOOT_PLAN_CROSS_MODE_UNSUPPORTED'],
    [[{action:'reboot',target:'system'}],{},'FASTBOOT_PLAN_NO_FLASH'],
    [[{action:'oem',operation:'lock'},...baseSteps()],{selection:{includeRelock:true}},'FASTBOOT_PLAN_LOCK_ORDER'],
  ]) {const plan=await f.prepare(steps,extra);assert.equal(plan.canInspect,false);assert.ok(codes(plan).includes(code));}
  assert.equal(f.reads.length,0);
});

test('sparse images use validated expanded capacity and compressed or malformed images are blocked',async t=>{
  const f=await fixture(t);
  const sparse=Buffer.alloc(44);sparse.writeUInt32LE(0xed26ff3a,0);sparse.writeUInt16LE(1,4);sparse.writeUInt16LE(28,8);sparse.writeUInt16LE(12,10);sparse.writeUInt32LE(4096,12);sparse.writeUInt32LE(2,16);sparse.writeUInt32LE(1,20);sparse.writeUInt16LE(0xcac2,28);sparse.writeUInt32LE(2,32);sparse.writeUInt32LE(16,36);sparse.writeUInt32LE(0xabababab,40);
  await writeFile(f.files.logo,sparse);const plan=await f.prepare();
  assert.equal(plan.steps[0].image.format,'sparse');assert.equal(plan.steps[0].image.expandedSize,8192);assert.equal(plan.steps[0].image.fileSize,44);
  f.state['partition-size:logo']='4096';const inspection=await f.service.inspect({planId:plan.planId,planHash:plan.planHash,serial:SERIAL});
  assert.equal(inspection.canExecute,false);assert.ok(codes(inspection).includes('FASTBOOT_PLAN_IMAGE_TOO_LARGE'));
  sparse.writeUInt32LE(3,16);await writeFile(f.files.logo,sparse);const malformed=await f.prepare();assert.ok(codes(malformed).includes('FASTBOOT_PLAN_SPARSE_INVALID'));
  await writeFile(f.files.logo,Buffer.concat([Buffer.from('504b0304','hex'),raw]));const compressed=await f.prepare();assert.ok(codes(compressed).includes('FASTBOOT_PLAN_IMAGE_COMPRESSED'));
});

test('external anti file is read and hashed; missing or noncanonical versions never use BAT fallback defaults',async t=>{
  const f=await fixture(t);const versionFile=path.join(f.images,'anti_version.txt');
  const script=[productGuard,antiFile,'if [%CURRENT_ANTI_VER%] EQU [] set CURRENT_ANTI_VER=1',antiRead,'if [%version%] EQU [] set version=0','if %version% GTR %CURRENT_ANTI_VER% exit /B 1','fastboot flash logo images/logo.img'].join('\n');
  const missing=await f.script(script);assert.equal(missing.canInspect,false);
  for(const contents of ['1\n2','03','-1','4garbage','x'.repeat(4097)]) {
    await writeFile(versionFile,contents);const plan=await f.script(script);assert.equal(plan.canInspect,false,contents.slice(0,20));
  }
  await writeFile(versionFile,'4\r\n');const plan=await f.script(script);assert.equal(plan.canInspect,true,JSON.stringify(plan.diagnostics));
  assert.equal(plan.checks.find(check=>check.kind==='anti').maximum,4);await inspected(f,plan);
  await writeFile(versionFile,'5\r\n');const changed=await f.service.inspect({planId:plan.planId,planHash:plan.planHash,serial:SERIAL});
  assert.equal(changed.canExecute,false);assert.ok(codes(changed).includes('FASTBOOT_PLAN_INPUT_CHANGED'));
});

test('inspect requires exact product, identity, online presence, unlock and known partition facts',async t=>{
  const f=await fixture(t);const plan=await f.prepare();const original={...f.state};
  for(const [changes,code] of [
    [{product:'other'},'FASTBOOT_PLAN_PRODUCT_MISMATCH'],
    [{serialno:'OTHER'},'FASTBOOT_PLAN_IDENTITY_MISMATCH'],
    [{unlocked:'no'},'FASTBOOT_PLAN_LOCKED'],
    [{unlocked:'unknown'},'FASTBOOT_PLAN_STATE_UNKNOWN'],
    [{'is-userspace':'unknown'},'FASTBOOT_PLAN_STATE_UNKNOWN'],
    [{'has-slot:logo':'unknown'},'FASTBOOT_PLAN_SLOT_UNKNOWN'],
    [{'is-logical:logo':'unknown'},'FASTBOOT_PLAN_LOGICAL_UNKNOWN'],
    [{'partition-size:logo':'0'},'FASTBOOT_PARTITION_NOT_FOUND'],
    [{'partition-size:logo':'0x10'},'FASTBOOT_PLAN_IMAGE_TOO_LARGE'],
    [{'is-logical:logo':'yes'},'FASTBOOT_PLAN_CROSS_MODE_REQUIRED'],
    [{'is-userspace':'yes'},'FASTBOOT_PLAN_CROSS_MODE_REQUIRED'],
  ]) {
    Object.assign(f.state,original,changes);
    const report=await f.service.inspect({planId:plan.planId,planHash:plan.planHash,serial:SERIAL});
    assert.equal(report.canExecute,false,JSON.stringify(changes));assert.ok(codes(report).includes(code),JSON.stringify(report.diagnostics));
  }
  Object.assign(f.state,original);f.devices='OTHER\tfastboot\n';
  let report=await f.service.inspect({planId:plan.planId,planHash:plan.planHash,serial:SERIAL});assert.ok(codes(report).includes('FASTBOOT_PLAN_DEVICE_MISSING'));
  f.devices=`${SERIAL}\tfastboot\n${SERIAL}\tfastboot\n`;
  report=await f.service.inspect({planId:plan.planId,planHash:plan.planHash,serial:SERIAL});assert.ok(codes(report).includes('FASTBOOT_PLAN_DEVICE_MISSING'));
  assert.equal(f.mutations.length,0);
});

test('anti and CRC checks require real exact values; unknown values are never inferred as compatible',async t=>{
  const f=await fixture(t);const plan=await f.prepare(undefined,{maximumAnti:3});
  for(const value of ['4',null,'unknown','3x']) {
    f.state.anti=value;const report=await f.service.inspect({planId:plan.planId,planHash:plan.planHash,serial:SERIAL});
    assert.equal(report.canExecute,false);assert.ok(codes(report).length>0);
  }
  const crc=await f.script(`${productGuard}\nfastboot flash crclist images/crclist.img`);
  f.state.anti='3';for(const value of ['0',null,'1extra']) {
    f.state.crc=value;const report=await f.service.inspect({planId:crc.planId,planHash:crc.planHash,serial:SERIAL});assert.equal(report.canExecute,false);
  }
  f.state.crc='1';await inspected(f,crc);assert.equal(f.mutations.length,0);
});

test('logical partitions pass only in confirmed fastbootd and resolve their exact A/B target',async t=>{
  const f=await fixture(t,{state:{'is-userspace':'yes'}});
  const plan=await f.prepare([{action:'flash',partition:'system',imagePath:'images/system.img'}]);
  const {inspection}=await inspected(f,plan);assert.equal(inspection.identity.mode,'fastbootd');
  assert.equal(inspection.steps[0].partition,'system_a');assert.equal(inspection.steps[0].logical,true);
  f.state['slot-count']='1';const failed=await f.service.inspect({planId:plan.planId,planHash:plan.planHash,serial:SERIAL});assert.ok(codes(failed).includes('FASTBOOT_PLAN_SLOT_UNKNOWN'));
});

test('changed source images and scripts block inspection before a single device query',async t=>{
  const f=await fixture(t);let plan=await f.prepare();await writeFile(f.files.logo,Buffer.alloc(raw.length,0x32));
  let report=await f.service.inspect({planId:plan.planId,planHash:plan.planHash,serial:SERIAL});assert.ok(codes(report).includes('FASTBOOT_PLAN_INPUT_CHANGED'));assert.equal(f.reads.length,0);
  plan=await f.script(`${productGuard}\nfastboot flash logo images/logo.img`);
  await writeFile(path.join(f.root,'flash_all.bat'),`${productGuard}\nfastboot flash logo images/logo.img\necho changed`);
  report=await f.service.inspect({planId:plan.planId,planHash:plan.planHash,serial:SERIAL});assert.ok(codes(report).includes('FASTBOOT_PLAN_INPUT_CHANGED'));assert.equal(f.reads.length,0);
});

test('execute uses stored immutable steps in exact order, follows confirmed slot changes and runs final reboot',async t=>{
  const f=await fixture(t);const plan=await f.prepare([{action:'flash',partition:'boot',imagePath:'images/boot.img'},{action:'set-active',slot:'b'},{action:'flash',partition:'boot',imagePath:'images/next.img'},{action:'reboot',target:'fastbootd'}]);
  const {inspection,args}=await inspected(f,plan);
  assert.deepEqual(inspection.steps.filter(step=>step.partition).map(step=>step.partition),['boot_a','boot_b']);
  plan.steps[0].image.path='C:\\tampered.img';plan.steps[0].selected=false;inspection.steps[0].partition='userdata';
  const result=await f.service.execute(args);
  assert.equal(result.status,'success');assert.equal(result.completed,4);
  assert.deepEqual(f.mutations.map(call=>call.args.slice(2)),[['flash','boot_a',f.files.boot],['set_active','b'],['flash','boot_b',f.files.next],['reboot','fastboot']]);
  assert.ok(result.results.every(item=>item.status==='success'));assert.equal(f.state['current-slot'],'b');
  await assert.rejects(()=>f.service.execute(args),{code:'FASTBOOT_PLAN_INSPECTION_STALE'});
});

test('execute requires confirmation, both hashes, exact serial, one-use inspection and nonexpired tokens',async t=>{
  const f=await fixture(t);const plan=await f.prepare();const {args}=await inspected(f,plan);
  await assert.rejects(()=>f.service.execute({...args,confirmed:'true'}),{code:'FASTBOOT_PLAN_CONFIRMATION_REQUIRED'});
  await assert.rejects(()=>f.service.execute({...args,planHash:'wrong'}),{code:'FASTBOOT_PLAN_STALE'});
  await assert.rejects(()=>f.service.execute({...args,inspectionHash:'wrong'}),{code:'FASTBOOT_PLAN_INSPECTION_STALE'});
  for(const serial of ['OTHER',undefined,'']) await assert.rejects(()=>f.service.execute({...args,serial}),{code:'FASTBOOT_PLAN_IDENTITY_MISMATCH'});
  assert.equal(f.mutations.length,0);
  f.advance(5*60_000+1);await assert.rejects(()=>f.service.execute(args),{code:'FASTBOOT_PLAN_INSPECTION_STALE'});
  f.advance(30*60_000);await assert.rejects(()=>f.service.inspect({planId:plan.planId,planHash:plan.planHash,serial:SERIAL}),{code:'FASTBOOT_PLAN_STALE'});
});

test('execute rechecks capacity/identity and never sends commands after previously valid facts change',async t=>{
  const f=await fixture(t);const plan=await f.prepare();
  let ready=await inspected(f,plan);f.state['partition-size:logo']='0x20000';
  let error=await caught(f.service.execute(ready.args),'FASTBOOT_PLAN_PARTITION_CHANGED');assert.equal(error.planResult.completed,0);assert.equal(f.mutations.length,0);
  assert.equal(error.planResult.results[0].status,'skipped');assert.ok(error.planResult.phases[0].diagnostics.some(item=>item.code==='FASTBOOT_PLAN_PARTITION_CHANGED'));
  f.state['partition-size:logo']='0x10000';ready=await inspected(f,plan);f.state.unlocked='no';
  error=await caught(f.service.execute(ready.args),'FASTBOOT_PLAN_IDENTITY_CHANGED');assert.equal(error.planResult.completed,0);assert.equal(f.mutations.length,0);
  await assert.rejects(()=>f.service.execute(ready.args),{code:'FASTBOOT_PLAN_INSPECTION_STALE'});
});

test('an input modified after inspection blocks execution and consumes the one-use approval',async t=>{
  const f=await fixture(t);const plan=await f.prepare();const {args}=await inspected(f,plan);
  await writeFile(f.files.logo,Buffer.alloc(raw.length,0x42));
  const error=await caught(f.service.execute(args),'FASTBOOT_PLAN_INPUT_CHANGED');assert.equal(error.planResult.completed,0);assert.equal(f.mutations.length,0);
  await assert.rejects(()=>f.service.execute(args),{code:'FASTBOOT_PLAN_INSPECTION_STALE'});
});

test('nonzero, FAILED, native fastboot errors and absent OKAY stop every remaining step including relock/reboot',async t=>{
  const responses=[{exitCode:1,stdout:'OKAY',stderr:''},ok("FAILED (remote: 'denied')"),ok('fastboot: error: denied'),{exitCode:0,stdout:'',stderr:'Finished.'}];
  for(const response of responses) {
    const f=await fixture(t,{onMutation:()=>response});
    const plan=await f.prepare([...baseSteps(),{action:'flash',partition:'next',imagePath:'images/next.img'},{action:'oem',operation:'lock'},{action:'reboot',target:'system'}],{selection:{includeRelock:true}});
    const {args}=await inspected(f,plan);const error=await caught(f.service.execute(args));
    assert.equal(error.planResult.status,'failed');assert.equal(error.planResult.results[0].status,'failed');
    assert.ok(error.planResult.results.slice(1).every(item=>item.status==='skipped'));assert.equal(f.mutations.length,1);
  }
});

test('OKAY output cannot turn an incomplete or terminated child into a successful write',async t=>{
  for(const response of [
    {exitCode:null,stdout:'OKAY',stderr:''},
    {exitCode:0,stdout:'OKAY',stderr:'',terminationSignal:'SIGTERM'},
    {exitCode:0,stdout:'OKAY',stderr:'',commandFailureDetected:true},
  ]) {
    const f=await fixture(t,{onMutation:()=>response});const plan=await f.prepare([...baseSteps(),{action:'reboot',target:'system'}]);
    const {args}=await inspected(f,plan);const error=await caught(f.service.execute(args),'FASTBOOT_PLAN_COMMAND_INCOMPLETE');
    assert.equal(error.planResult.results[0].status,'failed');assert.equal(error.planResult.completed,0);
    assert.equal(error.planResult.results[1].status,'skipped');assert.equal(f.mutations.length,1);
  }
});

test('slot/lock command acknowledgement without verified state is a failed step, not successful completion',async t=>{
  for(const postAction of [{action:'set-active',slot:'b'},{action:'oem',operation:'lock'}]) {
    const f=await fixture(t,{reflectState:false});const plan=await f.prepare([...baseSteps(),postAction,{action:'reboot',target:'system'}],{selection:{includeRelock:true}});
    const {args}=await inspected(f,plan);const error=await caught(f.service.execute(args),postAction.action==='set-active'?'FASTBOOT_PLAN_SLOT_VERIFY_FAILED':'FASTBOOT_PLAN_LOCK_VERIFY_FAILED');
    assert.equal(error.planResult.status,'failed');assert.equal(error.planResult.results[0].status,'success');
    assert.equal(error.planResult.results[1].status,'failed');assert.ok(error.planResult.results[1].error);
    assert.equal(error.planResult.completed,1);assert.equal(f.mutations.length,2);assert.equal(error.planResult.results[2].status,'skipped');
  }
});

test('explicit relock executes only after successful flash and verifies lock state before reboot',async t=>{
  const f=await fixture(t);const plan=await f.prepare([...baseSteps(),{action:'oem',operation:'lock'},{action:'reboot',target:'system'}],{selection:{includeRelock:true}});
  const {args}=await inspected(f,plan);const result=await f.service.execute(args);
  assert.equal(result.status,'success');assert.equal(f.state.unlocked,'no');assert.deepEqual(f.mutations.map(call=>call.args[2]),['flash','oem','reboot']);
});

test('cancellation during a write waits for it to finish, sends no kill signal, then skips later steps',async t=>{
  const controller=new AbortController();let announce,finish;const started=new Promise(resolve=>{announce=resolve;}),hold=new Promise(resolve=>{finish=resolve;});const progress=[];
  const f=await fixture(t,{onMutation:async({index})=>{if(index===0){announce();await hold;}return ok();}});
  const plan=await f.prepare([...baseSteps(),{action:'flash',partition:'next',imagePath:'images/next.img'},{action:'reboot',target:'system'}]);const {args}=await inspected(f,plan);
  const executing=f.service.execute({...args,signal:controller.signal,onProgress:value=>progress.push(value)});const rejected=caught(executing,'FASTBOOT_PLAN_CANCELLED');
  await started;controller.abort();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.mutations.length,1);assert.ok(progress.some(value=>value.phase==='waiting-for-current-step'));
  assert.deepEqual(f.mutations[0].options,{mutation:true});finish();const error=await rejected;
  assert.equal(error.name,'AbortError');assert.equal(error.planResult.cancelled,true);assert.equal(error.planResult.completed,1);
  assert.equal(error.planResult.results[0].status,'success');assert.ok(error.planResult.results.slice(1).every(item=>item.status==='skipped'));
  assert.equal(f.mutations.length,1);
});

test('pre-cancel sends nothing, while cancellation after the final completed write preserves success',async t=>{
  const f=await fixture(t);let plan=await f.prepare();let {args}=await inspected(f,plan);const early=new AbortController();early.abort();
  const error=await caught(f.service.execute({...args,signal:early.signal}),'FASTBOOT_PLAN_CANCELLED');assert.equal(error.planResult.completed,0);assert.equal(f.mutations.length,0);
  const late=new AbortController();const g=await fixture(t,{onMutation:()=>{late.abort();return ok();}});plan=await g.prepare();({args}=await inspected(g,plan));
  const result=await g.service.execute({...args,signal:late.signal});assert.equal(result.status,'success');assert.equal(result.cancelled,false);assert.equal(result.completed,1);
});

test('changing the next image during a completed write stops at its boundary and skips reboot',async t=>{
  const f=await fixture(t,{onMutation:async({index,runtime})=>{if(index===0)await writeFile(runtime.files.next,Buffer.alloc(raw.length,0x73));return ok();}});
  const plan=await f.prepare([...baseSteps(),{action:'flash',partition:'next',imagePath:'images/next.img'},{action:'reboot',target:'system'}]);const {args}=await inspected(f,plan);
  const error=await caught(f.service.execute(args),'FASTBOOT_PLAN_INPUT_CHANGED');assert.equal(f.mutations.length,1);
  assert.equal(error.planResult.completed,1);assert.equal(error.planResult.results[0].status,'success');assert.equal(error.planResult.results[1].status,'skipped');assert.equal(error.planResult.results[2].status,'skipped');
});

test('the current image changing during final device queries is rejected before the write is sent',async t=>{
  let executing=false,changed=false;
  const f=await fixture(t,{onRead:async({args,runtime})=>{
    if(executing&&!changed&&args[3]==='partition-size:logo') {
      changed=true;await writeFile(runtime.files.logo,Buffer.alloc(raw.length,0x66));
    }
  }});
  const plan=await f.prepare();const {args}=await inspected(f,plan);executing=true;
  const error=await caught(f.service.execute(args),'FASTBOOT_PLAN_INPUT_CHANGED');
  assert.equal(changed,true);assert.equal(f.mutations.length,0);assert.equal(error.planResult.completed,0);
  assert.equal(error.planResult.results[0].status,'skipped');
});

test('busy exclusion, release and progress observers cannot alter a running hardware command',async t=>{
  let announce,finish;const started=new Promise(resolve=>{announce=resolve;}),hold=new Promise(resolve=>{finish=resolve;});
  const f=await fixture(t,{onMutation:async()=>{announce();await hold;return ok();}});const plan=await f.prepare();const {args}=await inspected(f,plan);
  const running=f.service.execute({...args,onProgress:()=>{throw new Error('UI listener failed');}});await started;
  await assert.rejects(()=>f.service.execute(args),{code:'FASTBOOT_PLAN_BUSY'});
  await assert.rejects(()=>f.service.inspect({planId:plan.planId,planHash:plan.planHash,serial:SERIAL}),{code:'FASTBOOT_PLAN_BUSY'});
  assert.throws(()=>f.service.release({planId:plan.planId}),{code:'FASTBOOT_PLAN_BUSY'});
  finish();assert.equal((await running).status,'success');assert.equal(f.service.release({planId:plan.planId}).released,true);
  await assert.rejects(()=>f.service.inspect({planId:plan.planId,planHash:plan.planHash,serial:SERIAL}),{code:'FASTBOOT_PLAN_STALE'});
  assert.deepEqual(await readFile(f.files.logo),raw,'source files remain byte-identical');
});
