import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {inspectModuleZip,AdbModulesService} from '../../desktop/core/adb-modules-service.mjs';
import {zip} from '../helpers/zip-fixture.mjs';
test('module ZIP inspection requires one root descriptor and rejects traversal',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'lsadh-module-test-'));try{
    const file=path.join(dir,'module.zip'),props='id=hello.module\nname=Hello\nversion=1\nversionCode=1';
    await writeFile(file,zip([['module.prop',props],['customize.sh','echo hello']]));
    assert.equal((await inspectModuleZip(file)).id,'hello.module');
    for(const entries of [[['nested/module.prop',props]],[['module.prop',props],['module.prop',props]],[['module.prop',props],['../outside','x']]]){await writeFile(file,zip(entries));await assert.rejects(inspectModuleZip(file));}
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('failed install cannot succeed merely because an older module exists and cleans its own transfer',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'lsadh-module-install-'));try{
    const file=path.join(dir,'module.zip'),payload=zip([['module.prop','id=hello.module\nversion=2\nversionCode=2']]);await writeFile(file,payload);
    const calls=[];const service=new AdbModulesService({adb:{execute:async args=>{calls.push(args);const script=args.at(-1);if(script.includes('stat -c'))return {stdout:String(payload.length)};if(script.includes('head -c'))return {stdout:'id=hello.module\nversion=1\nversionCode=1'};return {stdout:''};}}});service.requireManager=async()=>({binary:'magisk'});
    await assert.rejects(service.install({serial:'PHONE',manager:'magisk',zipPath:file,confirmed:true}),/版本/);
    const cleanup=calls.at(-1);assert.equal(cleanup[1],'PHONE');assert.match(cleanup.at(-1),/^rm -f '\/data\/local\/tmp\/lsadh-module-[a-f0-9-]+\.zip'$/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
