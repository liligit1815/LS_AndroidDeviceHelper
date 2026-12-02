import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,symlink} from 'node:fs/promises';
import {AdbFilesService,buildFileOperationScript} from '../../desktop/core/adb-files-service.mjs';

const entry=(name,type='file',directory='/sdcard')=>({name,type,path:`${directory}/${name}`,size:3});
function fixture(entries=[entry('source.txt')],output='LSADH_FILE_OPERATION_OK') {
  const calls=[];
  const service=new AdbFilesService({adb:{execute:async(args,options)=>{calls.push({args,options});return {exitCode:0,stdout:output};}}});
  service.list=async({directory})=>({entries:entries.filter(item=>path.posix.dirname(item.path)===directory)});
  return {service,calls};
}

test('file mutations reject missing consent, unknown actions and out-of-root or invalid input before commands',async()=>{
  const {service,calls}=fixture();
  for(const input of [
    {action:'move',paths:['/sdcard/source.txt'],directory:'/sdcard/other'},
    {action:'delete-all',confirmed:true},
    {action:'copy',paths:['/data/local/x'],directory:'/sdcard',confirmed:true},
    {action:'copy',paths:['/sdcard'],directory:'/sdcard',confirmed:true},
    {action:'rename',paths:['/sdcard/source.txt'],name:'../escape',confirmed:true},
    {action:'create-text',directory:'/sdcard',name:'x.txt',content:'a\0b',confirmed:true},
    {action:'create-text',directory:'/sdcard',name:'x.txt',content:'a'.repeat(1024*1024+1),confirmed:true},
  ])await assert.rejects(service.act({serial:'A',...input}));
  assert.equal(calls.length,0);
});

test('rename/copy/move and text creation preserve explicit serial and use verified fixed scripts',async()=>{
  for(const action of ['rename','copy','move','create-text']) {
    const {service,calls}=fixture();
    const result=await service.act({serial:'device-B',action,paths:['/sdcard/source.txt'],directory:'/sdcard/dest',name:'new.txt',content:'中文\ntext',confirmed:true});
    assert.equal(result.results[0].status,'success');
    assert.deepEqual(calls[0].args,['-s','device-B','shell','sh -s']);
    assert.ok(calls[0].options.stdin.includes('Path outside shared storage'));
    assert.ok(calls[0].options.stdin.includes('readlink -f'));
    assert.ok(calls[0].options.stdin.includes('mv -T -n'));
  }
});

test('conflicts retain both copies by default, skip explicitly and only replace ordinary files',async()=>{
  const entries=[entry('source.txt'),entry('source.txt','file','/sdcard/dest')];
  const {service,calls}=fixture(entries);
  assert.equal((await service.act({serial:'A',action:'copy',paths:['/sdcard/source.txt'],directory:'/sdcard/dest',confirmed:true})).results[0].path,'/sdcard/dest/source (1).txt');
  const skipped=await service.act({serial:'A',action:'copy',paths:['/sdcard/source.txt'],directory:'/sdcard/dest',decision:'skip',confirmed:true});
  assert.equal(skipped.results[0].status,'skipped');assert.equal(calls.length,1);
  await service.act({serial:'A',action:'copy',paths:['/sdcard/source.txt'],directory:'/sdcard/dest',decision:'replace',confirmed:true});
  assert.ok(calls.at(-1).options.stdin.includes('mv -T -f'));
  const blocked=fixture([entry('source.txt'),entry('source.txt','folder','/sdcard/dest')]);
  assert.equal((await blocked.service.act({serial:'A',action:'copy',paths:['/sdcard/source.txt'],directory:'/sdcard/dest',decision:'replace',confirmed:true})).results[0].status,'failed');
  assert.equal(blocked.calls.length,0);
});

test('source links, nesting, missing acknowledgement and Android exit-zero errors cannot succeed',async()=>{
  const link=fixture([entry('source.txt','symlink')]);
  assert.equal((await link.service.act({serial:'A',action:'copy',paths:['/sdcard/source.txt'],directory:'/sdcard/dest',confirmed:true})).results[0].status,'failed');
  assert.equal(link.calls.length,0);
  const folder=fixture([entry('folder','folder')]);
  assert.equal((await folder.service.act({serial:'A',action:'move',paths:['/sdcard/folder'],directory:'/sdcard/folder/child',confirmed:true})).results[0].status,'failed');
  for(const output of ['', 'Permission denied','LSADH_FILE_OPERATION_OK\nError: denied']) {
    const {service}=fixture([],output);
    assert.equal((await service.act({serial:'A',action:'create-text',directory:'/sdcard',name:'x.txt',confirmed:true})).results[0].status,'failed');
  }
});

const bash=process.platform==='win32'?'C:\\Program Files\\Git\\bin\\bash.exe':'/bin/bash';
function shellPath(value) {return process.platform==='win32'?`/${value[0].toLowerCase()}${value.slice(2).replaceAll('\\','/')}`:value;}
function executeInSandbox(script,directory) {
  const result=spawnSync(bash,['--noprofile','--norc','-s'],{input:script.replaceAll('/sdcard',shellPath(directory)),encoding:'utf8',windowsHide:true,timeout:30_000});
  return result;
}

test('generated scripts copy nested directories, preserve arbitrary names and move without leftovers',{skip:!existsSync(bash)},async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'lsadh-file-op-'));
  try {
    await mkdir(path.join(root,'source','nested'),{recursive:true});await mkdir(path.join(root,'dest'));
    await writeFile(path.join(root,'source','nested','value.txt'),'content');
    const copied=executeInSandbox(buildFileOperationScript({action:'copy',source:'/sdcard/source',directory:'/sdcard/dest',name:'copy'}),root);
    assert.equal(copied.status,0,copied.stderr||copied.stdout);
    assert.equal(await readFile(path.join(root,'dest','copy','nested','value.txt'),'utf8'),'content');
    const named="O'Brien;$(touch injected).txt";
    const text=executeInSandbox(buildFileOperationScript({action:'create-text',directory:'/sdcard/dest',name:named,content:'中文\ntext'}),root);
    assert.equal(text.status,0,text.stderr||text.stdout);
    assert.equal(await readFile(path.join(root,'dest',named),'utf8'),'中文\ntext');
    assert.equal(existsSync(path.join(root,'injected')),false);
    const moved=executeInSandbox(buildFileOperationScript({action:'move',source:'/sdcard/source',directory:'/sdcard',name:'renamed'}),root);
    assert.equal(moved.status,0,moved.stderr||moved.stdout);assert.equal(existsSync(path.join(root,'source')),false);
    assert.equal(await readFile(path.join(root,'renamed','nested','value.txt'),'utf8'),'content');
    assert.equal((await readdir(path.join(root,'dest'))).some(name=>name.endsWith('.work')),false);
  } finally {await rm(root,{recursive:true,force:true});}
});

test('generated scripts refuse a newly appeared destination and clean only their temporary output',{skip:!existsSync(bash)},async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'lsadh-file-conflict-'));
  try {
    await writeFile(path.join(root,'source.txt'),'new');await writeFile(path.join(root,'keep.txt'),'original');
    const rejected=executeInSandbox(buildFileOperationScript({action:'copy',source:'/sdcard/source.txt',directory:'/sdcard',name:'keep.txt'}),root);
    assert.notEqual(rejected.status,0);assert.equal(await readFile(path.join(root,'keep.txt'),'utf8'),'original');
    const replace=executeInSandbox(buildFileOperationScript({action:'copy',source:'/sdcard/source.txt',directory:'/sdcard',name:'keep.txt',replace:true}),root);
    assert.equal(replace.status,0,replace.stderr||replace.stdout);assert.equal(await readFile(path.join(root,'keep.txt'),'utf8'),'new');
    const disrupted='cp() { command cp "$@"; printf changed > "$source"; }\n'+buildFileOperationScript({action:'copy',source:'/sdcard/source.txt',directory:'/sdcard',name:'failed.txt'});
    const failed=executeInSandbox(disrupted,root);
    assert.notEqual(failed.status,0);assert.equal(existsSync(path.join(root,'failed.txt')),false);
    assert.deepEqual((await readdir(root)).sort(),['keep.txt','source.txt']);
  } finally {await rm(root,{recursive:true,force:true});}
});

test('generated scripts reject a real parent link escape and links nested inside a copied directory',{skip:!existsSync(bash)},async t=>{
  const parent=await mkdtemp(path.join(os.tmpdir(),'lsadh-file-boundary-'));
  const root=path.join(parent,'shared'),outside=path.join(parent,'outside');
  try {
    await mkdir(root);await mkdir(outside);await mkdir(path.join(root,'source'));
    await writeFile(path.join(outside,'secret.txt'),'must remain outside');
    try {
      await symlink(outside,path.join(root,'escape'),process.platform==='win32'?'junction':'dir');
      await symlink(outside,path.join(root,'source','nested-link'),process.platform==='win32'?'junction':'dir');
    } catch(error) {
      if(['EPERM','EACCES','ENOTSUP'].includes(error.code)){t.skip('Host cannot create link fixtures');return;}
      throw error;
    }
    const escaped=executeInSandbox(buildFileOperationScript({action:'copy',source:'/sdcard/escape/secret.txt',directory:'/sdcard',name:'leak.txt'}),root);
    assert.notEqual(escaped.status,0,escaped.stdout);
    assert.equal(existsSync(path.join(root,'leak.txt')),false);
    const nested=executeInSandbox(buildFileOperationScript({action:'copy',source:'/sdcard/source',directory:'/sdcard',name:'copied'}),root);
    assert.notEqual(nested.status,0,nested.stdout);
    assert.equal(existsSync(path.join(root,'copied')),false);
    assert.equal(await readFile(path.join(outside,'secret.txt'),'utf8'),'must remain outside');
  } finally {await rm(parent,{recursive:true,force:true});}
});
