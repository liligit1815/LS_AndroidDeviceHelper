import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {crc32} from 'node:zlib';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {FastbootService} from '../../desktop/core/fastboot-service.mjs';
import {FastbootPlanService} from '../../desktop/core/fastboot-plan-service.mjs';

const SERIAL = 'SOURCE-PLAN-ONLY', raw = Buffer.alloc(512, 0x35);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const md5 = bytes => createHash('md5').update(bytes).digest('hex');
const okay = text => ({exitCode: 0, stdout: '', stderr: text ?? 'OKAY [0.01s]\nFinished'});
const row = (partition, extra = '') => `<program label="${partition}" filename="${partition}.img" SECTOR_SIZE_IN_BYTES="512" start_sector="${({logo: 40, next: 80, missing: 120, foreign: 160})[partition] ?? 200}" num_partition_sectors="1" physical_partition_number="7" file_sector_offset="0" ${extra}/>`;
const errors = plan => plan.diagnostics.filter(item => item.severity === 'error');
async function fixture(t, hooks = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lsadh-plan-sources-')), root = path.join(directory, 'firmware'); await mkdir(root);
  t.after(async () => { assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir())); assert.ok(path.basename(directory).startsWith('lsadh-plan-sources-')); await rm(directory, {recursive: true, force: true}); });
  const f = {root, directory, reads: [], writes: [], factoryCalls: 0, state: {serialno: SERIAL, product: 'source-test', unlocked: 'yes', 'is-userspace': 'no', 'slot-count': '2', 'has-slot:boot': 'yes', 'current-slot': 'a'}};
  f.image = async (name, bytes = raw) => { const file = path.join(root, `${name}.img`); await writeFile(file, bytes); return file; };
  f.xml = async (rows, name = 'rawprogram.xml') => { const file = path.join(root, name); await writeFile(file, `<data>${rows}</data>`); return file; };
  const fastboot = new FastbootService({executable: 'ONLY-SIMULATED.exe', runner: async (_exe, args) => {
    f.reads.push([...args]);
    if (args[0] === 'devices') return okay(`${SERIAL}\tfastboot usb:fixture`);
    assert.deepEqual(args.slice(0, 3), ['-s', SERIAL, 'getvar']);
    await hooks.onRead?.(f, args[3]);
    let value = f.state[args[3]];
    if (value === undefined && args[3].startsWith('has-slot:')) value = args[3] === 'has-slot:boot' ? 'yes' : 'no';
    if (value === undefined && args[3].startsWith('is-logical:')) value = args[3] === 'is-logical:system' ? 'yes' : 'no';
    if (value === undefined && args[3].startsWith('partition-size:')) value = '0x10000';
    return okay(value === undefined ? 'unrelated: unknown' : `${args[3]}: ${value}`);
  }});
  f.service = new FastbootPlanService({getFastbootService: async () => { f.factoryCalls++; return fastboot; }, runner: async (_exe, args, options) => {
    assert.deepEqual(options, {mutation: true}); f.writes.push(args.slice(2));
    if (args[2] === 'reboot' && ['bootloader', 'fastboot'].includes(args[3])) f.state['is-userspace'] = args[3] === 'fastboot' ? 'yes' : 'no';
    await hooks.onWrite?.(f, args.slice(2)); return okay();
  }});
  f.rawprogram = paths => f.service.prepare({rawprogramPaths: paths, rootDirectory: root, expectedProduct: 'source-test'});
  f.images = (extra = {}) => f.service.prepare({imageDirectory: root, sourceKind: 'images', expectedProduct: 'source-test', ...extra});
  f.inspect = plan => f.service.inspect({planId: plan.planId, planHash: plan.planHash, serial: SERIAL});
  f.ready = async plan => {
    assert.equal(plan.canInspect, true, JSON.stringify(plan.diagnostics)); const inspection = await f.inspect(plan); assert.equal(inspection.canExecute, true, JSON.stringify(inspection.diagnostics));
    return {planId: plan.planId, planHash: plan.planHash, inspectionId: inspection.inspectionId, inspectionHash: inspection.inspectionHash, serial: SERIAL, confirmed: true};
  };
  return f;
}

test('Rawprogram binds every XML and declared complete image constraint without loading a device tool', async t => {
  const f = await fixture(t); await f.image('logo'); const xml = await f.xml(row('logo', `sha256="${sha(raw)}" md5="${md5(raw)}" sparse="false"`));
  const plan = await f.rawprogram([xml]); assert.equal(plan.canInspect, true, JSON.stringify(plan.diagnostics)); assert.equal(plan.sourceKind, 'rawprogram');
  assert.equal(plan.sourceFiles.length, 1); assert.equal(plan.sourceFiles[0].sha256, sha(await readFile(xml))); assert.equal(plan.sourceFiles[0].path, xml);
  assert.equal(plan.steps[0].provenance.lun, 7); assert.equal(plan.steps[0].provenance.declaredBytes, 512); assert.equal(plan.steps[0].image.md5, md5(raw));
  assert.equal(plan.steps[0].image.sha256, sha(raw)); assert.equal(f.factoryCalls, 0); assert.equal(f.reads.length, 0);
  const args = await f.ready(plan); await f.service.execute(args); assert.deepEqual(f.writes, [['flash', 'logo', path.join(f.root, 'logo.img')]]);
});

test('Rawprogram cannot ignore a declared range, actual sparse format or supplied digest mismatch', async t => {
  const f = await fixture(t); await f.image('logo');
  for (const [record, code] of [[row('logo').replace('num_partition_sectors="1"', 'num_partition_sectors="2"'), 'FASTBOOT_PLAN_RAWPROGRAM_RANGE'], [row('logo', 'sparse="true"'), 'FASTBOOT_PLAN_RAWPROGRAM_FORMAT'], [row('logo', `sha256="${'0'.repeat(64)}"`), 'FASTBOOT_PLAN_RAWPROGRAM_HASH'], [row('logo', `md5="${'0'.repeat(32)}"`), 'FASTBOOT_PLAN_RAWPROGRAM_HASH']]) {
    const plan = await f.rawprogram([await f.xml(record)]); assert.equal(plan.canInspect, false); assert.ok(errors(plan).some(item => item.code === code));
  }
  assert.equal(f.reads.length, 0); assert.equal(f.writes.length, 0);
});

test('image snapshots use shared strict Sparse CRC verification and actual expanded Rawprogram range', async t => {
  const f = await fixture(t), sparse = Buffer.alloc(56);
  sparse.writeUInt32LE(0xed26ff3a, 0); sparse.writeUInt16LE(1, 4); sparse.writeUInt16LE(28, 8); sparse.writeUInt16LE(12, 10); sparse.writeUInt32LE(512, 12); sparse.writeUInt32LE(1, 16); sparse.writeUInt32LE(2, 20);
  sparse.writeUInt16LE(0xcac3, 28); sparse.writeUInt32LE(1, 32); sparse.writeUInt32LE(12, 36); sparse.writeUInt16LE(0xcac4, 40); sparse.writeUInt32LE(16, 48); sparse.writeUInt32LE(crc32(Buffer.alloc(512)), 52);
  await f.image('logo', sparse); const xml = await f.xml(row('logo', 'sparse="true"'));
  const plan = await f.rawprogram([xml]); assert.equal(plan.canInspect, true, JSON.stringify(plan.diagnostics)); assert.equal(plan.steps[0].image.expandedSize, 512); assert.equal(plan.steps[0].image.checksums.checkpointsVerified, 1);
  sparse[52] ^= 1; await f.image('logo', sparse); const broken = await f.rawprogram([xml]); assert.equal(broken.canInspect, false); assert.ok(errors(broken).some(item => item.code === 'FASTBOOT_PLAN_SPARSE_INVALID'));
});

test('row exclusions require explicit per-item acknowledgement; source escape and malformed XML never become confirmable', async t => {
  const f = await fixture(t); await f.image('logo'); const xml = await f.xml(row('logo') + row('missing'));
  const initial = await f.rawprogram([xml]); assert.equal(initial.canInspect, false); assert.equal(initial.excluded[0].acknowledgeable, true);
  const plan = await f.service.prepare({sourcePlanId: initial.planId, sourcePlanHash: initial.planHash, selection: {acknowledgedExclusions: initial.excluded.map(item => item.id)}});
  assert.equal(plan.canInspect, true, JSON.stringify(plan.diagnostics)); assert.equal(plan.steps.length, 1); assert.equal(plan.excluded[0].acknowledged, true); assert.notEqual(plan.planHash, initial.planHash);
  assert.ok(plan.diagnostics.some(item => item.excludedId && item.severity === 'warning'));
  const escaped = await f.rawprogram([await f.xml(row('logo') + row('foreign').replace('foreign.img', '../outside.img'))]);
  assert.equal(escaped.excluded[0].acknowledgeable, false);
  await assert.rejects(f.service.prepare({sourcePlanId: escaped.planId, sourcePlanHash: escaped.planHash, selection: {acknowledgedExclusions: [escaped.excluded[0].id]}}), {code: 'FASTBOOT_PLAN_SELECTION_INVALID'});
  await writeFile(xml, '<!DOCTYPE data><data/>'); await assert.rejects(f.rawprogram([xml]), /DTD|DOCTYPE|声明/);
});

test('changing XML after prepare or after a successful step stops remaining writes despite unchanged images', async t => {
  let changeXml = false, xml;
  const f = await fixture(t, {onWrite: async (_f, args) => { if (changeXml && args[0] === 'flash') { changeXml = false; await writeFile(xml, `${await readFile(xml, 'utf8')}\n<!-- changed -->`); } }});
  await f.image('logo'); await f.image('next'); xml = await f.xml(row('logo') + row('next'));
  let plan = await f.rawprogram([xml]); await writeFile(xml, `${await readFile(xml, 'utf8')}\n`);
  await assert.rejects(f.service.prepare({sourcePlanId: plan.planId, sourcePlanHash: plan.planHash}), {code: 'FASTBOOT_PLAN_INPUT_CHANGED'});
  assert.equal((await f.inspect(plan)).canExecute, false); assert.equal(f.reads.length, 0);
  plan = await f.rawprogram([xml]); const args = await f.ready(plan); changeXml = true;
  await assert.rejects(f.service.execute(args), error => { assert.equal(error.code, 'FASTBOOT_PLAN_INPUT_CHANGED'); assert.deepEqual(error.planResult.results.map(row => row.status), ['success', 'skipped']); return true; });
  assert.equal(f.writes.length, 1);
});

test('directory plans preserve default protection, reject mixed sources, and bind ignored top-level membership', async t => {
  const f = await fixture(t); await f.image('logo'); await f.image('persist'); await writeFile(path.join(f.root, 'readme.txt'), 'original');
  const plan = await f.images(); assert.equal(plan.canInspect, true); assert.equal(plan.sourceKind, 'images'); assert.ok(plan.directorySnapshot.sha256);
  assert.equal(plan.steps.find(step => step.partition === 'persist').selected, false); assert.equal(plan.steps[0].provenance.sourceKind, 'images');
  await assert.rejects(f.service.prepare({imageDirectory: f.root, sourceKind: 'images', rawprogramPaths: [], expectedProduct: 'source-test'}), {code: 'FASTBOOT_PLAN_SOURCE_REQUIRED'});
  const args = await f.ready(plan); await writeFile(path.join(f.root, 'new-not-a-flash.txt'), 'new member');
  await assert.rejects(f.service.execute(args), error => { assert.equal(error.code, 'FASTBOOT_DIRECTORY_CHANGED'); assert.ok(error.planResult.results.every(row => row.status === 'skipped')); return true; });
  assert.equal(f.writes.length, 0);
});

test('directory _ab aliases are visible exclusions that require explicit skipping and never become inferred slots', async t => {
  const f = await fixture(t); await f.image('logo'); await f.image('boot_ab');
  const initial = await f.images(); assert.equal(initial.canInspect, false); assert.equal(initial.excluded.length, 1); assert.equal(initial.excluded[0].partition, 'boot_ab');
  const plan = await f.service.prepare({sourcePlanId: initial.planId, sourcePlanHash: initial.planHash, selection: {acknowledgedExclusions: [initial.excluded[0].id]}});
  assert.equal(plan.canInspect, true, JSON.stringify(plan.diagnostics)); assert.deepEqual(plan.steps.map(step => step.partition), ['logo']);
});

test('OTA phases are explicit, cannot lose required transitions, and verify physical boot in declared fastbootd phase', async t => {
  const f = await fixture(t); for (const name of ['boot_a', 'modem', 'super', 'system']) await f.image(name);
  const plan = await f.images({sourceKind: 'ota'}); assert.equal(plan.canInspect, true, JSON.stringify(plan.diagnostics));
  assert.deepEqual(plan.steps.filter(step => step.action === 'flash').map(step => [step.partition, step.requiredMode]), [['super', 'bootloader'], ['modem', 'bootloader'], ['boot_a', 'fastbootd'], ['system', 'fastbootd']]);
  const withoutTransition = await f.service.prepare({sourcePlanId: plan.planId, sourcePlanHash: plan.planHash, selection: {stepIds: plan.steps.filter(step => step.action === 'flash').map(step => step.id)}});
  assert.equal(withoutTransition.canInspect, false); assert.ok(errors(withoutTransition).some(item => item.code === 'FASTBOOT_PLAN_REQUIRED_TRANSITION'));
  const args = await f.ready(plan); await f.service.execute(args);
  assert.deepEqual(f.writes.map(args => args.slice(0, 2)), [['reboot', 'bootloader'], ['flash', 'super'], ['flash', 'modem'], ['reboot', 'fastboot'], ['flash', 'boot_a'], ['flash', 'system']]);
});

test('import cancellation uses the plan cancellation code and does not retain a partially prepared plan', async t => {
  const f = await fixture(t); await f.image('logo'); const controller = new AbortController();
  await assert.rejects(f.images({signal: controller.signal, onProgress: () => controller.abort()}), {code: 'FASTBOOT_PLAN_CANCELLED'});
  assert.equal(f.service.plans.size, 0); assert.equal(f.factoryCalls, 0);
});

async function exportFixture(t) {
  const f = await fixture(t); await f.image('logo'); const plan = await f.images();
  const toolPath = path.join(f.directory, 'fake-local-tool.exe'); await writeFile(toolPath, Buffer.from('MZ This fixture is hashed only and is never executed'));
  (await f.service.backend()).executable = toolPath;
  return {...f, plan, toolPath, exportOptions: {planId: plan.planId, planHash: plan.planHash, serial: SERIAL, confirmed: true, outputDirectory: f.directory}};
}

test('offline service export binds the immutable plan, serial and local tool without device inspection', async t => {
  const f = await exportFixture(t);
  await assert.rejects(f.service.exportScript({...f.exportOptions, confirmed: false}), {code: 'FASTBOOT_PLAN_CONFIRMATION_REQUIRED'});
  await assert.rejects(f.service.exportScript({...f.exportOptions, planHash: 'changed'}), {code: 'FASTBOOT_PLAN_STALE'});
  await assert.rejects(f.service.exportScript({...f.exportOptions, serial: 'OTHER & injected'}), {code: 'FASTBOOT_PLAN_SERIAL_INVALID'});
  const result = await f.service.exportScript(f.exportOptions);
  assert.equal(result.status, 'complete'); assert.equal(result.serial, SERIAL); assert.equal(result.planHash, f.plan.planHash); assert.equal(result.files.length, 3);
  const manifest = JSON.parse(await readFile(result.manifestPath, 'utf8'));
  assert.equal(manifest.serial, SERIAL); assert.equal(manifest.expectedProduct, 'source-test'); assert.equal(manifest.fastboot.path, f.toolPath);
  assert.equal(manifest.sources.find(file => /logo\.img$/.test(file.relativePath)).sha256, sha(raw));
  assert.match(await readFile(result.batPath, 'utf8'), /runner\.ps1/); assert.equal(f.reads.length, 0); assert.equal(f.writes.length, 0); assert.equal(f.service.inspections.size, 0);
});

test('offline export rejects changed source and selected non-exportable device actions', async t => {
  const f = await exportFixture(t); await f.image('logo', Buffer.alloc(512, 0x36));
  await assert.rejects(f.service.exportScript(f.exportOptions), {code: 'FASTBOOT_DIRECTORY_CHANGED'});
  const plan = await f.service.prepare({rootDirectory: f.root, expectedProduct: 'source-test', steps: [{action: 'flash', partition: 'logo', imagePath: path.join(f.root, 'logo.img')}, {action: 'erase', partition: 'metadata'}], selection: {includeDataWipe: true}});
  await assert.rejects(f.service.exportScript({...f.exportOptions, planId: plan.planId, planHash: plan.planHash}), {code: 'FASTBOOT_EXPORT_UNSUPPORTED'});
  assert.equal(f.service.busy, false); assert.equal(f.writes.length, 0); assert.equal(f.reads.length, 0);
});

test('offline service export preserves OTA mode phases and explicit A/B group constraints without contacting a phone', async t => {
  const f = await exportFixture(t); await f.image('super'); await f.image('boot');
  const plan = await f.images({sourceKind: 'ota', directoryOptions: {dualSlotPartitions: ['boot'], autoReboot: true}});
  assert.equal(plan.canInspect, true, JSON.stringify(errors(plan)));
  const result = await f.service.exportScript({...f.exportOptions, planId: plan.planId, planHash: plan.planHash});
  const manifest = JSON.parse(await readFile(result.manifestPath, 'utf8'));
  assert.equal(manifest.schemaVersion, 2); assert.deepEqual(manifest.phases.map(phase => phase.mode), ['current', 'bootloader', 'fastbootd']);
  assert.deepEqual(manifest.steps.filter(step => step.slotConstraint).map(step => [step.partition, step.slotConstraint.slot]), [['boot_a', 'a'], ['boot_b', 'b']]);
  assert.deepEqual(manifest.slotGroups[0].stepIds, plan.slotGroups[0].stepIds); assert.equal(manifest.slotGroups[0].selectionStatus, 'complete');
  assert.equal(manifest.steps.at(-1).action, 'reboot'); assert.equal(manifest.steps.at(-1).target, 'system');
  assert.equal(f.reads.length, 0); assert.equal(f.writes.length, 0); assert.equal(f.service.inspections.size, 0);
});

test('export, inspect, execute and release share exclusion while offline source verification is in flight', async t => {
  const f = await exportFixture(t), args = await f.ready(f.plan), pending = f.service.exportScript(f.exportOptions);
  await assert.rejects(f.service.exportScript(f.exportOptions), {code: 'FASTBOOT_PLAN_BUSY'});
  await assert.rejects(f.inspect(f.plan), {code: 'FASTBOOT_PLAN_BUSY'});
  await assert.rejects(f.service.execute(args), {code: 'FASTBOOT_PLAN_BUSY'});
  assert.throws(() => f.service.release({planId: f.plan.planId}), {code: 'FASTBOOT_PLAN_BUSY'});
  await pending; assert.equal(f.service.busy, false); assert.equal(f.writes.length, 0);
  assert.equal(f.service.inspections.has(args.inspectionId), true, 'local export does not consume or replace an existing device inspection');
  const executing = f.service.execute(args);
  await assert.rejects(f.service.exportScript(f.exportOptions), {code: 'FASTBOOT_PLAN_BUSY'});
  await executing; assert.equal(f.service.busy, false); assert.equal(f.writes.length, 1);
});

test('cancelled export retains partial artifact details while using the unified plan cancellation code', async t => {
  const f = await exportFixture(t), controller = new AbortController();
  await assert.rejects(f.service.exportScript({...f.exportOptions, signal: controller.signal, onProgress: value => { if (value.completed === 1) controller.abort(); }}), error => {
    assert.equal(error.code, 'FASTBOOT_PLAN_CANCELLED'); assert.equal(error.exportResult.cancelled, true); assert.equal(error.exportResult.status, 'cancelled');
    assert.equal(error.exportResult.files.length, 1); assert.equal(error.exportResult.batPath, null); return true;
  });
  assert.equal(f.service.busy, false); assert.equal(f.reads.length, 0); assert.equal(f.writes.length, 0);
});

test('BAT anti-version input remains a public hashed source and is retained by offline export', async t => {
  const f = await exportFixture(t), versionFile = path.join(f.root, 'images', 'anti_version.txt'), scriptPath = path.join(f.root, 'flash.bat');
  await mkdir(path.join(f.root, 'images'));
  await writeFile(versionFile, '4\r\n');
  const script = [
    'fastboot %* getvar product 2>&1 | findstr /r /c:"^product: *source-test$" || exit /B 1',
    String.raw`if exist %~dp0images\anti_version.txt (for /f "delims==" %%a in (%~dp0images\anti_version.txt) do (set CURRENT_ANTI_VER=%%a))`,
    'if [%CURRENT_ANTI_VER%] EQU [] set CURRENT_ANTI_VER=1',
    String.raw`for /f "tokens=2 delims=: " %%i in ('fastboot %* getvar anti 2^>^&1 ^| findstr /r /c:"anti:"') do (set version=%%i)`,
    'if [%version%] EQU [] set version=0', 'if %version% GTR %CURRENT_ANTI_VER% exit /B 1', 'fastboot flash logo logo.img',
  ].join('\n');
  await writeFile(scriptPath, script);
  const plan = await f.service.prepare({scriptPath}); assert.equal(plan.canInspect, true, JSON.stringify(plan.diagnostics));
  assert.ok(plan.sourceFiles.some(file => file.kind === 'anti-version' && file.path === versionFile));
  const result = await f.service.exportScript({...f.exportOptions, planId: plan.planId, planHash: plan.planHash});
  const manifest = JSON.parse(await readFile(result.manifestPath, 'utf8'));
  assert.ok(manifest.sources.some(file => /anti_version\.txt$/.test(file.relativePath) && file.sha256 === sha(Buffer.from('4\r\n'))));
  assert.equal(f.reads.length, 0);
});
