import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, readFile, readdir, rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import {startCommand, listActiveCommands} from '../../desktop/core/command-runner.mjs';
import {AdbPartitionsService, parseAdbPartitionScan, buildAdbPartitionScanScript, buildAdbPartitionReadScript, streamAdbPartition, requireAdbPartitionAccess} from '../../desktop/core/adb-partitions-service.mjs';
import {buildRawprogramBundle} from '../../desktop/core/rawprogram-export.mjs';
import {crc32, validateGpt} from '../../desktop/core/gpt-format.mjs';
import {AdbGptService} from '../../desktop/core/adb-gpt-service.mjs';

const identity = {deviceSerial: 'HARDWARE-A', bootSerial: 'BOOT-A', bootId: '12345678-1234-1234-1234-123456789abc', productDevice: 'sample', fingerprint: 'vendor/sample/build', slotSuffix: '_a'};
function record(name = 'boot_a', options = {}) {
  const kernel = options.kernel ?? 'sda1', size = options.size ?? 1024;
  return [name, `/dev/block/by-name/${name}`, `/dev/block/${kernel}`, options.dev ?? '8:1', options.sysfs ?? `/sys/devices/platform/test/block/sda/${kernel}`, String(size / 512), String(size), '512', options.mounts ?? ''];
}
function topologyNode(kernel, dev, {sysfs,holders=[],slaves=[],parent='',mounts='',initMounts=mounts}={}) {
  return [kernel,dev,sysfs??(kernel.startsWith('dm-')?`/sys/devices/virtual/block/${kernel}`:`/sys/devices/platform/test/block/sda${kernel==='sda'?'':`/${kernel}`}`),holders.join('\n'),slaves.join('\n'),parent,mounts,initMounts];
}
function defaultTopology(records) {
  const nodes=new Map();
  for(const row of records){const kernel=row[2].split('/').at(-1);if(!nodes.has(kernel))nodes.set(kernel,topologyNode(kernel,row[3].split(':').map(value=>Number.parseInt(value,16)).join(':'),{sysfs:row[4],parent:'sda',mounts:row[8]}));}
  if(nodes.size)nodes.set('sda',topologyNode('sda','8:0'));
  return [...nodes.values()];
}
function protocol({ids = identity, records = [record()], skipped = [], topology=defaultTopology(records), accessMode='su',uid='0',namespaces=['mnt:[10]','mnt:[11]']} = {}) {
  return ['LSADH_PARTITIONS_V2', 'I', accessMode,uid,...Object.keys(identity).map(key => ids[key]),'N',...namespaces,...topology.flatMap(row=>['T',...row]),...records.flatMap(row => ['P', ...row]), ...skipped.flatMap(row => ['S', ...row]), 'E', ''].join('\0');
}
function fakeAdb(outputs = [protocol()]) {
  let count = 0;
  return {calls: [], executable: 'fake-adb', async execute(args, options) {
    this.calls.push({args, options});
    const stdout = outputs[Math.min(count++, outputs.length - 1)];
    if (stdout instanceof Error) throw stdout;
    return {exitCode: 0, stdout, stderr: ''};
  }};
}
const hash = buffer => createHash('sha256').update(buffer).digest('hex');
async function temporary(t) { const directory = await mkdtemp(path.join(os.tmpdir(), 'lsadh-partitions-test-')); t.after(() => rm(directory, {recursive: true, force: true})); return directory; }
async function planFor(service, serial = 'DEVICE-A', format = 'img') {
  const snapshot = await service.scan({serial});
  return service.inspectBackup({serial, scanId: snapshot.scanId, partitionIds: snapshot.partitions.map(partition => partition.id), format});
}
function optionsFor(plan, outputDirectory) { return {serial: plan.serial, planId: plan.planId, snapshotHash: plan.snapshotHash, outputDirectory}; }

function gptFixture({sectorSize=512,name='not-the-by-name-label',lun=3}={}) {
  const totalSectors=128,array=Buffer.alloc(16384),arraySectors=array.length/sectorSize,backupStart=totalSectors-1-arraySectors,first=2+arraySectors;
  array.fill(1,0,16);array.fill(2,16,32);array.writeBigUInt64LE(BigInt(first+2),32);array.writeBigUInt64LE(BigInt(first+3),40);Buffer.from(name,'utf16le').copy(array,56);
  const mbr=Buffer.alloc(sectorSize);mbr.writeUInt16LE(0xaa55,510);mbr[450]=0xee;mbr.writeUInt32LE(1,454);mbr.writeUInt32LE(totalSectors-1,458);
  const header=role=>{const bytes=Buffer.alloc(sectorSize);bytes.write('EFI PART');bytes.writeUInt32LE(0x10000,8);bytes.writeUInt32LE(92,12);bytes.writeBigUInt64LE(BigInt(role==='primary'?1:totalSectors-1),24);bytes.writeBigUInt64LE(BigInt(role==='primary'?totalSectors-1:1),32);bytes.writeBigUInt64LE(BigInt(first),40);bytes.writeBigUInt64LE(BigInt(backupStart-1),48);bytes.fill(3,56,72);bytes.writeBigUInt64LE(BigInt(role==='primary'?2:backupStart),72);bytes.writeUInt32LE(128,80);bytes.writeUInt32LE(128,84);bytes.writeUInt32LE(crc32(array),88);bytes.writeUInt32LE(crc32(bytes.subarray(0,92)),16);return bytes;};
  const primaryHeader=header('primary'),backupHeader=header('backup'),primaryBytes=Buffer.concat([mbr,primaryHeader,array]),backupBytes=Buffer.concat([array,backupHeader]);
  const gpt=validateGpt({mbr,primaryHeader,backupHeader,primaryEntries:array,backupEntries:array,sectorSize,totalSectors});
  const base=parseAdbPartitionScan(protocol());
  const disk={id:'disk-8-0',blockPath:'/dev/block/sda',kernelName:'sda',major:8,minor:0,deviceNumberHex:'8:0',sysfsPath:'/sys/devices/platform/test/block/sda',sectorSize,physicalBlockSize:sectorSize,size:totalSectors*sectorSize,totalSectors,lun,
    lunEvidence:lun===null?null:{kind:'scsi-address',address:`0:0:0:${lun}`,devicePath:`/sys/devices/platform/test/host0/target0:0:0/0:0:0:${lun}`},status:'verified',canGenerateRawprogram:lun!==null,gpt,
    partitionNodes:[{major:8,minor:1,blockPath:'/dev/block/sda1',kernelName:'sda1',sysfsPath:'/sys/devices/platform/test/block/sda/sda1',parentMajor:8,parentMinor:0,startBytes:(first+2)*sectorSize,size:sectorSize*2,partitionNumber:1,gptIndex:1}],
    artifacts:[{kind:'primary',startLba:0,sectorCount:primaryBytes.length/sectorSize,byteLength:primaryBytes.length,bytes:primaryBytes,sha256:hash(primaryBytes)},{kind:'backup',startLba:backupStart,sectorCount:backupBytes.length/sectorSize,byteLength:backupBytes.length,bytes:backupBytes,sha256:hash(backupBytes)}]};
  return {scanId:'gpt-scan-1',snapshotHash:'a'.repeat(64),serial:'DEVICE-A',accessMode:'su',identity:base.identity,disks:[disk],partitions:[],createdAt:1000,expiresAt:301000};
}
function fakeGpt(snapshots) {
  let count=0,current;
  return {calls:[],async scan(options){this.calls.push(options);current=structuredClone(snapshots[Math.min(count++,snapshots.length-1)]);return {...current,scanId:`gpt-scan-${count}`};},
    resolveSnapshot(options){assert.equal(options.serial,'DEVICE-A');assert.equal(options.accessMode,'su');return structuredClone({...current,scanId:options.scanId});}};
}
async function rawprogramPlan(service) {
  const scan=await service.scan({serial:'DEVICE-A'});
  return service.inspectBackup({serial:'DEVICE-A',scanId:scan.scanId,partitionIds:scan.partitions.map(item=>item.id),includeRawprogram:true});
}

test('scan parses correlated block geometry and mountinfo targets and collapses aliases', () => {
  const parsed = parseAdbPartitionScan(protocol({records: [record('boot_a', {mounts: '/system\\040root'})]}));
  assert.equal(parsed.partitions[0].size, 1024);
  assert.equal(parsed.partitions[0].sectors, 2);
  assert.deepEqual(parsed.partitions[0].mountPoints, ['/system root']);
  assert.equal(parsed.partitions[0].mounted, true);
  assert.equal(parsed.partitions[0].activity, 'observed-active');
  const first = record(), second = record(); second[1] = '/dev/block/platform/chip/by-name/boot_a';
  const combined = parseAdbPartitionScan(protocol({records: [first, second]}));
  assert.equal(combined.partitions.length, 1); assert.equal(combined.partitions[0].aliases.length, 2);
  assert.ok(combined.warnings.some(warning => warning.code === 'live-read'));
});

test('scan rejects arbitrary file targets, mismatched sysfs, unsafe names and overflowing geometry', () => {
  for (const [index, replacement] of [
    [0, '../boot'], [1, '/data/local/tmp/by-name/boot_a'], [2, '/data/secret'], [2, '/dev/block/subdir/sda1'],
    [3, 'zz:1'], [3, '1000:1'], [4, '/sys/devices/../../block/sda1'], [4, '/sys/devices/virtual/block/sdb1'],
    [5, '3'], [6, '9007199254740993'], [6, '0'], [7, '768'], [8, 'relative'],
  ]) {
    const row = record(); row[index] = replacement;
    assert.throws(() => parseAdbPartitionScan(protocol({records: [row]})), String(replacement));
  }
  const other = record('boot_a', {kernel: 'sda2', dev: '8:2'});
  assert.throws(() => parseAdbPartitionScan(protocol({records: [record(), other]})), /同名/);
  assert.throws(() => parseAdbPartitionScan(protocol({ids: {...identity, bootId: ''}})), /启动身份/);
  assert.throws(() => parseAdbPartitionScan(protocol().slice(0, -2)), /完整|结束/);
  assert.throws(() => parseAdbPartitionScan('su: denied\n' + protocol()), /协议/);
  assert.throws(() => parseAdbPartitionScan(protocol() + 'junk\0'), /额外/);
  assert.throws(() => parseAdbPartitionScan(protocol({records: []})), /没有/);
});

test('scan and raw read scripts are root-gated, read-only and bind actual device identity and block descriptor', () => {
  const scan = buildAdbPartitionScanScript();
  assert.match(scan, /id -u/); assert.match(scan, /readlink -f/); assert.match(scan, /\[ -b/);
  assert.match(scan, /\/sys\/dev\/block/); assert.match(scan, /syspath\/dev/);
  assert.match(scan, /blockdev --getsize64/); assert.match(scan, /\$3 == number/); assert.match(scan, /\/proc\/self\/mountinfo/);
  assert.doesNotMatch(scan, /\b(?:dd|rm|mount|umount|mkdir|chmod)\b/);
  const partition = parseAdbPartitionScan(protocol()).partitions[0];
  const read = buildAdbPartitionReadScript({identity, partition});
  assert.match(read, /exec 3<'\/dev\/block\/sda1'/);
  assert.match(read, /BOOT-A/); assert.match(read, /random\/boot_id/);
  assert.match(read, /stat -Lc/); assert.match(read, /blockdev --getsize64 \/proc\/self\/fd\/3/);
  assert.match(read, /exec cat \/proc\/self\/fd\/3/);
  assert.doesNotMatch(read, /\b(?:dd|rm|mount|umount|mkdir|chmod)\b/);
});

test('snapshots and plans are serial-bound, immutable to callers, expiring, single-use and releasable', async t => {
  let time = 1000; const adb = fakeAdb(), service = new AdbPartitionsService({adb, now: () => time, ttlMs: 100});
  for (const serial of ['', ' ', 'A B', 'A\nB', '-s', null, {}]) await assert.rejects(service.scan({serial}));
  const snapshot = await service.scan({serial: 'DEVICE-A'}), partitionIds = snapshot.partitions.map(item => item.id);
  snapshot.partitions[0].size = 10;
  assert.throws(() => service.inspectBackup({serial: 'OTHER', scanId: snapshot.scanId, partitionIds}), /不属于/);
  assert.throws(() => service.inspectBackup({serial: 'DEVICE-A', scanId: snapshot.scanId, partitionIds: [...partitionIds, ...partitionIds]}), /无效/);
  const plan = service.inspectBackup({serial: 'DEVICE-A', scanId: snapshot.scanId, partitionIds});
  assert.equal(plan.totalBytes, 1024); plan.partitions[0].size = 99;
  assert.throws(() => service.backup({...optionsFor(plan, awaitablePath()), snapshotHash: 'x'}), /hash/);
  service.release({scanId: snapshot.scanId});
  assert.throws(() => service.backup(optionsFor(plan, awaitablePath())), /不存在/);
  const second = await planFor(service); time += 101;
  assert.throws(() => service.backup(optionsFor(second, awaitablePath())), /过期/);
  await service.dispose(); await assert.rejects(service.scan({serial: 'DEVICE-A'}), /停止/);
  assert.deepEqual(adb.calls[0].args.slice(0, 3), ['-s', 'DEVICE-A', 'shell']);
  function awaitablePath() { return path.resolve(os.tmpdir()); }
});

test('backup revalidates source, writes a fresh directory, exact data/hash and honest live-read manifest', async t => {
  const outputDirectory = await temporary(t), data = Buffer.alloc(1024, 0xa5), adb = fakeAdb();
  const service = new AdbPartitionsService({adb, transfer: async ({destination, serial, partition, onProgress}) => {
    assert.equal(serial, 'DEVICE-A'); assert.equal(partition.blockPath, '/dev/block/sda1');
    await writeFile(destination, data, {flag: 'wx'}); onProgress({bytes: 1024});
  }});
  const plan = await planFor(service, 'DEVICE-A', 'bin'), events = [];
  const result = await service.backup({...optionsFor(plan, outputDirectory), onProgress: progress => events.push(progress)});
  assert.equal(result.complete, true);
  assert.equal(result.results[0].sha256, hash(data));
  assert.deepEqual(await readFile(path.join(result.directory, 'boot_a.bin')), data);
  const manifest = JSON.parse(await readFile(result.manifestPath, 'utf8'));
  assert.equal(manifest.sha256Meaning, 'local-output-integrity-only');
  assert.equal(manifest.consistency, 'live-read-not-atomic');
  assert.equal(manifest.state, 'complete'); assert.equal(events.at(-1).bytes, 1024);
  assert.equal(adb.calls.length, 4); // scan, full preflight, before read, after read
  assert.throws(() => service.backup(optionsFor(plan, outputDirectory)), /不存在/);
  const next = await service.backup(optionsFor(await planFor(service), outputDirectory));
  assert.notEqual(next.directory, result.directory);
  assert.equal((await readdir(outputDirectory)).length, 2);
});

test('identity or geometry changes before reading create no output and never start raw transfer', async t => {
  const outputDirectory = await temporary(t);
  for (const changed of [protocol({ids: {...identity, bootId: 'aaaaaaaa-1234-1234-1234-123456789abc'}}), protocol({records: [record('boot_a', {size: 2048})]}), protocol({records: [record('boot_a', {mounts: '/system'})]})]) {
    let transfers = 0;
    const service = new AdbPartitionsService({adb: fakeAdb([protocol(), changed]), transfer: async () => { transfers++; }});
    await assert.rejects(service.backup(optionsFor(await planFor(service), outputDirectory)), /改变|变化/);
    assert.equal(transfers, 0); assert.deepEqual(await readdir(outputDirectory), []);
  }
});

test('short reads and source changes after reading leave .part and an incomplete manifest', async t => {
  const outputDirectory = await temporary(t);
  for (const afterChange of [false, true]) {
    const changed = protocol({ids: {...identity, slotSuffix: '_b'}});
    const service = new AdbPartitionsService({adb: fakeAdb(afterChange ? [protocol(), protocol(), protocol(), changed] : [protocol()]),
      transfer: async ({destination}) => writeFile(destination, Buffer.alloc(afterChange ? 1024 : 100), {flag: 'wx'})});
    let failure;
    try { await service.backup(optionsFor(await planFor(service), outputDirectory)); } catch (error) { failure = error; }
    assert.ok(failure.backup); assert.equal(failure.backup.complete, false);
    const manifest = JSON.parse(await readFile(failure.backup.manifestPath, 'utf8'));
    assert.equal(manifest.state, 'failed'); assert.equal(manifest.results[0].status, 'incomplete');
    assert.ok((await readdir(failure.backup.directory)).includes('boot_a.img.part'));
    assert.ok(!(await readdir(failure.backup.directory)).includes('boot_a.img'));
  }
});

test('cancel preserves prior completed results and reports the dedicated cancellation code', async t => {
  const outputDirectory = await temporary(t), controller = new AbortController(); let transfers = 0;
  const records = [record(), record('vendor_a', {kernel: 'sda2', dev: '8:2'})];
  const service = new AdbPartitionsService({adb: fakeAdb([protocol({records})]), transfer: async ({destination}) => {
    transfers++; await writeFile(destination, Buffer.alloc(transfers === 1 ? 1024 : 200), {flag: 'wx'});
    if (transfers === 2) { controller.abort(); const error = new Error('stopped'); error.name = 'AbortError'; throw error; }
  }});
  await assert.rejects(service.backup({...optionsFor(await planFor(service), outputDirectory), signal: controller.signal}), asyncError => {
    assert.equal(asyncError.code, 'ADB_PARTITIONS_CANCELLED'); assert.equal(asyncError.backup.cancelled, true);
    assert.deepEqual(asyncError.backup.results.map(result => result.status), ['completed', 'cancelled']); return true;
  });
  const directory = path.join(outputDirectory, (await readdir(outputDirectory))[0]);
  const manifest = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8'));
  assert.equal(manifest.complete, false); assert.equal(manifest.state, 'cancelled');
});

test('same-device concurrent backups are rejected and dispose aborts only owned jobs', async t => {
  const outputDirectory = await temporary(t); let started;
  const ready = new Promise(resolve => { started = resolve; });
  const service = new AdbPartitionsService({adb: fakeAdb(), transfer: ({signal}) => new Promise((resolve, reject) => {
    started(); signal.addEventListener('abort', () => reject(signal.reason), {once: true});
  })});
  const first = await planFor(service), second = await planFor(service);
  const pending = service.backup(optionsFor(first, outputDirectory)); pending.catch(() => {});
  await ready;
  assert.throws(() => service.backup(optionsFor(second, outputDirectory)), /已有分区备份/);
  await service.dispose();
  await assert.rejects(pending, {code: 'ADB_PARTITIONS_CANCELLED'});
  assert.equal(service.running.size, 0); assert.equal(service.scans.size, 0); assert.equal(service.plans.size, 0);
});

test('capacity checks use safe integers up to the explicit 16 TiB per-partition limit', async () => {
  const maximum = 16 * 1024 ** 4;
  assert.equal(parseAdbPartitionScan(protocol({records: [record('large', {size: maximum})]})).partitions[0].size, maximum);
  assert.throws(() => parseAdbPartitionScan(protocol({records: [record('large', {size: maximum + 512})]})), /范围/);
  const records = Array.from({length: 513}, (_, index) => record(`p${index}`, {size: maximum, kernel: `sda${index + 1}`, dev: `8:${(index + 1).toString(16)}`}));
  const service = new AdbPartitionsService({adb: fakeAdb([protocol({records})])}), snapshot = await service.scan({serial: 'A'});
  assert.throws(() => service.inspectBackup({serial: 'A', scanId: snapshot.scanId, partitionIds: snapshot.partitions.map(partition => partition.id)}), /总大小/);
});

test('snapshot caches stay bounded and Windows case collisions never enter a backup plan', async () => {
  const service = new AdbPartitionsService({adb: fakeAdb()}); let first;
  for (let index = 0; index < 35; index++) {
    const snapshot = await service.scan({serial: 'A'}); first ??= snapshot;
    service.inspectBackup({serial: 'A', scanId: snapshot.scanId, partitionIds: snapshot.partitions.map(item => item.id)});
  }
  assert.equal(service.scans.size, 32); assert.equal(service.plans.size, 32);
  assert.throws(() => service.inspectBackup({serial: 'A', scanId: first.scanId, partitionIds: first.partitions.map(item => item.id)}), /不存在/);
  const collisions = new AdbPartitionsService({adb: fakeAdb([protocol({records: [record('Boot'), record('boot', {kernel: 'sda2', dev: '8:2'})]})])});
  await assert.rejects(planFor(collisions), /冲突/);
  const reserved = new AdbPartitionsService({adb: fakeAdb([protocol({records: [record('CON')]})])});
  await assert.rejects(planFor(reserved), /Windows/);
});

test('root denial and incomplete output fail closed before creating a plan', async () => {
  const service = new AdbPartitionsService({adb: {execute: async () => ({exitCode: 0, stdout: protocol(), stderr: 'su: permission denied'})}});
  await assert.rejects(service.scan({serial: 'A'}), /Root 分区核查失败/);
  assert.equal(service.scans.size, 0);
  const truncated = new AdbPartitionsService({adb: fakeAdb([protocol().slice(0, -4)])});
  await assert.rejects(truncated.scan({serial: 'A'}));
  assert.equal(truncated.scans.size, 0);
});

test('complete scan text with unsuccessful or unknown process exit is rejected', async () => {
  for (const exitCode of [1, -1, 127, null, undefined]) {
    const service = new AdbPartitionsService({adb: {execute: async () => ({exitCode, stdout: protocol(), stderr: ''})}});
    await assert.rejects(service.scan({serial: 'A'}), {code: 'ADB_PARTITIONS_SCAN_FAILED'});
    assert.equal(service.scans.size, 0);
  }
});

test('published backup stays complete with an accurate warning when temporary-link cleanup fails', async t => {
  const outputDirectory = await temporary(t), data = Buffer.alloc(1024, 0xbd);
  const service = new AdbPartitionsService({adb: fakeAdb(),
    transfer: async ({destination}) => writeFile(destination, data, {flag: 'wx'}),
    removePartial: async () => { const error = new Error('Access denied'); error.code = 'EACCES'; throw error; }});
  const result = await service.backup(optionsFor(await planFor(service), outputDirectory));
  const item = result.results[0];
  assert.equal(result.complete, true); assert.equal(item.status, 'completed'); assert.equal(item.published, true);
  assert.equal(item.sha256, hash(data)); assert.equal(item.size, data.length); assert.equal(item.partialFile, undefined);
  assert.equal(item.retainedPartialFile, 'boot_a.img.part');
  assert.equal(item.warnings[0].code, 'ADB_PARTITIONS_PARTIAL_CLEANUP_FAILED');
  assert.deepEqual(await readFile(path.join(result.directory, item.fileName)), data);
  assert.deepEqual(await readFile(path.join(result.directory, item.retainedPartialFile)), data);
  const manifest = JSON.parse(await readFile(result.manifestPath, 'utf8'));
  assert.equal(manifest.complete, true); assert.deepEqual(manifest.results[0], item);
  assert.deepEqual(JSON.parse(await readFile(path.join(result.directory, 'result-0001.json'), 'utf8')), item);
});

test('binary transport preserves raw bytes, tracks process ownership and rejects short/oversized/std-error output', async t => {
  const root = await temporary(t), partition = parseAdbPartitionScan(protocol()).partitions[0];
  for (const [script, succeeds] of [
    ['process.stdout.write(Buffer.from(Array.from({length:1024},(_,i)=>i%256)))', true],
    ['process.stdout.write(Buffer.alloc(100))', false],
    ['process.stdout.write(Buffer.alloc(2048))', false],
    ['process.stderr.write("read failed");process.stdout.write(Buffer.alloc(1024))', false],
  ]) {
    const destination = path.join(root, `raw-${(await readdir(root)).length}.part`);
    let captured;
    const run = streamAdbPartition({adb: {executable: 'adb'}, serial: 'A', identity, partition, destination,
      start: (executable, args, options) => { captured = {executable, args}; return startCommand(process.execPath, ['-e', script], options); }, timeoutMs: 5000});
    if (succeeds) { await run; assert.deepEqual(await readFile(destination), Buffer.from(Array.from({length: 1024}, (_, i) => i % 256))); }
    else await assert.rejects(run);
    assert.deepEqual(captured.args.slice(0, 3), ['-s', 'A', 'exec-out']);
    assert.equal(listActiveCommands().filter(command => command.executable === process.execPath).length, 0);
  }
});

test('binary cancellation and timeout stop the owned process without leaving tracked children', async t => {
  const root = await temporary(t), partition = parseAdbPartitionScan(protocol()).partitions[0], controller = new AbortController();
  const start = (_executable, _args, options) => startCommand(process.execPath, ['-e', 'setInterval(()=>{},1000)'], options);
  const task = streamAdbPartition({adb: {executable: 'adb'}, serial: 'A', identity, partition, destination: path.join(root, 'cancel.part'), start, signal: controller.signal});
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(task, {code: 'ADB_PARTITIONS_CANCELLED'});
  await assert.rejects(streamAdbPartition({adb: {executable: 'adb'}, serial: 'A', identity, partition, destination: path.join(root, 'timeout.part'), start, timeoutMs: 1000}), /超时/);
  assert.equal(listActiveCommands().filter(command => command.executable === process.execPath).length, 0);
});

test('Recovery access requires a unique actual recovery discovery state and direct root, without su fallback',async()=>{
  const adb=fakeAdb([protocol({accessMode:'recovery'})]);let discovery=0;
  adb.listDevices=async()=>{discovery++;return {devices:[{serial:'REC-A',state:'recovery'}],conflict:null};};
  const service=new AdbPartitionsService({adb}),snapshot=await service.scan({serial:'REC-A',accessMode:'recovery'});
  assert.equal(discovery,2);assert.equal(snapshot.protocolVersion,2);assert.equal(snapshot.accessMode,'recovery');
  assert.equal(snapshot.identity.accessMode,'recovery');assert.equal(snapshot.identity.rootUid,0);assert.equal(snapshot.accessEvidence.state,'recovery');
  assert.deepEqual(adb.calls[0].args.slice(0,3),['-s','REC-A','shell']);assert.match(adb.calls[0].args[3],/^sh -c /);assert.doesNotMatch(adb.calls[0].args[3],/\bsu\b/);
  const su=fakeAdb();su.listDevices=async()=>assert.fail('su mode does not silently choose recovery');
  const normal=await new AdbPartitionsService({adb:su}).readSnapshot('A');assert.equal(normal.accessMode,'su');assert.match(su.calls[0].args[3],/^su -c /);
  for(const result of [
    {devices:[{serial:'REC-A',state:'device'}]}, {devices:[{serial:'REC-A',state:'sideload'}]},
    {devices:[{serial:'OTHER',state:'recovery'}]}, {devices:[{serial:'REC-A',state:'recovery'},{serial:'REC-A',state:'recovery'}]},
    {devices:[{serial:'REC-A',state:'recovery'}],conflict:{category:'VERSION_CONFLICT'}},
  ]) {
    const denied=fakeAdb([protocol({accessMode:'recovery'})]);denied.listDevices=async()=>result;
    await assert.rejects(new AdbPartitionsService({adb:denied}).scan({serial:'REC-A',accessMode:'recovery'}),{code:'ADB_PARTITIONS_RECOVERY_REQUIRED'});assert.equal(denied.calls.length,0);
  }
  for(const output of [protocol({accessMode:'recovery',uid:'2000'}),protocol({accessMode:'su'}),'su: not found']) {
    const denied=fakeAdb([output]);denied.listDevices=adb.listDevices;
    await assert.rejects(new AdbPartitionsService({adb:denied}).scan({serial:'REC-A',accessMode:'recovery'}));assert.equal(denied.calls.length,1);
  }
  const invalid=fakeAdb();await assert.rejects(new AdbPartitionsService({adb:invalid}).scan({serial:'A',accessMode:'auto'}));assert.equal(invalid.calls.length,0);
});

test('Recovery state changing after a scan prevents snapshots and a later backup never changes access mode',async t=>{
  let count=0;const adb=fakeAdb([protocol({accessMode:'recovery'})]);
  adb.listDevices=async()=>({devices:[{serial:'R',state:++count===1?'recovery':'device'}]});
  const service=new AdbPartitionsService({adb});await assert.rejects(service.scan({serial:'R',accessMode:'recovery'}),{code:'ADB_PARTITIONS_RECOVERY_REQUIRED'});assert.equal(service.scans.size,0);
  adb.listDevices=async()=>({devices:[{serial:'R',state:'recovery'}]});
  let transferred;const outputDirectory=await temporary(t),backupService=new AdbPartitionsService({adb,transfer:async options=>{transferred=options;await writeFile(options.destination,Buffer.alloc(1024),{flag:'wx'});}});
  const scan=await backupService.scan({serial:'R',accessMode:'recovery'}),plan=backupService.inspectBackup({serial:'R',scanId:scan.scanId,partitionIds:[scan.partitions[0].id]});
  assert.equal(plan.accessMode,'recovery');assert.equal(plan.identity.accessMode,'recovery');
  assert.throws(()=>backupService.inspectBackup({serial:'R',scanId:scan.scanId,partitionIds:[scan.partitions[0].id],accessMode:'su'}),/访问方式/);
  assert.throws(()=>backupService.backup({...optionsFor(plan,outputDirectory),accessMode:'su'}),/访问方式/);
  const result=await backupService.backup(optionsFor(plan,outputDirectory));assert.equal(result.accessMode,'recovery');assert.equal(transferred.accessMode,'recovery');
  assert.equal(JSON.parse(await readFile(result.manifestPath,'utf8')).accessMode,'recovery');assert.ok(adb.calls.every(call=>call.args[3].startsWith('sh -c ')));
  const next=await backupService.scan({serial:'R',accessMode:'recovery'}),stale=backupService.inspectBackup({serial:'R',scanId:next.scanId,partitionIds:[next.partitions[0].id]});
  adb.listDevices=async()=>({devices:[{serial:'R',state:'device'}]});
  await assert.rejects(backupService.backup(optionsFor(stale,outputDirectory)),{code:'ADB_PARTITIONS_RECOVERY_REQUIRED'});assert.equal((await readdir(outputDirectory)).length,1);
});

test('V2 topology links physical partitions to recursive dm holders and init-only mounted filesystems',()=>{
  const topology=[topologyNode('sda','8:0'),topologyNode('sda1','8:1',{parent:'sda',holders:['dm-0']}),
    topologyNode('dm-0','253:0',{holders:['dm-1'],slaves:['sda1']}),topologyNode('dm-1','253:1',{slaves:['dm-0'],initMounts:'/data'})];
  const snapshot=parseAdbPartitionScan(protocol({topology})),partition=snapshot.partitions[0];
  assert.equal(partition.mounted,false);assert.equal(partition.topologyComplete,true);assert.equal(snapshot.topology.complete,true);
  assert.deepEqual(partition.holders,['dm-0']);assert.deepEqual(partition.relatedNodes,['dm-0','dm-1','sda','sda1']);
  assert.deepEqual(partition.relatedMounts,[{kernelName:'dm-1',major:253,minor:1,mountPoint:'/data',scope:'init-namespace'}]);assert.equal(partition.activity,'observed-active');
  assert.deepEqual(snapshot.topology.nodes.find(node=>node.kernelName==='sda').children,['sda1']);
  const dmRecord=record('system',{kernel:'dm-0',dev:'fd:0',sysfs:'/sys/devices/virtual/block/dm-0'});
  const dm=parseAdbPartitionScan(protocol({records:[dmRecord],topology})).partitions[0];assert.deepEqual(dm.slaves,['sda1']);
  const idle=parseAdbPartitionScan(protocol()).partitions[0];assert.equal(idle.activity,'unknown');assert.deepEqual(idle.relatedMounts,[]);
});

test('related mounts cover whole-disk consumers and children but do not conflate unrelated siblings',()=>{
  const topology=[topologyNode('sda','8:0'),topologyNode('sda1','8:1',{parent:'sda'}),topologyNode('sda2','8:2',{parent:'sda',mounts:'/data'})];
  const boot=parseAdbPartitionScan(protocol({topology})).partitions[0];assert.deepEqual(boot.relatedMounts,[]);assert.deepEqual(boot.relatedNodes,['sda','sda1']);
  const diskRecord=record('whole',{kernel:'sda',dev:'8:0',sysfs:'/sys/devices/platform/test/block/sda'});
  const disk=parseAdbPartitionScan(protocol({records:[diskRecord],topology})).partitions[0];assert.ok(disk.relatedMounts.some(mount=>mount.mountPoint==='/data'));
  const mountedParent=structuredClone(topology);mountedParent[0][7]='/whole';
  assert.ok(parseAdbPartitionScan(protocol({topology:mountedParent})).partitions[0].relatedMounts.some(mount=>mount.kernelName==='sda'&&mount.mountPoint==='/whole'));
});

test('old, truncated, inconsistent, cyclic or unresolved topology is never interpreted as inactive',()=>{
  assert.throws(()=>parseAdbPartitionScan(protocol().replace('LSADH_PARTITIONS_V2','LSADH_PARTITIONS_V1')),/协议/);
  const baseline=defaultTopology([record()]);
  const fixtures=[[],baseline.filter(node=>node[0]!=='sda'),[...baseline,baseline[0]],
    [topologyNode('sda','8:0'),topologyNode('sda1','8:1',{parent:'sda',holders:['missing']})],
    [topologyNode('sda','8:0'),topologyNode('sda1','8:1',{parent:'sda',holders:['dm-0']}),topologyNode('dm-0','253:0')],
    [topologyNode('sda','8:0'),topologyNode('sda1','8:1',{parent:'sda',holders:['dm-0'],slaves:['dm-0']}),topologyNode('dm-0','253:0',{holders:['sda1'],slaves:['sda1']})],
    [topologyNode('sda','8:0'),topologyNode('sda1','8:2',{parent:'sda'})],
    [topologyNode('sda','8:0'),topologyNode('sda1','8:1',{parent:'sda',mounts:'/unexpected'})],
  ];
  for(const topology of fixtures)assert.throws(()=>parseAdbPartitionScan(protocol({topology})));
  assert.throws(()=>parseAdbPartitionScan(protocol({topology:[topologyNode('sda','8:0'),topologyNode('sda1','8:1',{parent:'sda',initMounts:'/data'})],namespaces:['mnt:[10]','mnt:[10]']})),/不一致/);
  const cut=protocol().replace(/\0E\0$/,'\0T\0dm-9\0');assert.throws(()=>parseAdbPartitionScan(cut),/截断|完整/);
});

test('holder changes are revalidated before backup output creation',async t=>{
  const changed=protocol({topology:[topologyNode('sda','8:0'),topologyNode('sda1','8:1',{parent:'sda',holders:['dm-0']}),topologyNode('dm-0','253:0',{slaves:['sda1']})]});
  const service=new AdbPartitionsService({adb:fakeAdb([protocol(),changed]),transfer:async()=>assert.fail('no transfer after topology change')});
  const outputDirectory=await temporary(t),plan=await planFor(service);await assert.rejects(service.backup(optionsFor(plan,outputDirectory)),/变化/);assert.deepEqual(await readdir(outputDirectory),[]);
});

test('Recovery binary stream uses direct root shell and checks discovery before and after raw bytes',async t=>{
  const directory=await temporary(t),snapshot=parseAdbPartitionScan(protocol({accessMode:'recovery'})),captured=[];let discoveries=0;
  const adb={executable:'adb',listDevices:async()=>{discoveries++;return {devices:[{serial:'R',state:'recovery'}]};}};
  const result=await streamAdbPartition({adb,serial:'R',identity:snapshot.identity,partition:snapshot.partitions[0],accessMode:'recovery',destination:path.join(directory,'recovery.part'),
    start:(_file,args,options)=>{captured.push(args);return startCommand(process.execPath,['-e','process.stdout.write(Buffer.alloc(1024,171))'],options);}});
  assert.equal(result.bytes,1024);assert.equal(result.accessMode,'recovery');assert.equal(discoveries,2);assert.match(captured[0][3],/^sh -c /);assert.doesNotMatch(captured[0][3],/\bsu\b/);
  await assert.rejects(streamAdbPartition({adb,serial:'R',identity:snapshot.identity,partition:snapshot.partitions[0],accessMode:'su',destination:path.join(directory,'bad.part'),start:()=>assert.fail('must reject mismatch')}),/访问方式/);
  const controller=new AbortController();controller.abort();await assert.rejects(requireAdbPartitionAccess(adb,'R',{accessMode:'recovery',signal:controller.signal}),{code:'ADB_PARTITIONS_CANCELLED'});
});

test('Rawprogram option is strict, plan-bound and never accepts renderer-supplied mappings',async t=>{
  let factories=0;
  const service=new AdbPartitionsService({adb:fakeAdb(),getGptService:()=>{factories++;throw new Error('unused');},transfer:async({destination})=>writeFile(destination,Buffer.alloc(1024),{flag:'wx'})});
  const scan=await service.scan({serial:'DEVICE-A'}),input={serial:'DEVICE-A',scanId:scan.scanId,partitionIds:scan.partitions.map(item=>item.id)};
  for(const includeRawprogram of ['true',1,null,{}])assert.throws(()=>service.inspectBackup({...input,includeRawprogram}),/布尔/);
  const plan=service.inspectBackup({...input,gptSnapshot:gptFixture(),mappings:[{lun:99,startLba:0}]});
  const directory=await temporary(t);assert.throws(()=>service.backup({...optionsFor(plan,directory),includeRawprogram:true}),/选项/);
  const result=await service.backup(optionsFor(plan,directory));assert.equal(result.rawprogram.status,'not-requested');assert.equal(factories,0);
});

test('Rawprogram matches real dev_t and GPT geometry, escapes labels, and uses actual published filenames',()=>{
  for(const sectorSize of [512,4096]){
    const snapshot=gptFixture({sectorSize,name:'renamed & "GPT"'}),part={...parseAdbPartitionScan(protocol()).partitions[0],size:sectorSize*2,logicalBlockSize:sectorSize};
    const result={id:part.id,fileName:'actual-saved.bin',status:'completed',published:true,size:part.size,sha256:hash(Buffer.alloc(part.size))};
    const bundle=buildRawprogramBundle({snapshot,partitions:[part],results:[result]});assert.equal(bundle.status,'generated');
    const document=bundle.files.find(file=>file.kind==='rawprogram').bytes.toString();
    assert.match(document,/filename="actual-saved.bin"/);assert.match(document,/label="renamed &amp; &quot;GPT&quot;"/);assert.match(document,/physical_partition_number="3"/);
    assert.match(document,new RegExp(`SECTOR_SIZE_IN_BYTES="${sectorSize}"`));assert.match(document,/num_partition_sectors="2"/);
    assert.equal(bundle.mappings[0].major,8);assert.equal(bundle.mappings[0].startLba,snapshot.disks[0].gpt.partitions[0].firstLba);
    assert.ok(bundle.files.some(file=>file.fileName==='gpt_main3.bin'));assert.ok(bundle.files.some(file=>file.fileName==='gpt_backup3.bin'));
    assert.ok(bundle.files.some(file=>file.kind==='provenance'));assert.ok(bundle.files.some(file=>file.kind==='checksums'));
  }
});

test('Rawprogram refuses incomplete outputs or corrupt GPT bytes even when metadata claims verified',()=>{
  const snapshot=gptFixture(),part=parseAdbPartitionScan(protocol()).partitions[0],row={id:part.id,fileName:'boot_a.img',status:'completed',published:true,size:1024,sha256:'f'.repeat(64)};
  for(const status of ['pending','reading','incomplete','cancelled'])assert.throws(()=>buildRawprogramBundle({snapshot,partitions:[part],results:[{...row,status}]}),/全部/);
  for(const change of [s=>s.disks[0].artifacts[0].bytes[520]^=1,s=>s.disks[0].artifacts[1].sha256='0'.repeat(64),s=>s.disks[0].gpt.partitions[0].firstLba++,s=>s.disks[0].artifacts[0].startLba=1]){
    const changed=structuredClone(snapshot);change(changed);assert.throws(()=>buildRawprogramBundle({snapshot:changed,partitions:[part],results:[row]}));
  }
});

test('unknown LUN, dm nodes, ambiguous parents and mismatched geometry are excluded without name guessing',()=>{
  const part=parseAdbPartitionScan(protocol()).partitions[0],row={id:part.id,fileName:'boot_a.img',status:'completed',published:true,size:1024,sha256:'f'.repeat(64)};
  for(const change of [s=>{s.disks[0].lun=null;s.disks[0].lunEvidence=null;},s=>{s.disks[0].lunEvidence.address='0:0:0:8';},s=>{s.disks[0].partitionNodes=[];},s=>s.disks[0].partitionNodes[0].startBytes++,s=>s.disks[0].partitionNodes[0].parentMinor=2,s=>s.disks[0].partitionNodes[0].gptIndex=null,s=>s.disks[0].partitionNodes.push({...s.disks[0].partitionNodes[0]})]){
    const snapshot=gptFixture();change(snapshot);const bundle=buildRawprogramBundle({snapshot,partitions:[part],results:[row]});assert.equal(bundle.status,'not-applicable');assert.equal(bundle.files.length,0);assert.equal(bundle.excluded.length,1);
  }
  const snapshot=gptFixture(),second=structuredClone(snapshot.disks[0]);second.id='different-disk';second.minor=16;second.partitionNodes=[];snapshot.disks.push(second);
  assert.equal(buildRawprogramBundle({snapshot,partitions:[part],results:[row]}).excluded[0].code,'LUN_UNVERIFIED');
});

test('partial mapping only means all images completed but a subset has physical GPT addresses',()=>{
  const first=parseAdbPartitionScan(protocol()).partitions[0],second={...first,id:'logical-other',name:'system_a',major:253,minor:0,blockPath:'/dev/block/dm-0',kernelName:'dm-0'};
  const rows=[first,second].map(part=>({id:part.id,fileName:`${part.name}.img`,status:'completed',published:true,size:1024,sha256:'a'.repeat(64)}));
  const bundle=buildRawprogramBundle({snapshot:gptFixture(),partitions:[first,second],results:rows});
  assert.equal(bundle.status,'partial');assert.equal(bundle.mappings.length,1);assert.equal(bundle.excluded[0].partitionId,second.id);
  assert.doesNotMatch(bundle.files.find(file=>file.kind==='rawprogram').bytes.toString(),/system_a.img/);
});

test('backup publishes verified XML, actual primary/backup GPT bytes, hash list and provenance together',async t=>{
  const snapshot=gptFixture(),gpt=fakeGpt([snapshot]),data=Buffer.alloc(1024,0x5a),output=await temporary(t);
  const service=new AdbPartitionsService({adb:fakeAdb(),getGptService:async()=>gpt,transfer:async({destination})=>writeFile(destination,data,{flag:'wx'})});
  const result=await service.backup(optionsFor(await rawprogramPlan(service),output));
  assert.equal(result.complete,true);assert.equal(result.rawprogram.status,'generated');assert.equal(gpt.calls.length,2);
  assert.equal(result.rawprogram.evidence.preflightScanId,'gpt-scan-1');assert.equal(result.rawprogram.evidence.finalScanId,'gpt-scan-2');
  for(const file of result.rawprogram.files){const bytes=await readFile(path.join(result.directory,file.fileName));assert.equal(hash(bytes),file.sha256);assert.equal(bytes.length,file.size);}
  assert.deepEqual(await readFile(path.join(result.directory,'gpt_main3.bin')),snapshot.disks[0].artifacts[0].bytes);
  const manifest=JSON.parse(await readFile(result.manifestPath,'utf8'));assert.equal(manifest.rawprogram.status,'generated');assert.equal(manifest.rawprogram.provenance.disks[0].gpt.crcVerified,true);
  const checksums=await readFile(path.join(result.directory,'SHA256SUMS.rawprogram.txt'),'utf8');assert.match(checksums,new RegExp(`${hash(data)}  boot_a.img`));
});

test('large-backup duration uses two fresh GPT snapshots rather than an expired preflight token',async t=>{
  let time=1000;const gpt=fakeGpt([gptFixture()]),output=await temporary(t);
  const service=new AdbPartitionsService({adb:fakeAdb(),now:()=>time,getGptService:()=>gpt,transfer:async({destination})=>{time+=3600000;await writeFile(destination,Buffer.alloc(1024),{flag:'wx'});}});
  const result=await service.backup(optionsFor(await rawprogramPlan(service),output));assert.equal(result.rawprogram.status,'generated');assert.equal(gpt.calls.length,2);
});

test('missing GPT service or unknown LUN never prevents a complete image backup',async t=>{
  const output=await temporary(t);
  for(const getGptService of [undefined,()=>fakeGpt([gptFixture({lun:null})])]){
    const service=new AdbPartitionsService({adb:fakeAdb(),getGptService,transfer:async({destination})=>writeFile(destination,Buffer.alloc(1024),{flag:'wx'})});
    const result=await service.backup(optionsFor(await rawprogramPlan(service),output));assert.equal(result.complete,true);assert.ok(['unavailable','not-applicable'].includes(result.rawprogram.status));
    assert.equal((await readdir(result.directory)).some(name=>name.endsWith('.xml')),false);assert.equal((await readFile(path.join(result.directory,'boot_a.img'))).length,1024);
  }
});

test('changed GPT evidence suppresses XML after the images have completed',async t=>{
  const first=gptFixture(),changed=structuredClone(first);changed.disks[0].partitionNodes[0].startBytes+=512; // fixed external hash must not conceal changed evidence
  const gpt=fakeGpt([first,changed]),service=new AdbPartitionsService({adb:fakeAdb(),getGptService:()=>gpt,transfer:async({destination})=>writeFile(destination,Buffer.alloc(1024),{flag:'wx'})});
  const result=await service.backup(optionsFor(await rawprogramPlan(service),await temporary(t)));assert.equal(result.complete,true);assert.equal(result.rawprogram.status,'unavailable');assert.match(result.rawprogram.reason,/变化/);
  assert.equal((await readdir(result.directory)).some(name=>name.endsWith('.xml')),false);
});

test('different GPT hardware identity stops before any raw transfer',async t=>{
  const snapshot=gptFixture();snapshot.identity.bootId='aaaaaaaa-1234-1234-1234-123456789abc';
  const service=new AdbPartitionsService({adb:fakeAdb(),getGptService:()=>fakeGpt([snapshot]),transfer:async()=>assert.fail('must not read different device')});
  const directory=await temporary(t);await assert.rejects(service.backup(optionsFor(await rawprogramPlan(service),directory)),{code:'ADB_PARTITIONS_GPT_IDENTITY_CHANGED'});assert.deepEqual(await readdir(directory),[]);
});

test('incomplete backups never publish even a partial success XML',async t=>{
  const service=new AdbPartitionsService({adb:fakeAdb(),getGptService:()=>fakeGpt([gptFixture()]),transfer:async({destination})=>writeFile(destination,Buffer.alloc(17),{flag:'wx'})});
  let error;try{await service.backup(optionsFor(await rawprogramPlan(service),await temporary(t)));}catch(caught){error=caught;}
  assert.equal(error.backup.complete,false);assert.equal(error.backup.rawprogram.status,'unavailable');assert.equal(error.backup.rawprogram.code,'ADB_RAWPROGRAM_BACKUP_INCOMPLETE');
  assert.equal((await readdir(error.backup.directory)).some(name=>name.endsWith('.xml')||name.startsWith('gpt_')),false);
});

test('output conflicts preserve existing data and report export unavailable without pretending backup failed',async t=>{
  const service=new AdbPartitionsService({adb:fakeAdb(),getGptService:()=>fakeGpt([gptFixture()]),transfer:async({destination})=>{await writeFile(destination,Buffer.alloc(1024),{flag:'wx'});await writeFile(path.join(path.dirname(destination),'rawprogram3.xml'),'existing',{flag:'wx'});}});
  const result=await service.backup(optionsFor(await rawprogramPlan(service),await temporary(t)));assert.equal(result.complete,true);assert.equal(result.rawprogram.status,'unavailable');
  assert.equal(await readFile(path.join(result.directory,'rawprogram3.xml'),'utf8'),'existing');
});

test('cancel during final GPT check preserves completed image but emits no XML',async t=>{
  const controller=new AbortController(),gpt=fakeGpt([gptFixture()]),scan=gpt.scan.bind(gpt);let scans=0;
  gpt.scan=async options=>{const result=await scan(options);if(++scans===2)controller.abort();return result;};
  const service=new AdbPartitionsService({adb:fakeAdb(),getGptService:()=>gpt,transfer:async({destination})=>writeFile(destination,Buffer.alloc(1024),{flag:'wx'})});
  let error;try{await service.backup({...optionsFor(await rawprogramPlan(service),await temporary(t)),signal:controller.signal});}catch(caught){error=caught;}
  assert.equal(error.code,'ADB_PARTITIONS_CANCELLED');assert.equal(error.backup.results[0].status,'completed');assert.equal(error.backup.rawprogram.status,'unavailable');assert.equal((await readdir(error.backup.directory)).some(name=>name.endsWith('.xml')),false);
});

test('Rawprogram integrates real GPT service framing, private binary snapshot and stable rescans',async t=>{
  const disk=gptFixture().disks[0],devicePath='/sys/devices/platform/test/host0/target0:0:0/0:0:0:3',sysfsPath=`${devicePath}/block/sda`;
  const records=[record('boot_a',{sysfs:`${sysfsPath}/sda1`})],topology=[topologyNode('sda','8:0',{sysfs:sysfsPath}),topologyNode('sda1','8:1',{sysfs:`${sysfsPath}/sda1`,parent:'sda'})];
  const base=protocol({records,topology}),inventory=['LSADH_GPT_DISKS_V1','D','sda','8:0',sysfsPath,String(disk.size/512),String(disk.size),'512','512',devicePath,'0:0:0:3',
    'P','sda','sda1','8:1',`${sysfsPath}/sda1`,'1',String(disk.partitionNodes[0].startBytes/512),'2','E',''].join('\0');
  const full=Buffer.alloc(disk.size);for(const artifact of disk.artifacts)artifact.bytes.copy(full,artifact.startLba*512);
  const adb={execute:async(args)=>({exitCode:0,stderr:'',stdout:args[3].includes('LSADH_PARTITIONS_V2')?base:inventory})};let gpt;
  const service=new AdbPartitionsService({adb,getGptService:()=>gpt,transfer:async({destination})=>writeFile(destination,Buffer.alloc(1024),{flag:'wx'})});
  gpt=new AdbGptService({adb,partitions:service,rangeReader:async({startLba,sectorCount})=>Buffer.from(full.subarray(startLba*512,(startLba+sectorCount)*512))});
  const result=await service.backup(optionsFor(await rawprogramPlan(service),await temporary(t)));
  assert.equal(result.rawprogram.status,'generated',result.rawprogram.reason);assert.equal(result.rawprogram.mappings[0].lun,3);
  assert.ok(result.rawprogram.files.every(file=>path.isAbsolute(file.path)));assert.equal(gpt.scans.size,2);
});

test('final image tampering is a backup failure and never becomes a valid export',async t=>{
  const gpt=fakeGpt([gptFixture()]),scan=gpt.scan.bind(gpt);let saved;
  gpt.scan=async options=>{if(gpt.calls.length===1)await writeFile(saved,Buffer.alloc(1024,99));return scan(options);};
  const service=new AdbPartitionsService({adb:fakeAdb(),getGptService:()=>gpt,transfer:async({destination})=>{saved=destination.replace(/\.part$/,'');await writeFile(destination,Buffer.alloc(1024),{flag:'wx'});}});
  let error;try{await service.backup(optionsFor(await rawprogramPlan(service),await temporary(t)));}catch(caught){error=caught;}
  assert.equal(error.code,'ADB_PARTITIONS_OUTPUT_CHANGED');assert.equal(error.backup.complete,false);assert.equal(error.backup.rawprogram.status,'unavailable');
  assert.equal((await readdir(error.backup.directory)).some(name=>name.endsWith('.xml')),false);
});
