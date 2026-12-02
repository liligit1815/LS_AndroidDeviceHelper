import test from 'node:test';
import assert from 'node:assert/strict';
import {AdbUtilitiesService} from '../../desktop/core/adb-utilities-service.mjs';

function fixture({initial={accelerometer_rotation:1,user_rotation:2},dimensions='1080x2400',hook}={}) {
  const state={...initial},calls=[];
  const service=new AdbUtilitiesService({adb:{execute:async args=>{
    calls.push(args);const override=await hook?.(args,state,calls);if(override)return {exitCode:0,stderr:'',...override};
    const cmd=args.slice(3);let stdout='';
    if(cmd.join(' ')==='pm list users')stdout='Users:\n\tUserInfo{0:Owner:13} running\n\tUserInfo{10:Second:10}';
    else if(cmd.join(' ')==='wm size')stdout=`Physical size: ${dimensions}`;
    else if(cmd[0]==='settings') {
      assert.equal(cmd[1],'--user');assert.equal(cmd[2],'10');assert.equal(cmd[4],'system');
      if(cmd[3]==='get')stdout=String(state[cmd[5]]);
      else if(cmd[3]==='put')state[cmd[5]]=Number(cmd[6]);
      else if(cmd[3]==='delete')state[cmd[5]]=null;
      else assert.fail('unexpected settings operation');
    } else assert.fail(`unexpected command: ${cmd}`);
    return {exitCode:0,stderr:'',stdout};
  }}});
  return {service,state,calls};
}
const payload=(value,extras={})=>({serial:'PHONE-A',action:'screen-rotation',value,user:10,confirmed:true,...extras});

test('rotation requires closed mode, explicit numeric user and confirmation before device access',async()=>{
  const {service,calls}=fixture();
  for(const input of [payload('sideways'),payload('auto',{user:undefined}),payload('auto',{user:'10'}),payload('auto',{user:-1}),payload('auto',{user:2147483648}),payload('auto',{user:10.2}),payload('auto',{confirmed:false})])await assert.rejects(service.execute(input));
  assert.equal(calls.length,0);
});

test('rotation reads and verifies both settings on the selected user and preserves auto rotation angle',async()=>{
  for(const [mode,angle,auto] of [['portrait',0,0],['landscape',1,0],['auto',2,1]]) {
    const {service,state,calls}=fixture({initial:{accelerometer_rotation:0,user_rotation:2}});
    const result=await service.execute(payload(mode));
    assert.deepEqual(state,{accelerometer_rotation:auto,user_rotation:angle});
    assert.deepEqual(result.previous,{accelerometer_rotation:0,user_rotation:2});
    assert.deepEqual(result.observed,state);assert.equal(result.user,10);assert.equal(result.verified,true);assert.equal(result.verification,'settings-only');
    assert.match(result.message,/应用或系统策略/);assert.ok(calls.every(args=>args[1]==='PHONE-A'));
    if(mode==='auto')assert.ok(!calls.some(args=>args.includes('wm')||args.includes('put')&&args.includes('user_rotation')));
  }
});

test('natural-landscape tablet maps portrait to a quarter turn rather than assuming zero is portrait',async()=>{
  for(const [mode,expected] of [['portrait',1],['landscape',0]]) {
    const {service}=fixture({dimensions:'2560x1600'});
    const result=await service.execute(payload(mode));
    assert.equal(result.naturalOrientation,'landscape');assert.equal(result.observed.user_rotation,expected);
  }
  for(const dimensions of ['1000x1000','0x2000','abc','999999x1']) {
    const {service,calls}=fixture({dimensions});
    await assert.rejects(service.execute(payload('portrait')),{code:'ADB_ROTATION_ORIENTATION_UNKNOWN'});
    assert.ok(!calls.some(args=>args.includes('put')));
  }
});

test('unknown user, malformed settings and unsuccessful process completion cannot write rotation',async()=>{
  for(const [hook,code] of [
    [args=>args.includes('users')?{stdout:'Users:\n UserInfo{0:Owner:13}'}:null,'ADB_UTILITY_UNSUPPORTED'],
    [args=>args.includes('get')?{stdout:'unexpected'}:null,'ADB_ROTATION_READ_FAILED'],
    [()=>({exitCode:2,stdout:''}),'ADB_UTILITY_FAILED'],
    [()=>({exitCode:null,stdout:''}),'ADB_UTILITY_FAILED'],
    [()=>({exitCode:undefined,stdout:''}),'ADB_ROTATION_COMMAND_FAILED'],
  ]) {
    const {service,calls}=fixture({hook});await assert.rejects(service.execute(payload('landscape')),{code});
    assert.ok(!calls.some(args=>args.includes('put')));
  }
});

test('partial write failure restores original values in reverse order and confirms the same user',async()=>{
  let failed=false;
  const {service,state,calls}=fixture({hook:(args,state)=>{
    if(!failed&&args.includes('put')&&args.includes('user_rotation')){state.user_rotation=1;failed=true;return {exitCode:1,stderr:'write failed'};}
  }});
  await assert.rejects(service.execute(payload('landscape')),error=>{
    assert.equal(error.code,'ADB_ROTATION_FAILED');assert.equal(error.rollback.verified,true);assert.equal(error.user,10);return true;
  });
  assert.deepEqual(state,{accelerometer_rotation:1,user_rotation:2});
  const writes=calls.filter(args=>args.includes('put'));
  assert.deepEqual(writes.slice(-2).map(args=>args.at(-2)),['user_rotation','accelerometer_rotation']);
});

test('readback mismatch restores absence using delete, while rollback failure is explicitly uncertain',async()=>{
  let ignored=false;
  const missing=fixture({initial:{accelerometer_rotation:null,user_rotation:null},hook:args=>{
    if(!ignored&&args.includes('put')&&args.includes('user_rotation')){ignored=true;return {stdout:''};}
  }});
  await assert.rejects(missing.service.execute(payload('landscape')),error=>error.rollback.verified===true);
  assert.deepEqual(missing.state,{accelerometer_rotation:null,user_rotation:null});
  assert.equal(missing.calls.filter(args=>args.includes('delete')).length,2);
  let failed=false;
  const broken=fixture({hook:args=>{
    if(args.includes('put')&&args.includes('user_rotation')){failed=true;throw new Error('device disconnected');}
    if(failed)throw new Error('device disconnected');
  }});
  await assert.rejects(broken.service.execute(payload('landscape')),error=>{
    assert.equal(error.rollback.verified,false);assert.ok(error.rollback.errors.length>=2);assert.match(error.message,/无法确认原值完整恢复/);return true;
  });
});
