import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {FastbootService} from '../../desktop/core/fastboot-service.mjs';
import {FastbootPlanService} from '../../desktop/core/fastboot-plan-service.mjs';

const SERIAL = 'SAME-FASTBOOT-SERIAL';
const ok = stderr => ({exitCode: 0, stdout: '', stderr: stderr ?? 'OKAY [0.001s]\nFinished. Total time: 0.001s'});
const flash = partition => ({id: partition, action: 'flash', partition, imagePath: `${partition}.img`});
const transition = (id, target) => ({id, action: 'reboot', target});
const basic = () => [flash('logo'), transition('to-d', 'fastbootd'), flash('system'), flash('vendor')];

async function fixture(t, hooks = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lsadh-plan-transition-'));
  for (const name of ['logo', 'boot', 'system', 'vendor', 'crclist']) await writeFile(path.join(root, `${name}.img`), Buffer.alloc(128, 0x31));
  // Delete only this test's resolved mkdtemp directory, never a computed ancestor.
  t.after(async () => {
    const resolved = path.resolve(root), parent = path.resolve(os.tmpdir());
    assert.equal(path.dirname(resolved), parent); assert.ok(path.basename(resolved).startsWith('lsadh-plan-transition-'));
    await rm(resolved, {recursive: true, force: true});
  });
  let clock = 1000;
  const f = {root, reads: [], writes: [], devices: [SERIAL], phaseReadCount: 0, executing: false,
    state: {serialno: SERIAL, product: 'test', 'is-userspace': 'no', unlocked: 'yes', anti: '3', crc: '1', 'slot-count': '2', 'has-slot:boot': 'yes', 'current-slot': 'a'}};
  Object.assign(f.state, hooks.state);
  for (const name of ['logo', 'crclist', 'boot', 'system', 'vendor']) {
    const slotted = !['logo', 'crclist'].includes(name);
    if (f.state[`has-slot:${name}`] === undefined) f.state[`has-slot:${name}`] = slotted ? 'yes' : 'no';
    for (const partition of slotted ? [`${name}_a`, `${name}_b`] : [name]) {
      f.state[`is-logical:${partition}`] = ['system', 'vendor'].includes(name) ? 'yes' : 'no';
      f.state[`partition-size:${partition}`] = '0x1000';
    }
  }
  const fastboot = new FastbootService({executable: 'fake-fastboot.exe', runner: async (exe, args, options) => {
    f.reads.push({args: [...args], options});
    if (args[0] === 'devices') {
      await hooks.onDevices?.(f);
      return ok(f.devices.map(serial => `${serial}\tfastboot usb:1-1`).join('\n'));
    }
    assert.equal(args[0], '-s'); assert.equal(args[1], SERIAL); assert.equal(args[2], 'getvar');
    await hooks.onRead?.(f, args[3]);
    // Real mode-specific availability: logical geometry cannot be read before
    // fastbootd, and physical geometry cannot be read while in fastbootd.
    if (/^(?:is-logical|partition-size):/.test(args[3])) {
      const name = args[3].split(':')[1], logical = /^(?:system|vendor)_/.test(name);
      if (logical !== (f.state['is-userspace'] === 'yes')) return ok('FAILED (remote: wrong mode)');
    }
    const value = f.state[args[3]];
    return value === undefined ? ok('unrelated: value') : ok(`${args[3]}: ${value}`);
  }});
  f.service = new FastbootPlanService({fastbootService: fastboot, now: () => clock, transitionTimeoutMs: 100, pollIntervalMs: 10,
    sleep: async milliseconds => { clock += milliseconds; await hooks.onSleep?.(f); },
    runner: async (exe, args, options) => {
      assert.deepEqual(options, {mutation: true}, 'no cancellation signal or kill timeout is sent to a mutation');
      assert.equal(args[0], '-s'); assert.equal(args[1], SERIAL);
      f.writes.push([...args.slice(2)]);
      if (args[2] === 'set_active') f.state['current-slot'] = args[3];
      if (args[2] === 'reboot' && ['fastboot', 'bootloader'].includes(args[3]) && !hooks.noModeChange) f.state['is-userspace'] = args[3] === 'fastboot' ? 'yes' : 'no';
      return await hooks.onWrite?.(f, args.slice(2)) ?? ok();
    }});
  f.prepare = (steps = basic(), extra = {}) => f.service.prepare({rootDirectory: root, expectedProduct: 'test', maximumAnti: 5, steps, ...extra});
  f.inspect = plan => f.service.inspect({planId: plan.planId, planHash: plan.planHash, serial: SERIAL});
  f.ready = async (steps, extra) => {
    const plan = await f.prepare(steps, extra); assert.equal(plan.canInspect, true, JSON.stringify(plan.diagnostics));
    const inspection = await f.inspect(plan); assert.equal(inspection.canExecute, true, JSON.stringify(inspection.diagnostics));
    return {plan, inspection, args: {planId: plan.planId, planHash: plan.planHash, inspectionId: inspection.inspectionId, inspectionHash: inspection.inspectionHash, serial: SERIAL, confirmed: true}};
  };
  return f;
}
async function caught(promise, code) {
  try { await promise; assert.fail('expected operation to be rejected'); }
  catch (error) { if (error.code === 'ERR_ASSERTION') throw error; if (code) assert.equal(error.code, code, error.message); return error; }
}

test('offline phases preserve source order; pending geometry is never claimed as verified or queried in the wrong mode', async t => {
  const f = await fixture(t);
  const {plan, inspection} = await f.ready();
  assert.deepEqual(plan.phases.map(phase => [phase.mode, phase.stepIds]), [['current', ['logo', 'to-d']], ['fastbootd', ['system', 'vendor']]]);
  assert.equal(plan.hasTransitions, true); assert.deepEqual(plan.steps[1].transition, {targetMode: 'fastbootd', nextPhaseId: 'phase-2'});
  assert.deepEqual(inspection.phases.map(phase => phase.status), ['verified', 'pending']);
  assert.equal(inspection.pendingPhaseCount, 1); assert.equal(inspection.requiresPhaseVerification, true);
  assert.match(inspection.confirmationNotice, /先前已成功的写入不会撤销/);
  assert.equal(inspection.steps[2].partition, null); assert.equal(inspection.steps[2].capacity, null); assert.equal(inspection.steps[2].verification, 'pending-phase');
  assert.equal(f.reads.some(call => /(?:system|vendor)/.test(call.args[3] ?? '')), false);
  assert.equal(f.writes.length, 0);
});

test('bootloader → fastbootd → bootloader verifies every phase and follows the updated slot across transitions', async t => {
  const f = await fixture(t);
  const steps = [flash('boot'), {id: 'slot-b', action: 'set-active', slot: 'b'}, transition('to-d', 'fastbootd'), flash('system'), flash('vendor'), transition('to-bl', 'bootloader'), flash('logo'), transition('system-reboot', 'system')];
  const {args} = await f.ready(steps); const progress = [];
  const result = await f.service.execute({...args, onProgress: value => progress.push(value)});
  assert.equal(result.status, 'success'); assert.equal(result.completed, steps.length);
  assert.deepEqual(f.writes.map(args => args.slice(0, 2)), [['flash', 'boot_a'], ['set_active', 'b'], ['reboot', 'fastboot'], ['flash', 'system_b'], ['flash', 'vendor_b'], ['reboot', 'bootloader'], ['flash', 'logo'], ['reboot']]);
  assert.deepEqual(result.phases.map(phase => phase.status), ['verified', 'verified', 'verified']);
  assert.deepEqual(result.phases[1].steps.filter(step => step.partition).map(step => step.partition), ['system_b', 'vendor_b']);
  assert.equal(result.results[2].transitionVerified, true); assert.equal(result.results[2].observedIdentity.currentSlot, 'b');
  assert.ok(progress.some(value => value.phase === 'waiting-for-mode')); assert.ok(progress.some(value => value.phase === 'verifying-phase' && value.phaseId === 'phase-2'));
});

test('future phase checks all target capacities before its first write and keeps the diagnostic geometry on failure', async t => {
  const f = await fixture(t, {onWrite: (f, args) => { if (args[0] === 'reboot') f.state['partition-size:vendor_a'] = '0x40'; }});
  const {args} = await f.ready(); const error = await caught(f.service.execute(args), 'FASTBOOT_PLAN_IMAGE_TOO_LARGE');
  assert.deepEqual(f.writes.map(args => args[0]), ['flash', 'reboot']);
  assert.equal(error.planResult.completed, 2); assert.equal(error.planResult.results[1].transitionVerified, true);
  assert.ok(error.planResult.results.slice(2).every(step => step.status === 'skipped'));
  assert.equal(error.planResult.phases[1].status, 'failed'); assert.equal(error.planResult.phases[1].steps[1].capacity, 64);
  assert.ok(error.planResult.phases[1].diagnostics.some(item => item.stepId === 'vendor' && item.code === 'FASTBOOT_PLAN_IMAGE_TOO_LARGE'));
});

test('unknown geometry or incorrect actual partition mode after transition never authorizes a phase write', async t => {
  for (const change of [state => { delete state['partition-size:vendor_a']; }, state => { state['is-logical:vendor_a'] = 'no'; }]) {
    const f = await fixture(t, {onWrite: (f, args) => { if (args[0] === 'reboot') change(f.state); }});
    const {args} = await f.ready(); const error = await caught(f.service.execute(args));
    assert.equal(error.planResult.phases[1].status, 'failed'); assert.equal(f.writes.length, 2);
    assert.ok(error.planResult.results.slice(2).every(step => step.status === 'skipped'));
  }
});

test('known identity changes after reboot stop before any later write, including slots and source anti/CRC conditions', async t => {
  for (const [key, value] of [['serialno', 'OTHER'], ['product', 'other'], ['unlocked', 'no'], ['current-slot', 'b'], ['slot-count', '0'], ['anti', '4'], ['crc', '0'], ['is-userspace', 'unknown']]) {
    const f = await fixture(t, {onWrite: (f, args) => { if (args[0] === 'reboot') f.state[key] = value; }});
    const bat = path.join(f.root, 'flash.bat');
    await writeFile(bat, ['fastboot getvar product 2>&1 | findstr /r /c:"^product: *test$" || exit /B 1', 'fastboot flash crclist crclist.img', 'fastboot reboot fastboot', 'fastboot flash system system.img'].join('\n'));
    const plan = await f.service.prepare({scriptPath: bat, maximumAnti: 5}); assert.equal(plan.canInspect, true, JSON.stringify(plan.diagnostics));
    const inspection = await f.inspect(plan); assert.equal(inspection.canExecute, true, JSON.stringify(inspection.diagnostics));
    const error = await caught(f.service.execute({planId: plan.planId, planHash: plan.planHash, inspectionId: inspection.inspectionId, inspectionHash: inspection.inspectionHash, serial: SERIAL, confirmed: true}));
    assert.equal(error.planResult.status, 'failed', key); assert.equal(f.writes.length, 2, key);
    assert.equal(error.planResult.results[1].status, 'failed', key); assert.equal(error.planResult.results[1].commandAccepted, true);
    assert.equal(error.planResult.results[2].status, 'skipped', key); assert.equal(error.planResult.phases[1].status, 'pending');
  }
});

test('unknown post-transition identity values and duplicate serials fail closed', async t => {
  for (const key of ['unlocked', 'anti', 'slot-count', 'current-slot']) {
    const f = await fixture(t, {onWrite: (f, args) => { if (args[0] === 'reboot') delete f.state[key]; }});
    const {args} = await f.ready(); const error = await caught(f.service.execute(args));
    assert.equal(error.planResult.results[1].status, 'failed'); assert.equal(f.writes.length, 2, key);
  }
  const f = await fixture(t, {onWrite: (f, args) => { if (args[0] === 'reboot') f.devices = [SERIAL, SERIAL]; }});
  const {args} = await f.ready(); await caught(f.service.execute(args), 'FASTBOOT_PLAN_IDENTITY_MISMATCH'); assert.equal(f.writes.length, 2);
});

test('another lone Fastboot device is never substituted; missing or unchanged mode times out with bounded reads', async t => {
  for (const mode of ['other-only', 'still-old-mode']) {
    const f = await fixture(t, {noModeChange: true, onWrite: (f, args) => { if (args[0] === 'reboot' && mode === 'other-only') f.devices = ['UNRELATED']; }});
    const {args} = await f.ready(); const error = await caught(f.service.execute(args), 'FASTBOOT_PLAN_TRANSITION_TIMEOUT');
    assert.equal(f.writes.length, 2); assert.equal(error.planResult.results[1].commandAccepted, true);
    assert.equal(error.planResult.results[1].status, 'failed');
    const bounded = f.reads.filter(call => call.options?.timeoutMs <= 100); assert.ok(bounded.length);
    assert.ok(f.reads.every(call => call.args[0] === 'devices' || call.args[1] === SERIAL));
  }
});

test('temporary disappearance rediscovers only the original serial and then verifies the entire next phase', async t => {
  let sleeps = 0;
  const f = await fixture(t, {onWrite: (f, args) => { if (args[0] === 'reboot') f.devices = ['UNRELATED']; }, onSleep: f => { if (++sleeps === 3) f.devices = ['UNRELATED', SERIAL]; }});
  const {args} = await f.ready(); const result = await f.service.execute(args);
  assert.equal(result.status, 'success'); assert.equal(sleeps, 3); assert.equal(result.phases[1].status, 'verified');
});

test('cancelling an in-flight reboot waits for natural completion and records accepted but unverified transition', async t => {
  const controller = new AbortController(); let started, finish;
  const entered = new Promise(resolve => { started = resolve; }), hold = new Promise(resolve => { finish = resolve; });
  const progress = [];
  const f = await fixture(t, {onWrite: async (f, args) => { if (args[0] === 'reboot') { started(); await hold; } }});
  const {args} = await f.ready(); const executing = caught(f.service.execute({...args, signal: controller.signal, onProgress: value => progress.push(value)}), 'FASTBOOT_PLAN_CANCELLED');
  await entered; controller.abort(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.writes.length, 2); assert.ok(progress.some(item => item.phase === 'waiting-for-current-step'));
  finish(); const error = await executing;
  assert.equal(error.planResult.cancelled, true); assert.equal(error.planResult.results[1].commandAccepted, true);
  assert.equal(error.planResult.results[1].status, 'failed'); assert.equal(error.planResult.results[1].transitionVerified, undefined);
  assert.equal(error.planResult.results[2].status, 'skipped'); assert.equal(error.planResult.completed, 1);
});

test('cancellation during mode discovery sends no later command and retains the transition diagnostic', async t => {
  const controller = new AbortController();
  const f = await fixture(t, {onWrite: (f, args) => { if (args[0] === 'reboot') f.devices = []; }, onSleep: () => controller.abort()});
  const {args} = await f.ready(); const error = await caught(f.service.execute({...args, signal: controller.signal}), 'FASTBOOT_PLAN_CANCELLED');
  assert.equal(f.writes.length, 2); assert.equal(error.planResult.status, 'cancelled');
  assert.ok(error.planResult.phases[0].diagnostics.some(item => item.code === 'FASTBOOT_PLAN_CANCELLED'));
  assert.equal(error.planResult.results[1].commandAccepted, true); assert.equal(error.planResult.results[1].status, 'failed');
});

test('all phase images are rehashed after transition queries and again immediately before each write', async t => {
  for (const stage of ['stage-preflight', 'step-preflight']) {
    let reads = 0;
    const f = await fixture(t, {onRead: async (f, name) => {
      if (f.executing && name === 'partition-size:vendor_a') {
        reads++;
        if (reads === (stage === 'stage-preflight' ? 1 : 2)) await writeFile(path.join(f.root, 'vendor.img'), Buffer.alloc(128, 0x66));
      }
    }});
    const {args} = await f.ready(); f.executing = true; const error = await caught(f.service.execute(args), 'FASTBOOT_PLAN_INPUT_CHANGED');
    assert.equal(f.writes.length, stage === 'stage-preflight' ? 2 : 3); assert.equal(error.planResult.results.at(-1).status, 'skipped');
  }
});

test('per-step identity and capacity are still checked after successful full phase preflight', async t => {
  for (const change of [f => { f.state['partition-size:vendor_a'] = '0x2000'; }, f => { f.state.unlocked = 'no'; }]) {
    const f = await fixture(t, {onWrite: (f, args) => { if (args[0] === 'flash' && args[1] === 'system_a') change(f); }});
    const {args} = await f.ready(); const error = await caught(f.service.execute(args));
    assert.equal(f.writes.length, 3); assert.equal(error.planResult.results[2].status, 'success'); assert.equal(error.planResult.results[3].status, 'skipped');
  }
});

test('cross-mode slot binding requires either proven dual slots or explicit slot-count=0 non-A/B facts', async t => {
  const f = await fixture(t, {state: {'slot-count': '0', 'has-slot:boot': 'no'}});
  const steps = [flash('logo'), transition('to-d', 'fastbootd')];
  const {inspection, args} = await f.ready(steps); assert.equal(inspection.identity.slotCount, 0); assert.equal(inspection.identity.currentSlot, null);
  const result = await f.service.execute(args); assert.equal(result.status, 'success'); assert.equal(result.phases[1].status, 'verified');
  for (const value of ['1', 'unknown', undefined]) {
    const g = await fixture(t, {state: {'slot-count': value}}); const plan = await g.prepare(); const inspection = await g.inspect(plan);
    assert.equal(inspection.canExecute, false); assert.equal(g.writes.length, 0);
  }
});

test('manual CRC inputs preserve the same source guard across modes as BAT inputs', async t => {
  const f = await fixture(t, {onWrite: (f, args) => { if (args[0] === 'reboot') f.state.crc = '0'; }});
  const {plan, inspection, args} = await f.ready([flash('crclist'), transition('to-d', 'fastbootd'), flash('system')]);
  assert.ok(plan.checks.some(check => check.kind === 'crc' && check.value === '1'));
  assert.equal(inspection.identity.crc, '1');
  const error = await caught(f.service.execute(args), 'FASTBOOT_PLAN_CRC_UNVERIFIED');
  assert.equal(f.writes.length, 2); assert.equal(error.planResult.results.at(-1).status, 'skipped');
});

test('cancelling after final transition identity is verified preserves actual completed success', async t => {
  const controller = new AbortController(), f = await fixture(t);
  const {args} = await f.ready([flash('logo'), transition('final-d', 'fastbootd')]);
  const original = f.service.waitForMode.bind(f.service);
  f.service.waitForMode = async (...parameters) => { const identity = await original(...parameters); controller.abort(); return identity; };
  const result = await f.service.execute({...args, signal: controller.signal});
  assert.equal(result.status, 'success'); assert.equal(result.cancelled, false); assert.equal(result.completed, 2);
  assert.equal(result.results[1].transitionVerified, true); assert.equal(result.phases[1].status, 'verified');
});

test('cancellation partway through stage geometry preserves completed reads and prevents all stage writes', async t => {
  const controller = new AbortController();
  const f = await fixture(t, {onRead: (f, name) => { if (f.executing && name === 'partition-size:vendor_a') controller.abort(); }});
  const {args} = await f.ready(); f.executing = true;
  const error = await caught(f.service.execute({...args, signal: controller.signal}), 'FASTBOOT_PLAN_CANCELLED');
  assert.equal(f.writes.length, 2); assert.equal(error.planResult.phases[1].status, 'failed');
  assert.equal(error.planResult.phases[1].steps[0].partition, 'system_a');
  assert.equal(error.planResult.phases[1].steps[0].capacity, 4096);
  assert.equal(error.planResult.phases[1].steps[1].verification, 'blocked');
  assert.ok(error.planResult.phases[1].diagnostics.some(item => item.stepId === 'vendor' && item.code === 'FASTBOOT_PLAN_CANCELLED'));
});

test('future wrong mode, intermediate Android/recovery and missing dynamic partition support are explicit rather than executed', async t => {
  const f = await fixture(t);
  for (const target of ['system', 'recovery']) {
    const plan = await f.prepare([flash('logo'), transition('unsupported', target), flash('boot')]);
    assert.equal(plan.canInspect, false); assert.ok(plan.diagnostics.some(item => item.code === 'FASTBOOT_PLAN_CROSS_MODE_UNSUPPORTED'));
  }
  const bat = path.join(f.root, 'dynamic.bat');
  await writeFile(bat, 'fastboot create-logical-partition vendor 4096\nfastboot flash logo logo.img');
  const dynamic = await f.service.prepare({scriptPath: bat, expectedProduct: 'test'}); assert.equal(dynamic.canInspect, false);
  const {args} = await f.ready([flash('logo'), transition('to-d', 'fastbootd'), flash('boot')]);
  const error = await caught(f.service.execute(args)); assert.equal(error.planResult.phases[1].status, 'failed'); assert.equal(f.writes.length, 2);
});
