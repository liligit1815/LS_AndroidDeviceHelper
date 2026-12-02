import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {FastbootService} from '../../desktop/core/fastboot-service.mjs';
import {FastbootPlanService} from '../../desktop/core/fastboot-plan-service.mjs';

const SERIAL = 'WIPE-FIXTURE-ONLY', capacity = 65536, sha = bytes => createHash('sha256').update(bytes).digest('hex');
const okay = (stderr = 'OKAY\nFinished') => ({exitCode: 0, stdout: '', stderr});
const fail = (code, message = code) => Object.assign(new Error(message), {code});
const eraseCommands = f => f.writes.filter(command => command[0] === 'erase');
const formatCommands = f => f.writes.filter(command => command[0] === '-S');
async function fixture(t, hooks = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lsadh-plan-wipe-')), root = path.join(directory, 'firmware'), generated = path.join(directory, 'generated');
  await mkdir(root); await mkdir(generated); const firmware = path.join(root, 'logo.img'); await writeFile(firmware, Buffer.alloc(512, 0x42));
  t.after(async () => { assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir())); assert.ok(path.basename(directory).startsWith('lsadh-plan-wipe-')); await rm(directory, {recursive: true, force: true}); });
  const f = {directory, root, generated, firmware, reads: [], writes: [], events: [], factoryCalls: 0, preparations: [], tools: {available: true, sha256: 'stable-tool-fixture'}, state: {serialno: SERIAL, product: 'wipe-test', unlocked: 'yes', 'is-userspace': 'no', 'slot-count': '2', 'has-slot:boot': 'yes', 'current-slot': 'a', 'partition-type:userdata': 'ext4', 'partition-type:metadata': 'raw', 'partition-type:cache': 'f2fs', 'partition-type:frp': 'raw', 'snapshot-update-status': 'none', 'erase-block-size': '4096', 'logical-block-size': '4096', 'max-download-size': '8192'}};
  const fastboot = new FastbootService({executable: 'NO-ACTUAL-TOOLS.exe', runner: async (_exe, args) => {
    f.reads.push([...args]); if (args[0] === 'devices') return okay(`${SERIAL}\tfastboot usb:fixture`);
    assert.deepEqual(args.slice(0, 3), ['-s', SERIAL, 'getvar']); await hooks.onRead?.(f, args[3]);
    let value = f.state[args[3]];
    if (value === undefined && args[3].startsWith('has-slot:')) value = 'no';
    if (value === undefined && args[3].startsWith('is-logical:')) value = 'no';
    if (value === undefined && args[3].startsWith('partition-size:')) value = String(capacity);
    return okay(value === undefined ? 'unrelated: unknown' : `${args[3]}: ${value}`);
  }});
  f.service = new FastbootPlanService({fastbootService: fastboot, createFormatService: async ({fastbootPath}) => {
    assert.equal(fastbootPath, fastboot.executable); f.factoryCalls++;
    const owned = new Map();
    return {
      async inspectTools({types, signal}) { assert.ok(types.every(type => ['ext4', 'f2fs'].includes(type))); f.events.push('inspect-tools'); await hooks.onTools?.(f, types, signal); return structuredClone(f.tools); },
      async prepare({targets, signal, onProgress}) {
        f.events.push('prepare-start'); await hooks.beforePrepare?.(f, targets, signal);
        // Only the injected test formatter treats these bytes as a filesystem;
        // the real helper independently validates its actual Sparse output.
        const id = randomUUID(), images = [];
        for (const target of targets) {
          const bytes = Buffer.alloc(16384, target.fsType === 'ext4' ? 0x44 : 0x46), imagePath = path.join(generated, `${id}-${target.partition}.fixture`);
          await writeFile(imagePath, bytes);
          images.push({...target, path: imagePath, fileSize: bytes.length, expandedSize: target.capacity, sha256: sha(bytes), format: 'sparse'});
          onProgress?.({phase: 'format-generating', completed: images.length, total: targets.length});
        }
        const preparation = {id, images, tools: structuredClone(f.tools)}; owned.set(id, structuredClone(preparation)); f.preparations.push(preparation);
        await hooks.afterPrepare?.(f, preparation, signal); f.events.push('prepare-complete'); return preparation;
      },
      async verify(preparation, {signal} = {}) {
        f.events.push('verify-generated'); await hooks.onVerify?.(f, preparation, signal);
        if (signal?.aborted) throw Object.assign(fail('FORMAT_FIXTURE_CANCELLED'), {name: 'AbortError'});
        if (JSON.stringify(preparation) !== JSON.stringify(owned.get(preparation.id))) throw fail('FORMAT_FIXTURE_CHANGED');
        for (const image of preparation.images) if (sha(await readFile(image.path)) !== image.sha256) throw fail('FORMAT_FIXTURE_CHANGED');
      },
      async disposePreparation(preparation) { f.events.push('dispose-preparation'); await hooks.onCleanup?.(f); for (const image of owned.get(preparation.id)?.images ?? []) await rm(image.path, {force: true}); owned.delete(preparation.id); return {status: 'removed'}; },
      async dispose() { f.events.push('dispose-helper'); await hooks.onDispose?.(f); for (const prep of owned.values()) for (const image of prep.images) await rm(image.path, {force: true}); owned.clear(); return {status: 'disposed'}; },
    };
  }, runner: async (_exe, args, options) => {
    assert.deepEqual(args.slice(0, 2), ['-s', SERIAL]); assert.deepEqual(options, {mutation: true});
    const command = args.slice(2); f.writes.push(command); f.events.push(`write:${command.join(':')}`);
    if (command[0] === 'reboot' && ['bootloader', 'fastboot'].includes(command[1])) f.state['is-userspace'] = command[1] === 'fastboot' ? 'yes' : 'no';
    return await hooks.onWrite?.(f, command) ?? okay();
  }});
  f.plan = (extra = {}) => f.service.prepare({imageDirectory: root, sourceKind: 'images', expectedProduct: 'wipe-test', directoryOptions: {wipe: {enabled: true, includeFrp: false, includeCache: false}, autoReboot: true}, selection: {includeDataWipe: true}, ...extra});
  f.inspect = plan => f.service.inspect({planId: plan.planId, planHash: plan.planHash, serial: SERIAL});
  f.ready = async plan => { assert.equal(plan.canInspect, true, JSON.stringify(plan.diagnostics)); const inspected = await f.inspect(plan); assert.equal(inspected.canExecute, true, JSON.stringify(inspected.diagnostics)); return {planId: plan.planId, planHash: plan.planHash, inspectionId: inspected.inspectionId, inspectionHash: inspected.inspectionHash, serial: SERIAL, confirmed: true}; };
  return f;
}

test('directory wipe defaults omitted, FRP has separate protection and no partial group can inspect or export', async t => {
  const f = await fixture(t), omitted = await f.plan({selection: {}});
  assert.equal(omitted.wipeGroups[0].selectionStatus, 'omitted'); assert.equal(omitted.canInspect, true);
  const withFrp = await f.plan({directoryOptions: {wipe: {enabled: true, includeFrp: true}}});
  assert.equal(withFrp.canInspect, false); assert.equal(withFrp.wipeGroups[0].selectionStatus, 'partial'); assert.ok(withFrp.steps.find(step => step.partition === 'frp').protected);
  const whole = await f.plan({directoryOptions: {wipe: {enabled: true, includeFrp: true}}, selection: {includeDataWipe: true, unprotectedPartitions: ['frp']}}); assert.equal(whole.canInspect, true);
  const half = await f.service.prepare({sourcePlanId: whole.planId, sourcePlanHash: whole.planHash, selection: {includeDataWipe: true, unprotectedPartitions: ['frp'], stepIds: whole.steps.filter(step => step.id !== 'directory-wipe-format-userdata').map(step => step.id)}});
  assert.equal(half.canInspect, false); assert.ok(half.diagnostics.some(row => row.code === 'FASTBOOT_PLAN_WIPE_PARTIAL'));
  await assert.rejects(f.service.exportScript({planId: omitted.planId, planHash: omitted.planHash, serial: SERIAL, confirmed: true, outputDirectory: f.directory}), {code: 'FASTBOOT_EXPORT_UNSUPPORTED'});
  assert.equal(f.factoryCalls, 0); assert.equal(f.writes.length, 0);
});

test('raw metadata is erased-only while ext4 userdata flashes a verified generated image with bound sparse split limit', async t => {
  const f = await fixture(t), plan = await f.plan(); assert.equal(plan.wipeGroups[0].selectionStatus, 'complete');
  const inspection = await f.inspect(plan); assert.equal(inspection.wipeGroups[0].verification, 'pending-phase'); assert.equal(f.factoryCalls, 0);
  const result = await f.service.execute(await f.ready(plan));
  assert.deepEqual(eraseCommands(f), [['erase', 'metadata'], ['erase', 'userdata']]); assert.equal(formatCommands(f).length, 1);
  const command = formatCommands(f)[0]; assert.deepEqual(command.slice(0, 4), ['-S', '8192', 'flash', 'userdata']); assert.ok(command[4].startsWith(f.generated));
  assert.ok(f.preparations[0].images[0].fileSize > 8192, 'complete sparse image may exceed one device transfer');
  assert.ok(f.events.indexOf('prepare-complete') < f.events.findIndex(row => row.startsWith('write:erase')));
  const metadata = result.results.find(row => row.action === 'format' && row.partition === 'metadata'); assert.equal(metadata.status, 'not-applicable'); assert.equal(metadata.effect, 'raw-erase-only');
  assert.equal(result.wipeGroups[0].status, 'completed'); assert.equal(result.wipeGroups[0].partitionResults.find(row => row.partition === 'metadata').status, 'erased-only');
  assert.equal(result.wipeGroups[0].partitionResults.find(row => row.partition === 'userdata').status, 'formatted'); assert.deepEqual(f.writes.at(-1), ['reboot']);
  assert.equal(result.formatPreparation[0].status, 'prepared'); assert.equal(result.formatPreparation[0].cleanup.status, 'removed'); assert.deepEqual(result.cleanupWarnings, []);
});

test('all userdata/cache/metadata filesystem images are prepared before the first FRP or metadata erase', async t => {
  const f = await fixture(t); f.state['partition-type:userdata'] = 'f2fs'; f.state['partition-type:metadata'] = 'ext4';
  const plan = await f.plan({directoryOptions: {wipe: {enabled: true, includeFrp: true, includeCache: true}}, selection: {includeDataWipe: true, unprotectedPartitions: ['frp']}});
  const result = await f.service.execute(await f.ready(plan));
  assert.deepEqual(f.preparations[0].images.map(row => [row.partition, row.fsType]), [['userdata', 'f2fs'], ['cache', 'f2fs'], ['metadata', 'ext4']]);
  assert.equal(f.preparations.length, 1); assert.ok(f.events.indexOf('prepare-complete') < f.events.findIndex(row => row === 'write:erase:frp'));
  assert.deepEqual(formatCommands(f).map(row => row[3]), ['userdata', 'cache', 'metadata']); assert.equal(result.wipeGroups[0].status, 'completed');
});

test('missing generators, unknown type/geometry/download and active or unknown snapshots prevent every wipe erase', async t => {
  for (const change of [{'partition-type:userdata': 'raw'}, {'partition-type:userdata': 'unknown'}, {'partition-type:metadata': ''}, {'partition-type:cache': ''}, {'snapshot-update-status': 'merging'}, {'snapshot-update-status': ''}, {'erase-block-size': '3072'}, {'logical-block-size': 'unknown'}, {'max-download-size': '0'}, {'max-download-size': 'unknown'}, {'partition-size:userdata': '65000'}]) {
    const f = await fixture(t); Object.assign(f.state, change);
    await assert.rejects(f.service.execute(await f.ready(await f.plan({directoryOptions: {wipe: {enabled: true, includeCache: true}, autoReboot: true}}))), error => { assert.equal(error.planResult.wipeGroups[0].status, 'not-started'); return true; });
    assert.equal(eraseCommands(f).length, 0); assert.equal(formatCommands(f).length, 0); assert.ok(!f.writes.some(row => row.length === 1 && row[0] === 'reboot'));
  }
  const f = await fixture(t, {onTools: () => { throw fail('FORMAT_TOOL_MISSING'); }});
  await assert.rejects(f.service.execute(await f.ready(await f.plan())), {code: 'FORMAT_TOOL_MISSING'}); assert.equal(eraseCommands(f).length, 0);
});

test('generation failure preserves its local diagnostics and no wipe erase is sent', async t => {
  const f = await fixture(t, {beforePrepare: () => { throw Object.assign(fail('FORMAT_GENERATION_FAILED'), {formatResult: {images: [], cleanup: {status: 'retained', reason: 'fixture failure'}}}); }});
  await assert.rejects(f.service.execute(await f.ready(await f.plan())), error => {
    assert.equal(error.code, 'FORMAT_GENERATION_FAILED'); assert.equal(error.planResult.formatPreparation[0].status, 'failed'); assert.equal(error.planResult.formatPreparation[0].failureResult.cleanup.status, 'retained'); return true;
  });
  assert.equal(eraseCommands(f).length, 0); assert.equal(formatCommands(f).length, 0); assert.equal(f.service.busy, false);
});

test('every generated image is verified before erase and mismatched or changed generated bytes cannot pass', async t => {
  for (const mutate of [async (_f, prep) => { prep.images[0].capacity++; }, async (_f, prep) => { await writeFile(prep.images[0].path, 'changed'); }, async (_f, prep) => { prep.images = []; }]) {
    const f = await fixture(t, {afterPrepare: mutate});
    await assert.rejects(f.service.execute(await f.ready(await f.plan()))); assert.equal(eraseCommands(f).length, 0); assert.equal(formatCommands(f).length, 0);
  }
});

test('geometry, snapshot and tool changes during local generation recheck the entire phase before any erase', async t => {
  for (const mutate of [async f => { f.state['partition-size:userdata'] = '131072'; }, async f => { f.state['partition-type:metadata'] = 'ext4'; }, async f => { f.state['snapshot-update-status'] = 'snapshotted'; }, async f => { f.tools.sha256 = 'changed'; }, async f => { f.state['max-download-size'] = '16384'; }]) {
    const f = await fixture(t, {afterPrepare: mutate});
    await assert.rejects(f.service.execute(await f.ready(await f.plan())), error => { assert.equal(error.planResult.wipeGroups[0].status, 'not-started'); return true; });
    assert.equal(eraseCommands(f).length, 0); assert.equal(formatCommands(f).length, 0);
  }
});

test('failed generated image flash retains erased-but-not-formatted and suppresses terminal reboot', async t => {
  const f = await fixture(t, {onWrite: async (_f, command) => command[0] === '-S' ? okay('FAILED (remote: fixture format failed)') : undefined});
  await assert.rejects(f.service.execute(await f.ready(await f.plan())), error => {
    assert.equal(error.planResult.wipeGroups[0].status, 'partial'); const userdata = error.planResult.wipeGroups[0].partitionResults.find(row => row.partition === 'userdata');
    assert.equal(userdata.eraseStatus, 'success'); assert.equal(userdata.formatStatus, 'failed'); assert.equal(userdata.status, 'erased-but-not-formatted');
    assert.equal(error.planResult.formatPreparation[0].cleanup.status, 'removed'); return true;
  });
  assert.equal(formatCommands(f).length, 1); assert.ok(!f.writes.some(row => row.length === 1 && row[0] === 'reboot'));
});

test('snapshot, target or generated bytes changing after erase stop the next action and keep irreversible results', async t => {
  for (const mutate of [async f => { f.state['snapshot-update-status'] = 'merging'; }, async f => { f.state['partition-type:userdata'] = 'f2fs'; }, async f => { f.state['partition-size:userdata'] = '131072'; }, async f => { f.state['max-download-size'] = '16384'; }, async f => { await writeFile(f.preparations[0].images[0].path, 'changed'); }]) {
    const f = await fixture(t, {onWrite: async (state, command) => { if (command[0] === 'erase' && command[1] === 'userdata') await mutate(state); }});
    await assert.rejects(f.service.execute(await f.ready(await f.plan())), error => { assert.equal(error.planResult.wipeGroups[0].partitionResults.find(row => row.partition === 'userdata').status, 'erased-but-not-formatted'); return true; });
    assert.equal(formatCommands(f).length, 0);
  }
});

test('cancelling an active erase waits for success then stops before format; generation cancellation sends no erase', async t => {
  const controller = new AbortController(), progress = [];
  const f = await fixture(t, {onWrite: async (_f, command) => { if (command[0] === 'erase' && command[1] === 'userdata') controller.abort(); }});
  await assert.rejects(f.service.execute({...await f.ready(await f.plan()), signal: controller.signal, onProgress: row => progress.push(row.phase)}), error => {
    assert.equal(error.code, 'FASTBOOT_PLAN_CANCELLED'); assert.equal(error.planResult.wipeGroups[0].partitionResults.find(row => row.partition === 'userdata').status, 'erased-but-not-formatted'); return true;
  });
  assert.ok(progress.includes('waiting-for-current-step')); assert.equal(formatCommands(f).length, 0);
  const generating = new AbortController(), next = await fixture(t, {afterPrepare: () => generating.abort()});
  await assert.rejects(next.service.execute({...await next.ready(await next.plan()), signal: generating.signal}), {code: 'FASTBOOT_PLAN_CANCELLED'}); assert.equal(eraseCommands(next).length, 0);
});

test('cleanup faults cannot mask an actual successful wipe or its primary generation/command failure', async t => {
  const success = await fixture(t, {onCleanup: () => { throw fail('CLEANUP_FIXTURE_FAILURE'); }});
  const result = await success.service.execute(await success.ready(await success.plan())); assert.equal(result.status, 'success'); assert.equal(result.wipeGroups[0].status, 'completed'); assert.equal(result.cleanupWarnings[0].code, 'CLEANUP_FIXTURE_FAILURE');
  const failure = await fixture(t, {onWrite: async (_f, command) => command[0] === '-S' ? okay('FAILED primary') : undefined, onCleanup: () => { throw fail('CLEANUP_FIXTURE_FAILURE'); }, onDispose: () => { throw fail('DISPOSE_FIXTURE_FAILURE'); }});
  await assert.rejects(failure.service.execute(await failure.ready(await failure.plan())), error => { assert.notEqual(error.code, 'CLEANUP_FIXTURE_FAILURE'); assert.equal(error.planResult.cleanupWarnings.length, 2); assert.equal(error.planResult.wipeGroups[0].status, 'partial'); return true; });
});

test('manual format is a separately gated concrete action and raw metadata cannot borrow trusted directory exception', async t => {
  const f = await fixture(t), input = {rootDirectory: f.root, expectedProduct: 'wipe-test', steps: [{action: 'flash', partition: 'logo', imagePath: f.firmware}, {action: 'format', partition: 'metadata'}]};
  const omitted = await f.service.prepare(input); assert.equal(omitted.steps[1].selected, false); assert.equal(omitted.steps[1].selectionRequired.dataWipe, true);
  const enabled = await f.service.prepare({...input, selection: {includeDataWipe: true}}); const inspected = await f.inspect(enabled); assert.equal(inspected.canExecute, false); assert.ok(inspected.diagnostics.some(row => row.code === 'FASTBOOT_PLAN_FORMAT_UNSUPPORTED'));
  const constraint = (await f.plan()).steps.find(step => step.action === 'format' && step.partition === 'metadata').wipeConstraint;
  await assert.rejects(f.service.prepare({...input, steps: input.steps.map(step => step.action === 'format' ? {...step, wipeConstraint: constraint} : step)}), {code: 'FASTBOOT_PLAN_WIPE_CONSTRAINT_INVALID'});
});
