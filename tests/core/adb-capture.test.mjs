import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {AdbCaptureService} from '../../desktop/core/adb-capture-service.mjs';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1kAAAAASUVORK5CYII=','base64');
test('screenshot binds the device, preserves existing files, verifies PNG and cleans scratch files',async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'lsadh-capture-test-'));try{
    await writeFile(path.join(directory,'existing.png'),'keep');const calls=[];let image=png;
    const service=new AdbCaptureService({adb:{execute:async args=>{calls.push(args);if(args[2]==='pull')await writeFile(args.at(-1),image);return {stdout:args.at(-1).includes('stat -c')?String(image.length):''};}}});
    const result=await service.screenshot({serial:'PHONE',outputRoot:directory});assert.deepEqual(await readFile(result.path),png);assert.equal(await readFile(path.join(directory,'existing.png'),'utf8'),'keep');assert.ok(calls.every(a=>a[1]==='PHONE'));assert.match(calls.at(-1).at(-1),/^rm -f '\/data\/local\/tmp\/lsadh-screenshot-/);
    image=Buffer.alloc(png.length);await assert.rejects(service.screenshot({serial:'PHONE',outputRoot:directory}),/PNG/);assert.equal((await readdir(directory)).length,2);
  }finally{await rm(directory,{recursive:true,force:true});}
});
