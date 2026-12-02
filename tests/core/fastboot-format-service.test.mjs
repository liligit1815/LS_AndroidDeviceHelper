import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm, rename, symlink, copyFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {FastbootFormatService} from '../../desktop/core/fastboot-format-service.mjs';
import {sparseFixture} from '../helpers/sparse-fixture.mjs';

const exec = promisify(execFile), CAPACITY = 16384;
const target = (fsType = 'ext4', partition = 'userdata') => ({partition, fsType, capacity: CAPACITY, eraseBlockSize: 8192, logicalBlockSize: 512});
function image(fsType, {capacity = CAPACITY, corruptMagic = false, checksum = true} = {}) {
  const prefix = Buffer.alloc(8192);
  if (fsType === 'ext4') { prefix.writeUInt16LE(corruptMagic ? 0 : 0xef53, 1024 + 56); prefix.writeUInt32LE(2, 1024 + 24); prefix.writeUInt32LE(capacity / 4096, 1024 + 4); }
  else { prefix.writeUInt32LE(corruptMagic ? 0 : 0xf2f52010, 1024); prefix.writeUInt32LE(12, 1024 + 16); prefix.writeBigUInt64LE(BigInt(capacity / 4096), 1024 + 36); }
  return sparseFixture({blockSize: 4096, chunks: [{type: 'raw', bytes: prefix}, {type: 'dontCare', blocks: capacity / 4096 - 2}], checksum}).sparse;
}
async function fixture(t, overrides = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lsadh-format-test-')), tools = path.join(root, '工具 中文 & 空格'), temporary = path.join(root, '暂存 中文 空格');
  await mkdir(tools); await mkdir(temporary); t.after(() => rm(root, {recursive: true, force: true}));
  for (const name of ['fastboot.exe', 'mke2fs.exe', 'make_f2fs.exe', 'mke2fs.conf']) await writeFile(path.join(tools, name), name === 'mke2fs.conf' ? '[defaults]\nbase_features=ext_attr\n' : 'fixture only');
  const calls = [];
  const runner = async (executable, args, options) => {
    calls.push({executable, args, options});
    assert.notEqual(path.basename(executable), 'fastboot.exe');
    if (args[0] === '-V') return {exitCode: 0, stdout: path.basename(executable) === 'mke2fs.exe' ? 'mke2fs 1.47.0 (fixture)' : 'mkfs.f2fs 1.16.0 (fixture)', stderr: ''};
    const ext4 = path.basename(executable) === 'mke2fs.exe', output = args[ext4 ? args.length - 2 : args.length - 1];
    await writeFile(output, image(ext4 ? 'ext4' : 'f2fs'));
    return {exitCode: 0, stdout: 'generated fixture', stderr: ''};
  };
  const service = new FastbootFormatService({fastbootPath: path.join(tools, 'fastboot.exe'), runner, tempRoot: temporary, ...overrides});
  t.after(() => service.dispose()); return {root, tools, temporary, calls, runner, service};
}
test('tool evidence has stable ordered versions, configuration hash and no Fastboot invocation', async t => {
  const f = await fixture(t), first = await f.service.inspectTools({types: ['f2fs', 'ext4', 'ext4']}), second = await f.service.inspectTools({types: ['ext4', 'f2fs']});
  assert.deepEqual(first, second); assert.deepEqual(first.tools.map(item => item.fsType), ['ext4', 'f2fs']);
  assert.match(first.tools[0].version, /1\.47/); assert.equal(first.tools[0].configuration.version, first.tools[0].configuration.sha256); assert.equal(first.tools[1].configuration, null);
  assert.ok(f.calls.every(call => call.args.join(' ') === '-V'));
});
test('ext4 and f2fs generate only AOSP argv, validate sparse/filesystem geometry and verify before cleanup', async t => {
  const f = await fixture(t), result = await f.service.prepare({targets: [target(), target('f2fs', 'cache')]});
  assert.equal(result.status, 'ready'); assert.equal(result.images.length, 2);
  const generated = f.calls.filter(call => call.args[0] !== '-V');
  assert.deepEqual(generated[0].args, ['-t', 'ext4', '-b', '4096', '-E', 'android_sparse,stride=2,stripe-width=2', '-O', 'uninit_bg', result.images[0].path, '4']);
  assert.deepEqual(generated[0].options.env, {MKE2FS_CONFIG: path.join(f.tools, 'mke2fs.conf')});
  assert.deepEqual(generated[1].args, ['-S', String(CAPACITY), '-g', 'android', result.images[1].path]);
  assert.equal(generated[1].options.env, undefined);
  assert.ok(result.images.every(file => file.format === 'sparse' && file.expandedSize === CAPACITY && file.fileSize < file.capacity && /^[a-f0-9]{64}$/.test(file.sha256)));
  assert.deepEqual(await f.service.verify(result), {verified: true, id: result.id});
  const cleanup = await f.service.disposePreparation(result); assert.equal(cleanup.status, 'removed'); assert.deepEqual(await readdir(f.temporary), []);
  await assert.rejects(f.service.verify(result), {code: 'FASTBOOT_FORMAT_PREPARATION_INVALID'});
});
test('geometry, duplicate targets and unsupported type fail before running a generator', async t => {
  const f = await fixture(t);
  for (const bad of [{...target(), capacity: CAPACITY + 1}, {...target(), logicalBlockSize: 3}, {...target(), eraseBlockSize: 512, logicalBlockSize: 4096}, {...target(), fsType: 'raw'}, {...target(), capacity: 17 * 1024 ** 4}]) await assert.rejects(f.service.prepare({targets: [bad]}));
  await assert.rejects(f.service.prepare({targets: [target(), target()]}), {code: 'FASTBOOT_FORMAT_TARGET_INVALID'});
  assert.equal(f.calls.length, 0); assert.deepEqual(await readdir(f.temporary), []);
});
test('missing generator/config and source directory junction are unavailable without fake completion', async t => {
  const f = await fixture(t); await rm(path.join(f.tools, 'mke2fs.conf'));
  await assert.rejects(f.service.inspectTools({types: ['ext4']}), {code: 'FASTBOOT_FORMAT_TOOLS_UNAVAILABLE'});
  await rm(path.join(f.tools, 'make_f2fs.exe'));
  await assert.rejects(f.service.inspectTools({types: ['f2fs']}), {code: 'FASTBOOT_FORMAT_TOOLS_UNAVAILABLE'});
  const link = path.join(f.root, 'linked'); await symlink(f.tools, link, 'junction');
  const service = new FastbootFormatService({fastbootPath: path.join(link, 'fastboot.exe'), runner: f.runner, tempRoot: f.temporary}); t.after(() => service.dispose());
  await assert.rejects(service.inspectTools({types: ['ext4']}), {code: 'FASTBOOT_FORMAT_TOOLS_UNAVAILABLE'});
});
test('space minimum failure happens before any generator output or owned temporary directory', async t => {
  const f = await fixture(t, {getAvailableBytes: async () => 1024n});
  await assert.rejects(f.service.prepare({targets: [target()]}), {code: 'FASTBOOT_FORMAT_NO_SPACE'});
  assert.ok(f.calls.every(call => call.args[0] === '-V')); assert.deepEqual(await readdir(f.temporary), []);
});
test('changed source tools, config, manifest and generated image each invalidate preparation', async t => {
  for (const kind of ['fastboot.exe', 'mke2fs.exe', 'mke2fs.conf', 'image', 'manifest']) {
    const f = await fixture(t), result = await f.service.prepare({targets: [target()]});
    const file = kind === 'image' ? result.images[0].path : kind === 'manifest' ? result.manifestPath : path.join(f.tools, kind);
    await writeFile(file, 'modified'); await assert.rejects(f.service.verify(result), {code: 'FASTBOOT_FORMAT_INPUT_CHANGED'});
  }
});
test('same-directory DLL files are bound by membership, identity and hash', async t => {
  for (const change of ['modify', 'add', 'remove']) {
    const f = await fixture(t), dll = path.join(f.tools, 'libfixture.dll'); await writeFile(dll, 'bound dependency');
    const result = await f.service.prepare({targets: [target()]}); assert.equal(result.tools.dependencies.length, 1);
    if (change === 'modify') await writeFile(dll, 'changed');
    if (change === 'add') await writeFile(path.join(f.tools, 'new.dll'), 'new');
    if (change === 'remove') await rm(dll);
    await assert.rejects(f.service.verify(result), {code: 'FASTBOOT_FORMAT_INPUT_CHANGED'});
  }
});
test('external config includes are not silently trusted', async t => {
  const f = await fixture(t); await writeFile(path.join(f.tools, 'mke2fs.conf'), 'include other.conf\n');
  await assert.rejects(f.service.inspectTools({types: ['ext4']}), {code: 'FASTBOOT_FORMAT_TOOLS_UNAVAILABLE'}); assert.equal(f.calls.length, 0);
});
test('source changes during progress callback are checked again before running the generator', async t => {
  const f = await fixture(t);
  let attempted = false;
  f.service.runner = async (exe, args, options) => { if (args[0] !== '-V') attempted = true; return f.runner(exe, args, options); };
  const {writeFileSync} = await import('node:fs');
  await assert.rejects(f.service.prepare({targets: [target()], onProgress: event => { if (event.phase === 'generating-filesystem') writeFileSync(path.join(f.tools, 'mke2fs.conf'), 'changed'); }}), {code: 'FASTBOOT_FORMAT_INPUT_CHANGED'});
  assert.equal(attempted, false);
});
test('preparation is an immutable backend capability, not a renderer supplied file list', async t => {
  const f = await fixture(t), result = await f.service.prepare({targets: [target()]});
  await assert.rejects(f.service.verify({...result, id: 'forged'}), {code: 'FASTBOOT_FORMAT_PREPARATION_INVALID'});
  const modified = structuredClone(result); modified.images[0].sha256 = '0'.repeat(64);
  await assert.rejects(f.service.verify(modified), {code: 'FASTBOOT_FORMAT_PREPARATION_INVALID'});
  await assert.rejects(f.service.disposePreparation(modified), {code: 'FASTBOOT_FORMAT_PREPARATION_INVALID'});
  assert.deepEqual(await f.service.verify(result), {verified: true, id: result.id});
});
test('generator nonzero/null exit, malformed sparse and incorrect filesystem never return ready', async t => {
  for (const kind of ['nonzero', 'null', 'sparse', 'filesystem', 'capacity', 'raw']) {
    const f = await fixture(t); f.service.runner = async (exe, args, options) => {
      if (args[0] === '-V') return f.runner(exe, args, options);
      const output = args.at(-2);
      if (kind === 'nonzero') return {exitCode: 1, stderr: 'failure'};
      if (kind === 'null') return {exitCode: null, stdout: 'done'};
      await writeFile(output, kind === 'sparse' ? Buffer.from('bad!') : kind === 'raw' ? Buffer.alloc(CAPACITY) : image('ext4', {corruptMagic: kind === 'filesystem', capacity: kind === 'capacity' ? CAPACITY * 2 : CAPACITY}));
      return {exitCode: 0};
    };
    await assert.rejects(f.service.prepare({targets: [target()]}), error => { assert.equal(error.formatResult.status, 'failed'); assert.equal(error.formatResult.cleanup.status, 'removed'); return true; });
    assert.deepEqual(await readdir(f.temporary), []);
  }
});
test('valid sparse without declared CRC remains supported', async t => {
  const f = await fixture(t); f.service.runner = async (exe, args, options) => {
    if (args[0] === '-V') return f.runner(exe, args, options);
    await writeFile(args.at(-2), image('ext4', {checksum: false})); return {exitCode: 0};
  };
  const result = await f.service.prepare({targets: [target()]}); assert.equal(result.images[0].checksums.header, 'not-present');
});
test('whole preparation fails and cleans earlier generated items when later target fails', async t => {
  const f = await fixture(t); f.service.runner = async (exe, args, options) => {
    if (args[0] !== '-V' && path.basename(exe) === 'make_f2fs.exe') return {exitCode: 1};
    return f.runner(exe, args, options);
  };
  await assert.rejects(f.service.prepare({targets: [target(), target('f2fs', 'cache')]}), error => { assert.equal(error.formatResult.images.length, 1); assert.equal(error.formatResult.cleanup.status, 'removed'); return true; });
});
test('replaced owned directory is retained; cleanup never follows junction into another folder', async t => {
  const f = await fixture(t), result = await f.service.prepare({targets: [target()]}), moved = result.directory + '-moved', other = path.join(f.root, 'other');
  await mkdir(other); await writeFile(path.join(other, 'sentinel'), 'keep'); await rename(result.directory, moved); await symlink(other, result.directory, 'junction');
  const cleanup = await f.service.disposePreparation(result); assert.equal(cleanup.status, 'retained'); assert.equal(await readFile(path.join(other, 'sentinel'), 'utf8'), 'keep');
  assert.ok((await readdir(moved)).includes('manifest.json'));
});
test('cancellation waits for the injected local runner to settle and prevents following targets', async t => {
  const f = await fixture(t), controller = new AbortController(); let running = false, settled = false;
  f.service.runner = async (exe, args, options) => {
    if (args[0] === '-V') return f.runner(exe, args, options);
    running = true; controller.abort(); await new Promise(resolve => setTimeout(resolve, 20)); settled = true; return {exitCode: null};
  };
  await assert.rejects(f.service.prepare({targets: [target(), target('ext4', 'cache')], signal: controller.signal}), error => { assert.equal(error.code, 'FASTBOOT_FORMAT_CANCELLED'); assert.ok(running && settled); assert.equal(error.formatResult.cleanup.status, 'removed'); return true; });
});
test('dispose cancels owned jobs, awaits completion, cleans preparations and rejects new work', async t => {
  const f = await fixture(t); let started; const waiting = new Promise(resolve => { started = resolve; });
  f.service.runner = async (exe, args, options) => {
    if (args[0] === '-V') return f.runner(exe, args, options);
    started(); await new Promise(resolve => options.signal.addEventListener('abort', resolve, {once: true})); return {exitCode: null};
  };
  const pending = f.service.prepare({targets: [target()]}); const rejected = assert.rejects(pending, {code: 'FASTBOOT_FORMAT_CANCELLED'});
  await waiting; await f.service.dispose(); await rejected; assert.deepEqual(await readdir(f.temporary), []);
  await assert.rejects(f.service.inspectTools({types: ['ext4']}), {code: 'FASTBOOT_FORMAT_DISPOSED'});
});

test('production default runner executes real local fake generators with Chinese and space paths', {skip: process.platform !== 'win32'}, async t => {
  const f = await fixture(t), source = path.join(f.root, 'FakeFormat.cs'), compiled = path.join(f.root, 'fake-format.exe');
  await writeFile(source, String.raw`using System;using System.IO;class P{static int Main(string[] a){string name=Path.GetFileName(Environment.GetCommandLineArgs()[0]);bool ext=name=="mke2fs.exe";if(a.Length==1&&a[0]=="-V"){Console.WriteLine(ext?"mke2fs 1.47.0 fixture":"mkfs.f2fs 1.16.0 fixture");return 0;}if(ext&&!File.Exists(Environment.GetEnvironmentVariable("MKE2FS_CONFIG")))return 8;string file=a[ext?a.Length-2:a.Length-1];long capacity=ext?long.Parse(a[a.Length-1])*4096:long.Parse(a[1]);byte[] prefix=new byte[8192];Action<int,byte[]>put=(at,bytes)=>Buffer.BlockCopy(bytes,0,prefix,at,bytes.Length);if(ext){put(1080,BitConverter.GetBytes((ushort)0xef53));put(1048,BitConverter.GetBytes(2));put(1028,BitConverter.GetBytes((uint)(capacity/4096)));}else{put(1024,BitConverter.GetBytes((uint)0xf2f52010));put(1040,BitConverter.GetBytes(12));put(1060,BitConverter.GetBytes((ulong)(capacity/4096)));}using(var w=new BinaryWriter(File.Open(file,FileMode.Create))){w.Write((uint)0xed26ff3a);w.Write((ushort)1);w.Write((ushort)0);w.Write((ushort)28);w.Write((ushort)12);w.Write((uint)4096);w.Write((uint)(capacity/4096));w.Write((uint)2);w.Write((uint)0);w.Write((ushort)0xcac1);w.Write((ushort)0);w.Write((uint)2);w.Write((uint)8204);w.Write(prefix);w.Write((ushort)0xcac3);w.Write((ushort)0);w.Write((uint)(capacity/4096-2));w.Write((uint)12);}return 0;}}`);
  await exec('C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe', ['/nologo', '/target:exe', `/out:${compiled}`, source], {windowsHide: true});
  for (const name of ['mke2fs.exe', 'make_f2fs.exe']) await copyFile(compiled, path.join(f.tools, name));
  const service = new FastbootFormatService({fastbootPath: path.join(f.tools, 'fastboot.exe'), tempRoot: f.temporary}); t.after(() => service.dispose());
  const result = await service.prepare({targets: [target(), target('f2fs', 'cache')]}); assert.equal(result.images.length, 2); assert.equal((await service.verify(result)).verified, true);
  assert.ok(result.images.every(item => item.path.includes('中文 空格'))); assert.equal((await service.disposePreparation(result)).status, 'removed');
});
