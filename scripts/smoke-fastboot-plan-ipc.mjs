import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, readFile, writeFile, readdir, lstat, realpath, access, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

// node scripts/smoke-fastboot-plan-ipc.mjs
// Real Electron main process and production handler registration. The capture
// facade does not exercise renderer/preload transport. All device I/O is fake.
const filename=fileURLToPath(import.meta.url);
const repository=path.resolve(path.dirname(filename),'..');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

async function launch(){
  const parent=await realpath(os.tmpdir());
  const temporary=await mkdtemp(path.join(parent,'lsadh-fastboot-plan-ipc-'));
  const identity=await lstat(temporary);
  const validation=path.join(repository,'external','validation');
  await mkdir(validation,{recursive:true});
  const runId=`${new Date().toISOString().replace(/[:.]/g,'-')}-${randomUUID().slice(0,8)}`;
  const reportPath=path.join(validation,`fastboot-plan-ipc-${runId}.json`);
  const logPath=path.join(validation,`fastboot-plan-ipc-${runId}.log`);
  let output='',report=null,childExit=null;
  try{
    await Promise.all(['profile','firmware','tools'].map(name=>mkdir(path.join(temporary,name))));
    // Avoid the npm shim, which may download a missing Electron executable.
    const root=path.join(repository,'node_modules','electron');
    const executableName=(await readFile(path.join(root,'path.txt'),'utf8')).trim();
    assert.equal(path.basename(executableName),executableName);
    const executable=path.join(root,'dist',executableName);await access(executable);
    const env={...process.env,LSADH_FASTBOOT_PLAN_SMOKE_TEMP:temporary};delete env.ELECTRON_RUN_AS_NODE;
    const child=spawn(executable,[filename,'--electron-worker'],{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
    const append=chunk=>{output=(output+chunk).slice(-1024*1024);};
    child.stdout.on('data',append);child.stderr.on('data',append);
    childExit=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{append('\nSmoke timed out after 45 seconds; terminating its Electron child.\n');child.kill();},45_000);
      child.once('error',error=>{clearTimeout(timer);reject(error);});
      child.once('exit',(code,signal)=>{clearTimeout(timer);resolve({code,signal});});
    });
    report=JSON.parse(await readFile(path.join(temporary,'report.json'),'utf8'));
    assert.equal(childExit.code,0,`Electron smoke failed: ${output}`);assert.equal(report.ok,true,report.failure?.message);
  }catch(error){report??={ok:false,failure:{name:error.name,message:error.message,stack:error.stack}};process.exitCode=1;}
  finally{
    // Remove only the exact directory created above, after verifying canonical
    // containment and its original filesystem identity. Keep reports separately.
    try{
      const relative=path.relative(parent,temporary),current=await lstat(temporary);
      assert.ok(path.isAbsolute(temporary)&&relative.startsWith('lsadh-fastboot-plan-ipc-')&&!relative.includes(path.sep)&&!path.isAbsolute(relative));
      assert.ok(current.isDirectory()&&!current.isSymbolicLink()&&current.dev===identity.dev&&current.ino===identity.ino);
      assert.equal(await realpath(temporary),temporary);
      await rm(temporary,{recursive:true,force:true});report.temporaryCleanup='removed';
    }catch(error){report??={ok:false};report.temporaryCleanup={status:'failed',path:temporary,message:error.message};report.ok=false;process.exitCode=1;}
    await writeFile(reportPath,JSON.stringify({...report,childExit},null,2)+'\n',{flag:'wx'});
    await writeFile(logPath,output,{flag:'wx'});
    console.log(`${report.ok?'PASS':'FAIL'} Fastboot plan Electron main IPC smoke: ${reportPath}`);
    console.log(`Electron log: ${logPath}`);
  }
}

async function worker(){
  const {app,BrowserWindow}=createRequire(import.meta.url)('electron');
  const temporary=process.env.LSADH_FASTBOOT_PLAN_SMOKE_TEMP;
  assert.ok(temporary&&path.isAbsolute(temporary)&&path.basename(temporary).startsWith('lsadh-fastboot-plan-ipc-'));
  const profile=path.join(temporary,'profile'),firmware=path.join(temporary,'firmware');
  app.setPath('userData',profile);app.setPath('sessionData',profile);app.disableHardwareAcceleration();
  const report={ok:false,startedAt:new Date().toISOString(),runtime:{electron:process.versions.electron,node:process.versions.node,platform:process.platform,arch:process.arch},checks:[],calls:[],simulatedWrites:[],limitations:[
    'Real Electron main process, ServiceRegistry, FastbootPlanService, FastbootService parsers and registered callbacks via a capture facade; not renderer/preload cross-process E2E.',
    'All Fastboot device reads and writes are simulated; zero device tools, device connections, drivers or windows are used.',
    'Filesystem preparation is injected in the wipe checks with local byte fixtures; these checks do not validate real ext4/f2fs generators.',
    'Risk confirmation is a synthetic fixture saved only in the disposable isolated Electron profile; it is not a real user consent record.',
  ]};
  let registry,service,readCalls=[],executableRequests=0,clock=1_800_000_000_000;
  const heldWrites=new Set();
  try{
    await app.whenReady();assert.equal(process.type,'browser');
    const [{registerIpcHandlers},{ServiceRegistry},{FastbootPlanService},{FastbootService},{RISK_TEXT},{listActiveCommands}]=await Promise.all([
      import('../desktop/ipc.mjs'),import('../desktop/core/service-registry.mjs'),import('../desktop/core/fastboot-plan-service.mjs'),import('../desktop/core/fastboot-service.mjs'),import('../shared/first-run.js'),import('../desktop/core/command-runner.mjs'),
    ]);
    registry=new ServiceRegistry({toolRoot:path.join(temporary,'tools'),backupJournalPath:path.join(profile,'backups.json')});
    registry.executable=async()=>{executableRequests++;throw new Error('Real device tools are forbidden in this smoke');};
    const handlers=new Map();
    registerIpcHandlers({ipcMain:{handle(channel,callback){assert.ok(!handlers.has(channel));handlers.set(channel,callback);}},
      dialog:{showOpenDialog(){throw new Error('Smoke must never open a dialog');}},registry,mainWindow:()=>null,app,requestQuit:()=>{throw new Error('Unexpected quit handler');}});
    const allowed=new Set(['fastboot-plan:prepare','fastboot-plan:inspect','fastboot-plan:execute','fastboot-plan:export-script','fastboot-plan:release','tasks:list','tasks:cancel','system:risk-status','system:confirm-risk','system:clear-risk']);
    const invoke=async(channel,payload={})=>{
      assert.ok(allowed.has(channel)&&handlers.has(channel),`Unexpected handler ${channel}`);
      const response=structuredClone(await handlers.get(channel)({},structuredClone(payload)));
      report.calls.push({channel,ok:response.ok,...(response.error?{error:response.error}:{})});return response;
    };
    const good=response=>{assert.equal(response.ok,true,response.error?.message);return response.data;};
    const bad=(response,code)=>{
      assert.equal(response.ok,false);if(code)assert.equal(response.error.code,code);
      assert.equal(typeof response.error.message,'string');assert.ok(!('stack'in response.error)&&!('cause'in response.error));
      assert.deepEqual(JSON.parse(JSON.stringify(response)),response);return response.error;
    };
    const idle=async()=>{
      assert.deepEqual(good(await invoke('tasks:list')),[]);
      assert.equal(registry.coordinator.controllers.size,0);assert.equal(registry.coordinator.inflightRuns.size,0);assert.equal(service?.busy??false,false);
    };
    const check=async(name,fn)=>{await fn();await idle();report.checks.push(name);console.log(`PASS ${name}`);};
    const files=['boot.img','vendor_boot.img','dtbo.img'];
    const fixtureBytes=files.map((_,index)=>Buffer.alloc(4096,index+65));
    await Promise.all(files.map((name,index)=>writeFile(path.join(firmware,name),fixtureBytes[index],{flag:'wx'})));
    const preparePayload={rootDirectory:firmware,expectedProduct:'ipc_fixture_device',maximumAnti:3,steps:files.map((name,index)=>({id:`step-${index+1}`,action:'flash',partition:name.slice(0,-4),imagePath:path.join(firmware,name)}))};
    const prepare=async()=>good(await invoke('fastboot-plan:prepare',preparePayload));
    const inspect=async plan=>good(await invoke('fastboot-plan:inspect',{planId:plan.planId,planHash:plan.planHash,serial:'SMOKE-A'}));
    const execution=(plan,inspection,extra={})=>({planId:plan.planId,planHash:plan.planHash,inspectionId:inspection.inspectionId,inspectionHash:inspection.inspectionHash,serial:inspection.serial,confirmed:true,...extra});
    let initial;
    await check('offline prepare uses the actual lazy registry service and registers a cancellable local task',async()=>{
      const pending=invoke('fastboot-plan:prepare',preparePayload);
      const tasks=good(await invoke('tasks:list'));assert.equal(tasks.length,1);assert.equal(tasks[0].deviceKey,'local:fastboot-plan');assert.equal(tasks[0].type,'firmware-fastboot-plan');assert.equal(tasks[0].cancellable,true);
      initial=good(await pending);assert.equal(initial.canInspect,true);assert.equal(initial.steps.length,3);
      assert.deepEqual(initial.steps.map(step=>step.image.sha256),fixtureBytes.map(hash));
      service=await registry.fastbootPlan();assert.ok(service instanceof FastbootPlanService);assert.equal(service.fastboot,undefined);
      assert.deepEqual([...registry.cache.keys()],['fastbootPlan']);assert.equal(executableRequests,0);
      service.now=()=>clock;
    });
    await check('risk gate blocks inspect and execute before resolving or calling device tools',async()=>{
      assert.equal(good(await invoke('system:risk-status')).valid,false);
      bad(await invoke('fastboot-plan:inspect',{planId:initial.planId,planHash:initial.planHash,serial:'SMOKE-A'}),'RISK_CONFIRMATION_REQUIRED');
      bad(await invoke('fastboot-plan:execute',{planId:initial.planId,serial:'SMOKE-A',confirmed:true}),'RISK_CONFIRMATION_REQUIRED');
      assert.equal(executableRequests,0);assert.equal(service.fastboot,undefined);
      good(await invoke('system:confirm-risk',{acknowledged:true,phrase:RISK_TEXT}));assert.equal(good(await invoke('system:risk-status')).valid,true);
    });
    const variables={serialno:'SMOKE-A',product:'ipc_fixture_device','is-userspace':'no',unlocked:'yes',anti:'2'};
    const fakeRead=async(executable,args)=>{
      assert.equal(executable,path.join(temporary,'tools','DO-NOT-EXECUTE-fastboot.exe'));readCalls.push([...args]);
      if(args.join(' ')==='devices -l')return {exitCode:0,stdout:'SMOKE-A fastboot usb:fixture\n',stderr:''};
      assert.deepEqual(args.slice(0,3),['-s','SMOKE-A','getvar']);assert.equal(args.length,4);
      const key=args[3],value=Object.hasOwn(variables,key)?variables[key]:/^(?:has-slot|is-logical):/.test(key)?'no':/^partition-size:/.test(key)?'0x100000':null;
      assert.notEqual(value,null,`Unexpected fake getvar ${key}`);
      return {exitCode:0,stdout:'',stderr:`(bootloader) ${key}: ${value}\nFinished. Total time: 0.001s\n`};
    };
    registry.cache.set('fastboot',new FastbootService({executable:path.join(temporary,'tools','DO-NOT-EXECUTE-fastboot.exe'),runner:fakeRead}));
    let wipeFixture=null;
    let writeBehavior=async()=>({exitCode:0,stdout:'',stderr:'OKAY [0.001s]\nFinished. Total time: 0.001s'});
    service.runner=async(executable,args,options)=>{
      assert.equal(executable,path.join(temporary,'tools','DO-NOT-EXECUTE-fastboot.exe'));assert.deepEqual(args.slice(0,2),['-s','SMOKE-A']);
      const command=args[2]==='-S'?args.slice(4):args.slice(2);
      if(args[2]==='-S'){assert.ok(wipeFixture);assert.equal(args[3],'16777216');assert.equal(command[0],'flash');assert.ok(wipeFixture.images.has(command[1]));}
      if(command[0]==='flash'){
        assert.equal(command.length,3);
        if(wipeFixture?.images.has(command[1])){
          assert.equal(command[2],wipeFixture.images.get(command[1]).path);assert.equal(wipeFixture.ready,true);
        }else{
          assert.ok(['boot','boot_a','boot_b','vendor_boot','dtbo'].includes(command[1]));assert.ok(files.map(file=>path.join(firmware,file)).includes(command[2]));
        }
      }else if(command[0]==='erase'){
        assert.ok(wipeFixture&&wipeFixture.ready);assert.equal(command.length,2);assert.ok(['userdata','metadata','cache','frp'].includes(command[1]));
      }else{
        assert.equal(args[2],'reboot');assert.ok(args.length===3||args.length===4&&['fastboot','bootloader'].includes(args[3]));
      }
      assert.deepEqual(options,{mutation:true}); // No AbortSignal, kill timer or host shell.
      const tasks=registry.coordinator.list();assert.equal(tasks.length,1);assert.equal(tasks[0].deviceKey,'SMOKE-A');assert.equal(tasks[0].type,'fastboot-plan');assert.equal(tasks[0].cancellable,true);
      assert.equal(registry.coordinator.controllers.size,1);assert.equal(registry.coordinator.inflightRuns.size,1);
      const write={args:[...args],options:{...options},task:{id:tasks[0].id,type:tasks[0].type,deviceKey:tasks[0].deviceKey}};report.simulatedWrites.push(write);
      return writeBehavior(args);
    };
    await check('locked devices yield blocking diagnostics and cannot execute',async()=>{
      variables.unlocked='no';const plan=await prepare(),inspection=await inspect(plan);assert.equal(inspection.canExecute,false);
      assert.ok(inspection.diagnostics.some(item=>item.code==='FASTBOOT_PLAN_LOCKED'));
      bad(await invoke('fastboot-plan:execute',execution(plan,inspection)),'FASTBOOT_PLAN_INSPECTION_STALE');assert.equal(report.simulatedWrites.length,0);variables.unlocked='yes';
    });
    await check('forged serial cannot bypass a lock on the inspected device or send a command',async()=>{
      const plan=await prepare(),inspection=await inspect(plan);assert.equal(inspection.canExecute,true);
      const sentinel='smoke-existing-device-lock';registry.coordinator.start({id:sentinel,deviceKey:'SMOKE-A',type:'fastboot-flash'});
      const reads=readCalls.length,writes=report.simulatedWrites.length;
      try{
        bad(await invoke('fastboot-plan:execute',execution(plan,inspection,{serial:'SMOKE-B'})),'FASTBOOT_PLAN_IDENTITY_MISMATCH');
        assert.equal(readCalls.length,reads);assert.equal(report.simulatedWrites.length,writes);assert.deepEqual(registry.coordinator.list().map(task=>task.id),[sentinel]);
        bad(await invoke('fastboot-plan:execute',execution(plan,inspection)),'TASK_CONFLICT');
      }finally{registry.coordinator.finish(sentinel);}
      bad(await invoke('fastboot-plan:execute',execution(plan,inspection,{confirmed:false})),'FASTBOOT_PLAN_CONFIRMATION_REQUIRED');
      assert.equal(report.simulatedWrites.length,writes);
    });
    await check('successful execution is tracked by real handlers and consumes its confirmation once',async()=>{
      const plan=await prepare(),inspection=await inspect(plan),before=report.simulatedWrites.length;
      const result=good(await invoke('fastboot-plan:execute',execution(plan,inspection,{signal:'untrusted-renderer-signal',onProgress:'untrusted-renderer-callback'})));
      assert.equal(result.status,'success');assert.equal(result.completed,3);assert.deepEqual(result.results.map(row=>row.status),['success','success','success']);
      assert.equal(report.simulatedWrites.length-before,3);
      bad(await invoke('fastboot-plan:execute',execution(plan,inspection)),'FASTBOOT_PLAN_INSPECTION_STALE');assert.equal(report.simulatedWrites.length-before,3);
    });
    await check('second-command failure serializes first success and never sends the third command',async()=>{
      const plan=await prepare(),inspection=await inspect(plan),before=report.simulatedWrites.length;
      writeBehavior=async args=>args[3]==='vendor_boot'?{exitCode:0,stdout:'',stderr:'FAILED (remote: simulated failure)'}:{exitCode:0,stdout:'OKAY',stderr:''};
      const error=bad(await invoke('fastboot-plan:execute',execution(plan,inspection)),'FASTBOOT_COMMAND_FAILED');
      assert.equal(error.planResult.serial,'SMOKE-A');assert.equal(error.planResult.planId,plan.planId);assert.equal(error.planResult.status,'failed');assert.equal(error.planResult.completed,1);
      assert.deepEqual(error.planResult.results.map(row=>row.status),['success','failed','skipped']);assert.equal(error.planResult.results[0].commandAccepted,true);assert.match(error.planResult.results[2].reason,/未发送/);
      assert.equal(report.simulatedWrites.length-before,2);
      bad(await invoke('fastboot-plan:execute',execution(plan,inspection)),'FASTBOOT_PLAN_INSPECTION_STALE');
    });
    const phasePlan=async()=>good(await invoke('fastboot-plan:prepare',{...preparePayload,steps:[preparePayload.steps[0],{id:'enter-fastbootd',action:'reboot',target:'fastbootd'},...preparePayload.steps.slice(1)]}));
    for(const failLater of [false,true])await check(failLater?'post-transition invalid geometry serializes failed phase and preserves earlier writes':'cross-mode IPC exposes pending geometry and verifies the original device before later writes',async()=>{
      variables['is-userspace']='no';variables['slot-count']='0';variables['is-logical:vendor_boot']='yes';variables['is-logical:dtbo']='yes';
      const plan=await phasePlan(),inspection=await inspect(plan),before=report.simulatedWrites.length;
      assert.equal(inspection.canExecute,true);assert.equal(inspection.requiresPhaseVerification,true);assert.equal(inspection.pendingPhaseCount,1);
      assert.deepEqual(inspection.phases.map(phase=>phase.status),['verified','pending']);
      assert.ok(inspection.steps.slice(2).every(step=>step.capacity===null&&step.partition===null&&step.verification==='pending-phase'));
      writeBehavior=async args=>{
        if(args[2]==='reboot'){
          variables['is-userspace']='yes';if(failLater)variables['partition-size:dtbo']='0x1';
        }
        return {exitCode:0,stdout:'OKAY',stderr:''};
      };
      try{
        const response=await invoke('fastboot-plan:execute',execution(plan,inspection));
        if(failLater){
          const error=bad(response);assert.equal(error.planResult.completed,2);assert.deepEqual(error.planResult.results.map(row=>row.status),['success','success','skipped','skipped']);
          assert.deepEqual(error.planResult.phases.map(phase=>phase.status),['verified','failed']);
          assert.ok(error.planResult.phases[1].diagnostics.some(item=>item.code==='FASTBOOT_PLAN_IMAGE_TOO_LARGE'));assert.equal(report.simulatedWrites.length-before,2);
        }else{
          const result=good(response);assert.equal(result.status,'success');assert.equal(result.completed,4);
          assert.deepEqual(result.phases.map(phase=>phase.status),['verified','verified']);assert.equal(result.results[1].transitionVerified,true);
          assert.equal(report.simulatedWrites.length-before,4);
        }
      }finally{
        variables['is-userspace']='no';delete variables['slot-count'];delete variables['is-logical:vendor_boot'];delete variables['is-logical:dtbo'];delete variables['partition-size:dtbo'];
        writeBehavior=async()=>({exitCode:0,stdout:'OKAY',stderr:''});
      }
    });
    await check('cancel during a sent command keeps its task alive until a boundary then blocks subsequent writes',async()=>{
      const plan=await prepare(),inspection=await inspect(plan),before=report.simulatedWrites.length;
      let entered,release;const arrived=new Promise(resolve=>{entered=resolve;}),blocked=new Promise(resolve=>{release=()=>resolve({exitCode:0,stdout:'OKAY',stderr:''});});
      heldWrites.add(release);writeBehavior=async()=>{entered();return blocked;};
      const pending=invoke('fastboot-plan:execute',execution(plan,inspection));let settled=false;pending.finally(()=>{settled=true;});
      try{
        await arrived;const [active]=good(await invoke('tasks:list'));assert.equal(active.type,'fastboot-plan');assert.equal(active.deviceKey,'SMOKE-A');
        good(await invoke('tasks:cancel',{id:active.id}));await new Promise(resolve=>setImmediate(resolve));
        const waiting=good(await invoke('tasks:list'));assert.equal(waiting.length,1);assert.equal(waiting[0].id,active.id);assert.equal(waiting[0].progress.phase,'waiting-for-current-step');
        assert.equal(settled,false);assert.equal(registry.coordinator.controllers.size,1);assert.equal(registry.coordinator.inflightRuns.size,1);
        await assert.rejects(registry.shutdown(),{code:'ACTIVE_DEVICE_WRITE'});assert.equal(registry.coordinator.acceptingTasks,true);assert.equal(registry.coordinator.list().length,1);
        bad(await invoke('fastboot-plan:inspect',{planId:plan.planId,planHash:plan.planHash,serial:'SMOKE-A'}),'TASK_CONFLICT');
        bad(await invoke('fastboot-plan:release',{planId:plan.planId}),'FASTBOOT_PLAN_BUSY');
      }finally{release();heldWrites.delete(release);}
      const error=bad(await pending,'FASTBOOT_PLAN_CANCELLED');assert.equal(error.name,'AbortError');assert.equal(error.planResult.cancelled,true);assert.equal(error.planResult.completed,1);
      assert.deepEqual(error.planResult.results.map(row=>row.status),['success','skipped','skipped']);assert.ok(error.planResult.results.slice(1).every(row=>/取消后未发送/.test(row.reason)));
      assert.equal(report.simulatedWrites.length-before,1);bad(await invoke('fastboot-plan:execute',execution(plan,inspection)),'FASTBOOT_PLAN_INSPECTION_STALE');
      writeBehavior=async()=>({exitCode:0,stdout:'OKAY',stderr:''});
    });
    await check('release removes confirmations and plans, and expired records cannot execute',async()=>{
      const writes=report.simulatedWrites.length;
      const plan=await prepare(),first=await inspect(plan);assert.equal(good(await invoke('fastboot-plan:release',{inspectionId:first.inspectionId})).inspectionReleased,true);
      bad(await invoke('fastboot-plan:execute',execution(plan,first)),'FASTBOOT_PLAN_INSPECTION_STALE');
      const second=await inspect(plan);assert.equal(good(await invoke('fastboot-plan:release',{planId:plan.planId})).released,true);assert.equal(service.inspections.has(second.inspectionId),false);
      bad(await invoke('fastboot-plan:inspect',{planId:plan.planId,planHash:plan.planHash,serial:'SMOKE-A'}),'FASTBOOT_PLAN_STALE');
      const expiring=await prepare(),inspection=await inspect(expiring);clock+=5*60_000+1;
      bad(await invoke('fastboot-plan:execute',execution(expiring,inspection)),'FASTBOOT_PLAN_INSPECTION_STALE');
      clock+=30*60_000+1;bad(await invoke('fastboot-plan:inspect',{planId:expiring.planId,planHash:expiring.planHash,serial:'SMOKE-A'}),'FASTBOOT_PLAN_STALE');assert.equal(report.simulatedWrites.length,writes);
    });
    await check('prepare cancellation uses the coordinator signal and releases its controller',async()=>{
      const pending=invoke('fastboot-plan:prepare',{...preparePayload,signal:'untrusted-renderer-signal'});
      const [active]=good(await invoke('tasks:list'));assert.equal(active.deviceKey,'local:fastboot-plan');good(await invoke('tasks:cancel',{id:active.id}));
      bad(await pending,'FASTBOOT_PLAN_CANCELLED');
    });
    const importRoot=path.join(temporary,'import-package');await mkdir(importRoot);
    await writeFile(path.join(importRoot,'boot.img'),fixtureBytes[0]);
    const xmlPath=path.join(importRoot,'rawprogram0.xml');
    const xml='<?xml version="1.0"?><data><program SECTOR_SIZE_IN_BYTES="512" file_sector_offset="0" filename="boot.img" label="boot" num_partition_sectors="8" physical_partition_number="0" start_sector="2048" sparse="false" /></data>';
    await writeFile(xmlPath,xml);
    const rawprogramInput={rawprogramPaths:[xmlPath],rootDirectory:importRoot,expectedProduct:'ipc_fixture_device'};
    await check('Rawprogram import keeps XML provenance and source edits invalidate later inspection',async()=>{
      const plan=good(await invoke('fastboot-plan:prepare',rawprogramInput));
      assert.equal(plan.sourceKind,'rawprogram');assert.equal(plan.canInspect,true);assert.equal(plan.steps.filter(step=>step.selected).length,1);
      assert.equal(plan.steps[0].partition,'boot');assert.equal(plan.steps[0].image.sha256,hash(fixtureBytes[0]));assert.ok(plan.steps[0].provenance);
      assert.ok(plan.sourceFiles.some(file=>file.path===xmlPath&&file.sha256===hash(Buffer.from(xml))));
      await writeFile(xmlPath,xml+'\n<!-- changed after preparation -->');
      const response=await invoke('fastboot-plan:inspect',{planId:plan.planId,planHash:plan.planHash,serial:'SMOKE-A'});
      if(response.ok){assert.equal(response.data.canExecute,false);assert.ok(response.data.diagnostics.some(item=>item.code==='FASTBOOT_PLAN_INPUT_CHANGED'));}
      else bad(response,'FASTBOOT_PLAN_INPUT_CHANGED');
      await writeFile(xmlPath,xml);
    });
    await check('image-directory listing is bound and additions cannot reuse an old plan',async()=>{
      const plan=good(await invoke('fastboot-plan:prepare',{imageDirectory:importRoot,sourceKind:'images',expectedProduct:'ipc_fixture_device'}));
      assert.equal(plan.sourceKind,'images');assert.equal(plan.canInspect,true);
      const added=path.join(importRoot,'late.img');await writeFile(added,fixtureBytes[1]);
      const response=await invoke('fastboot-plan:inspect',{planId:plan.planId,planHash:plan.planHash,serial:'SMOKE-A'});
      if(response.ok)assert.equal(response.data.canExecute,false);else bad(response);
    });
    await check('explicit directory dual-slot plans bind both targets and retain partial group results through IPC',async()=>{
      const originalVariables={...variables};
      Object.assign(variables,{'slot-count':'2','has-slot:boot':'yes','current-slot':'a'});
      try{
        const plan=good(await invoke('fastboot-plan:prepare',{imageDirectory:firmware,sourceKind:'images',expectedProduct:'ipc_fixture_device',directoryOptions:{dualSlotPartitions:['boot'],autoReboot:true}}));
        assert.equal(plan.canInspect,true);assert.equal(plan.slotGroups.length,1);assert.deepEqual(plan.slotGroups[0].partitions,['boot_a','boot_b']);
        assert.deepEqual(plan.steps.at(-1).target,'system');
        const half=good(await invoke('fastboot-plan:prepare',{sourcePlanId:plan.planId,sourcePlanHash:plan.planHash,selection:{stepIds:plan.steps.filter(step=>step.partition!=='boot_b').map(step=>step.id)}}));
        assert.equal(half.canInspect,false);assert.ok(half.diagnostics.some(item=>item.code==='FASTBOOT_PLAN_DUAL_SLOT_PARTIAL'));
        const inspection=await inspect(plan);assert.equal(inspection.canExecute,true);assert.equal(inspection.slotGroups[0].verification,'verified');
        assert.deepEqual(inspection.slotGroups[0].targets.map(target=>target.partition),['boot_a','boot_b']);
        const before=report.simulatedWrites.length;
        writeBehavior=async args=>({exitCode:args[3]==='boot_b'?1:0,stdout:args[3]==='boot_b'?'FAILED (fixture B slot)':'OKAY',stderr:''});
        const error=bad(await invoke('fastboot-plan:execute',execution(plan,inspection)));
        assert.equal(error.planResult.slotGroups[0].status,'partial');assert.deepEqual(error.planResult.slotGroups[0].completedSlots,['a']);
        assert.deepEqual(report.simulatedWrites.slice(before).map(row=>row.args[3]),['boot_a','boot_b']);
        assert.ok(error.planResult.results.slice(2).every(row=>row.status==='skipped'));
      }finally{
        for(const key of Object.keys(variables))delete variables[key];Object.assign(variables,originalVariables);
        writeBehavior=async()=>({exitCode:0,stdout:'OKAY',stderr:''});
      }
    });
    await check('offline export writes BAT, runner and manifest without device reads or mutations',async()=>{
      const plan=await prepare(),outputDirectory=path.join(temporary,'exported');await mkdir(outputDirectory);
      await writeFile(path.join(temporary,'tools','DO-NOT-EXECUTE-fastboot.exe'),'This is a hash fixture, never an executable.');
      const reads=readCalls.length,writes=report.simulatedWrites.length;
      const payload={planId:plan.planId,planHash:plan.planHash,serial:'SMOKE-A',outputDirectory,confirmed:true};
      bad(await invoke('fastboot-plan:export-script',{...payload,confirmed:false}));
      const result=good(await invoke('fastboot-plan:export-script',payload));
      assert.equal(result.status,'complete');
      assert.equal(result.serial,'SMOKE-A');assert.equal(result.planHash,plan.planHash);
      assert.ok(result.batPath.endsWith('.bat'));assert.ok(result.runnerPath.endsWith('.ps1'));assert.ok(result.manifestPath.endsWith('.json'));
      assert.ok((await readFile(result.batPath,'utf8')).length>0);assert.ok((await readFile(result.runnerPath,'utf8')).length>0);
      JSON.parse(await readFile(result.manifestPath,'utf8'));
      assert.equal(readCalls.length,reads);assert.equal(report.simulatedWrites.length,writes);assert.equal(executableRequests,0);
    });
    for(const scenario of ['success','format-failure','prepare-failure','snapshot-active'])await check(`directory wipe ${scenario} preserves actual effects and stops incomplete post-processing through IPC`,async()=>{
      const originalVariables={...variables},originalFactory=service.createFormatService;
      Object.assign(variables,{'slot-count':'0','snapshot-update-status':scenario==='snapshot-active'?'merging':'none','partition-type:userdata':'ext4','partition-type:cache':'f2fs','partition-type:metadata':'raw','partition-type:frp':'raw','erase-block-size':'0x1000','logical-block-size':'0x1000','max-download-size':'0x1000000'});
      const generated=path.join(temporary,`generated-${scenario}`);await mkdir(generated);
      wipeFixture={ready:false,images:new Map(),disposed:0,verified:0};
      const evidence={available:true,sourceRevision:'SIMULATED-GENERATOR-NOT-A-FILESYSTEM',tools:[]};
      const {sparseFixture}=await import('../tests/helpers/sparse-fixture.mjs');
      service.createFormatService=async()=>({
        inspectTools:async()=>structuredClone(evidence),
        prepare:async({targets})=>{
          if(scenario==='prepare-failure')throw Object.assign(new Error('Fixture generator failed before erase'),{code:'FASTBOOT_FORMAT_GENERATOR_FAILED'});
          assert.deepEqual(targets.map(target=>target.partition).sort(),['cache','userdata']);
          for(const target of targets){
            const imagePath=path.join(generated,`${target.partition}.img`),data=sparseFixture({blockSize:4096,chunks:[{type:'fill',pattern:Buffer.alloc(4,0x35),blocks:target.capacity/4096}]}).sparse;await writeFile(imagePath,data,{flag:'wx'});
            wipeFixture.images.set(target.partition,{partition:target.partition,path:imagePath,fsType:target.fsType,capacity:target.capacity,fileSize:data.length,expandedSize:target.capacity,sha256:hash(data),format:'sparse'});
          }
          wipeFixture.ready=true;return {id:`fixture-${scenario}`,images:[...wipeFixture.images.values()],tools:structuredClone(evidence)};
        },
        verify:async preparation=>{assert.equal(wipeFixture.ready,true);assert.equal(preparation.id,`fixture-${scenario}`);for(const image of preparation.images)assert.equal(hash(await readFile(image.path)),image.sha256);wipeFixture.verified++;return {verified:true};},
        disposePreparation:async()=>{wipeFixture.disposed++;return {status:'retained',warnings:['Simulated cleanup warning retained for IPC validation']};},
        dispose:async()=>({status:'disposed'}),
      });
      try{
        const base=good(await invoke('fastboot-plan:prepare',{imageDirectory:firmware,sourceKind:'images',expectedProduct:'ipc_fixture_device',directoryOptions:{autoReboot:true,wipe:{enabled:true,includeFrp:true,includeCache:true}}}));
        assert.equal(base.wipeGroups[0].selectionStatus,'omitted');assert.ok(base.steps.filter(step=>step.wipeConstraint).every(step=>!step.selected));
        const selected=base.steps.map(step=>step.id);
        const half=good(await invoke('fastboot-plan:prepare',{sourcePlanId:base.planId,sourcePlanHash:base.planHash,selection:{includeDataWipe:true,unprotectedPartitions:['frp'],stepIds:selected.filter(id=>id!==base.steps.find(step=>step.action==='format'&&step.partition==='userdata').id)}}));
        assert.equal(half.canInspect,false);
        const plan=good(await invoke('fastboot-plan:prepare',{sourcePlanId:base.planId,sourcePlanHash:base.planHash,selection:{includeDataWipe:true,unprotectedPartitions:['frp'],stepIds:selected}}));
        assert.equal(plan.canInspect,true);assert.equal(plan.wipeGroups[0].selectionStatus,'complete');
        bad(await invoke('fastboot-plan:export-script',{planId:base.planId,planHash:base.planHash,serial:'SMOKE-A',outputDirectory:generated,confirmed:true}),'FASTBOOT_EXPORT_UNSUPPORTED');
        const inspection=await inspect(plan),before=report.simulatedWrites.length;assert.equal(inspection.canExecute,true);
        writeBehavior=async args=>({exitCode:scenario==='format-failure'&&args[2]==='-S'&&args[5]==='userdata'?1:0,stdout:scenario==='format-failure'&&args[2]==='-S'&&args[5]==='userdata'?'FAILED (simulated format write failure)':'OKAY',stderr:''});
        const response=await invoke('fastboot-plan:execute',execution(plan,inspection));
        const result=scenario==='success'?good(response):bad(response).planResult;
        const commands=report.simulatedWrites.slice(before).map(write=>write.args.slice(write.args[2]==='-S'?4:2));
        assert.equal(result.serial,'SMOKE-A');assert.equal(result.wipeGroups.length,1);
        if(scenario==='success'){
          assert.equal(result.status,'success');assert.equal(result.wipeGroups[0].status,'completed');
          assert.equal(result.wipeGroups[0].partitionResults.find(row=>row.partition==='metadata').status,'erased-only');
          assert.equal(result.wipeGroups[0].partitionResults.find(row=>row.partition==='userdata').status,'formatted');
          assert.ok(result.results.some(row=>row.partition==='metadata'&&row.action==='format'&&row.status==='not-applicable'&&row.effect==='raw-erase-only'));
          assert.deepEqual(commands.at(-1),['reboot']);
        }else{
          assert.equal(result.status,'failed');assert.ok(!commands.some(args=>args.length===1&&args[0]==='reboot'));
          if(scenario==='format-failure')assert.equal(result.wipeGroups[0].partitionResults.find(row=>row.partition==='userdata').status,'erased-but-not-formatted');
          else assert.ok(!commands.some(args=>args[0]==='erase'));
        }
        if(['success','format-failure'].includes(scenario)){
          assert.ok(wipeFixture.verified>0);assert.equal(wipeFixture.disposed,1);
          assert.ok(result.formatPreparation.length>0);assert.ok(result.cleanupWarnings.length>0);
        }
      }finally{
        service.createFormatService=originalFactory;wipeFixture=null;
        for(const key of Object.keys(variables))delete variables[key];Object.assign(variables,originalVariables);
        writeBehavior=async()=>({exitCode:0,stdout:'OKAY',stderr:''});
      }
    });
    await check('offline multi-mode export preserves phase boundaries, explicit dual slots and terminal reboot',async()=>{
      const plan=good(await invoke('fastboot-plan:prepare',{imageDirectory:firmware,sourceKind:'ota',expectedProduct:'ipc_fixture_device',directoryOptions:{dualSlotPartitions:['boot'],autoReboot:true}}));
      assert.equal(plan.canInspect,true);assert.equal(plan.hasTransitions,true);
      const outputDirectory=path.join(temporary,'phase-export');await mkdir(outputDirectory);
      const reads=readCalls.length,writes=report.simulatedWrites.length;
      const result=good(await invoke('fastboot-plan:export-script',{planId:plan.planId,planHash:plan.planHash,serial:'SMOKE-A',outputDirectory,confirmed:true}));
      assert.equal(result.status,'complete');
      const manifest=JSON.parse(await readFile(result.manifestPath,'utf8'));
      assert.deepEqual(manifest.phases.map(phase=>phase.mode),['current','fastbootd']);
      assert.equal(manifest.steps.filter(step=>step.slotConstraint?.groupId).length,2);
      assert.equal(manifest.steps.at(-1).target,'system');
      assert.equal(readCalls.length,reads);assert.equal(report.simulatedWrites.length,writes);assert.equal(executableRequests,0);
    });
    await check('export cancellation retains actual partial files through IPC and releases the local task',async()=>{
      const plan=await prepare(),outputDirectory=path.join(temporary,'cancelled-export');await mkdir(outputDirectory);
      const update=registry.coordinator.update.bind(registry.coordinator),reads=readCalls.length,writes=report.simulatedWrites.length;
      let cancelled=false;
      registry.coordinator.update=(id,progress)=>{
        update(id,progress);
        if(progress.phase==='exporting-script'&&progress.completed===1){cancelled=true;registry.coordinator.cancel(id);}
      };
      try{
        const response=await invoke('fastboot-plan:export-script',{planId:plan.planId,planHash:plan.planHash,serial:'SMOKE-A',outputDirectory,confirmed:true});
        const error=bad(response,'FASTBOOT_PLAN_CANCELLED');
        assert.equal(cancelled,true);assert.equal(error.exportResult.cancelled,true);assert.equal(error.exportResult.status,'cancelled');
        assert.equal(error.exportResult.batPath,null);assert.equal(error.exportResult.files.length,1);
        assert.equal(error.exportResult.files[0].name,'manifest.json');assert.equal(error.exportResult.cleanup.status,'retained');
        assert.equal(hash(await readFile(error.exportResult.files[0].path)),error.exportResult.files[0].sha256);
        assert.equal(error.exportResult.directoryChanged,false);assert.ok(error.exportResult.directoryIdentity);
      }finally{registry.coordinator.update=update;}
      assert.equal(readCalls.length,reads);assert.equal(report.simulatedWrites.length,writes);assert.equal(executableRequests,0);
    });
    await check('final cleanup leaves no tasks, controllers, cached plans, child tools or windows',async()=>{
      for(const planId of [...service.plans.keys()])good(await invoke('fastboot-plan:release',{planId}));
      for(const inspectionId of [...service.inspections.keys()])good(await invoke('fastboot-plan:release',{inspectionId}));
      assert.equal(service.plans.size,0);assert.equal(service.inspections.size,0);
      good(await invoke('system:clear-risk'));assert.equal(good(await invoke('system:risk-status')).valid,false);
      assert.equal(executableRequests,0);assert.equal(listActiveCommands().length,0);assert.equal(BrowserWindow.getAllWindows().length,0);
      assert.deepEqual([...registry.cache.keys()].sort(),['fastboot','fastbootPlan']);assert.deepEqual((await readdir(firmware)).sort(),[...files].sort());
      for(const [index,file]of files.entries())assert.deepEqual(await readFile(path.join(firmware,file)),fixtureBytes[index]);
    });
    report.ok=true;report.registeredHandlerCount=handlers.size;report.realToolRequests=executableRequests;report.simulatedReadCount=readCalls.length;report.fixtureHashes=fixtureBytes.map(hash);
  }catch(error){report.failure={name:error.name,code:error.code??null,message:error.message,stack:error.stack};console.error(error);}
  finally{
    for(const release of heldWrites)release();
    if(registry){for(const controller of registry.coordinator.controllers.values())controller.abort();await registry.coordinator.waitForRuns({timeoutMs:2000});report.cleanupState={tasks:registry.coordinator.list().length,controllers:registry.coordinator.controllers.size,inflight:registry.coordinator.inflightRuns.size};}
    report.finishedAt=new Date().toISOString();await writeFile(path.join(temporary,'report.json'),JSON.stringify(report,null,2)+'\n');app.exit(report.ok?0:1);
  }
}

if(process.versions.electron)worker().catch(error=>{console.error(error);createRequire(import.meta.url)('electron').app.exit(1);});
else await launch();
