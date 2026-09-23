import test from 'node:test';
import assert from 'node:assert/strict';
import {buildScrcpyArgs} from '../../desktop/core/scrcpy-service.mjs';

test('R5 mirror options map independently to bundled scrcpy options',()=>{
  const args=buildScrcpyArgs('PHONE',{maxSize:0,maxFps:30,bitRateMbps:7,stayAwake:false,alwaysOnTop:true,lockOrientation:true,audio:false,clipboard:false,fullscreen:true,orientation:270});
  assert.ok(args.includes('--video-bit-rate=7M'));
  assert.ok(args.includes('--max-fps=30'));
  assert.ok(args.includes('--always-on-top'));
  assert.ok(args.includes('--capture-orientation=@'));
  assert.ok(args.includes('--orientation=270'));
  assert.ok(!args.includes('--stay-awake'));
  assert.ok(!args.some(a=>a.startsWith('--max-size=')));
  assert.ok(args.includes('--no-audio'));
  assert.ok(args.includes('--no-clipboard-autosync'));
  assert.ok(args.includes('--fullscreen'));
});
test('R5 mirror rejects invalid settings before starting a device process',()=>{
  for(const options of [{bitRateMbps:0},{bitRateMbps:101},{bitRateMbps:'8M'},{maxSize:-1},{maxSize:8193},{maxFps:1000},{alwaysOnTop:'true'},{lockOrientation:1}])assert.throws(()=>buildScrcpyArgs('PHONE',options));
});
