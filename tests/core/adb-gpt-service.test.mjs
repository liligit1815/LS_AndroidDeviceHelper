import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp, mkdir, open, readFile, writeFile, readdir, rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {AdbGptService, buildAdbGptInventoryScript, buildAdbGptRangeScript, parseAdbGptInventory, readAdbGptRange, writeAdbGptFile} from '../../desktop/core/adb-gpt-service.mjs';
import {AdbPartitionsService, parseAdbPartitionScan} from '../../desktop/core/adb-partitions-service.mjs';
import {startCommand} from '../../desktop/core/command-runner.mjs';
import {makeGpt} from './adb-gpt-fixture.mjs';

const SERIAL = 'GPT-ONLY';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fields = ['deviceSerial', 'bootSerial', 'bootId', 'productDevice', 'fingerprint', 'slotSuffix'];
const identity = {deviceSerial: 'PHYSICAL-GPT-A', bootSerial: 'BOOT-GPT-A', bootId: '12345678-1234-1234-1234-123456789abc', productDevice: 'gpt-fixture', fingerprint: 'vendor/gpt/build', slotSuffix: '_a'};
function diskFixture({kernelName = 'sda', minor = 0, lun = 7, sectorSize = 512, seed = 1} = {}) {
  const gpt = makeGpt({sectorSize, seed}), address = lun === null ? '' : `0:0:0:${lun}`, devicePath = address ? `/sys/devices/platform/ufs/host0/target0:0:0/${address}` : '/sys/devices/platform/mmc/mmc0:0001';
  return {kernelName, minor, lun, address, devicePath, sysfsPath: `${devicePath}/block/${kernelName}`, gpt};
}
function baseProtocol(f) {
  const topology = f.disks.flatMap(disk => ['T', disk.kernelName, `8:${disk.minor}`, disk.sysfsPath, '', '', '', '', '',
    ...disk.gpt.records.flatMap((record, index) => ['T', `${disk.kernelName}${index + 1}`, `8:${disk.minor + index + 1}`, `${disk.sysfsPath}/${disk.kernelName}${index + 1}`, '', '', disk.kernelName, '', ''])]);
  const partitions = f.disks.flatMap(disk => disk.gpt.records.flatMap((record, index) => ['P', `${record.name}${disk.kernelName === 'sda' ? '' : `_${disk.kernelName}`}`, `/dev/block/by-name/${record.name}${disk.kernelName === 'sda' ? '' : `_${disk.kernelName}`}`, `/dev/block/${disk.kernelName}${index + 1}`, `8:${(disk.minor + index + 1).toString(16)}`, `${disk.sysfsPath}/${disk.kernelName}${index + 1}`, String(record.sectorCount * disk.gpt.sectorSize / 512), String(record.sectorCount * disk.gpt.sectorSize), String(disk.gpt.sectorSize), '']));
  return ['LSADH_PARTITIONS_V2', 'I', f.accessMode, '0', ...fields.map(field => f.identity[field]), 'N', 'mnt:[100]', 'mnt:[1]', ...topology, ...partitions, 'E', ''].join('\0');
}
function inventoryProtocol(f) {
  return ['LSADH_GPT_DISKS_V1', ...f.disks.flatMap(disk => ['D', disk.kernelName, `8:${disk.minor.toString(16)}`, disk.sysfsPath, String(disk.gpt.full.length / 512), String(disk.gpt.full.length), String(disk.gpt.sectorSize), String(disk.gpt.sectorSize), disk.devicePath, disk.address,
    ...disk.gpt.records.flatMap((record, index) => ['P', disk.kernelName, `${disk.kernelName}${index + 1}`, `8:${(disk.minor + index + 1).toString(16)}`, `${disk.sysfsPath}/${disk.kernelName}${index + 1}`, String(index + 1), String(record.firstLba * disk.gpt.sectorSize / 512), String(record.sectorCount * disk.gpt.sectorSize / 512)])]), 'E', ''].join('\0');
}
async function fixture(t, options = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lsadh-gpt-test-'));
  t.after(async () => { assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir())); assert.ok(path.basename(directory).startsWith('lsadh-gpt-test-')); await rm(directory, {recursive: true, force: true}); });
  const f = {directory, disks: options.disks ?? [diskFixture(options)], identity: {...identity}, accessMode: options.accessMode ?? 'su', adbState: options.accessMode === 'recovery' ? 'recovery' : 'device', reads: [], commands: [], inventories: 0, clock: 1000};
  f.adb = {executable: 'SIMULATED-ADB-ONLY', getRuntimeDirectory: async () => null,
    listDevices: async () => ({devices: [{serial: SERIAL, state: f.adbState}], conflict: false}),
    execute: async (args, commandOptions) => {
      f.commands.push({args, options: commandOptions}); assert.deepEqual(args.slice(0, 2), ['-s', SERIAL]);
      if (args[3].includes('LSADH_PARTITIONS_V2')) return {exitCode: 0, stdout: baseProtocol(f), stderr: ''};
      assert.equal(args[2], 'exec-out'); assert.ok(args[3].includes('LSADH_GPT_DISKS_V1'));
      await options.onInventory?.(f, ++f.inventories);
      return {exitCode: 0, stdout: inventoryProtocol(f), stderr: ''};
    }};
  f.partitions = new AdbPartitionsService({adb: f.adb});
  f.service = new AdbGptService({adb: f.adb, partitions: f.partitions, writeFile: options.writeFile, now: () => f.clock, rangeReader: async request => {
    assert.equal(request.serial, SERIAL); assert.equal(request.accessMode, f.accessMode);
    const disk = f.disks.find(disk => disk.kernelName === request.disk.kernelName); assert.ok(disk);
    f.reads.push({diskId: request.disk.id, startLba: request.startLba, sectorCount: request.sectorCount});
    await options.onRead?.(f, request, f.reads.length);
    const bytes = Buffer.from(disk.gpt.full.subarray(request.startLba * disk.gpt.sectorSize, (request.startLba + request.sectorCount) * disk.gpt.sectorSize));
    return options.shortRead ? bytes.subarray(0, -1) : bytes;
  }});
  f.scan = extra => f.service.scan({serial: SERIAL, accessMode: f.accessMode, ...extra});
  f.options = scan => ({serial: SERIAL, accessMode: f.accessMode, scanId: scan.scanId, snapshotHash: scan.snapshotHash});
  return f;
}

test('scan reads actual 512/4096 GPT ranges, maps exact parent/number/start/size and sends no whole-disk reads', async t => {
  for (const sectorSize of [512, 4096]) {
    const f = await fixture(t, {sectorSize}), scan = await f.scan();
    assert.equal(scan.canBackup, true, JSON.stringify(scan.diagnostics)); assert.equal(scan.disks.length, 1); assert.equal(scan.disks[0].status, 'verified');
    assert.equal(scan.disks[0].lun, 7, 'sda is explicitly observed as LUN 7, not guessed as 0'); assert.equal(scan.disks[0].lunEvidence.address, '0:0:0:7');
    assert.ok(scan.disks[0].artifacts.every(artifact => !('bytes' in artifact))); assert.ok(scan.partitions.every(partition => partition.mapped));
    assert.deepEqual(scan.disks[0].partitionNodes.map(node => node.gptIndex), [1, 2]); assert.equal(scan.disks[0].gpt.crcVerified, true);
    assert.equal(f.reads.length, 4); assert.ok(f.reads.every(read => read.sectorCount < 40));
    const privateSnapshot = f.service.resolveSnapshot(f.options(scan)); assert.ok(Buffer.isBuffer(privateSnapshot.disks[0].artifacts[0].bytes));
    assert.equal(hash(privateSnapshot.disks[0].artifacts[0].bytes), scan.disks[0].artifacts[0].sha256);
    privateSnapshot.disks[0].artifacts[0].bytes[0] ^= 1;
    assert.equal(hash(f.service.resolveSnapshot(f.options(scan)).disks[0].artifacts[0].bytes), scan.disks[0].artifacts[0].sha256);
    const second = await f.scan(); assert.equal(second.snapshotHash, scan.snapshotHash); assert.notEqual(second.scanId, scan.scanId);
    assert.equal((await f.service.verifySnapshot(f.options(scan))).snapshotHash, scan.snapshotHash);
  }
});
test('unknown and colliding LUN evidence stays backup-capable but never becomes a guessed XML mapping', async t => {
  const unknown = await fixture(t, {kernelName: 'mmcblk0', lun: null}), scan = await unknown.scan();
  assert.equal(scan.canBackup, true); assert.equal(scan.disks[0].lun, null); assert.equal(scan.disks[0].canGenerateRawprogram, false);
  const extended = await fixture(t, {lun: 49488}), extendedScan = await extended.scan();
  assert.equal(extendedScan.canBackup, true); assert.equal(extendedScan.disks[0].lun, null); assert.equal(extendedScan.disks[0].lunEvidence.address, '0:0:0:49488');
  const f = await fixture(t, {disks: [diskFixture(), diskFixture({kernelName: 'sdb', minor: 16, lun: 7, seed: 10})]});
  const duplicate = await f.scan(); assert.equal(duplicate.canBackup, true); assert.deepEqual(duplicate.disks.map(disk => disk.lun), [null, null]);
  assert.ok(duplicate.disks.every(disk => !disk.canGenerateRawprogram)); assert.ok(duplicate.diagnostics.every(item => item.severity === 'warning'));
});
test('CRC/identity changes and short binary reads are explicit failures; duplicate disk GUIDs invalidate maps', async t => {
  const corrupt = await fixture(t); corrupt.disks[0].gpt.full[512 + 56] ^= 1;
  const bad = await corrupt.scan(); assert.equal(bad.canBackup, false); assert.equal(bad.disks[0].status, 'invalid'); assert.ok(bad.diagnostics.some(item => item.code === 'ADB_GPT_HEADER_CRC'));
  await assert.rejects(corrupt.service.backup({...corrupt.options(bad), outputDirectory: corrupt.directory}), {code: 'ADB_GPT_INVALID'});
  const short = await fixture(t, {shortRead: true}); assert.equal((await short.scan()).disks[0].status, 'invalid');
  const changed = await fixture(t, {onRead: f => { f.identity.bootId = '87654321-1234-1234-1234-123456789abc'; }});
  await assert.rejects(changed.scan(), {code: 'ADB_GPT_CHANGED'});
  const duplicated = await fixture(t, {disks: [diskFixture(), diskFixture({kernelName: 'sdb', minor: 16, lun: 8})]});
  const result = await duplicated.scan(); assert.equal(result.canBackup, false); assert.ok(result.disks.every(disk => disk.status === 'invalid')); assert.ok(result.diagnostics.some(item => item.code === 'ADB_GPT_GUID'));
});
test('missing primary GPT is distinguished from non-GPT media and never silently repairs a valid backup', async t => {
  const absent = await fixture(t); absent.disks[0].gpt.full.fill(0);
  const empty = await absent.scan(); assert.equal(empty.disks[0].status, 'not-gpt'); assert.equal(empty.canBackup, false); assert.equal(absent.reads.length, 2);
  const damaged = await fixture(t); damaged.disks[0].gpt.full.fill(0, 512, 1024);
  const broken = await damaged.scan(); assert.equal(broken.disks[0].status, 'invalid'); assert.equal(broken.canBackup, false); assert.ok(broken.diagnostics.some(item => item.code === 'ADB_GPT_SIGNATURE'));
});
test('kernel range disagreements stay unmapped rather than matching a GPT name', async t => {
  const f = await fixture(t); f.disks[0].gpt.records[0].firstLba++;
  const scan = await f.scan(); assert.equal(scan.canBackup, true); assert.equal(scan.disks[0].partitionNodes[0].gptIndex, null); assert.equal(scan.partitions[0].mapped, false);
  assert.equal(scan.disks[0].gpt.partitions[0].name, 'boot_a');
});
test('scan bindings, TTL, release and one-use backup confirmations cannot be bypassed', async t => {
  const f = await fixture(t), scan = await f.scan();
  for (const extra of [{serial: 'OTHER'}, {accessMode: 'recovery'}, {snapshotHash: 'bad'}]) assert.throws(() => f.service.resolveSnapshot({...f.options(scan), ...extra}), {code: 'ADB_GPT_STALE'});
  f.clock = scan.expiresAt; assert.throws(() => f.service.resolveSnapshot(f.options(scan)), {code: 'ADB_GPT_STALE'});
  const next = await f.scan(); assert.equal(f.service.release({scanId: next.scanId}).released, true); assert.throws(() => f.service.resolveSnapshot(f.options(next)), {code: 'ADB_GPT_STALE'});
  const before = await f.scan(); const result = await f.service.backup({...f.options(before), outputDirectory: f.directory}); assert.equal(result.complete, true);
  await assert.rejects(f.service.backup({...f.options(before), outputDirectory: f.directory}), {code: 'ADB_GPT_STALE'});
});
test('backup exports original main and backup sectors with true ranges, hashes and a durable complete manifest', async t => {
  const f = await fixture(t, {sectorSize: 4096}), scan = await f.scan(); await writeFile(path.join(f.directory, 'keep.txt'), 'unrelated');
  const result = await f.service.backup({...f.options(scan), outputDirectory: f.directory});
  assert.equal(result.complete, true); assert.equal(result.results.length, 2); assert.ok(result.results.every(row => row.status === 'completed' && row.published));
  for (const row of result.results) {
    const bytes = await readFile(row.path); assert.equal(bytes.length, row.size); assert.equal(hash(bytes), row.sha256);
    assert.deepEqual(bytes, f.disks[0].gpt.full.subarray(row.startLba * row.sectorSize, (row.startLba + row.sectorCount) * row.sectorSize));
    assert.equal(row.path, path.join(result.directory, row.filename)); assert.ok(row.id && row.name);
  }
  const manifest = JSON.parse(await readFile(result.manifestPath, 'utf8')); assert.equal(manifest.complete, true); assert.equal(manifest.snapshotHash, scan.snapshotHash);
  assert.equal(manifest.consistency, 'live-read-not-atomic'); assert.ok(manifest.disks[0].artifacts.every(artifact => !('bytes' in artifact)));
  assert.equal(await readFile(path.join(f.directory, 'keep.txt'), 'utf8'), 'unrelated'); assert.equal((await readdir(result.directory)).some(name => name.endsWith('.partial')), false);
});
test('cancellation after one published range retains truthful incomplete manifest and finished raw file', async t => {
  const f = await fixture(t), scan = await f.scan(), controller = new AbortController();
  await assert.rejects(f.service.backup({...f.options(scan), outputDirectory: f.directory, signal: controller.signal, onProgress: value => { if (value.phase === 'saving-gpt') controller.abort(); }}), error => {
    assert.equal(error.code, 'ADB_GPT_CANCELLED'); assert.equal(error.backup.complete, false); assert.equal(error.backup.cancelled, true); assert.equal(error.backup.accessMode, 'su');
    assert.equal(error.backup.results[0].status, 'completed'); assert.equal(error.backup.results[0].published, true); return true;
  });
  const dirs = (await readdir(f.directory)).filter(name => name.startsWith('GPT_Backup_')); const manifest = JSON.parse(await readFile(path.join(f.directory, dirs[0], 'manifest.json'), 'utf8'));
  assert.equal(manifest.complete, false); assert.equal(manifest.state, 'cancelled'); assert.equal(f.service.running.size, 0);
});
test('post-save source mutation and output tampering never claim complete backup', async t => {
  for (const scenario of ['device', 'file']) {
    let saved = false, changed = false;
    const f = await fixture(t, {onInventory: async f => {
      if (!saved || changed) return; changed = true;
      if (scenario === 'device') f.identity.fingerprint += '/changed';
      else { const [name] = (await readdir(f.directory)).filter(name => name.startsWith('GPT_Backup_')); await writeFile(path.join(f.directory, name, 'gpt_primary_sda.bin'), 'tampered'); }
    }});
    const scan = await f.scan();
    await assert.rejects(f.service.backup({...f.options(scan), outputDirectory: f.directory, onProgress: value => { if (value.phase === 'saving-gpt') saved = true; }}), error => {
      assert.ok(['ADB_GPT_CHANGED', 'ADB_GPT_OUTPUT_CHANGED'].includes(error.code)); assert.equal(error.backup.complete, false); assert.ok(error.backup.results.every(row => row.published)); return true;
    });
  }
});
test('Recovery discovery must remain recovery, and range scripts are read-only with before/after identity guards', async t => {
  const f = await fixture(t, {accessMode: 'recovery'}), scan = await f.scan();
  assert.ok(f.commands.every(call => !call.args[3].startsWith('su -c')));
  f.adbState = 'device'; await assert.rejects(f.service.verifySnapshot(f.options(scan)), {code: 'ADB_PARTITIONS_RECOVERY_REQUIRED'});
  const disk = scan.disks[0], script = buildAdbGptRangeScript({identity: scan.identity, disk, startLba: 0, sectorCount: 2});
  assert.ok(script.includes('exec 3<')); assert.ok(!script.includes('exec 3<>')); assert.match(script, /dd if=\/proc\/self\/fd\/3 bs=512 skip=0 count=2/);
  assert.doesNotMatch(script, /\b(?:of=|mount |umount |rm |reboot |mkfs)/); assert.ok(script.indexOf('boot_id') < script.indexOf('dd if=')); assert.ok(script.lastIndexOf('boot_id') > script.indexOf('dd if='));
  assert.throws(() => buildAdbGptRangeScript({identity: scan.identity, disk, startLba: 0, sectorCount: 999999}), {code: 'ADB_GPT_RANGE'});
  const bash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  if (existsSync(bash)) { execFileSync(bash, ['-n'], {input: script, windowsHide: true}); execFileSync(bash, ['-n'], {input: buildAdbGptInventoryScript({identity: scan.identity, nodes: [disk]}), windowsHide: true}); }
});
test('binary range transport preserves non-UTF8 bytes and rejects short/long/nonzero output', async t => {
  const f = await fixture(t), scan = await f.scan(), disk = scan.disks[0];
  const request = {adb: f.adb, serial: SERIAL, accessMode: 'su', identity: scan.identity, disk, startLba: 0, sectorCount: 1};
  for (const mode of ['okay', 'short', 'long', 'exit']) {
    const size = mode === 'short' ? 511 : mode === 'long' ? 513 : 512;
    const start = (executable, args) => { assert.equal(executable, 'SIMULATED-ADB-ONLY'); assert.deepEqual(args.slice(0, 3), ['-s', SERIAL, 'exec-out']); return startCommand(process.execPath, ['-e', `process.stdout.write(Buffer.alloc(${size},255));process.exitCode=${mode === 'exit' ? 7 : 0}`]); };
    if (mode === 'okay') assert.deepEqual(await readAdbGptRange({...request, start}), Buffer.alloc(512, 255));
    else await assert.rejects(readAdbGptRange({...request, start}), error => /^ADB_GPT_READ_/.test(error.code));
  }
  const controller = new AbortController();
  const start = () => startCommand(process.execPath, ['-e', 'process.stdout.write(Buffer.alloc(256));setInterval(()=>{},1000)']);
  await assert.rejects(readAdbGptRange({...request, start, signal: controller.signal, onProgress: () => controller.abort()}), {code: 'ADB_GPT_CANCELLED'});
});
test('inventory rejects changed dev_t, fake SCSI association, missing children and trailing protocol', async t => {
  const f = await fixture(t), snapshot = parseAdbPartitionScan(baseProtocol(f)), valid = inventoryProtocol(f);
  const withoutChildren = valid.slice(0, valid.indexOf('\0P\0') + 1) + 'E\0';
  for (const output of [valid.replace('8:0', '8:99'), valid.replace('0:0:0:7\0P', '1:1:1:7\0P'), withoutChildren, valid.slice(0, -2), valid + 'extra\0']) assert.throws(() => parseAdbGptInventory(output, snapshot), {code: 'ADB_GPT_INVENTORY'});
});
test('dispose cancels and awaits scan and verification reads without retaining a usable token', async t => {
  for (const operation of ['scan', 'verify']) {
    let armed = false, reading;
    const entered = new Promise(resolve => { reading = resolve; });
    const f = await fixture(t, {onRead: async (_f, request) => {
      if (!armed) return;
      reading();
      await new Promise((resolve, reject) => request.signal.addEventListener('abort', () => reject(Object.assign(new Error('native cancelled'), {code: 'ABORT_ERR'})), {once: true}));
    }});
    const initial = await f.scan(); armed = true;
    const pending = operation === 'scan' ? f.scan() : f.service.verifySnapshot(f.options(initial));
    const rejected = assert.rejects(pending, {code: 'ADB_GPT_CANCELLED'});
    await entered; assert.equal(f.service.readJobs.size, 1);
    await f.service.dispose(); await rejected;
    assert.equal(f.service.readJobs.size, 0); assert.equal(f.service.running.size, 0); assert.equal(f.service.scans.size, 0);
    assert.throws(() => f.service.resolveSnapshot(f.options(initial)), {code: 'ADB_GPT_STALE'});
    await assert.rejects(f.scan(), {code: 'ADB_GPT_STOPPED'});
  }
});
test('cancellation at final inventory does not publish a fresh scan token', async t => {
  const controller = new AbortController(), f = await fixture(t, {onInventory: (_f, count) => { if (count === 2) controller.abort(); }});
  await assert.rejects(f.scan({signal: controller.signal}), {code: 'ADB_GPT_CANCELLED'});
  assert.equal(f.service.scans.size, 0); assert.equal(f.service.readJobs.size, 0);
});
test('header changes between preliminary read and actual contiguous raw range invalidate the disk', async t => {
  const f = await fixture(t, {onRead: (f, _request, count) => { if (count === 3) f.disks[0].gpt.full[512 + 56] ^= 1; }});
  const scan = await f.scan(); assert.equal(scan.canBackup, false); assert.equal(scan.disks[0].status, 'invalid');
  assert.ok(scan.diagnostics.some(item => item.code === 'ADB_GPT_CHANGED'));
});
test('post-fsync close failures retain truthful complete backup and expose cleanup diagnostics', async t => {
  const f = await fixture(t, {writeFile: (filename, bytes) => writeAdbGptFile(filename, bytes, {openFile: async (...args) => {
    const file = await open(...args);
    return {writeFile: bytes => file.writeFile(bytes), sync: () => file.sync(), close: async () => { await file.close(); throw new Error('injected close failure'); }};
  }})});
  const scan = await f.scan(), result = await f.service.backup({...f.options(scan), outputDirectory: f.directory});
  assert.equal(result.complete, true); assert.ok(result.results.every(row => row.status === 'completed'));
  assert.equal(result.diagnostics.filter(item => item.code === 'ADB_GPT_CLEANUP').length, 4);
  assert.equal(JSON.parse(await readFile(result.manifestPath, 'utf8')).complete, true);
  for (const row of result.results) assert.equal(hash(await readFile(row.path)), row.sha256);
});
test('write failure is preserved when subsequent file close also fails', async t => {
  const original = Object.assign(new Error('injected write failure'), {code: 'EIO'});
  const f = await fixture(t, {writeFile: (filename, bytes) => writeAdbGptFile(filename, bytes, {openFile: async (...args) => {
    const file = await open(...args);
    return {writeFile: async () => { throw original; }, sync: () => file.sync(), close: async () => { await file.close(); throw new Error('secondary close failure'); }};
  }})});
  const scan = await f.scan();
  await assert.rejects(f.service.backup({...f.options(scan), outputDirectory: f.directory}), error => {
    assert.equal(error, original); assert.equal(error.code, 'EIO'); assert.equal(error.backup.complete, false);
    assert.ok(error.backup.diagnostics.some(item => item.code === 'ADB_GPT_CLEANUP')); return true;
  });
});
