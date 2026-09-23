import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {PayloadService} from '../../desktop/core/payload-service.mjs';
import {fixture} from '../helpers/payload-fixture.mjs';
import {zip} from '../helpers/zip-fixture.mjs';
test('OTA ZIP source reads only the root Payload and disposes its owned cache',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'lsadh-payload-zip-'));try{
    const file=path.join(root,'ota.zip'),service=new PayloadService({temporaryRoot:root});await writeFile(file,zip([['payload.bin',fixture().file],['META-INF/test','ignored']]));
    const ready=await service.prepare({source:file,requestId:randomUUID()});assert.equal(ready.partitions[0].name,'boot');assert.equal((await readdir(root)).length,2);await service.dispose();assert.deepEqual(await readdir(root),['ota.zip']);
    await writeFile(file,zip([['payload.bin',fixture().file],['payload.bin',fixture().file]]));await assert.rejects(service.prepare({source:file,requestId:randomUUID()}),/重复/);assert.deepEqual(await readdir(root),['ota.zip']);
  }finally{await rm(root,{recursive:true,force:true});}
});
test('Payload service verifies output and publishes a new directory without replacing existing images',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'lsadh-payload-service-'));try{
    const sample=fixture(),file=path.join(root,'payload.bin');await writeFile(file,sample.file);await writeFile(path.join(root,'boot.img'),'existing');
    const service=new PayloadService({temporaryRoot:root,executable:'test',runner:async(_exe,args)=>{await writeFile(path.join(args[args.indexOf('-o')+1],'boot.img'),sample.data);return {stdout:''};}});
    const ready=await service.prepare({source:root,requestId:randomUUID()});assert.equal(ready.partitions[0].name,'boot');
    const id=randomUUID(),result=await service.extract({token:ready.token,names:['boot'],outputRoot:root,requestId:id});
    assert.equal(await readFile(path.join(root,'boot.img'),'utf8'),'existing');assert.deepEqual(await readFile(path.join(result.directory,'boot.img')),sample.data);assert.equal(service.status(id).status,'success');
    assert.equal(result.partitions[0].sha256,sample.hash);await service.release(ready.token);
    await assert.rejects(service.extract({token:ready.token,names:['boot'],outputRoot:root,requestId:randomUUID()}),/失效/);
  }finally{await rm(root,{recursive:true,force:true});}
});
test('Payload service cancels extraction and cleans incomplete output after verification failure',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'lsadh-payload-failure-'));try{
    const sample=fixture(),file=path.join(root,'payload.bin');await writeFile(file,sample.file);
    const service=new PayloadService({temporaryRoot:root,executable:'test',runner:async(_exe,args)=>{await writeFile(path.join(args[args.indexOf('-o')+1],'boot.img'),Buffer.alloc(4096));return {stdout:''};}});
    const ready=await service.prepare({source:file,requestId:randomUUID()});await assert.rejects(service.extract({token:ready.token,names:['boot'],outputRoot:root,requestId:randomUUID()}),/SHA-256/);
    assert.deepEqual(await readdir(root),['payload.bin']);
    let started;const signalReady=new Promise(resolve=>{started=resolve;});service.runner=async(_exe,_args,{signal})=>{started();return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}));};
    const id=randomUUID(),pending=service.extract({token:ready.token,names:['boot'],outputRoot:root,requestId:id});await signalReady;assert.equal(service.cancel(id).requested,true);await assert.rejects(pending,e=>e.code==='PAYLOAD_CANCELLED');assert.equal(service.status(id).status,'cancelled');assert.deepEqual(await readdir(root),['payload.bin']);
  }finally{await rm(root,{recursive:true,force:true});}
});
test('Payload source download checks completeness and source changes invalidate inspection',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'lsadh-payload-source-'));try{
    const sample=fixture(),service=new PayloadService({temporaryRoot:root,fetcher:async()=>new Response(sample.file,{headers:{'content-length':String(sample.file.length+1)}})});
    await assert.rejects(service.prepare({source:'https://example.test/ota',requestId:randomUUID()}),/不完整/);assert.deepEqual(await readdir(root),[]);
    const file=path.join(root,'payload.bin');await writeFile(file,sample.file);const ready=await service.prepare({source:file,requestId:randomUUID()});await writeFile(file,Buffer.from('changed'));
    await assert.rejects(service.extract({token:ready.token,names:['boot'],outputRoot:root,requestId:randomUUID()}),/已变化/);
  }finally{await rm(root,{recursive:true,force:true});}
});
