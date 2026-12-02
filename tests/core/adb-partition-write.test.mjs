import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, readFile, rm, readdir, access} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {AdbPartitionsService, parseAdbPartitionScan} from '../../desktop/core/adb-partitions-service.mjs';
import {AdbPartitionWriteService, buildAdbPartitionWriteScript, buildAdbPartitionSwapScript, parseAdbPartitionSwaps, runAdbPartitionMutation} from '../../desktop/core/adb-partition-write-service.mjs';
import {sparseFixture} from '../helpers/sparse-fixture.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const ids = {deviceSerial: 'HARDWARE-A', bootSerial: 'BOOT-A', bootId: '12345678-1234-1234-1234-123456789abc', productDevice: 'sample', fingerprint: 'vendor/sample/build', slotSuffix: '_a'};
const physical = (name, minor, extra = {}) => ({kernelName: name, dev: `8:${minor}`, sysfs: `/sys/devices/platform/test/block/sda${minor ? `/${name}` : ''}`, parent: minor ? 'sda' : '', holders: [], slaves: [], mounts: '', initMounts: '', ...extra});
function config() { return {accessMode: 'su', ids: {...ids}, namespace: 'mnt:[100]', nodes: [physical('sda', 0), physical('sda1', 1), physical('sda2', 2)], partitions: [{name: 'boot_a', kernel: 'sda1', size: 4096}, {name: 'vendor_boot_a', kernel: 'sda2', size: 4096}]}; }
function protocol(state) {
  return ['LSADH_PARTITIONS_V2', 'I', state.accessMode, '0', ...Object.keys(ids).map(key => state.ids[key]), 'N', state.namespace, 'mnt:[1]',
    ...state.nodes.flatMap(node => ['T', node.kernelName, node.dev, node.sysfs, node.holders.join('\n'), node.slaves.join('\n'), node.parent, node.mounts, node.initMounts]),
    ...state.partitions.flatMap(partition => { const node = state.nodes.find(node => node.kernelName === partition.kernel); return ['P', partition.name, `/dev/block/by-name/${partition.name}`, `/dev/block/${partition.kernel}`, node.dev.split(':').map(n => Number(n).toString(16)).join(':'), node.sysfs, String(partition.size / 512), String(partition.size), '512', node.mounts]; }), 'E', ''].join('\0');
}
async function fixture(t, {state = config(), runnerHook, scanHook, pushHook, now, ttlMs} = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lsadh-partition-write-test-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const imagePath = path.join(directory, 'raw.img'); await writeFile(imagePath, Buffer.from('raw-image-unaligned-19'));
  const calls = [], writes = [], scans = [], pushed = new Map();
  const adb = {executable: 'fake-adb', async listDevices() { return {devices: [{serial: 'DEVICE-A', state: state.recoveryState ?? 'recovery'}], conflict: false}; }, async execute(args, options) {
    calls.push({args, options});
    if (args[2] === 'push') {
      await pushHook?.({args, state, imagePath}); pushed.set(args[4], await readFile(args[3]));
      return {exitCode: 0, stdout: '1 file pushed.\n', stderr: ''};
    }
    const script = args[3];
    if (script.includes('LSADH_SWAPS_V1')) {
      if (state.swapOutput instanceof Error) throw state.swapOutput;
      return {exitCode: 0, stdout: state.swapOutput ?? 'LSADH_SWAPS_V1\0H\0E\0', stderr: ''};
    }
    if (script.includes('LSADH_PARTITIONS_V2')) {
      scans.push({args, options}); await scanHook?.({state, count: scans.length, imagePath});
      return {exitCode: 0, stdout: protocol(state), stderr: ''};
    }
    if (script.includes('LSADH_STAGE_V1')) {
      const nonce = script.match(/lsadh-partition-write-([a-f\d-]{36})/)[1];
      return {exitCode: 0, stdout: `LSADH_STAGE_V1 ${nonce} 1:123\n`, stderr: ''};
    }
    if (script.includes('LSADH_CLEANED_V1')) return {exitCode: 0, stdout: 'LSADH_CLEANED_V1\n', stderr: ''};
    throw new Error(`Unexpected fake ADB call ${args[2]}`);
  }};
  const partitions = new AdbPartitionsService({adb});
  const runner = async (executable, args, options) => {
    const script = args[3], operationId = script.match(/LSADH_WRITE_V1 ([a-f\d-]{36})/)[1], bytes = Number(script.match(/STARTED (\d+)/)[1]);
    const source = [...pushed.keys()].find(file => script.includes(file));
    const hash = script.includes('dd if=/dev/zero of=/proc/self/fd/3') ? sha(Buffer.alloc(bytes)) : sha(pushed.get(source));
    const prefix = `LSADH_WRITE_V1 ${operationId}`;
    const success = {exitCode: 0, stdout: `${prefix} PRECHECK\n${prefix} STARTED ${bytes}\n${prefix} VERIFIED ${bytes} ${hash}\n`, stderr: ''};
    const call = {executable, args, options, prefix, bytes, hash, success}; writes.push(call);
    return await runnerHook?.({call, writes, state, imagePath, pushed}) ?? success;
  };
  const service = new AdbPartitionWriteService({adb, partitions, runner, ...(now ? {now} : {}), ...(ttlMs ? {ttlMs} : {})});
  const snapshot = () => parseAdbPartitionScan(protocol(state));
  const requests = () => snapshot().partitions.map(partition => ({partitionId: partition.id, action: 'write', imagePath}));
  const inspect = (extra = {}) => service.inspect({serial: 'DEVICE-A', accessMode: state.accessMode, items: requests(), ...extra});
  return {service, adb, partitions, state, calls, writes, scans, directory, imagePath, snapshot, requests, inspect};
}
const executeArgs = plan => ({serial: plan.serial, accessMode: plan.accessMode, inspectionId: plan.inspectionId, inspectionHash: plan.inspectionHash, confirmed: true});

test('real scanner protocol, multi raw plan, immutable source hashes and success evidence', async t => {
  const f = await fixture(t), plan = await f.inspect();
  assert.equal(plan.items.length, 2); assert.equal(plan.canExecute, true); assert.equal(plan.items[0].bytes, 22);
  assert.deepEqual(plan.items[0].image, {path: await import('node:fs/promises').then(m => m.realpath(f.imagePath)), fileSize: 22, sha256: sha(await readFile(f.imagePath))});
  const originalHash = plan.inspectionHash; plan.items[0].partition.size = 0; plan.items[0].image.sha256 = 'bad';
  const result = await f.service.execute(executeArgs(plan));
  assert.equal(result.inspectionHash, originalHash); assert.equal(result.completed, 2); assert.equal(result.status, 'success');
  assert.equal(result.cleanup.status, 'cleaned'); assert.ok(result.results.every(row => row.status === 'success' && row.verified && row.writeStarted && row.commandSent));
  assert.equal(f.writes.length, 2); assert.ok(f.writes.every(call => call.args[0] === '-s' && call.args[1] === 'DEVICE-A' && call.options.mutation && !('signal' in call.options) && !('timeoutMs' in call.options)));
  assert.ok(f.calls.filter(call => call.args[2] === 'push').every(call => /^\/data\/local\/tmp\/lsadh-partition-write-[a-f\d-]+\/[a-f\d]{24}\.img$/.test(call.args[4])));
  await assert.rejects(f.service.execute(executeArgs(plan)), {code: 'ADB_PARTITION_WRITE_TOKEN'});
});

test('single erase zero-fills exact full capacity, never formats or sends a local image', async t => {
  const f = await fixture(t), partition = f.snapshot().partitions[0];
  const plan = await f.service.inspect({serial: 'DEVICE-A', accessMode: 'su', partitionId: partition.id, action: 'erase'});
  assert.equal(plan.items[0].bytes, partition.size); assert.equal(plan.items[0].image, undefined);
  const result = await f.service.execute(executeArgs(plan));
  assert.equal(result.results[0].sha256, sha(Buffer.alloc(partition.size)));
  assert.equal(f.calls.filter(call => call.args[2] === 'push').length, 0);
  const script = f.writes[0].args[3]; assert.match(script, /dd if=\/dev\/zero of=\/proc\/self\/fd\/3 bs=1048576 count=4096 iflag=count_bytes conv=notrunc,fsync/);
  assert.doesNotMatch(script, /\b(?:mkfs|blkdiscard|umount|format|secureerase)\b/);
});

test('rejects duplicate and overlapping targets, invalid binding, expiry and release', async t => {
  let time = 0; const f = await fixture(t, {now: () => time, ttlMs: 10});
  await assert.rejects(f.inspect({items: [f.requests()[0], f.requests()[0]]}), {code: 'ADB_PARTITION_WRITE_INPUT'});
  await assert.rejects(f.inspect({accessMode: 'auto'}), {code: 'ADB_PARTITION_WRITE_INPUT'});
  await assert.rejects(f.inspect({serial: '-s'}), {code: 'ADB_PARTITION_WRITE_INPUT'});
  await assert.rejects(f.inspect({items: [{...f.requests()[0], action: 'erase'}]}), {code: 'ADB_PARTITION_WRITE_INPUT'});
  const plan = await f.inspect();
  for (const extra of [{serial: 'OTHER'}, {accessMode: 'recovery'}, {inspectionHash: 'bad'}, {confirmed: false}]) await assert.rejects(f.service.execute({...executeArgs(plan), ...extra}), {code: 'ADB_PARTITION_WRITE_CONFIRMATION'});
  assert.equal(f.writes.length, 0); time = 11;
  await assert.rejects(f.service.execute(executeArgs(plan)), {code: 'ADB_PARTITION_WRITE_TOKEN'});
  const other = await f.inspect(); assert.equal(f.service.release({inspectionId: other.inspectionId}), true);
  await assert.rejects(f.service.execute(executeArgs(other)), {code: 'ADB_PARTITION_WRITE_TOKEN'});
});

test('important aliases need exact per-partition unprotection and cannot be bypassed by mutating result', async t => {
  const state = config(); state.partitions[0].name = 'persist'; const f = await fixture(t, {state});
  let plan = await f.inspect(); const protectedItem = plan.items.find(item => item.partition.name === 'persist');
  assert.equal(plan.canExecute, false); assert.equal(protectedItem.protected, true); assert.ok(protectedItem.protectionReasons.length);
  plan.canExecute = true;
  await assert.rejects(f.service.execute(executeArgs(plan)), {code: 'ADB_PARTITION_WRITE_CONFIRMATION'});
  plan = await f.inspect({unprotectedPartitionIds: [protectedItem.id]}); assert.equal(plan.canExecute, true);
  await f.service.execute(executeArgs(plan)); assert.equal(f.writes.length, 2);
  await assert.rejects(f.inspect({unprotectedPartitionIds: ['f'.repeat(24)]}), {code: 'ADB_PARTITION_WRITE_INPUT'});
});

test('raw capacity, malformed sparse, compressed and source modification fail before any target command', async t => {
  const f = await fixture(t);
  await writeFile(f.imagePath, Buffer.alloc(5000, 7)); await assert.rejects(f.inspect(), {code: 'ADB_PARTITION_WRITE_CAPACITY'});
  await writeFile(f.imagePath, Buffer.from('3aff26ed01000000', 'hex')); await assert.rejects(f.inspect(), {code: 'SPARSE_IMAGE_TRUNCATED'});
  await writeFile(f.imagePath, Buffer.from('504b030461626364', 'hex')); await assert.rejects(f.inspect(), {code: 'ADB_PARTITION_WRITE_COMPRESSED_UNSUPPORTED'});
  await writeFile(f.imagePath, 'raw-image'); const plan = await f.inspect(); await writeFile(f.imagePath, 'changed!!');
  await assert.rejects(f.service.execute(executeArgs(plan)), error => error.code === 'ADB_PARTITION_WRITE_IMAGE_CHANGED' && error.writeResult.results.every(row => row.status === 'skipped' && !row.commandSent));
  assert.equal(f.writes.length, 0);
});

test('two mount namespaces, holders and parent-disk use prohibit target writes', async t => {
  for (const mutate of [
    state => { state.nodes[1].mounts = '/boot'; },
    state => { state.nodes[1].initMounts = '/first_stage_mount'; },
    state => { state.nodes[0].initMounts = '/whole-disk'; },
    state => { state.nodes.push({kernelName: 'dm-0', dev: '253:0', sysfs: '/sys/devices/virtual/block/dm-0', parent: '', holders: [], slaves: ['sda1'], mounts: '', initMounts: ''}); state.nodes[1].holders = ['dm-0']; },
  ]) {
    const state = config(); mutate(state); const f = await fixture(t, {state});
    await assert.rejects(f.inspect(), {code: 'ADB_PARTITION_WRITE_ACTIVE_TARGET'}); assert.equal(f.writes.length, 0);
  }
});

test('unmounted dm target is allowed only with complete unmounted exclusive backing closure', async t => {
  const make = () => { const state = config(); state.nodes[1].holders = ['dm-0']; state.nodes.push({kernelName: 'dm-0', dev: '253:0', sysfs: '/sys/devices/virtual/block/dm-0', parent: '', holders: [], slaves: ['sda1'], mounts: '', initMounts: ''}); state.partitions = [{name: 'system_a', kernel: 'dm-0', size: 4096}]; return state; };
  const f = await fixture(t, {state: make()}); const plan = await f.inspect();
  assert.ok(plan.items[0].topology.some(node => node.kernelName === 'sda1' && !node.guardOnly));
  assert.ok(plan.items[0].topology.some(node => node.kernelName === 'sda' && node.guardOnly));
  await f.service.execute(executeArgs(plan)); assert.equal(f.writes.length, 1);
  for (const mutate of [state => { state.nodes[1].initMounts = '/backing'; }, state => { state.nodes[0].mounts = '/disk'; }, state => { state.nodes[1].holders.push('dm-1'); state.nodes.push({...state.nodes.at(-1), kernelName: 'dm-1', dev: '253:1', sysfs: '/sys/devices/virtual/block/dm-1'}); }]) {
    const state = make(); mutate(state); const blocked = await fixture(t, {state}); await assert.rejects(blocked.inspect(), {code: 'ADB_PARTITION_WRITE_ACTIVE_TARGET'});
  }
});

test('unknown protocol or topology is never interpreted as idle', async t => {
  for (const mutate of [snapshot => { snapshot.protocolVersion = 1; }, snapshot => { snapshot.topology.complete = false; }, snapshot => { snapshot.topology.mountScopes = ['root-shell-namespace']; }, snapshot => { delete snapshot.topology.nodes[1].initMountPoints; }, snapshot => { snapshot.identity.fingerprint = ''; }]) {
    const f = await fixture(t), snapshot = f.snapshot(); mutate(snapshot);
    f.partitions.readSnapshot = async () => structuredClone(snapshot);
    await assert.rejects(f.inspect(), /完整|证据|身份/); assert.equal(f.writes.length, 0);
  }
});

test('active target/ancestor swaps, missing protocol and swapfiles block inspect and a changed swap blocks execute', async t => {
  const swap = (name, dev) => ['LSADH_SWAPS_V1', 'H', 'P', `/dev/block/${name}`, `/dev/block/${name}`, dev, '128', '0', '-2', 'E', ''].join('\0');
  for (const swapOutput of [swap('sda1', '8:1'), swap('sda', '8:0'), '', 'LSADH_SWAPS_V1\0H\0', 'LSADH_SWAPS_V1\0H\0F\0/data/swapfile\0E\0', new Error('permission denied /proc/swaps')]) {
    const state = config(); state.swapOutput = swapOutput; const f = await fixture(t, {state});
    await assert.rejects(f.inspect(), error => ['ADB_PARTITION_WRITE_ACTIVE_SWAP', 'ADB_PARTITION_WRITE_SWAP_UNKNOWN'].includes(error.code)); assert.equal(f.writes.length, 0);
  }
  const f = await fixture(t), plan = await f.inspect(); f.state.swapOutput = swap('sda2', '8:2');
  await assert.rejects(f.service.execute(executeArgs(plan)), {code: 'ADB_PARTITION_WRITE_ACTIVE_SWAP'}); assert.equal(f.writes.length, 0);
  const state = config(); state.nodes.push({kernelName: 'zram0', dev: '254:0', sysfs: '/sys/devices/virtual/block/zram0', parent: '', holders: [], slaves: [], mounts: '', initMounts: ''}); state.swapOutput = swap('zram0', 'fe:0');
  const other = await fixture(t, {state}), allowed = await other.inspect(); assert.equal(allowed.swapEvidence.entries[0].major, 254); await other.service.execute(executeArgs(allowed));
  assert.ok(other.writes.every(call => call.args[3].includes('/proc/swaps')));
});

test('swap protocol rejects unknown dev_t, unresolved nodes and malformed or trailing data', async t => {
  const f = await fixture(t), snapshot = f.snapshot(), partition = snapshot.partitions[0];
  for (const values of [
    ['LSADH_SWAPS_V1', 'H', 'P', '/dev/block/unknown', '/dev/block/unknown', '8:9', '128', '0', '-2', 'E', ''],
    ['LSADH_SWAPS_V1', 'H', 'P', '/dev/block/sda1', '/dev/block/sda1', '8:1', '128', '129', '-2', 'E', ''],
    ['LSADH_SWAPS_V1', 'H', 'E', 'unexpected', ''],
  ]) assert.throws(() => parseAdbPartitionSwaps(values.join('\0'), snapshot, [partition]), {code: 'ADB_PARTITION_WRITE_SWAP_UNKNOWN'});
  const script = buildAdbPartitionSwapScript({identity: snapshot.identity}); assert.match(script, /\[ -r \/proc\/swaps \]/); assert.match(script, /\[ "\$type" = partition \]/); assert.match(script, /stat -c '%t:%T'/);
  const bash = 'C:\\Program Files\\Git\\bin\\bash.exe'; if (existsSync(bash)) execFileSync(bash, ['-n'], {input: script, windowsHide: true});
});

test('fresh boot identity, product, capacity, namespace and backing relation changes block all mutations', async t => {
  for (const mutate of [state => { state.ids.bootId = '87654321-1234-1234-1234-123456789abc'; }, state => { state.ids.fingerprint += '/new'; }, state => { state.ids.productDevice = 'different'; }, state => { state.ids.slotSuffix = '_b'; }, state => { state.partitions[0].size = 8192; }, state => { state.namespace = 'mnt:[200]'; }]) {
    const f = await fixture(t); const plan = await f.inspect(); mutate(f.state);
    await assert.rejects(f.service.execute(executeArgs(plan)), error => /^ADB_PARTITION_WRITE_(IDENTITY_CHANGED|TARGET_CHANGED)$/.test(error.code) && error.writeResult.results.every(row => !row.commandSent));
    assert.equal(f.writes.length, 0);
  }
});

test('staging rehash detects changes during push and after final device query', async t => {
  const f = await fixture(t, {pushHook: async ({imagePath}) => writeFile(imagePath, 'changed-after-push')});
  const plan = await f.inspect();
  await assert.rejects(f.service.execute(executeArgs(plan)), {code: 'ADB_PARTITION_WRITE_IMAGE_CHANGED'}); assert.equal(f.writes.length, 0);
  const other = await fixture(t, {scanHook: async ({count, imagePath}) => { if (count === 4) await writeFile(imagePath, 'changed-during-last-device-query'); }});
  const second = await other.inspect(); await assert.rejects(other.service.execute(executeArgs(second)), {code: 'ADB_PARTITION_WRITE_IMAGE_CHANGED'}); assert.equal(other.writes.length, 0);
});

test('a failed or unverified command stops subsequent writes and preserves actual completed items', async t => {
  const f = await fixture(t, {runnerHook: ({call, writes}) => writes.length === 2 ? {...call.success, exitCode: 83, stdout: `${call.prefix} PRECHECK\n${call.prefix} STARTED ${call.bytes}\n`} : call.success});
  const plan = await f.inspect();
  await assert.rejects(f.service.execute(executeArgs(plan)), error => {
    assert.equal(error.code, 'ADB_PARTITION_WRITE_VERIFY_FAILED'); assert.equal(error.writeResult.completed, 1);
    assert.deepEqual(error.writeResult.results.map(row => row.status), ['success', 'uncertain']); return true;
  });
  assert.equal(f.writes.length, 2);
});

test('pre-write device rejection, lost transport, signal exit and forged/missing SHA never claim success', async t => {
  for (const response of [
    call => ({exitCode: 73, stdout: `${call.prefix} PRECHECK\n`}),
    call => ({...call.success, exitCode: null}),
    call => ({...call.success, terminationSignal: 'SIGTERM'}),
    call => ({...call.success, stdout: call.success.stdout.replace(call.hash, '0'.repeat(64))}),
    () => ({exitCode: 0, stdout: 'OKAY'}),
    () => { throw new Error('transport gone'); },
  ]) {
    const f = await fixture(t, {runnerHook: ({call}) => response(call)}), plan = await f.inspect();
    await assert.rejects(f.service.execute(executeArgs(plan)), error => {
      assert.equal(error.writeResult.completed, 0); assert.ok(['failed', 'uncertain'].includes(error.writeResult.results[0].status)); assert.equal(error.writeResult.results[1].status, 'skipped'); return true;
    });
    assert.equal(f.writes.length, 1);
  }
});

test('cancel is a step boundary and never reaches mutation runner; final completed step stays success', async t => {
  const controller = new AbortController(), updates = [];
  const f = await fixture(t, {runnerHook: ({call}) => { controller.abort(); return call.success; }}), plan = await f.inspect();
  await assert.rejects(f.service.execute({...executeArgs(plan), signal: controller.signal, onProgress: update => updates.push(update)}), error => {
    assert.equal(error.code, 'ADB_PARTITION_WRITE_CANCELLED'); assert.equal(error.writeResult.completed, 1); assert.deepEqual(error.writeResult.results.map(row => row.status), ['success', 'skipped']); return true;
  });
  assert.equal(f.writes.length, 1); assert.ok(updates.some(update => update.phase === 'waiting-for-current-step'));
  assert.equal(f.writes[0].options.signal, undefined); assert.equal(f.writes[0].options.timeoutMs, undefined);
  const lastController = new AbortController(); const other = await fixture(t, {runnerHook: ({call}) => { lastController.abort(); return call.success; }});
  const last = await other.inspect({items: [other.requests()[0]]});
  assert.equal((await other.service.execute({...executeArgs(last), signal: lastController.signal})).status, 'success');
});

test('changing later image or device after a completed item retains partial result and avoids new writes', async t => {
  const f = await fixture(t, {runnerHook: async ({call, imagePath}) => { await writeFile(imagePath, 'future-image-changed'); return call.success; }}), plan = await f.inspect();
  await assert.rejects(f.service.execute(executeArgs(plan)), error => error.code === 'ADB_PARTITION_WRITE_IMAGE_CHANGED' && error.writeResult.completed === 1 && error.writeResult.results[1].status === 'skipped');
  assert.equal(f.writes.length, 1);
});

test('cleanup only belongs to this staging directory and will not touch a device with changed identity', async t => {
  const f = await fixture(t, {runnerHook: ({call, state}) => { state.ids.bootSerial = 'DIFFERENT-DEVICE'; return call.success; }});
  const plan = await f.inspect({items: [f.requests()[0]]});
  const result = await f.service.execute(executeArgs(plan));
  assert.equal(result.cleanup.status, 'deferred'); assert.match(result.cleanup.directory, /lsadh-partition-write-/);
  assert.ok(!f.calls.some(call => call.args[3]?.includes('LSADH_CLEANED_V1')));
  const other = await fixture(t), cleanPlan = await other.inspect(); await other.service.execute(executeArgs(cleanPlan));
  const script = other.calls.find(call => call.args[3]?.includes('LSADH_CLEANED_V1')).args[3];
  assert.match(script, /rmdir/); assert.match(script, /\.owner/); assert.match(script, /stat -c/); assert.doesNotMatch(script, /rm -rf|rm -r |\/data\/local\/tmp\/\*/);
});

test('Recovery uses unique discovery and direct root shell; it never falls back to su', async t => {
  const state = config(); state.accessMode = 'recovery'; const f = await fixture(t, {state}), plan = await f.inspect();
  await f.service.execute(executeArgs(plan));
  assert.ok(f.writes.every(call => call.args[3].startsWith('sh -c ') && !call.args[3].includes('su -c')));
  assert.ok(f.calls.filter(call => call.args[2] === 'push').every(call => call.args[4].startsWith('/tmp/lsadh-partition-write-')));
  const second = await f.inspect(); state.recoveryState = 'device';
  await assert.rejects(f.service.execute(executeArgs(second)), error => error.writeResult.results.every(row => !row.commandSent)); assert.equal(f.writes.length, 2);
});

test('fixed remote script pins descriptor identity, bounds exact bytes, probes features and hashes readback', async t => {
  const f = await fixture(t), plan = await f.inspect();
  const script = buildAdbPartitionWriteScript({identity: plan.identity, item: plan.items[0], stage: {path: '/data/local/tmp/lsadh-partition-write-11111111-1111-1111-1111-111111111111', nonce: '11111111-1111-1111-1111-111111111111', inode: '1:2'}, operationId: '22222222-2222-2222-2222-222222222222'});
  assert.match(script, /set -o pipefail/); assert.match(script, /exec 3<>/); assert.match(script, /stat -Lc '%t:%T' \/proc\/self\/fd\/3/);
  assert.match(script, /blockdev --getsize64 \/proc\/self\/fd\/3/); assert.match(script, /blockdev --getss \/proc\/self\/fd\/3/); assert.match(script, /blockdev --getro/);
  assert.match(script, /exec 4</); assert.match(script, /sha256sum \/proc\/self\/fd\/4/); assert.match(script, /sha256sum/);
  assert.match(script, /iflag=count_bytes conv=notrunc,fsync/); assert.match(script, /\/proc\/1\/mountinfo/); assert.match(script, /holders/); assert.match(script, /slaves/);
  assert.ok(script.indexOf('sourcehash=') < script.indexOf('STARTED')); assert.ok(script.indexOf('blockdev --getsize64') < script.indexOf('STARTED'));
  assert.ok(script.indexOf('conv=notrunc,fsync', script.indexOf('STARTED')) < script.indexOf('VERIFIED'));
  for (const prop of ['ro.serialno', 'ro.boot.serialno', 'ro.product.device', 'ro.build.fingerprint', 'ro.boot.slot_suffix']) assert.ok(script.includes(prop));
  assert.doesNotMatch(script, /\b(?:umount|mount|reboot|format)\s/);
  const bash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  if (existsSync(bash)) {
    execFileSync(bash, ['-n'], {input: script, windowsHide: true});
    const erase = {...plan.items[0], action: 'erase', bytes: plan.items[0].partition.size}; delete erase.image;
    execFileSync(bash, ['-n'], {input: buildAdbPartitionWriteScript({identity: {...plan.identity, accessMode: 'recovery'}, item: erase, stage: {path: '/tmp/lsadh-partition-write-11111111-1111-1111-1111-111111111111', nonce: '11111111-1111-1111-1111-111111111111', inode: '1:2'}, operationId: '22222222-2222-2222-2222-222222222222'}), windowsHide: true});
  }
});

test('default mutation runner actually spawns argv, preserves failures and ignores cancellation options', async () => {
  const controller = new AbortController(); controller.abort();
  const result = await runAdbPartitionMutation(process.execPath, ['-e', 'process.stdout.write(process.argv[1]);process.stderr.write("diagnostic");process.exitCode=7', 'literal $() ; &'], {signal: controller.signal, timeoutMs: 1});
  assert.equal(result.stdout, 'literal $() ; &'); assert.equal(result.stderr, 'diagnostic'); assert.equal(result.exitCode, 7); assert.equal(result.terminationSignal, null);
});

test('Sparse source is fully expanded and zero-filled before push; source and raw hashes stay distinct', async t => {
  const f = await fixture(t), sparse = sparseFixture(); f.service.temporaryRoot = f.directory;
  await writeFile(f.imagePath, sparse.sparse);
  const plan = await f.inspect({items: [f.requests()[0]]}), item = plan.items[0];
  assert.equal(item.image.format, 'android-sparse'); assert.equal(item.image.fileSize, sparse.sparse.length); assert.equal(item.bytes, sparse.raw.length);
  assert.equal(item.image.sha256, sha(sparse.sparse)); assert.equal(item.image.expandedSha256, sha(sparse.raw)); assert.notEqual(item.image.sha256, item.image.expandedSha256);
  let transferred;
  const execute = f.adb.execute.bind(f.adb); f.adb.execute = async (args, options) => { if (args[2] === 'push') { transferred = await readFile(args[3]); assert.notEqual(args[3], f.imagePath); } return execute(args, options); };
  const result = await f.service.execute(executeArgs(plan));
  assert.deepEqual(transferred, sparse.raw); assert.equal(result.results[0].sha256, sha(sparse.raw)); assert.equal(result.results[0].bytes, sparse.raw.length);
  assert.equal(result.cleanup.status, 'cleaned'); assert.equal(result.hostCleanup.status, 'cleaned'); assert.deepEqual(await readdir(f.directory), ['raw.img']);
  assert.deepEqual(await readFile(f.imagePath), sparse.sparse);
});

test('Sparse capacity uses expanded bytes and rejects huge holes from the header before hashing data', async t => {
  const f = await fixture(t), sparse = sparseFixture({chunks: [{type: 'dontCare', blocks: 2048}]});
  await writeFile(f.imagePath, sparse.sparse); await assert.rejects(f.inspect(), {code: 'ADB_PARTITION_WRITE_CAPACITY'});
  const huge = Buffer.from(sparse.sparse); huge.writeUInt32LE(0x40000000, 16); huge.writeUInt32LE(0x40000000, 32);
  await writeFile(f.imagePath, huge); await assert.rejects(f.inspect(), {code: 'ADB_PARTITION_WRITE_CAPACITY'}); assert.equal(f.writes.length, 0);
});

test('Sparse CRC damage and input change never reach device write, temporary raw corruption also stops', async t => {
  const f = await fixture(t), sparse = sparseFixture(); f.service.temporaryRoot = f.directory;
  const corrupt = Buffer.from(sparse.sparse); corrupt[40] ^= 1; await writeFile(f.imagePath, corrupt);
  await assert.rejects(f.inspect(), {code: 'SPARSE_IMAGE_CRC_MISMATCH'});
  await writeFile(f.imagePath, sparse.sparse); const plan = await f.inspect({items: [f.requests()[0]]});
  const execute = f.adb.execute.bind(f.adb); f.adb.execute = async (args, options) => { const response = await execute(args, options); if (args[2] === 'push') await writeFile(args[3], 'changed raw'); return response; };
  await assert.rejects(f.service.execute(executeArgs(plan)), error => error.code === 'ADB_PARTITION_WRITE_IMAGE_CHANGED' && error.writeResult.hostCleanup.status === 'cleaned');
  assert.equal(f.writes.length, 0); assert.deepEqual(await readdir(f.directory), ['raw.img']);
});

test('Sparse local cancellation cleans only owned temporary output and sends no write', async t => {
  const f = await fixture(t), sparse = sparseFixture(); f.service.temporaryRoot = f.directory; await writeFile(f.imagePath, sparse.sparse);
  const controller = new AbortController(), plan = await f.inspect({items: [f.requests()[0]]});
  await assert.rejects(f.service.execute({...executeArgs(plan), signal: controller.signal, onProgress: value => { if (value.phase === 'expanding-sparse') controller.abort(); }}), error => error.code === 'ADB_PARTITION_WRITE_CANCELLED' && error.writeResult.hostCleanup.status === 'cleaned' && error.writeResult.completed === 0);
  assert.equal(f.writes.length, 0); assert.deepEqual(await readdir(f.directory), ['raw.img']);
});

test('Sparse temporary raw remains alive during a cancelled device write and cleans only after it ends', async t => {
  let entered, release; const arrived = new Promise(resolve => { entered = resolve; }), hold = new Promise(resolve => { release = resolve; });
  const controller = new AbortController(), f = await fixture(t, {runnerHook: async ({call}) => { entered(); await hold; return call.success; }}), sparse = sparseFixture();
  f.service.temporaryRoot = f.directory; await writeFile(f.imagePath, sparse.sparse); const plan = await f.inspect();
  const pending = f.service.execute({...executeArgs(plan), signal: controller.signal});
  await arrived; const rawPath = f.calls.find(call => call.args[2] === 'push').args[3]; controller.abort(); await access(rawPath); assert.notEqual(rawPath, f.imagePath);
  release(); await assert.rejects(pending, error => error.code === 'ADB_PARTITION_WRITE_CANCELLED' && error.writeResult.completed === 1 && error.writeResult.hostCleanup.status === 'cleaned');
  assert.equal(f.writes.length, 1); await assert.rejects(access(rawPath)); assert.deepEqual(await readdir(f.directory), ['raw.img']);
});
