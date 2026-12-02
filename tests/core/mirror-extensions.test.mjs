import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {buildScrcpyArgs,buildDeviceMirrorTitle,MIRROR_TITLE_FIELDS,ScrcpyService} from '../../desktop/core/scrcpy-service.mjs';

const properties={'ro.product.model':'Sample phone','ro.boot.slot_suffix':'_a','ro.build.version.release':'16','ro.product.device':'sample','ro.build.display.id':'BUILD.1','ro.boot.flash.locked':'0','ro.boot.vbmeta.device_state':'unlocked'};
const battery='level: 100\nscale: 200\ntemperature: 325';
const storage='Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/block/dm-1 2097152 1048576 1048576 50% /data';
function child(){const process=new EventEmitter();process.stdout=new PassThrough();process.stderr=new PassThrough();process.exitCode=null;return process;}
function serviceFixture(responder){const processes=[],calls=[],started=[];
  const service=new ScrcpyService({executable:'scrcpy.exe',adbExecutable:'adb.exe',runner:async(_file,args,options)=>{calls.push(args);return {exitCode:0,stderr:'',...await responder(args,options)};},starter:(_file,args)=>{
    const process=child();processes.push(process);started.push(args);setImmediate(()=>process.stderr.write('INFO: Texture: 1080x2400\n'));
    return {pid:processes.length,process,stop:()=>{process.exitCode=0;process.emit('exit',0);}};
  }});return {service,processes,calls,started};
}

test('scrcpy extensions use fixed v4.1 arguments and keep resolution separate from window size',()=>{
  const args=buildScrcpyArgs('PHONE-A',{titleMode:'custom',customTitle:'演示 "A" --no-audio',windowWidth:800,windowHeight:1200,windowX:-1920,windowY:0,videoBufferMs:200,maxFps:10,maxSize:972,lockOrientation:true,captureOrientation:90,orientation:270});
  for(const value of ['--window-title=演示 "A" --no-audio','--window-width=800','--window-height=1200','--window-x=-1920','--window-y=0','--video-buffer=200','--max-fps=10','--max-size=972','--capture-orientation=@90','--orientation=270'])assert.ok(args.includes(value));
  assert.equal(args.filter(arg=>arg.startsWith('--capture-orientation')).length,1);assert.ok(!args.includes('--no-audio'));
  const automatic=buildScrcpyArgs('PHONE-A',{windowWidth:0,windowHeight:0});assert.ok(!automatic.some(arg=>arg.startsWith('--window-x')));
});

test('invalid new options, arbitrary parameters, prototype qualities and serial ambiguity fail before process creation',()=>{
  for(const options of [{titleMode:'other'},{titleMode:'custom',customTitle:''},{customTitle:'x\ny'},{customTitle:'x'.repeat(257)},{titleMode:'device',titleFields:[]},{titleFields:['serial','serial']},{titleFields:['shell']},{windowX:32768},{windowY:-32768},{windowWidth:8193},{windowHeight:1.5},{videoBufferMs:1001},{videoBufferMs:'20'},{captureOrientation:45},{captureOrientation:'90'},{orientation:''},{maxFps:9},{quality:'toString'},{args:['--record=x']},{cwd:'C:/other'}])assert.throws(()=>buildScrcpyArgs('A',options),JSON.stringify(options));
  for(const serial of [' A','A B','-s','A;reboot',42])assert.throws(()=>buildScrcpyArgs(serial));
});

test('all ten title fields preserve order, scale battery percentages and mark unavailable or conflicting facts',()=>{
  const info=buildDeviceMirrorTitle('PHONE-A',MIRROR_TITLE_FIELDS,{properties,battery,storage});
  assert.equal(info.missing.length,0);assert.match(info.title,/32.5℃/);assert.match(info.title,/50%/);assert.match(info.title,/1.0\/2.0 GiB/);
  assert.ok(info.title.indexOf('机型')<info.title.indexOf('槽位'));
  const reverse=buildDeviceMirrorTitle('PHONE-A',['serial','model'],{properties});assert.match(reverse.title,/^序列号 PHONE-A · 机型/);
  const bad=buildDeviceMirrorTitle('A',['unlocked','battery','storage'],{properties:{...properties,'ro.boot.vbmeta.device_state':'locked'},battery:'level: 101\nscale: 100',storage:'junk'});
  assert.deepEqual(bad.missing,['unlocked','battery','storage']);assert.equal((bad.title.match(/未提供/g)||[]).length,3);
  assert.doesNotMatch(buildDeviceMirrorTitle('A',['model'],{properties:{'ro.product.model':'x\n\u202efoo'}}).title,/[\n\u202e]/);
});

test('device-title reads are serial-bound, snapshot options are immutable, and reconfigure retains window parameters',async()=>{
  const {service,calls,started}=serviceFixture(args=>({stdout:args.includes('getprop')?Object.entries(properties).map(([k,v])=>`[${k}]: [${v}]`).join('\n'):args.includes('battery')?battery:storage}));
  const options={titleMode:'device',titleFields:[...MIRROR_TITLE_FIELDS],windowWidth:800,videoBufferMs:50};
  const task=service.start('PHONE-A',options);options.titleFields.length=0;
  const result=await task;assert.equal(result.titleInfo.missing.length,0);assert.equal(result.options.titleFields.length,10);
  assert.ok(calls.every(args=>args[0]==='-s'&&args[1]==='PHONE-A'));assert.equal(calls.length,3);
  const snapshot=service.listSessions();snapshot[0].options.titleFields.length=0;assert.equal(service.listSessions()[0].options.titleFields.length,10);
  await service.control('PHONE-A','rotate-display');assert.ok(started[1].includes('--window-width=800'));assert.ok(started[1].includes('--orientation=90'));await service.stop('PHONE-A');
});

test('property preparation owns a cancellable slot, rejects duplicates and never starts after stop',async()=>{
  const {service,started}=serviceFixture((_args,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true})));
  const pending=service.start('PHONE-A',{titleMode:'device',titleFields:['model']});
  const rejected=assert.rejects(pending,{name:'AbortError'});
  assert.equal(service.listSessions()[0].preparing,true);assert.throws(()=>service.start('PHONE-A',{}),/已有/);
  assert.equal((await service.stop('PHONE-A')).stopped,true);await rejected;assert.equal(started.length,0);assert.equal(service.listSessions().length,0);
});

test('failed metadata command does not create a mirror and custom titles do not query devices',async()=>{
  for(const response of [{exitCode:1,stdout:'data'},{exitCode:undefined,stdout:'data'},{stderr:'permission denied',stdout:'data'}]){
    const {service,started}=serviceFixture(()=>response);await assert.rejects(service.start('A',{titleMode:'device',titleFields:['model']}),/读取失败/);assert.equal(started.length,0);assert.equal(service.listSessions().length,0);
  }
  const {service,calls}=serviceFixture(()=>{assert.fail('unexpected title read');});await service.start('A',{titleMode:'custom',customTitle:'演示'});assert.equal(calls.length,0);await service.stop('A');
});
