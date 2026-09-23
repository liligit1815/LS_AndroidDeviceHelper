import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {parsePayloadManifest,readPayloadMetadata,protobufFields} from '../../desktop/core/payload-metadata.mjs';
import {runCommand} from '../../desktop/core/command-runner.mjs';
import {fixture} from '../helpers/payload-fixture.mjs';
import {resourceTest} from '../helpers/resource-test.mjs';
test('Payload metadata reads real sizes and hashes and blocks incremental inputs',()=>{
  const sample=fixture();const parsed=parsePayloadManifest(sample.manifest);assert.equal(parsed.partitions[0].size,4096);assert.equal(parsed.partitions[0].sha256,sample.hash);
  for(const options of [{minor:1},{old:true},{type:4},{name:'../bad'},{name:'CON'}])assert.throws(()=>parsePayloadManifest(fixture(options).manifest));
  assert.throws(()=>protobufFields(Buffer.from([0x80])));assert.throws(()=>protobufFields(Buffer.from([0x0a,0x40,0])));
});
resourceTest('bundled Windows payload extractor produces the exact verified image from a generated full OTA',{resources:[path.resolve('tool/win32-x64/payload-dumper/payload-dumper-go.exe')],skip:process.platform!=='win32'},async()=>{
  if(process.platform!=='win32')return;
  const dir=await mkdtemp(path.join(os.tmpdir(),'lsadh-payload-test-'));try{
    const sample=fixture(),file=path.join(dir,'payload.bin'),output=path.join(dir,'out');await writeFile(file,sample.file);
    const metadata=await readPayloadMetadata(file);assert.equal(metadata.partitions.length,1);
    const executable=path.resolve('tool/win32-x64/payload-dumper/payload-dumper-go.exe');
    await runCommand(executable,['-q','-p','boot','-o',output,file],{timeoutMs:30000});
    assert.deepEqual(await readFile(path.join(output,'boot.img')),sample.data);
    const truncated=sample.file.subarray(0,28);await writeFile(file,truncated);await assert.rejects(readPayloadMetadata(file),/不完整/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
