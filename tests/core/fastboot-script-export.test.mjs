import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat, copyFile} from 'node:fs/promises';
import {renameSync, symlinkSync, readdirSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {exportFastbootPlanScript} from '../../desktop/core/fastboot-script-export.mjs';
import {importImageDirectorySource} from '../../desktop/core/fastboot-directory-source.mjs';

const exec = promisify(execFile), sha = bytes => createHash('sha256').update(bytes).digest('hex');
const identity = s => ({dev: String(s.dev), ino: String(s.ino), size: String(s.size), mtimeNs: String(s.mtimeNs), ctimeNs: String(s.ctimeNs)});
let compilerDirectory, executable;
test.before(async () => {
  if (process.platform !== 'win32') return;
  compilerDirectory = await mkdtemp(path.join(os.tmpdir(), 'lsadh-export-native-test-'));
  const source = path.join(compilerDirectory, 'Fake.cs'); executable = path.join(compilerDirectory, 'fake.exe');
  // Local fixture native program: no USB, shell, real Fastboot or device I/O.
  await writeFile(source, String.raw`using System; using System.IO; using System.Collections.Generic;
class Program {
  static int Main(string[] args) {
    string root=AppDomain.CurrentDomain.BaseDirectory; var c=new Dictionary<string,string>();
    foreach(string line in File.ReadAllLines(Path.Combine(root,"state.txt"))) {int p=line.IndexOf('=');if(p>0)c[line.Substring(0,p)]=line.Substring(p+1);}
    string modeFile=Path.Combine(root,"mode.txt"); bool transitioned=File.Exists(modeFile);
    string mode=transitioned?File.ReadAllText(modeFile):c["is-userspace"];
    File.AppendAllText(Path.Combine(root,"calls.txt"),String.Join("\t",args)+"\n");
    if(args[0]=="devices") {
      if(transitioned && c.ContainsKey("afterMissing")){Console.WriteLine("OTHER\tfastboot usb:fixture");return 0;}
      Console.WriteLine((c.ContainsKey("deviceSerial")?c["deviceSerial"]:"SERIAL")+"\tfastboot usb:fixture");if(c.ContainsKey("duplicate"))Console.WriteLine("SERIAL\tfastboot usb:fixture2");return 0;
    }
    string action=args[2];
    if(action=="getvar") {
      string key=args[3], value;
      if(transitioned && c.ContainsKey("after."+key))value=c["after."+key];
      else if(key=="is-userspace")value=mode;
      else if(c.ContainsKey(key))value=c[key];
      else if(key.StartsWith("has-slot:"))value="yes";
      else if(key.StartsWith("is-logical:"))value="no";
      else if(key.StartsWith("partition-size:"))value="0x100000";
      else value="UNKNOWN";
      if(c.ContainsKey("phaseGeometry") && (key.StartsWith("is-logical:system") || key.StartsWith("partition-size:system"))) {
        if(mode!="yes"){Console.Error.WriteLine("FAILED: future geometry queried before fastbootd");return 1;}
        if(key.StartsWith("is-logical:"))value="yes";
      }
      if(c.ContainsKey("changeGeometry") && key.StartsWith("partition-size:") && File.Exists(Path.Combine(root,"wrote.txt")))value="0x200000";
      Console.Error.WriteLine("(bootloader) "+key+": "+value); if(c.ContainsKey("conflict") && key=="product")Console.Error.WriteLine("product: other"); return 0;
    }
    if(action=="flash") {
      File.AppendAllText(Path.Combine(root,"writes.txt"),args[3]+"\n");File.WriteAllText(Path.Combine(root,"wrote.txt"),"1");
      if(c.ContainsKey("fail") && c["fail"]==args[3]) {Console.Error.WriteLine("FAILED (fixture)");return 0;}
      if(c.ContainsKey("empty"))return 0;
      Console.WriteLine("OKAY"); return 0;
    }
    if(action=="reboot" || action=="reboot-bootloader") {
      string target=action=="reboot-bootloader"?"bootloader":args.Length>3?args[3]:"system";
      File.AppendAllText(Path.Combine(root,"writes.txt"),target=="system"?"reboot\n":"reboot:"+target+"\n");
      if(target=="fastboot" || target=="bootloader")File.WriteAllText(modeFile,c.ContainsKey("holdMode")?mode:target=="fastboot"?"yes":"no");
      Console.WriteLine("OKAY");return 0;
    }
    return 9;
  }
}`);
  await exec('C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe', ['/nologo', '/target:exe', `/out:${executable}`, source], {windowsHide: true});
});
test.after(async () => { if (compilerDirectory) await rm(compilerDirectory, {recursive: true, force: true}); });

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lsadh-script-export-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  // These characters would be shell syntax if interpolated into commands.
  const source = path.join(root, "images & ' % !"), output = path.join(root, 'exports'), tool = path.join(root, 'tool');
  for (const dir of [source, output, tool]) await mkdir(dir);
  await writeFile(path.join(source, 'boot.img'), 'BOOT'); await writeFile(path.join(source, 'vendor_boot.img'), 'VENDOR');
  const imported = await importImageDirectorySource({imageDirectory: source, expectedProduct: 'device'});
  const steps = [];
  for (const step of imported.steps) { const bytes = await readFile(step.imagePath), info = await stat(step.imagePath, {bigint: true}); steps.push({...step, selected: true, protected: false, reasons: [], image: {path: step.imagePath, fileSize: bytes.length, sha256: sha(bytes), identity: identity(info), expandedSize: bytes.length, format: 'raw'}}); }
  const plan = {...imported, planId: 'plan-fixture', planHash: 'f'.repeat(64), canInspect: true, hasTransitions: false, steps};
  const fastbootPath = path.join(tool, 'fake.exe');
  if (executable) await copyFile(executable, fastbootPath); else await writeFile(fastbootPath, 'FAKE');
  const state = async extra => writeFile(path.join(tool, 'state.txt'), ['serialno=SERIAL', 'product=device', 'is-userspace=no', 'unlocked=yes', 'slot-count=2', 'has-slot:boot=yes', 'current-slot=a', ...Object.entries(extra ?? {}).map(([key, value]) => `${key}=${value}`)].join('\n'));
  await state();
  const reads = async name => { try { return await readFile(path.join(tool, name), 'utf8'); } catch (error) { if (error.code === 'ENOENT') return ''; throw error; } };
  return {root, source, output, tool, plan, state, reads, fastbootPath, args: {plan, serial: 'SERIAL', fastbootPath, outputDirectory: output}};
}
function run(result, confirmation = 'FLASH SERIAL') {
  return new Promise(resolve => {
    const child = execFile('powershell.exe', ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', result.runnerPath], {windowsHide: true, timeout: 90000}, (error, stdout, stderr) => resolve({code: error?.code ?? 0, stdout, stderr}));
    child.stdin.end(confirmation + '\n');
  });
}
test('offline export creates three auditable files and never copies images or invokes Fastboot', async t => {
  const f = await fixture(t), result = await exportFastbootPlanScript(f.args);
  assert.equal(result.status, 'complete'); assert.equal(result.cleanup.status, 'retained');
  assert.equal(result.files.length, 3); assert.equal(await f.reads('calls.txt'), '');
  const manifest = JSON.parse(await readFile(result.manifestPath, 'utf8'));
  assert.equal(manifest.serial, 'SERIAL'); assert.equal(manifest.expectedProduct, 'device');
  assert.ok(manifest.steps.every(s => !path.win32.isAbsolute(s.relativePath)));
  for (const file of result.files) assert.equal(sha(await readFile(file.path)), file.sha256);
  assert.deepEqual((await readdir(result.directory)).sort(), ['flash.bat', 'manifest.json', 'runner.ps1']);
  const again = await exportFastbootPlanScript(f.args); assert.notEqual(again.directory, result.directory);
});
test('invalid serial, blocked plan, inconsistent phases, sensitive selection and missing product reject before output', async t => {
  const f = await fixture(t);
  for (const serial of ['-s', 'bad & value', 'SERIAL\n']) await assert.rejects(exportFastbootPlanScript({...f.args, serial}), {code: 'FASTBOOT_EXPORT_SERIAL_INVALID'});
  await assert.rejects(exportFastbootPlanScript({...f.args, plan: {...f.plan, canInspect: false}}), {code: 'FASTBOOT_EXPORT_PLAN_BLOCKED'});
  await assert.rejects(exportFastbootPlanScript({...f.args, plan: {...f.plan, hasTransitions: true}}), {code: 'FASTBOOT_EXPORT_PHASE_INVALID'});
  await assert.rejects(exportFastbootPlanScript({...f.args, plan: {...f.plan, checks: []}}), {code: 'FASTBOOT_EXPORT_PRODUCT_REQUIRED'});
  f.plan.steps[0].protected = true;
  await assert.rejects(exportFastbootPlanScript(f.args), {code: 'FASTBOOT_EXPORT_STEP_INVALID'});
  assert.deepEqual(await readdir(f.output), []);
});
test('source changed or output inside source blocks; cancellation preserves true partial output', async t => {
  const f = await fixture(t);
  await assert.rejects(exportFastbootPlanScript({...f.args, outputDirectory: f.source}), {code: 'FASTBOOT_EXPORT_OUTPUT_INVALID'});
  const controller = new AbortController(); let retained;
  await assert.rejects(exportFastbootPlanScript({...f.args, signal: controller.signal, onProgress: () => controller.abort()}), error => { retained = error.exportResult; return error.code === 'FASTBOOT_EXPORT_CANCELLED'; });
  assert.equal(retained.status, 'cancelled'); assert.equal(retained.files.length, 1); assert.equal(retained.batPath, null); assert.equal(retained.cleanup.status, 'retained');
  assert.deepEqual(await readdir(retained.directory), ['manifest.json']);
  await writeFile(f.plan.steps[0].imagePath, 'CHANGED');
  await assert.rejects(exportFastbootPlanScript(f.args), {code: 'FASTBOOT_EXPORT_SOURCE_CHANGED'});
});
test('cancellation at BAT publication cannot misreport a complete export as cancelled', async t => {
  const f = await fixture(t), controller = new AbortController();
  const result = await exportFastbootPlanScript({...f.args, signal: controller.signal, onProgress: value => { if (value.completed === 3) controller.abort(); }});
  assert.equal(result.status, 'complete'); assert.equal(result.cancelled, false); assert.ok(result.batPath);
});
test('real output junction replacement stops before runner/BAT and preserves ownership uncertainty', async t => {
  const f = await fixture(t), replacement = path.join(f.root, 'replacement'); await mkdir(replacement);
  let moved;
  await assert.rejects(exportFastbootPlanScript({...f.args, onProgress: value => {
    if (value.completed !== 1) return;
    const output = path.join(f.output, readdirSync(f.output)[0]); moved = output + '-moved';
    renameSync(output, moved); symlinkSync(replacement, output, 'junction');
  }}), error => {
    assert.equal(error.code, 'FASTBOOT_EXPORT_OUTPUT_CHANGED');
    assert.equal(error.exportResult.directoryChanged, true);
    assert.equal(error.exportResult.files[0].pathVerified, false); return true;
  });
  assert.deepEqual(await readdir(replacement), []);
  assert.deepEqual(await readdir(moved), ['manifest.json']);
});
test('real generated PowerShell confirms and flashes explicit current-slot targets then optional reboot', {skip: process.platform !== 'win32'}, async t => {
  const f = await fixture(t); f.plan.steps.push({id: 'reboot', action: 'reboot', target: 'system', selected: true});
  const result = await exportFastbootPlanScript(f.args), execution = await run(result);
  assert.equal(execution.code, 0, execution.stderr + execution.stdout);
  assert.equal(await f.reads('writes.txt'), 'boot_a\nvendor_boot_a\nreboot\n');
  const report = JSON.parse(await readFile(path.join(result.directory, (await readdir(result.directory)).find(n => n.startsWith('run-'))), 'utf8'));
  assert.equal(report.status, 'complete'); assert.ok(report.results.every(r => r.status === 'success'));
});
test('runtime guards block changed source and directory membership before even device reads', {skip: process.platform !== 'win32'}, async t => {
  for (const change of ['source', 'membership', 'manifest']) {
    const f = await fixture(t), result = await exportFastbootPlanScript(f.args);
    if (change === 'source') await writeFile(f.plan.steps[0].imagePath, 'BOOM');
    if (change === 'membership') await writeFile(path.join(f.source, 'new.img'), 'NEW');
    if (change === 'manifest') await writeFile(result.manifestPath, '{}');
    const execution = await run(result);
    assert.notEqual(execution.code, 0); assert.equal(await f.reads('writes.txt'), ''); assert.equal(await f.reads('calls.txt'), '');
  }
});
test('runtime whole-plan guards reject product, lock, unknown slots, geometry, duplicate serial, conflicting getvar', {skip: process.platform !== 'win32'}, async t => {
  for (const extra of [{product: 'other'}, {unlocked: 'no'}, {'slot-count': 'UNKNOWN'}, {'is-logical:vendor_boot_a': 'yes'}, {'partition-size:vendor_boot_a': '1'}, {duplicate: '1'}, {conflict: '1'}, {deviceSerial: 'serial'}]) {
    const f = await fixture(t), result = await exportFastbootPlanScript(f.args); await f.state(extra);
    const execution = await run(result); assert.notEqual(execution.code, 0, JSON.stringify(extra)); assert.equal(await f.reads('writes.txt'), '');
  }
});
test('runtime confirmation mismatch sends no writes', {skip: process.platform !== 'win32'}, async t => {
  const f = await fixture(t), result = await exportFastbootPlanScript(f.args), execution = await run(result, 'NO');
  assert.notEqual(execution.code, 0); assert.equal(await f.reads('writes.txt'), '');
});
test('FAILED with zero exit stops next writes and persists uncertain attempted result', {skip: process.platform !== 'win32'}, async t => {
  const f = await fixture(t), result = await exportFastbootPlanScript(f.args); await f.state({fail: 'boot_a'});
  const execution = await run(result); assert.notEqual(execution.code, 0); assert.equal(await f.reads('writes.txt'), 'boot_a\n');
  const report = JSON.parse(await readFile(path.join(result.directory, (await readdir(result.directory)).find(n => n.startsWith('run-'))), 'utf8'));
  assert.equal(report.status, 'failed'); assert.equal(report.results.length, 2); assert.equal(report.results[0].status, 'uncertain'); assert.equal(report.results[1].status, 'not-executed');
});
test('geometry change after first command stops next command', {skip: process.platform !== 'win32'}, async t => {
  const f = await fixture(t), result = await exportFastbootPlanScript(f.args); await f.state({changeGeometry: '1'});
  const execution = await run(result); assert.notEqual(execution.code, 0); assert.equal(await f.reads('writes.txt'), 'boot_a\n');
});
test('zero exit without explicit OKAY is uncertain and stops following steps', {skip: process.platform !== 'win32'}, async t => {
  const f = await fixture(t), result = await exportFastbootPlanScript(f.args); await f.state({empty: '1'});
  const execution = await run(result); assert.notEqual(execution.code, 0); assert.equal(await f.reads('writes.txt'), 'boot_a\n');
});
test('anti and CRC guards are evaluated at runtime and cannot use fallback values', {skip: process.platform !== 'win32'}, async t => {
  for (const extra of [{anti: '2', crc: '1'}, {anti: '3', crc: '1'}, {anti: '2', crc: '0'}, {anti: 'UNKNOWN', crc: '1'}]) {
    const f = await fixture(t); f.plan.checks.push({kind: 'anti', maximum: 2}, {kind: 'crc', value: '1'});
    const result = await exportFastbootPlanScript(f.args); await f.state(extra);
    const execution = await run(result, 'NO');
    assert.notEqual(execution.code, 0); assert.equal(await f.reads('writes.txt'), '');
    if (extra.anti === '2' && extra.crc === '1') assert.match(execution.stderr, /Confirmation did not match/);
    else assert.match(execution.stderr, /rollback guard failed|CRC guard failed/);
  }
});

function phased(f, {leadingTransition = false, endRecovery = false} = {}) {
  const [boot, system] = f.plan.steps;
  system.partition = 'system'; system.requiredMode = 'fastbootd';
  const toFastbootd = {id: 'mode-fastbootd', action: 'reboot', target: 'fastbootd', selected: true};
  f.plan.steps = leadingTransition ? [toFastbootd, {...boot, requiredMode: 'fastbootd'}, system] : [boot, toFastbootd, system];
  if (endRecovery) f.plan.steps.push({id: 'mode-bootloader', action: 'reboot', target: 'bootloader', selected: true}, {id: 'recovery', action: 'reboot', target: 'recovery', selected: true});
  f.plan.hasTransitions = true;
  return {...f.args, transitionTimeoutMs: 8000, pollIntervalMs: 20};
}
async function reportFor(result) { return JSON.parse(await readFile(path.join(result.directory, (await readdir(result.directory)).find(name => name.startsWith('run-'))), 'utf8')); }

test('real exported phases enter fastbootd before geometry, return bootloader, then reboot recovery', {skip: process.platform !== 'win32'}, async t => {
  const f = await fixture(t), result = await exportFastbootPlanScript(phased(f, {endRecovery: true}));
  await f.state({phaseGeometry: '1'});
  const execution = await run(result); assert.equal(execution.code, 0, execution.stderr + execution.stdout);
  assert.equal(await f.reads('writes.txt'), 'boot_a\nreboot:fastboot\nsystem_a\nreboot:bootloader\nreboot:recovery\n');
  const calls = (await f.reads('calls.txt')).split('\n');
  assert.ok(calls.findIndex(line => line.includes('partition-size:system_a')) > calls.findIndex(line => line.endsWith('reboot\tfastboot')));
  const report = await reportFor(result);
  assert.equal(report.phases.length, 3); assert.ok(report.phases.every(phase => phase.status === 'complete'));
  assert.ok(report.results.filter(step => ['bootloader','fastbootd'].includes(step.target)).every(step => step.commandAccepted && step.modeVerified));
});
test('future geometry failure preserves earlier write and blocks entire newly entered phase', {skip: process.platform !== 'win32'}, async t => {
  for (const leadingTransition of [true, false]) {
    const f = await fixture(t), args = phased(f, {leadingTransition}), result = await exportFastbootPlanScript(args);
    await f.state({phaseGeometry: '1', 'partition-size:system_a': '1'});
    const execution = await run(result); assert.notEqual(execution.code, 0);
    assert.equal(await f.reads('writes.txt'), (leadingTransition ? '' : 'boot_a\n') + 'reboot:fastboot\n');
    const report = await reportFor(result), transition = report.results.find(step => step.target === 'fastbootd');
    assert.equal(transition.commandAccepted, true); assert.equal(transition.modeVerified, true);
    assert.equal(report.phases[1].status, 'blocked'); assert.ok(report.results.filter(step => step.phaseId === 'phase-2').every(step => step.status === 'not-executed'));
    if (!leadingTransition) assert.equal(report.results[0].status, 'success');
  }
});
test('reboot acceptance without verified mode times out and never uses another sole serial', {skip: process.platform !== 'win32'}, async t => {
  for (const extra of [{holdMode: '1'}, {afterMissing: '1'}]) {
    const f = await fixture(t), args = phased(f, {leadingTransition: true}); args.transitionTimeoutMs = 800;
    const result = await exportFastbootPlanScript(args); await f.state(extra);
    const execution = await run(result); assert.notEqual(execution.code, 0);
    assert.equal(await f.reads('writes.txt'), 'reboot:fastboot\n');
    const report = await reportFor(result);
    assert.equal(report.results[0].status, 'transition-unverified'); assert.equal(report.results[0].commandAccepted, true); assert.equal(report.results[0].modeVerified, false);
    assert.equal(report.phases[1].status, 'pending'); assert.ok(report.results.slice(1).every(step => step.status === 'not-executed'));
  }
});
test('mode switch rejects changed serialno/product/lock/slot/anti/CRC and unknown layout', {skip: process.platform !== 'win32'}, async t => {
  for (const extra of [{'after.serialno': 'DIFFERENT'}, {'after.product': 'other'}, {'after.unlocked': 'no'}, {'after.current-slot': 'b'}, {'after.anti': '2'}, {'after.crc': '0'}, {'after.slot-count': 'UNKNOWN'}]) {
    const f = await fixture(t), args = phased(f, {leadingTransition: true}); f.plan.checks.push({kind: 'anti', maximum: 2}, {kind: 'crc', value: '1'});
    const result = await exportFastbootPlanScript(args); await f.state({anti: '1', crc: '1', ...extra});
    const execution = await run(result); assert.notEqual(execution.code, 0, JSON.stringify(extra));
    assert.equal(await f.reads('writes.txt'), 'reboot:fastboot\n');
    const report = await reportFor(result); assert.equal(report.results[0].status, 'transition-unverified'); assert.ok(report.results.slice(1).every(step => step.status === 'not-executed'));
  }
});
test('dual slot group exports and preflights both targets; partial or inconsistent groups are rejected offline', {skip: process.platform !== 'win32'}, async t => {
  const f = await fixture(t), base = f.plan.steps[0];
  const slot = value => ({...base, id: `dual-${value}`, partition: `boot_${value}`, slotConstraint: {kind: 'explicit-both', groupId: 'boot-both', basePartition: 'boot', sourcePartition: 'boot', slot: value, requiredSlots: ['a','b']}});
  f.plan.steps = [slot('a'), slot('b')]; f.plan.requiresDualSlots = true;
  await assert.rejects(exportFastbootPlanScript({...f.args, plan: {...f.plan, steps: [f.plan.steps[0]]}}), {code: 'FASTBOOT_EXPORT_SLOT_INVALID'});
  await assert.rejects(exportFastbootPlanScript({...f.args, plan: {...f.plan, steps: [f.plan.steps[0], {...f.plan.steps[1], image: {...base.image, sha256: '0'.repeat(64)}}]}}), {code: 'FASTBOOT_EXPORT_SLOT_INVALID'});
  f.plan.slotGroups = [{groupId: 'boot-both', basePartition: 'boot', stepIds: ['dual-a', 'dual-b'], partitions: ['boot_a', 'boot_b'], selectionStatus: 'complete'}, {groupId: 'omitted-group', basePartition: 'vendor_boot', stepIds: ['omitted-a', 'omitted-b'], partitions: ['vendor_boot_a', 'vendor_boot_b'], selectionStatus: 'omitted'}];
  const result = await exportFastbootPlanScript(f.args), execution = await run(result); assert.equal(execution.code, 0, execution.stderr);
  assert.equal(await f.reads('writes.txt'), 'boot_a\nboot_b\n');
  const calls = (await f.reads('calls.txt')).split('\n');
  assert.ok(calls.findIndex(line => line.includes('partition-size:boot_b')) < calls.findIndex(line => line.includes('\tflash\tboot_a\t')));
  const report = await reportFor(result); assert.equal(report.slotGroups[0].status, 'completed'); assert.deepEqual(report.slotGroups[0].completedSlots, ['a','b']);
  assert.equal(report.slotGroups[1].status, 'omitted'); assert.ok(report.slotGroups[1].outcomes.every(item => item.status === 'not-executed'));
});
test('dual-slot command failure reports failed before any success or partial after A succeeds', {skip: process.platform !== 'win32'}, async t => {
  for (const failure of ['boot_a', 'boot_b']) {
    const f = await fixture(t), base = f.plan.steps[0];
    f.plan.steps = ['a','b'].map(value => ({...base, id: `dual-${value}`, partition: `boot_${value}`, slotConstraint: {kind: 'explicit-both', groupId: 'boot-both', basePartition: 'boot', sourcePartition: 'boot', slot: value, requiredSlots: ['a','b']}}));
    const result = await exportFastbootPlanScript(f.args); await f.state({fail: failure});
    const execution = await run(result); assert.notEqual(execution.code, 0);
    const report = await reportFor(result), group = report.slotGroups[0];
    assert.equal(group.status, failure === 'boot_a' ? 'failed' : 'partial');
    assert.deepEqual(group.completedSlots, failure === 'boot_a' ? [] : ['a']);
    assert.equal(group.outcomes.find(item => item.partition === failure).status, 'uncertain');
    if (failure === 'boot_a') assert.equal(group.outcomes[1].status, 'not-executed');
  }
});
test('future dual-slot group blocks the initial ordinary flash on a non-AB device', {skip: process.platform !== 'win32'}, async t => {
  const f = await fixture(t), [boot, system] = f.plan.steps;
  const pair = ['a','b'].map(slot => ({...system, id: `system-${slot}`, partition: `system_${slot}`, requiredMode: 'fastbootd', slotConstraint: {kind: 'explicit-both', groupId: 'system-both', basePartition: 'system', sourcePartition: 'system', slot, requiredSlots: ['a','b']}}));
  f.plan.steps = [boot, {id: 'mode-fastbootd', action: 'reboot', target: 'fastbootd', selected: true}, ...pair];
  f.plan.hasTransitions = true; f.plan.requiresDualSlots = true;
  const result = await exportFastbootPlanScript(f.args); await f.state({'slot-count': '0', 'has-slot:boot': 'no'});
  const execution = await run(result); assert.notEqual(execution.code, 0); assert.equal(await f.reads('writes.txt'), '');
  const report = await reportFor(result); assert.equal(report.slotGroups[0].status, 'not-started'); assert.ok(report.results.every(item => item.status === 'not-executed'));
});
test('dual-slot second target capacity or unknown has-slot prevents either write', {skip: process.platform !== 'win32'}, async t => {
  for (const extra of [{'partition-size:boot_b': '1'}, {'has-slot:boot': 'UNKNOWN'}, {'slot-count': '0', 'has-slot:boot': 'no'}]) {
    const f = await fixture(t), base = f.plan.steps[0];
    f.plan.steps = ['a','b'].map(value => ({...base, id: `dual-${value}`, partition: `boot_${value}`, slotConstraint: {kind: 'explicit-both', groupId: 'boot-both', basePartition: 'boot', sourcePartition: 'boot', slot: value, requiredSlots: ['a','b']}}));
    f.plan.requiresDualSlots = true;
    const result = await exportFastbootPlanScript(f.args); await f.state(extra);
    const execution = await run(result); assert.notEqual(execution.code, 0); assert.equal(await f.reads('writes.txt'), '');
  }
});
