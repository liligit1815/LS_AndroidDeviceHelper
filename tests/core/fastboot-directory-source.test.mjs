import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, writeFile, rm, rename, symlink} from 'node:fs/promises';
import {importImageDirectorySource, verifyImageDirectorySource} from '../../desktop/core/fastboot-directory-source.mjs';

async function fixture(t, files = {'boot.img': 'BOOT', 'system.img': 'SYSTEM'}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lsadh-directory-test-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(root, name), content);
  return root;
}
const opts = root => ({imageDirectory: root, expectedProduct: 'device'});
test('images directory is deterministic, single-mode and preserves sensitive entries for plan protection', async t => {
  const root = await fixture(t, {'system.bin': 'sys', 'persist.img': 'prs', 'boot.img': 'boot', 'notes.txt': 'note'});
  const result = await importImageDirectorySource(opts(root));
  assert.deepEqual(result.steps.map(s => s.partition), ['boot', 'persist', 'system']);
  assert.ok(result.steps.every(s => s.action === 'flash' && !s.requiredMode));
  assert.equal(result.steps[0].provenance.verification, 'unverified-directory');
  assert.deepEqual(result.checks, [{kind: 'product', value: 'device'}]);
  assert.deepEqual(await verifyImageDirectorySource(result.directorySnapshot), {verified: true, sha256: result.directorySnapshot.sha256});
});
test('duplicate partition files and vendor ab alias are all explicit exclusions', async t => {
  const root = await fixture(t, {'boot.img': 'boot', 'boot.bin': 'boot2', 'modem_ab.img': 'modem', 'bad name.img': 'bad', 'system.img': 'sys'});
  const result = await importImageDirectorySource(opts(root));
  assert.deepEqual(result.steps.map(s => s.partition), ['system']);
  assert.equal(result.excluded.length, 4);
  assert.ok(result.excluded.every(e => e.acknowledgeable && e.severity === 'error' && e.sourcePath));
  assert.ok(result.diagnostics.filter(d => d.excludedId).every(d => result.excluded.some(e => e.id === d.excludedId)));
});
test('membership detects additions, deletions, rename and changed non-image file', async t => {
  const root = await fixture(t, {'boot.img': 'BOOT', 'readme.txt': 'NOTE'});
  let snapshot = (await importImageDirectorySource(opts(root))).directorySnapshot;
  await writeFile(path.join(root, 'new.txt'), 'new');
  await assert.rejects(verifyImageDirectorySource(snapshot), {code: 'FASTBOOT_DIRECTORY_CHANGED'});
  snapshot = (await importImageDirectorySource(opts(root))).directorySnapshot;
  await rename(path.join(root, 'new.txt'), path.join(root, 'renamed.txt'));
  await assert.rejects(verifyImageDirectorySource(snapshot), {code: 'FASTBOOT_DIRECTORY_CHANGED'});
  snapshot = (await importImageDirectorySource(opts(root))).directorySnapshot;
  await rm(path.join(root, 'renamed.txt'));
  await assert.rejects(verifyImageDirectorySource(snapshot), {code: 'FASTBOOT_DIRECTORY_CHANGED'});
  snapshot = (await importImageDirectorySource(opts(root))).directorySnapshot;
  await writeFile(path.join(root, 'readme.txt'), 'DIFFERENT');
  await assert.rejects(verifyImageDirectorySource(snapshot), {code: 'FASTBOOT_DIRECTORY_CHANGED'});
});
test('root junction and image directories cannot be acknowledged as ordinary files', async t => {
  const root = await fixture(t);
  await mkdir(path.join(root, 'fake.img'));
  const result = await importImageDirectorySource(opts(root));
  assert.equal(result.excluded[0].acknowledgeable, false);
  const parent = await fixture(t, {}), link = path.join(parent, 'linked');
  await symlink(root, link, 'junction');
  await assert.rejects(importImageDirectorySource(opts(link)), {code: 'FASTBOOT_DIRECTORY_PATH_INVALID'});
});
test('external OTA directory requires explicit product and creates mode phases', async t => {
  const root = await fixture(t, {'modem.img': 'modem', 'super.img': 'super', 'system.img': 'system'});
  const result = await importImageDirectorySource({imageDirectory: root, sourceKind: 'ota'});
  assert.deepEqual(result.steps.map(s => s.partition ?? s.target), ['bootloader', 'super', 'modem', 'fastbootd', 'system']);
  assert.deepEqual(result.steps.filter(s => s.action === 'flash').map(s => s.requiredMode), ['bootloader', 'bootloader', 'fastbootd']);
  assert.ok(result.diagnostics.some(d => d.code === 'FASTBOOT_DIRECTORY_PRODUCT_REQUIRED'));
  assert.ok(result.diagnostics.some(d => d.code === 'FASTBOOT_DIRECTORY_OTA_UNVERIFIED'));
});
test('real Payload extraction report shape is independently rehashed; no vendor authenticity claim', async t => {
  const root = await fixture(t, {'boot.img': 'BOOT'});
  const report = {createdAt: new Date().toISOString(), partitions: [{name: 'boot', size: 4, sha256: createHash('sha256').update('BOOT').digest('hex'), verifiedAgainstSource: true}]};
  await writeFile(path.join(root, 'extraction-report.json'), JSON.stringify(report));
  const result = await importImageDirectorySource({...opts(root), sourceKind: 'ota'});
  assert.equal(result.sourceFiles.length, 1);
  assert.equal(result.steps[1].provenance.verification, 'payload-report-source-hash');
  await writeFile(path.join(root, 'boot.img'), 'BOOM');
  await assert.rejects(importImageDirectorySource({...opts(root), sourceKind: 'ota'}), {code: 'FASTBOOT_DIRECTORY_REPORT_MISMATCH'});
});
test('missing, extra, malformed and partially trusted Payload report never silently trust output', async t => {
  const root = await fixture(t, {'boot.img': 'BOOT'}), reportPath = path.join(root, 'extraction-report.json');
  const report = {createdAt: new Date().toISOString(), partitions: [{name: 'boot', size: 4, sha256: createHash('sha256').update('BOOT').digest('hex'), verifiedAgainstSource: false}]};
  await writeFile(reportPath, JSON.stringify(report));
  assert.equal((await importImageDirectorySource({...opts(root), sourceKind: 'ota'})).steps[1].provenance.verification, 'payload-report-local-hash');
  await writeFile(path.join(root, 'extra.img'), 'extra');
  await assert.rejects(importImageDirectorySource({...opts(root), sourceKind: 'ota'}), {code: 'FASTBOOT_DIRECTORY_REPORT_MISMATCH'});
  await rm(path.join(root, 'extra.img')); await rm(path.join(root, 'boot.img'));
  await assert.rejects(importImageDirectorySource({...opts(root), sourceKind: 'ota'}), {code: 'FASTBOOT_DIRECTORY_REPORT_MISMATCH'});
  await writeFile(reportPath, '{');
  await assert.rejects(importImageDirectorySource({...opts(root), sourceKind: 'ota'}), {code: 'FASTBOOT_DIRECTORY_REPORT_INVALID'});
});
test('already aborted reads create no sources; unknown kind and empty directories are explicit', async t => {
  const root = await fixture(t, {});
  await assert.rejects(importImageDirectorySource({...opts(root), signal: AbortSignal.abort()}), {code: 'FASTBOOT_DIRECTORY_CANCELLED'});
  await assert.rejects(importImageDirectorySource({...opts(root), sourceKind: 'unknown'}), {code: 'FASTBOOT_DIRECTORY_KIND_INVALID'});
  assert.ok((await importImageDirectorySource(opts(root))).diagnostics.some(d => d.code === 'FASTBOOT_DIRECTORY_EMPTY'));
});

test('directory options default to no expansion and no automatic reboot', async t => {
  const root = await fixture(t);
  for (const directoryOptions of [undefined, {}, {dualSlotPartitions: [], autoReboot: false}]) {
    const result = await importImageDirectorySource({...opts(root), directoryOptions});
    assert.deepEqual(result.directoryOptions, {dualSlotPartitions: [], autoReboot: false});
    assert.ok(result.steps.every(step => step.action === 'flash' && !step.slotConstraint));
    assert.deepEqual(result.steps.map(step => step.partition), ['boot', 'system']);
  }
});

test('only explicitly selected source images expand to two concrete slots with one provenance group', async t => {
  const root = await fixture(t, {'boot.img': 'BOOT', 'super.img': 'SUPER', 'userdata.img': 'DATA'});
  const result = await importImageDirectorySource({...opts(root), directoryOptions: {dualSlotPartitions: ['boot']}});
  assert.deepEqual(result.steps.map(step => step.partition), ['boot_a', 'boot_b', 'super', 'userdata']);
  const [a, b] = result.steps;
  assert.equal(a.imagePath, b.imagePath); assert.notEqual(a.id, b.id);
  assert.deepEqual(a.slotConstraint, {kind: 'explicit-both', groupId: 'directory-dual-1', basePartition: 'boot', slot: 'a', requiredSlots: ['a', 'b'], sourcePartition: 'boot'});
  assert.deepEqual(b.slotConstraint, {...a.slotConstraint, slot: 'b'});
  assert.equal(a.provenance.sourcePartition, 'boot'); assert.equal(b.provenance.sourcePartition, 'boot');
  assert.equal(a.provenance.directorySnapshotHash, result.directorySnapshot.sha256);
  assert.equal(a.provenance.slotGroupId, a.slotConstraint.groupId); assert.equal(b.provenance.targetSlot, 'b');
  assert.equal(result.steps[2].slotConstraint, undefined); assert.equal(result.steps[3].slotConstraint, undefined);
});

test('a vendor _ab filename requires an explicit choice, then becomes real a/b candidates and never an _ab command', async t => {
  const root = await fixture(t, {'modem_ab.img': 'MODEM', 'system.img': 'SYSTEM'});
  const defaultPlan = await importImageDirectorySource(opts(root));
  assert.deepEqual(defaultPlan.steps.map(step => step.partition), ['system']);
  assert.equal(defaultPlan.excluded[0].code, 'FASTBOOT_DIRECTORY_AB_ALIAS');
  const expanded = await importImageDirectorySource({...opts(root), directoryOptions: {dualSlotPartitions: ['modem_ab']}});
  assert.deepEqual(expanded.steps.map(step => step.partition), ['modem_a', 'modem_b', 'system']);
  assert.equal(expanded.excluded.length, 0); assert.equal(expanded.steps[0].slotConstraint.sourceAlias, 'modem_ab');
  assert.equal(expanded.steps[0].slotConstraint.basePartition, 'modem');
  assert.ok(!expanded.steps.some(step => /_ab$/i.test(step.partition)));
});

test('options normalize source case and order without mutating caller input', async t => {
  const root = await fixture(t, {'Boot.img': 'BOOT', 'modem_ab.bin': 'MODEM'});
  const directoryOptions = {dualSlotPartitions: ['MODEM_AB', 'boot'], autoReboot: true}, copy = structuredClone(directoryOptions);
  const result = await importImageDirectorySource({...opts(root), directoryOptions});
  assert.deepEqual(directoryOptions, copy);
  assert.deepEqual(result.directoryOptions, {dualSlotPartitions: ['Boot', 'modem_ab'], autoReboot: true});
  assert.deepEqual(result.steps.filter(step => step.action === 'flash').map(step => step.partition), ['Boot_a', 'Boot_b', 'modem_a', 'modem_b']);
  assert.equal(new Set(result.steps.map(step => step.id)).size, result.steps.length);
  assert.notEqual(result.steps[0].slotConstraint.groupId, result.steps[2].slotConstraint.groupId);
});

test('invalid, unknown or already explicit slot options are rejected without a fallback', async t => {
  const root = await fixture(t, {'boot.img': 'BOOT', 'boot_a.img': 'A', 'modem_ab.img': 'MODEM'});
  for (const directoryOptions of [
    null, [], true, {slotPolicy: 'both'}, {autoReboot: 'true'}, {autoReboot: null}, {autoReboot: 0},
    {dualSlotPartitions: null}, {dualSlotPartitions: 'boot'}, {dualSlotPartitions: ['boot', 'BOOT']},
    {dualSlotPartitions: ['']}, {dualSlotPartitions: ['boot a']}, {dualSlotPartitions: ['missing']},
    {dualSlotPartitions: ['boot_a']}, {dualSlotPartitions: ['boot_b']}, {dualSlotPartitions: ['boot.img']},
    {dualSlotPartitions: ['boot_a_ab']}, {dualSlotPartitions: ['boot_ab_ab']},
  ]) await assert.rejects(importImageDirectorySource({...opts(root), directoryOptions}), {code: 'FASTBOOT_DIRECTORY_OPTIONS_INVALID'}, JSON.stringify(directoryOptions));
});

test('explicit a/b filenames remain independent targets and are never expanded by another source choice', async t => {
  const root = await fixture(t, {'boot_a.img': 'A', 'boot_b.img': 'B', 'modem_ab.img': 'MODEM'});
  const result = await importImageDirectorySource({...opts(root), directoryOptions: {dualSlotPartitions: ['modem_ab']}});
  assert.deepEqual(result.steps.map(step => step.partition), ['boot_a', 'boot_b', 'modem_a', 'modem_b']);
  assert.ok(result.steps.slice(0, 2).every(step => !step.slotConstraint));
  assert.ok(result.steps.slice(2).every(step => step.slotConstraint?.kind === 'explicit-both'));
  assert.equal(result.excluded.length, 0);
});

test('base names and explicit slots that could resolve to the same target are all excluded', async t => {
  for (const expanded of [false, true]) {
    const root = await fixture(t, {'boot.img': 'BOOT', 'boot_a.img': 'A', 'vendor.img': 'V'});
    const result = await importImageDirectorySource({...opts(root), directoryOptions: {dualSlotPartitions: expanded ? ['boot'] : []}});
    assert.deepEqual(result.steps.map(step => step.partition), ['vendor']);
    assert.equal(result.excluded.length, 2);
    assert.ok(result.excluded.every(row => row.code === 'FASTBOOT_DIRECTORY_MAPPING_CONFLICT' && row.acknowledgeable));
  }
});

test('selected alias/base/explicit slot conflicts cannot be resolved by listing order or partial pair', async t => {
  for (const files of [
    {'boot.img': 'BOOT', 'boot_ab.img': 'AB'},
    {'boot_ab.img': 'AB', 'boot_b.img': 'B'},
    {'boot.img': 'BOOT', 'boot_ab.img': 'AB', 'boot_a.img': 'A', 'boot_b.img': 'B'},
  ]) {
    const root = await fixture(t, {...files, 'vendor.img': 'V'});
    const result = await importImageDirectorySource({...opts(root), directoryOptions: {dualSlotPartitions: ['boot_ab']}});
    assert.deepEqual(result.steps.map(step => step.partition), ['vendor']);
    assert.equal(result.excluded.length, Object.keys(files).length);
    assert.ok(result.excluded.every(row => row.code === 'FASTBOOT_DIRECTORY_MAPPING_CONFLICT'));
    assert.ok(!result.steps.some(step => step.slotConstraint));
  }
});

test('duplicate source file extensions stay excluded even when their key is chosen for dual slots', async t => {
  const root = await fixture(t, {'boot.img': 'FIRST', 'boot.bin': 'SECOND', 'system.img': 'SYSTEM'});
  const result = await importImageDirectorySource({...opts(root), directoryOptions: {dualSlotPartitions: ['boot']}});
  assert.deepEqual(result.steps.map(step => step.partition), ['system']);
  assert.ok(result.excluded.every(row => row.code === 'FASTBOOT_DIRECTORY_DUPLICATE_PARTITION'));
});

test('sensitive images remain available for the existing plan protection gate, including explicit dual mapping', async t => {
  const root = await fixture(t, {'persist.img': 'PERSIST', 'ocdt.img': 'OCDT', 'modemst1.img': 'MS1'});
  const result = await importImageDirectorySource({...opts(root), directoryOptions: {dualSlotPartitions: ['persist']}});
  assert.deepEqual(result.steps.map(step => step.partition), ['modemst1', 'ocdt', 'persist_a', 'persist_b']);
  assert.equal(result.excluded.length, 0);
  assert.ok(result.steps.every(step => step.selected === undefined && step.protected === undefined));
  assert.equal(result.steps[2].slotConstraint.basePartition, 'persist');
});

test('ordinary directory auto reboot is one explicit final system action and never adds erase or format', async t => {
  const root = await fixture(t);
  const result = await importImageDirectorySource({...opts(root), directoryOptions: {dualSlotPartitions: ['boot'], autoReboot: true}});
  assert.deepEqual(result.steps.map(step => step.action), ['flash', 'flash', 'flash', 'reboot']);
  assert.equal(result.steps.at(-1).target, 'system'); assert.equal(result.steps.at(-1).id, 'directory-final-reboot');
  assert.equal(result.steps.at(-1).provenance.operation, 'explicit-auto-reboot');
  assert.ok(!result.steps.some(step => ['erase', 'format', 'set-active'].includes(step.action)));
});

test('OTA puts both concrete modem slots before fastbootd and appends auto reboot after its last image', async t => {
  const root = await fixture(t, {'super.img': 'SUPER', 'modem_ab.img': 'MODEM', 'boot.img': 'BOOT', 'system.img': 'SYS'});
  const result = await importImageDirectorySource({...opts(root), sourceKind: 'ota', directoryOptions: {dualSlotPartitions: ['modem_ab', 'boot'], autoReboot: true}});
  assert.deepEqual(result.steps.map(step => step.partition ?? step.target), ['bootloader', 'super', 'modem_a', 'modem_b', 'fastbootd', 'boot_a', 'boot_b', 'system', 'system']);
  const flashes = result.steps.filter(step => step.action === 'flash');
  assert.deepEqual(flashes.map(step => step.requiredMode), ['bootloader', 'bootloader', 'bootloader', 'fastbootd', 'fastbootd', 'fastbootd']);
  assert.equal(result.steps.filter(step => step.action === 'reboot' && step.target === 'system').length, 1);
  assert.ok(!result.steps.some(step => step.action === 'erase'));
});

test('dual mapping retains exact Payload report source hash rather than looking for invented _a/_b report rows', async t => {
  const root = await fixture(t, {'modem_ab.img': 'MODEM', 'boot.img': 'BOOT'});
  const records = [['modem_ab', 'MODEM', true], ['boot', 'BOOT', false]].map(([name, content, verifiedAgainstSource]) => ({name, size: Buffer.byteLength(content), sha256: createHash('sha256').update(content).digest('hex'), verifiedAgainstSource}));
  await writeFile(path.join(root, 'extraction-report.json'), JSON.stringify({createdAt: new Date().toISOString(), partitions: records}));
  const result = await importImageDirectorySource({...opts(root), sourceKind: 'ota', directoryOptions: {dualSlotPartitions: ['modem_ab', 'boot']}});
  for (const step of result.steps.filter(step => step.action === 'flash')) {
    const record = records.find(row => row.name === step.provenance.sourcePartition);
    assert.equal(step.provenance.reportedSha256, record.sha256);
    assert.equal(step.provenance.verification, record.verifiedAgainstSource ? 'payload-report-source-hash' : 'payload-report-local-hash');
    assert.ok(step.imagePath.endsWith(`${record.name}.img`));
  }
});

test('auto reboot never creates a reboot-only plan from an empty or completely conflicted directory', async t => {
  for (const files of [{}, {'boot.img': 'B', 'boot_a.img': 'A'}]) {
    const root = await fixture(t, files), result = await importImageDirectorySource({...opts(root), directoryOptions: {autoReboot: true}});
    assert.equal(result.steps.length, 0); assert.ok(result.diagnostics.some(row => row.code === 'FASTBOOT_DIRECTORY_EMPTY'));
  }
});

test('changed membership invalidates an expanded plan exactly like a single-target plan', async t => {
  const root = await fixture(t), result = await importImageDirectorySource({...opts(root), directoryOptions: {dualSlotPartitions: ['boot'], autoReboot: true}});
  await writeFile(path.join(root, 'boot_b.img'), 'NEW');
  await assert.rejects(verifyImageDirectorySource(result.directorySnapshot), {code: 'FASTBOOT_DIRECTORY_CHANGED'});
});

test('wipe is opt-in, preserves omitted legacy shape and normalizes explicit defaults without caller mutation', async t => {
  const root = await fixture(t);
  assert.equal(Object.hasOwn((await importImageDirectorySource(opts(root))).directoryOptions, 'wipe'), false);
  for (const wipe of [{}, {enabled: false}, {enabled: false, includeFrp: true, includeCache: true}]) {
    const original = structuredClone(wipe), result = await importImageDirectorySource({...opts(root), directoryOptions: {wipe}});
    assert.deepEqual(wipe, original);
    assert.deepEqual(result.directoryOptions.wipe, {enabled: false, includeFrp: false, includeCache: false, ...wipe});
    assert.ok(result.steps.every(step => step.action === 'flash' && !step.wipeConstraint));
    assert.ok(!result.diagnostics.some(row => row.code.startsWith('FASTBOOT_DIRECTORY_WIPE')));
  }
});

test('ordinary directory wipe appends a bootloader phase and transparent deduplicated erase/format group', async t => {
  const root = await fixture(t), events = [];
  const result = await importImageDirectorySource({...opts(root), directoryOptions: {wipe: {enabled: true}}, onProgress: event => events.push(event)});
  assert.deepEqual(result.steps.map(step => `${step.action}:${step.partition ?? step.target}`), [
    'flash:boot', 'flash:system', 'reboot:bootloader', 'erase:metadata', 'erase:userdata', 'format:userdata', 'format:metadata',
  ]);
  const actions = result.steps.filter(step => step.wipeConstraint);
  assert.equal(actions.length, 4);
  assert.ok(actions.every(step => step.requiredMode === 'bootloader' && step.wipeConstraint.groupId === 'directory-wipe'));
  assert.ok(actions.every(step => step.imagePath === undefined && step.selected === undefined && step.protected === undefined));
  for (const step of actions) {
    assert.deepEqual(step.wipeConstraint, {kind: 'directory-wipe', groupId: 'directory-wipe', partition: step.partition, allowRawMetadata: step.partition === 'metadata'});
    assert.equal(step.provenance.policy, 'violet-deduplicated-v1');
    assert.equal(step.provenance.operation, 'explicit-directory-wipe');
    assert.equal(step.provenance.directorySnapshotHash, result.directorySnapshot.sha256);
    assert.equal(step.provenance.includeFrp, false); assert.equal(step.provenance.includeCache, false);
  }
  assert.ok(result.diagnostics.some(row => row.code === 'FASTBOOT_DIRECTORY_WIPE_DEDUPLICATED'));
  assert.ok(result.diagnostics.some(row => row.code === 'FASTBOOT_DIRECTORY_WIPE_CACHE_EXCLUDED'));
  assert.ok(result.diagnostics.some(row => row.code === 'FASTBOOT_DIRECTORY_WIPE_FRP_EXCLUDED'));
  assert.deepEqual(events.at(-1), {phase: 'directory-imported', completed: 2, total: 2});
});

test('FRP and cache choices independently add only their explicit operations', async t => {
  const root = await fixture(t, {'boot.img': 'BOOT'});
  for (const includeFrp of [false, true]) for (const includeCache of [false, true]) {
    const result = await importImageDirectorySource({...opts(root), directoryOptions: {wipe: {enabled: true, includeFrp, includeCache}}});
    const actions = result.steps.filter(step => step.wipeConstraint);
    assert.deepEqual(actions.map(step => `${step.action}:${step.partition}`), [
      ...(includeFrp ? ['erase:frp'] : []), 'erase:metadata', 'erase:userdata', 'format:userdata',
      ...(includeCache ? ['erase:cache', 'format:cache'] : []), 'format:metadata',
    ]);
    assert.equal(actions.some(step => step.partition === 'frp'), includeFrp);
    assert.ok(!actions.some(step => step.partition === 'frp' && step.action === 'format'));
    assert.ok(actions.filter(step => step.partition !== 'metadata').every(step => step.wipeConstraint.allowRawMetadata === false));
    assert.equal(result.diagnostics.some(row => row.code === 'FASTBOOT_DIRECTORY_WIPE_CACHE_EXCLUDED'), !includeCache);
    assert.equal(result.diagnostics.some(row => row.code === 'FASTBOOT_DIRECTORY_WIPE_FRP_EXCLUDED'), !includeFrp);
  }
});

test('OTA returns to bootloader after fastbootd images and wipes before the sole final system reboot', async t => {
  const root = await fixture(t, {'super.img': 'SUPER', 'modem_ab.img': 'MODEM', 'system.img': 'SYS'});
  const result = await importImageDirectorySource({...opts(root), sourceKind: 'ota', directoryOptions: {
    dualSlotPartitions: ['modem_ab'], autoReboot: true, wipe: {enabled: true, includeFrp: true, includeCache: true},
  }});
  assert.deepEqual(result.steps.map(step => `${step.action}:${step.partition ?? step.target}`), [
    'reboot:bootloader', 'flash:super', 'flash:modem_a', 'flash:modem_b', 'reboot:fastbootd', 'flash:system',
    'reboot:bootloader', 'erase:frp', 'erase:metadata', 'erase:userdata', 'format:userdata', 'erase:cache', 'format:cache', 'format:metadata', 'reboot:system',
  ]);
  assert.equal(result.steps.at(-1).id, 'directory-final-reboot');
  assert.equal(new Set(result.steps.map(step => step.id)).size, result.steps.length);
  assert.ok(result.steps.filter(step => step.wipeConstraint).every(step => step.requiredMode === 'bootloader' && step.provenance.sourceKind === 'ota'));
  assert.equal(result.steps.filter(step => step.slotConstraint).length, 2);
});

test('ordinary wipe and automatic reboot remain independent and cannot add set-active or opaque -w', async t => {
  const root = await fixture(t, {'boot.img': 'BOOT'});
  for (const autoReboot of [false, true]) {
    const result = await importImageDirectorySource({...opts(root), directoryOptions: {autoReboot, wipe: {enabled: true}}});
    assert.equal(result.steps.filter(step => step.action === 'reboot' && step.target === 'system').length, autoReboot ? 1 : 0);
    assert.equal(result.steps.at(-1).action, autoReboot ? 'reboot' : 'format');
    assert.ok(result.steps.every(step => ['flash', 'reboot', 'erase', 'format'].includes(step.action) && step.command === undefined && step.args === undefined));
  }
});

test('metadata stays an explicit conditional format candidate and no device fact is invented offline', async t => {
  const root = await fixture(t, {'userdata.img': 'DATA', 'metadata.img': 'META'});
  const result = await importImageDirectorySource({...opts(root), directoryOptions: {wipe: {enabled: true}}});
  assert.deepEqual(result.steps.slice(0, 2).map(step => step.action), ['flash', 'flash']);
  const metadata = result.steps.find(step => step.action === 'format' && step.partition === 'metadata');
  assert.equal(metadata.wipeConstraint.allowRawMetadata, true);
  assert.equal(metadata.fsType, undefined); assert.equal(metadata.status, undefined); assert.equal(metadata.effect, undefined);
  assert.equal(result.steps.filter(step => step.action === 'erase' && step.partition === 'metadata').length, 1);
  assert.equal(result.steps.filter(step => step.action === 'erase' && step.partition === 'userdata').length, 1);
});

test('wipe never turns empty or wholly conflicted directory into a destructive-only plan', async t => {
  for (const files of [{}, {'boot.img': 'B', 'boot_a.img': 'A'}]) {
    const root = await fixture(t, files), result = await importImageDirectorySource({...opts(root), directoryOptions: {
      autoReboot: true, wipe: {enabled: true, includeFrp: true, includeCache: true},
    }});
    assert.equal(result.steps.length, 0);
    assert.ok(result.diagnostics.some(row => row.code === 'FASTBOOT_DIRECTORY_EMPTY'));
    assert.ok(!result.diagnostics.some(row => row.code.startsWith('FASTBOOT_DIRECTORY_WIPE')));
  }
});

test('wipe rejects unknown keys and non-boolean fields rather than interpreting truthy input', async t => {
  const root = await fixture(t);
  for (const wipe of [undefined, null, [], true, 'wipe', {mode: 'all'}, {enabled: 'true'}, {enabled: 1}, {enabled: null}, {enabled: undefined}, {includeFrp: 'false'}, {includeCache: 0}, {includeCache: []}, {enabled: true, format: false}]) {
    await assert.rejects(importImageDirectorySource({...opts(root), directoryOptions: {wipe}}), {code: 'FASTBOOT_DIRECTORY_OPTIONS_INVALID'});
  }
});
