import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {FastbootService} from '../../desktop/core/fastboot-service.mjs';
import {FastbootPlanService} from '../../desktop/core/fastboot-plan-service.mjs';

const SERIAL = 'DUAL-SLOT-FIXTURE', raw = Buffer.alloc(512, 0x59);
const okay = (text = 'OKAY\nFinished') => ({exitCode: 0, stdout: '', stderr: text});
const errors = result => result.diagnostics.filter(row => row.severity === 'error');
async function fixture(t, hooks = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lsadh-plan-slots-')), root = path.join(directory, 'firmware');
  await mkdir(root);
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('lsadh-plan-slots-'));
    await rm(directory, {recursive: true, force: true});
  });
  const f = {root, directory, reads: [], writes: [], state: {serialno: SERIAL, product: 'slot-test', unlocked: 'yes', 'is-userspace': 'no', 'slot-count': '2', 'has-slot:boot': 'yes', 'current-slot': 'a'}};
  f.image = async (name, bytes = raw) => { const file = path.join(root, `${name}.img`); await writeFile(file, bytes); return file; };
  const fastboot = new FastbootService({executable: 'NEVER-A-REAL-TOOL.exe', runner: async (_exe, args) => {
    f.reads.push([...args]);
    if (args[0] === 'devices') return okay(`${SERIAL}\tfastboot usb:fixture`);
    assert.deepEqual(args.slice(0, 3), ['-s', SERIAL, 'getvar']);
    await hooks.onRead?.(f, args[3]);
    let value = f.state[args[3]];
    if (value === undefined && args[3].startsWith('has-slot:')) value = ['boot', 'modem', 'persist'].includes(args[3].slice(9)) ? 'yes' : 'no';
    if (value === undefined && args[3].startsWith('is-logical:')) value = 'no';
    if (value === undefined && args[3].startsWith('partition-size:')) value = '0x10000';
    return okay(value === undefined ? 'unrelated: unavailable' : `${args[3]}: ${value}`);
  }});
  f.service = new FastbootPlanService({fastbootService: fastboot, runner: async (_exe, args, options) => {
    assert.deepEqual(args.slice(0, 2), ['-s', SERIAL]); assert.deepEqual(options, {mutation: true});
    const command = args.slice(2); f.writes.push(command);
    if (command[0] === 'reboot' && ['bootloader', 'fastboot'].includes(command[1])) f.state['is-userspace'] = command[1] === 'fastboot' ? 'yes' : 'no';
    return await hooks.onWrite?.(f, command) ?? okay();
  }});
  f.plan = (extra = {}) => f.service.prepare({imageDirectory: root, sourceKind: 'images', expectedProduct: 'slot-test', directoryOptions: {dualSlotPartitions: ['boot'], autoReboot: false}, ...extra});
  f.derive = (plan, selection) => f.service.prepare({sourcePlanId: plan.planId, sourcePlanHash: plan.planHash, selection});
  f.inspect = plan => f.service.inspect({planId: plan.planId, planHash: plan.planHash, serial: SERIAL});
  f.ready = async plan => {
    assert.equal(plan.canInspect, true, JSON.stringify(errors(plan)));
    const inspection = await f.inspect(plan); assert.equal(inspection.canExecute, true, JSON.stringify(errors(inspection)));
    return {planId: plan.planId, planHash: plan.planHash, inspectionId: inspection.inspectionId, inspectionHash: inspection.inspectionHash, serial: SERIAL, confirmed: true};
  };
  return f;
}

test('explicit same-image A/B choice is bound into immutable plan while default bare name keeps one current-slot target', async t => {
  const f = await fixture(t), image = await f.image('boot');
  const single = await f.plan({directoryOptions: undefined});
  assert.deepEqual(single.steps.map(row => row.partition), ['boot']); assert.deepEqual(single.slotGroups, []); assert.equal(single.requiresDualSlots, false);
  const dual = await f.plan();
  assert.notEqual(single.planHash, dual.planHash); assert.deepEqual(dual.steps.map(row => row.partition), ['boot_a', 'boot_b']);
  assert.ok(dual.steps.every(row => row.image.path === image && row.slotConstraint.kind === 'explicit-both'));
  assert.deepEqual(dual.directoryOptions, {dualSlotPartitions: ['boot'], autoReboot: false});
  assert.equal(dual.requiresDualSlots, true); assert.equal(dual.slotGroups[0].selectionStatus, 'complete');
  const inspection = await f.inspect(dual); assert.equal(inspection.canExecute, true); assert.equal(inspection.slotGroups[0].verification, 'verified');
  assert.deepEqual(inspection.slotGroups[0].targets.map(row => [row.partition, row.capacity]), [['boot_a', 65536], ['boot_b', 65536]]);
  assert.equal(inspection.identity.slotCount, 2); assert.equal(inspection.identity.hasSlotBoot, 'yes');
  dual.steps[0].partition = 'frp'; dual.slotGroups[0].partitions[0] = 'frp'; dual.directoryOptions.dualSlotPartitions = [];
  f.state['current-slot'] = 'b';
  const result = await f.service.execute(await f.ready(dual));
  assert.deepEqual(f.writes, [['flash', 'boot_a', image], ['flash', 'boot_b', image]]);
  assert.equal(f.state['current-slot'], 'b'); assert.equal(result.slotGroups[0].status, 'completed'); assert.deepEqual(result.slotGroups[0].completedSlots, ['a', 'b']);
});

test('vendor alias becomes two concrete partitions only through explicit trusted directory mapping', async t => {
  const f = await fixture(t), image = await f.image('modem_ab'); await f.image('logo');
  const initial = await f.plan({directoryOptions: undefined}); assert.equal(initial.canInspect, false); assert.equal(initial.excluded[0].code, 'FASTBOOT_DIRECTORY_AB_ALIAS');
  const plan = await f.plan({directoryOptions: {dualSlotPartitions: ['modem_ab']}});
  assert.equal(plan.canInspect, true); const group = plan.slotGroups[0]; assert.equal(group.sourceAlias, 'modem_ab');
  assert.deepEqual(group.partitions, ['modem_a', 'modem_b']);
  await f.service.execute(await f.ready(plan));
  assert.deepEqual(f.writes.filter(row => row[1]?.startsWith('modem')), [['flash', 'modem_a', image], ['flash', 'modem_b', image]]);
  assert.ok(f.reads.some(row => row[3] === 'has-slot:modem'));
  await assert.rejects(f.service.prepare({rootDirectory: f.root, expectedProduct: 'slot-test', steps: [{action: 'flash', partition: 'modem_a', imagePath: image, slotConstraint: plan.steps.find(row => row.partition === 'modem_a').slotConstraint}]}), {code: 'FASTBOOT_PLAN_SLOT_CONSTRAINT_INVALID'});
});

test('half groups cannot inspect; whole omission remains explicit and derived options cannot change the mapping', async t => {
  const f = await fixture(t); await f.image('boot'); await f.image('logo'); const plan = await f.plan(), group = plan.slotGroups[0];
  const half = await f.derive(plan, {stepIds: plan.steps.filter(row => row.id !== group.stepIds[1]).map(row => row.id)});
  assert.equal(half.canInspect, false); assert.ok(errors(half).some(row => row.code === 'FASTBOOT_PLAN_DUAL_SLOT_PARTIAL')); assert.equal(half.slotGroups[0].selectionStatus, 'partial');
  assert.equal((await f.inspect(half)).slotGroups[0].verification, 'blocked'); assert.equal(f.reads.length, 0);
  const omitted = await f.derive(plan, {stepIds: plan.steps.filter(row => !group.stepIds.includes(row.id)).map(row => row.id)});
  assert.equal(omitted.canInspect, true); assert.equal(omitted.requiresDualSlots, false); assert.equal((await f.inspect(omitted)).slotGroups[0].verification, 'omitted');
  const result = await f.service.execute(await f.ready(omitted)); assert.equal(result.slotGroups[0].status, 'omitted'); assert.deepEqual(result.slotGroups[0].completedSlots, []);
  await assert.rejects(f.service.prepare({sourcePlanId: plan.planId, sourcePlanHash: plan.planHash, directoryOptions: {dualSlotPartitions: []}}), {code: 'FASTBOOT_PLAN_SOURCE_REQUIRED'});
  await assert.rejects(f.service.prepare({steps: [], rootDirectory: f.root, expectedProduct: 'slot-test', directoryOptions: {dualSlotPartitions: []}}), {code: 'FASTBOOT_PLAN_SOURCE_REQUIRED'});
});

test('each protected slot needs explicit protection removal and a partial removal cannot silently become a one-slot plan', async t => {
  const f = await fixture(t); await f.image('persist'); await f.image('logo');
  const plan = await f.plan({directoryOptions: {dualSlotPartitions: ['persist']}});
  assert.equal(plan.canInspect, true); assert.equal(plan.slotGroups[0].selectionStatus, 'omitted');
  const half = await f.derive(plan, {unprotectedPartitions: ['persist_a']}); assert.equal(half.canInspect, false); assert.equal(half.slotGroups[0].selectionStatus, 'partial');
  const all = await f.derive(plan, {unprotectedPartitions: ['persist_a', 'persist_b']}); assert.equal(all.canInspect, true);
  const result = await f.service.execute(await f.ready(all)); assert.equal(result.slotGroups[0].status, 'completed');
});

test('dual groups require true slot count, boot slot fact, current slot and each base has-slot evidence', async t => {
  const f = await fixture(t); await f.image('modem_ab'); const plan = await f.plan({directoryOptions: {dualSlotPartitions: ['modem_ab']}});
  const originals = {...f.state};
  for (const [key, value] of [['slot-count', '1'], ['slot-count', 'unknown'], ['has-slot:boot', 'no'], ['current-slot', ''], ['has-slot:modem', 'no'], ['has-slot:modem', 'unknown']]) {
    f.state = {...originals, [key]: value}; const inspection = await f.inspect(plan);
    assert.equal(inspection.canExecute, false, `${key}=${value}`); assert.equal(inspection.slotGroups[0].verification, 'blocked');
  }
  assert.equal(f.writes.length, 0);
});

test('both capacities are checked before A is written and unknown or undersized B cannot be confirmed', async t => {
  const f = await fixture(t); await f.image('boot'); const plan = await f.plan();
  for (const size of ['0x100', 'unknown']) {
    f.state['partition-size:boot_b'] = size; const inspection = await f.inspect(plan); assert.equal(inspection.canExecute, false);
    assert.equal(inspection.slotGroups[0].verification, 'blocked'); assert.equal(f.writes.length, 0);
  }
  delete f.state['partition-size:boot_b']; const ready = await f.ready(plan); f.state['partition-size:boot_b'] = '0x100';
  await assert.rejects(f.service.execute(ready), error => { assert.equal(error.planResult.slotGroups[0].status, 'not-started'); assert.ok(error.planResult.results.every(row => row.status === 'skipped')); return true; });
  assert.equal(f.writes.length, 0);
});

test('pending dual-slot phase validates all expanded targets after transition before sending its first flash', async t => {
  const f = await fixture(t, {onWrite: async (state, command) => { if (command[0] === 'reboot') state.state['partition-size:boot_b'] = '0x100'; }});
  await f.image('boot'); const plan = await f.plan({sourceKind: 'ota', directoryOptions: {dualSlotPartitions: ['boot'], autoReboot: true}});
  const inspection = await f.inspect(plan); assert.equal(inspection.canExecute, true); assert.equal(inspection.slotGroups[0].verification, 'pending-phase');
  assert.ok(inspection.slotGroups[0].targets.every(row => row.capacity === null && row.verification === 'pending-phase'));
  assert.equal(f.reads.some(row => row[3]?.startsWith('partition-size:')), false);
  await assert.rejects(f.service.execute(await f.ready(plan)), error => {
    assert.equal(error.code, 'FASTBOOT_PLAN_IMAGE_TOO_LARGE'); assert.equal(error.planResult.slotGroups[0].status, 'not-started');
    const phase = error.planResult.phases.find(row => row.mode === 'fastbootd'); assert.equal(phase.steps.filter(row => row.action === 'flash').length, 2); return true;
  });
  assert.deepEqual(f.writes, [['reboot', 'fastboot']]);
});

test('first-slot failure is failed while second-slot failure is partial, and neither sends optional reboot', async t => {
  for (const failingPartition of ['boot_a', 'boot_b']) {
    const f = await fixture(t, {onWrite: async (_f, command) => command[1] === failingPartition ? okay('FAILED (remote: fixture)') : undefined});
    await f.image('boot'); const plan = await f.plan({directoryOptions: {dualSlotPartitions: ['boot'], autoReboot: true}});
    await assert.rejects(f.service.execute(await f.ready(plan)), error => {
      const group = error.planResult.slotGroups[0]; assert.equal(group.status, failingPartition === 'boot_a' ? 'failed' : 'partial');
      assert.deepEqual(group.completedSlots, failingPartition === 'boot_a' ? [] : ['a']); assert.equal(group.outcomes.find(row => row.partition === failingPartition).status, 'failed');
      return true;
    });
    assert.equal(f.writes.some(row => row[0] === 'reboot'), false); assert.equal(f.writes.length, failingPartition === 'boot_a' ? 1 : 2);
  }
});

test('slot layout, current slot, target geometry and input changes between A/B retain partial truth and stop B', async t => {
  for (const change of [async f => { f.state['current-slot'] = 'b'; }, async f => { f.state['has-slot:boot'] = 'no'; }, async f => { f.state['partition-size:boot_b'] = '0x8000'; }, async f => { await f.image('boot', Buffer.alloc(512, 0x60)); }]) {
    const f = await fixture(t, {onWrite: async (state, command) => { if (command[1] === 'boot_a') await change(state); }});
    await f.image('boot'); const plan = await f.plan();
    await assert.rejects(f.service.execute(await f.ready(plan)), error => {
      const group = error.planResult.slotGroups[0]; assert.equal(group.status, 'partial'); assert.deepEqual(group.completedSlots, ['a']); assert.equal(group.outcomes[1].status, 'skipped'); return true;
    });
    assert.equal(f.writes.length, 1);
  }
});

test('cancelling a sent A write waits for its truthful result then records a partial group and never sends B', async t => {
  const controller = new AbortController(), phases = [];
  const f = await fixture(t, {onWrite: async (_f, command) => { if (command[1] === 'boot_a') controller.abort(); }});
  await f.image('boot'); const plan = await f.plan({directoryOptions: {dualSlotPartitions: ['boot'], autoReboot: true}});
  await assert.rejects(f.service.execute({...await f.ready(plan), signal: controller.signal, onProgress: row => phases.push(row.phase)}), error => {
    assert.equal(error.code, 'FASTBOOT_PLAN_CANCELLED'); assert.equal(error.planResult.slotGroups[0].status, 'partial'); assert.deepEqual(error.planResult.slotGroups[0].completedSlots, ['a']); return true;
  });
  assert.equal(f.writes.length, 1); assert.ok(phases.includes('waiting-for-current-step')); assert.equal(f.service.busy, false);
});

test('late cancellation after both slot writes preserves completed truth when no remaining operation exists', async t => {
  const controller = new AbortController();
  const f = await fixture(t, {onWrite: async (_f, command) => { if (command[1] === 'boot_b') controller.abort(); }});
  await f.image('boot'); const result = await f.service.execute({...await f.ready(await f.plan()), signal: controller.signal});
  assert.equal(result.status, 'success'); assert.equal(result.slotGroups[0].status, 'completed'); assert.equal(f.writes.length, 2);
});
