import test from 'node:test';
import assert from 'node:assert/strict';
import {AdbUtilitiesService,parseOnePlusDdr,requireUtilitySuccess,updateMiuiUsbPreferences} from '../../desktop/core/adb-utilities-service.mjs';
import {ADB_UTILITIES,ADB_KEY_EVENTS,ANDROID_SETTINGS,USB_MODES} from '../../shared/adb-utilities.js';

const miuiProps='[ro.product.brand]: [Redmi]\n[ro.miui.ui.version.name]: [V14]\n[persist.security.adbinput]: [0]\n[persist.fastboot.enable]: []';
const prefs='<?xml version="1.0" encoding="utf-8"?>\n<map>\n    <string name="other">keep &amp; preserve</string>\n    <boolean name="security_adb_install_enable" value="false" />\n</map>\n';
function fixture(responder=()=>({stdout:''})) {
  const calls=[],restarts=[];
  const service=new AdbUtilitiesService({adb:{
    execute:async(args,options)=>{calls.push({args,options});return {exitCode:0,stderr:'',...await responder(args,options)};},
    restartServer:async args=>{restarts.push(args);return {restarted:true};},
  },sleep:async()=>{}});
  return {service,calls,restarts};
}
function miuiFixture(responder=()=>({stdout:''})) {
  return fixture((args,options)=>{
    if(args.length===4&&args[3]==='getprop')return {stdout:miuiProps};
    if(options.stdin?.trim()==='id -u')return {stdout:'0\n'};
    return responder(args,options);
  });
}

test('utility catalog provides confirmation, support, impact and reversibility for every operation',()=>{
  assert.equal(new Set(ADB_UTILITIES.map(x=>x.id)).size,ADB_UTILITIES.length);
  for(const item of ADB_UTILITIES) {
    assert.ok(item.label&&item.description&&item.prerequisite&&item.risk&&item.reversibility);
    assert.equal(item.confirmation,item.id!=='read-ddr');
  }
});

test('unknown actions, missing serials, unknown options and unconfirmed writes do not execute',async()=>{
  const {service,calls,restarts}=fixture();
  for(const input of [
    {},{serial:'A',action:'toString',confirmed:true},{action:'read-ddr'},
    ...ADB_UTILITIES.filter(x=>x.confirmation).map(x=>({serial:'A',action:x.id,confirmed:'true'})),
    {serial:'A',action:'key-event',value:'26; reboot',confirmed:true},
    {serial:'A',action:'usb-mode',value:'mtp,adb;id',confirmed:true},
    {serial:'A',action:'open-settings',value:'android.settings.SETTINGS',confirmed:true},
  ]) await assert.rejects(service.execute(input));
  assert.equal(calls.length,0);assert.equal(restarts.length,0);
});

test('all supported key events target the explicit serial with only fixed numeric codes',async()=>{
  const {service,calls}=fixture();
  for(const key of ADB_KEY_EVENTS) {
    const result=await service.execute({serial:'device-B',action:'key-event',value:key.id,confirmed:true});
    assert.equal(result.sent,true);
    assert.deepEqual(calls.at(-1).args,['-s','device-B','shell','input','keyevent',String(key.code)]);
  }
  assert.ok(ADB_KEY_EVENTS.some(x=>x.code===26));
  assert.ok(ADB_KEY_EVENTS.some(x=>x.code===24));
  assert.ok(ADB_KEY_EVENTS.some(x=>x.code===25));
});

test('exit-zero Android errors in stdout and stderr are never claimed as success',async()=>{
  for(const output of ['SecurityException: injecting input requires INJECT_EVENTS','Error type 3\nError: Activity class does not exist','Failure [DELETE_FAILED_INTERNAL_ERROR]','setprop: failed to set property','Permission Denial: starting Intent','Unknown command: setFunctions','usage: svc usb']) {
    assert.throws(()=>requireUtilitySuccess({stdout:output,exitCode:0}));
    const {service}=fixture(()=>({stdout:'',stderr:output}));
    await assert.rejects(service.execute({serial:'A',action:'key-event',value:'home',confirmed:true}));
  }
  assert.throws(()=>requireUtilitySuccess({exitCode:1}));
});

test('settings shortcuts require activity launch acknowledgement and remain a closed intent list',async()=>{
  const {service,calls}=fixture(()=>({stdout:'Status: ok\nActivity: com.android.settings/.Settings'}));
  for(const page of ANDROID_SETTINGS) {
    const result=await service.execute({serial:'A',action:'open-settings',value:page.id,confirmed:true});
    assert.equal(result.opened,true);
    assert.deepEqual(calls.at(-1).args,['-s','A','shell','am','start','-W','-a',page.action]);
  }
  const missing=fixture(()=>({stdout:'Starting: Intent { act=android.settings.SETTINGS }'}));
  await assert.rejects(missing.service.execute({serial:'A',action:'open-settings',value:'settings',confirmed:true}),error=>error.code==='ADB_SETTINGS_LAUNCH_FAILED'&&!error.message.includes('APK'));
});

test('OnePlus DDR mapping preserves unknown raw values and refuses other manufacturers',async()=>{
  assert.equal(parseOnePlusDdr('0\n').type,'DDR4');
  assert.equal(parseOnePlusDdr('1').type,'DDR5');
  assert.deepEqual({...parseOnePlusDdr('9'),message:undefined},{raw:'9',type:null,supported:false,message:undefined});
  assert.equal(parseOnePlusDdr('').type,null);
  const {service,calls}=fixture(()=>({stdout:'[ro.product.manufacturer]: [OnePlus]\n[ro.boot.ddr_type]: [1]'}));
  assert.equal((await service.execute({serial:'A',action:'read-ddr'})).type,'DDR5');
  assert.deepEqual(calls[0].args,['-s','A','shell','getprop']);
  await assert.rejects(miuiFixture().service.execute({serial:'A',action:'read-ddr'}),/一加/);
});

test('USB modes only complete after the actual USB state matches the request',async()=>{
  for(const mode of USB_MODES) {
    const {service,calls}=fixture(args=>({stdout:args.at(-1)==='sys.usb.state'?(mode.functions?`${mode.functions},adb`:'adb'):''}));
    const result=await service.execute({serial:'A',action:'usb-mode',value:mode.id,confirmed:true});
    assert.equal(result.verified,true);
    assert.deepEqual(calls[0].args,['-s','A','shell','svc','usb','setFunctions',...(mode.functions?[mode.functions]:[])]);
  }
  for(const state of ['','ptp,adb']) {
    const {service}=fixture(()=>({stdout:state}));
    await assert.rejects(service.execute({serial:'A',action:'usb-mode',value:'mtp',confirmed:true}),{code:'ADB_UTILITY_VERIFY_FAILED'});
  }
});

test('asynchronous USB changes retry verification; a lost connection is not treated as success',async()=>{
  let read=0;
  const {service}=fixture(args=>({stdout:args.at(-1)==='sys.usb.state'?(++read===1?'ptp,adb':'mtp,adb'):''}));
  assert.equal((await service.execute({serial:'A',action:'usb-mode',value:'mtp',confirmed:true})).verified,true);
  assert.equal(read,2);
  const lost=fixture(args=>{if(args.at(-1)==='sys.usb.state')throw new Error('device offline');return {stdout:''};});
  await assert.rejects(lost.service.execute({serial:'A',action:'usb-mode',value:'mtp',confirmed:true}),/offline/);
});

test('DIAG requires an actual root uid and verifies both DIAG and ADB before success',async()=>{
  for(const root of ['2000','ROOT_OK','uid=0(root)','0\nmalicious']) {
    const {service,calls}=fixture(()=>({stdout:root}));
    await assert.rejects(service.execute({serial:'A',action:'diag-enable',confirmed:true}),{code:'ADB_ROOT_REQUIRED'});
    assert.equal(calls.length,1);
  }
  for(const [action,state] of [['diag-enable','diag,adb'],['diag-disable','mtp,adb']]) {
    const {service,calls}=fixture((args,options)=>({stdout:options.stdin?.trim()==='id -u'?'0':args.at(-1)==='sys.usb.state'?state:''}));
    assert.equal((await service.execute({serial:'A',action,confirmed:true})).verified,true);
    assert.equal(calls[1].options.stdin.trim(),`setprop sys.usb.config ${state}`);
    assert.ok(calls.every(call=>call.args[1]==='A'));
  }
  const onlyDiag=fixture((args,options)=>({stdout:options.stdin?.trim()==='id -u'?'0':args.at(-1)==='sys.usb.state'?'diag':''}));
  await assert.rejects(onlyDiag.service.execute({serial:'A',action:'diag-enable',confirmed:true}),{code:'ADB_UTILITY_VERIFY_FAILED'});
});

test('updater freeze and restore act only on the known system package and verify owner state',async()=>{
  for(const freeze of [true,false]) {
    const {service,calls}=miuiFixture(args=>{
      if(args.includes('list'))return {stdout:'package:com.android.updater'};
      if(args.includes('uninstall'))return {stdout:'Success\n'};
      if(args.includes('install-existing'))return {stdout:'Package com.android.updater installed for user: 0'};
      if(args.includes('enable'))return {stdout:'Package com.android.updater new state: enabled'};
      if(args.includes('dumpsys'))return {stdout:`User 0: installed=${!freeze} stopped=false enabled=1`};
      return {stdout:''};
    });
    const result=await service.execute({serial:'A',action:freeze?'updater-freeze':'updater-restore',confirmed:true});
    assert.equal(result.frozen,freeze);assert.equal(result.verified,true);
    assert.deepEqual(calls.find(x=>x.args.includes(freeze?'uninstall':'install-existing')).args,freeze?['-s','A','shell','pm','uninstall','-k','--user','0','com.android.updater']:['-s','A','shell','cmd','package','install-existing','--user','0','com.android.updater']);
  }
});

test('updater support, package existence, shell failure and absent verification prevent false success',async()=>{
  const unsupported=fixture(()=>({stdout:'[ro.product.brand]: [Google]'}));
  await assert.rejects(unsupported.service.execute({serial:'A',action:'updater-freeze',confirmed:true}),/MIUI/);
  assert.equal(unsupported.calls.length,1);
  const noPackage=miuiFixture();
  await assert.rejects(noPackage.service.execute({serial:'A',action:'updater-freeze',confirmed:true}),/不存在/);
  for(const dump of ['', 'User 10: installed=false enabled=0','User 0: installed=true enabled=0']) {
    const {service}=miuiFixture(args=>({stdout:args.includes('list')?'package:com.android.updater':args.includes('uninstall')?'Success':dump}));
    await assert.rejects(service.execute({serial:'A',action:'updater-freeze',confirmed:true}),{code:'ADB_UTILITY_VERIFY_FAILED'});
  }
});

test('MIUI preferences edit preserves unrelated content, supports missing keys and rejects ambiguous XML',()=>{
  const edited=updateMiuiUsbPreferences(prefs);
  assert.ok(edited.includes('<string name="other">keep &amp; preserve</string>'));
  assert.ok(edited.includes('<boolean name="security_adb_install_enable" value="true" />'));
  assert.ok(edited.includes('<boolean name="permcenter_install_intercept_enabled" value="false" />'));
  assert.equal(updateMiuiUsbPreferences(edited),edited);
  assert.ok(updateMiuiUsbPreferences('<map/>').includes('security_adb_install_enable'));
  for(const xml of ['<map>','<map><string name="security_adb_install_enable">false</string></map>','<map><boolean name="security_adb_install_enable" value="false"/><boolean name="security_adb_install_enable" value="true"/></map>','<!DOCTYPE map [<!ENTITY x "oops">]><map></map>','<map><boolean name="security_adb_install_enable" value="42"/></map>','<map><nested><boolean name="security_adb_install_enable" value="false"/></nested></map>']) {
    assert.throws(()=>updateMiuiUsbPreferences(xml));
  }
});

test('MIUI enable requires valid config and receipt, keeps backup, streams XML safely and never reboots',async()=>{
  const {service,calls}=miuiFixture((args,options)=>({stdout:options.stdin?.includes('head -c')?prefs:options.stdin?.includes('LSADH_MIUI_USB_CONFIGURED')?'LSADH_MIUI_USB_CONFIGURED':''}));
  const result=await service.execute({serial:'A',action:'miui-usb-security',confirmed:true});
  assert.equal(result.configured,true);assert.equal(result.rebootRequired,true);
  const write=calls.find(call=>call.options.stdin?.includes('LSADH_MIUI_USB_CONFIGURED'));
  assert.deepEqual(write.args,['-s','A','shell',"su -c 'sh -s'"]);
  assert.ok(write.options.stdin.includes('Existing backup: restore before enabling again'));
  assert.ok(write.options.stdin.includes('sha256sum'));
  assert.ok(write.options.stdin.includes(Buffer.from(updateMiuiUsbPreferences(prefs)).toString('base64')));
  assert.ok(!calls.some(call=>call.args.includes('reboot')));
  const bad=miuiFixture((args,options)=>({stdout:options.stdin?.includes('head -c')?'<map>':''}));
  await assert.rejects(bad.service.execute({serial:'A',action:'miui-usb-security',confirmed:true}),/XML/);
  assert.equal(bad.calls.length,3);
  const denied=miuiFixture((args,options)=>({stdout:options.stdin?.includes('head -c')?prefs:'',stderr:options.stdin?.includes('LSADH_MIUI_USB_CONFIGURED')?'setprop: Permission denied':''}));
  await assert.rejects(denied.service.execute({serial:'A',action:'miui-usb-security',confirmed:true}),/Permission denied/);
});

test('MIUI restore validates backup and requires receipt before reporting completion',async()=>{
  const {service,calls}=miuiFixture(()=>({stdout:'LSADH_MIUI_USB_RESTORED'}));
  assert.equal((await service.execute({serial:'A',action:'miui-usb-security-restore',confirmed:true})).restored,true);
  const script=calls.at(-1).options.stdin;
  assert.ok(script.includes('Invalid backup directory'));assert.ok(script.includes('Incomplete backup'));assert.ok(script.includes('sha256sum'));
  await assert.rejects(miuiFixture().service.execute({serial:'A',action:'miui-usb-security-restore',confirmed:true}),/完整/);
});

test('ADB host repair reuses existing implementation and requires explicit global confirmation',async()=>{
  const {service,calls,restarts}=fixture();
  await assert.rejects(service.execute({action:'repair-adb'}));
  assert.equal((await service.execute({action:'repair-adb',confirmed:true})).scope,'host');
  assert.deepEqual(restarts,[{confirmed:true}]);assert.equal(calls.length,0);
});

test('temporary directory repair preserves content and demands root and final SELinux proof',async()=>{
  const {service,calls}=fixture((args,options)=>({stdout:options.stdin?.trim()==='id -u'?'0':'u:object_r:shell_data_file:s0 /data/local/tmp\nLSADH_TMP_REPAIRED'}));
  assert.equal((await service.execute({serial:'A',action:'repair-adb-tmp',confirmed:true})).verified,true);
  const script=calls.at(-1).options.stdin;
  assert.ok(script.includes('restorecon'));assert.ok(script.includes('chmod 771'));assert.ok(!/\brm\b/.test(script));
  const mismatch=fixture((args,options)=>({stdout:options.stdin?.trim()==='id -u'?'0':'u:object_r:system_data_file:s0 /data/local/tmp\nLSADH_TMP_REPAIRED'}));
  await assert.rejects(mismatch.service.execute({serial:'A',action:'repair-adb-tmp',confirmed:true}),{code:'ADB_UTILITY_VERIFY_FAILED'});
});
