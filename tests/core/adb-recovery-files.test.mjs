import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp, writeFile, rm, stat} from 'node:fs/promises';
import {AdbFilesService} from '../../desktop/core/adb-files-service.mjs';
import {AdbRecoveryFilesService, buildRecoveryFilesIdentityScript, parseRecoveryFilesIdentity} from '../../desktop/core/adb-recovery-files-service.mjs';

const BOOT = '11111111-2222-4333-8444-555555555555';
const OTHER_BOOT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
function protocol(values = {}) {
  return ['LSADH_RECOVERY_FILES_V1', values.deviceSerial ?? 'HARDWARE-A', values.bootSerial ?? 'BOOT-A', values.bootId ?? BOOT, values.productDevice ?? 'test-device', values.fingerprint ?? 'recovery/test:1/release', 'E', ''].join('\0');
}
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'adh-recovery-zip-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const first = path.join(root, 'update.zip'), second = path.join(root, '中文 package.ZIP');
  await writeFile(first, Buffer.from('504b0506' + '00'.repeat(18), 'hex'));
  await writeFile(second, Buffer.from('504b0304' + '00'.repeat(26), 'hex'));
  const h = {root, first, second, events: [], hooks: [], remote: new Map(), identity: {}, state: 'recovery', onCommand: null, context: null};
  h.adb = {
    listDevices: async () => { h.events.push('discovery'); return h.discovery || {devices: [{serial: 'TARGET', state: h.state}], conflict: false}; },
    execute: async (args, options) => {
      assert.deepEqual(args.slice(0, 2), ['-s', 'TARGET']);
      let stage, result = {exitCode: 0, stdout: '', stderr: ''};
      if (args[2] === 'shell' && args[3].includes('LSADH_RECOVERY_FILES_V1')) {
        stage = 'identity'; result = {exitCode: h.identityExit ?? 0, stdout: protocol(h.identity), stderr: ''};
      } else if (args[2] === 'push') {
        stage = 'push'; assert.equal(args[3], h.context.source); assert.match(args[4], /^\/sdcard\/\.androiddevicehelper-[a-f0-9-]+\.part$/);
        h.remote.set(args[4].slice('/sdcard/'.length), {size: (await stat(args[3])).size, tag: 'uploaded'});
      } else if (args[3]?.includes('for item in')) {
        stage = 'list'; result.stdout = [...h.remote].map(([name, item]) => `81a4|${item.size}|100\0${name}\0`).join('');
      } else if (args[3]?.includes('Size mismatch')) {
        stage = 'publish'; assert.match(args[3], /mv -T -n/);
        const temp = h.context.temporaryPath.slice('/sdcard/'.length), name = h.context.path.slice('/sdcard/'.length);
        if (h.raceDestination) h.remote.set(name, {size: 777, tag: 'racing-original'});
        if (h.remote.has(name)) throw new Error('Destination changed');
        h.remote.set(name, h.remote.get(temp)); h.remote.delete(temp);
      } else if (args[3]?.includes('rm -f')) {
        stage = 'cleanup'; h.remote.delete(h.context.temporaryPath.slice('/sdcard/'.length));
      } else assert.fail(`Unexpected ADB command: ${args}`);
      h.events.push(stage); await h.onCommand?.(stage, args, options);
      return result;
    },
  };
  h.files = new AdbFilesService({adb: h.adb});
  const basePush = h.files.push.bind(h.files);
  h.files.push = async request => {
    assert.equal(request.directory, '/sdcard'); assert.equal(request.decision, 'rename'); assert.equal(request.files.length, 1);
    return basePush({...request,
      beforeDeviceOperation: async context => { h.context = context; h.hooks.push(`before:${context.stage}`); await h.before?.(context); await request.beforeDeviceOperation(context); },
      afterDeviceOperation: async context => { h.hooks.push(`after:${context.stage}`); await request.afterDeviceOperation(context); },
    });
  };
  h.service = new AdbRecoveryFilesService({adb: h.adb, files: h.files});
  h.push = (options = {}) => h.service.push({serial: 'TARGET', files: [first, second], ...options});
  return h;
}

test('strict identity framing requires boot UUID, hardware identity, product and an exact serial', () => {
  const identity = parseRecoveryFilesIdentity(protocol(), 'TARGET');
  assert.equal(identity.accessMode, 'recovery'); assert.equal(identity.bootId, BOOT);
  for (const value of [protocol().slice(0, -1), `noise${protocol()}`, protocol({bootId: '1'}), protocol({deviceSerial: '', bootSerial: ''}), protocol({productDevice: ''}), protocol({fingerprint: 'x\ny'})]) assert.throws(() => parseRecoveryFilesIdentity(value, 'TARGET'));
  for (const serial of ['', ' A ', '-d', 'x;reboot', 'x\n']) assert.throws(() => parseRecoveryFilesIdentity(protocol(), serial));
  const script = buildRecoveryFilesIdentityScript();
  assert.match(script, /cat \/proc\/sys\/kernel\/random\/boot_id/);
  assert.doesNotMatch(script, /(?:^|\n)(?:su|rm|mv|reboot|sideload|mount)\b/);
});

test('all input ZIPs are checked before device access', async t => {
  const h = await fixture(t), bad = path.join(h.root, 'not.zip'); await writeFile(bad, 'not a zip');
  for (const files of [[], ['relative.zip'], [h.first.replace('.zip', '.apk')], [h.first, bad], [h.root], Array(1001).fill(h.first)]) await assert.rejects(h.push({files}));
  assert.deepEqual(h.events, []);
});

test('only one matching recovery record permits identity reads; no normal Android fallback', async t => {
  const h = await fixture(t);
  for (const state of ['device', 'offline', 'unauthorized', 'sideload', 'bootloader']) { h.state = state; await assert.rejects(h.push(), {code: 'ADB_RECOVERY_FILES_RECOVERY_REQUIRED'}); }
  for (const discovery of [{devices: []}, {devices: [{serial: 'OTHER', state: 'recovery'}]}, {devices: [{serial: 'TARGET', state: 'recovery'}, {serial: 'TARGET', state: 'recovery'}]}, {devices: [{serial: 'TARGET', state: 'recovery'}], conflict: true}]) { h.discovery = discovery; await assert.rejects(h.push(), {code: 'ADB_RECOVERY_FILES_RECOVERY_REQUIRED'}); }
  assert.ok(h.events.every(event => event === 'discovery'));
});

test('nonzero identity exit is rejected despite a complete protocol', async t => {
  const h = await fixture(t); h.identityExit = 1;
  await assert.rejects(h.push(), {code: 'ADB_RECOVERY_FILES_IDENTITY_INVALID'});
  assert.equal(h.events.includes('push'), false);
});

test('constructor rejects a file service using a different ADB instance', async t => {
  const h = await fixture(t);
  assert.throws(() => new AdbRecoveryFilesService({adb: h.adb, files: new AdbFilesService({adb: {...h.adb}})}), /同一 ADB/);
  assert.deepEqual(h.events, []);
});

test('real shared file service preserves names, renames duplicates and only transfers to sdcard', async t => {
  const h = await fixture(t); h.remote.set('update.zip', {size: 99, tag: 'original'});
  const progress = [], result = await h.push({onProgress: value => progress.push(value)});
  assert.equal(result.serial, 'TARGET'); assert.equal(result.accessMode, 'recovery'); assert.equal(result.installed, false);
  assert.equal(result.operation, 'transfer-only'); assert.match(result.notice, /未安装/); assert.equal(result.cancelled, false);
  assert.deepEqual(result.results.map(item => item.status), ['success', 'success']);
  assert.equal(result.results[0].path, '/sdcard/update (1).zip'); assert.equal(h.remote.get('update.zip').tag, 'original');
  assert.equal(h.remote.has('中文 package.ZIP'), true);
  assert.deepEqual(h.hooks, Array(2).fill(['before:list', 'after:list', 'before:push', 'after:push', 'before:publish', 'after:publish']).flat());
  assert.equal(h.events.filter(event => event === 'push').length, 2); assert.ok(h.events.filter(event => event === 'identity').length >= 17);
  assert.deepEqual(progress.at(-1), {completed: 2, total: 2});
});

test('identity change during push stops publication, cleanup and every later command', async t => {
  const h = await fixture(t); h.onCommand = stage => { if (stage === 'push') h.identity.bootId = OTHER_BOOT; };
  const result = await h.push();
  assert.equal(result.stopped.code, 'ADB_RECOVERY_FILES_IDENTITY_CHANGED');
  assert.deepEqual(result.results.map(item => item.status), ['failed', 'skipped']);
  assert.equal(h.events.includes('publish'), false); assert.equal(h.events.includes('cleanup'), false);
  assert.equal(h.events.filter(event => event === 'push').length, 1); assert.match(result.results[0].cleanupWarning, /身份发生变化/);
  assert.match(result.results[0].temporaryPath, /\.part$/); assert.equal(h.remote.has('update.zip'), false);
  assert.equal(h.events.at(-1), 'discovery');
});

test('change immediately before publish prevents publish and cleanup', async t => {
  const h = await fixture(t); h.before = context => { if (context.stage === 'publish') h.identity.deviceSerial = 'HARDWARE-B'; };
  const result = await h.push();
  assert.equal(result.results[0].code, 'ADB_RECOVERY_FILES_IDENTITY_CHANGED');
  assert.equal(h.events.includes('publish'), false); assert.equal(h.events.includes('cleanup'), false);
});

test('published output is retained and explicitly unverified when its post-check identity changes', async t => {
  const h = await fixture(t); h.onCommand = stage => { if (stage === 'publish') h.identity.bootSerial = 'BOOT-B'; };
  const result = await h.push();
  assert.equal(result.results[0].status, 'failed'); assert.equal(result.results[0].transferCompleted, true);
  assert.equal(result.results[0].identityVerified, false); assert.equal(result.results[0].path, '/sdcard/update.zip');
  assert.equal(result.results[0].bytes, 22); assert.equal(h.remote.has('update.zip'), true); assert.equal(h.events.includes('cleanup'), false);
  assert.equal(result.results[1].status, 'skipped');
});

test('earlier completed transfer survives later recovery disappearance', async t => {
  const h = await fixture(t); let pushes = 0;
  h.onCommand = stage => { if (stage === 'push' && ++pushes === 2) h.state = 'device'; };
  const result = await h.push();
  assert.deepEqual(result.results.map(item => item.status), ['success', 'failed']);
  assert.equal(h.remote.has('update.zip'), true); assert.equal(result.stopped.code, 'ADB_RECOVERY_FILES_RECOVERY_REQUIRED');
  assert.equal(h.events.includes('cleanup'), false);
});

test('destination race refuses overwrite and cleans only after fresh identity checks', async t => {
  const h = await fixture(t); h.raceDestination = true;
  const result = await h.push();
  assert.equal(result.results[0].status, 'failed'); assert.equal(h.remote.get('update.zip').tag, 'racing-original');
  assert.equal(h.events.filter(event => event === 'cleanup').length, 1);
  assert.deepEqual(h.hooks.slice(-2), ['before:cleanup', 'after:cleanup']);
  assert.equal([...h.remote.keys()].some(name => name.endsWith('.part')), false);
});

test('cancel during transfer retains completed results and sends no cleanup to an unchecked device', async t => {
  const h = await fixture(t), controller = new AbortController(); let pushes = 0;
  h.onCommand = stage => { if (stage === 'push' && ++pushes === 2) controller.abort(); };
  const result = await h.push({signal: controller.signal});
  assert.equal(result.cancelled, true); assert.equal(result.stopped.code, 'ADB_RECOVERY_FILES_CANCELLED');
  assert.deepEqual(result.results.map(item => item.status), ['success', 'cancelled']);
  assert.equal(h.events.filter(event => event === 'publish').length, 1); assert.equal(h.events.includes('cleanup'), false);
  assert.equal(h.service.active.size, 0);
});

test('pre-aborted requests are cancelled without device access and source changes block publication', async t => {
  const h = await fixture(t), controller = new AbortController(); controller.abort();
  assert.equal((await h.push({signal: controller.signal})).cancelled, true); assert.deepEqual(h.events, []);
  h.onCommand = async stage => { if (stage === 'push') await writeFile(h.first, Buffer.from('504b03040001020304', 'hex')); };
  const result = await h.push();
  assert.equal(result.results[0].code, 'ADB_RECOVERY_FILES_SOURCE_CHANGED'); assert.equal(h.events.includes('publish'), false);
  assert.equal(h.events.includes('cleanup'), true);
});

test('identity probe failure forbids cleanup even if the prior transfer errored', async t => {
  const h = await fixture(t);
  h.onCommand = stage => { if (stage === 'push') { h.identityExit = 4; throw new Error('transport disconnected'); } };
  const result = await h.push();
  assert.equal(result.results[0].status, 'failed'); assert.equal(h.events.includes('cleanup'), false);
  assert.equal(result.stopped.code, 'ADB_RECOVERY_FILES_IDENTITY_INVALID');
});

test('same serial is busy while another request is in-flight and always releases', async t => {
  const h = await fixture(t); let release, reached;
  const ready = new Promise(resolve => { reached = resolve; }), gate = new Promise(resolve => { release = resolve; });
  h.onCommand = async stage => { if (stage === 'push') { reached(); await gate; } };
  const running = h.push(); await ready;
  await assert.rejects(h.push(), {code: 'ADB_RECOVERY_FILES_BUSY'}); release();
  assert.equal((await running).results[0].status, 'success'); assert.equal(h.service.active.size, 0);
});

test('shared push hook validation and failures cannot bypass command gates', async t => {
  const h = await fixture(t), service = new AdbFilesService({adb: h.adb});
  await assert.rejects(service.push({serial: 'TARGET', directory: '/sdcard', files: [h.first], beforeDeviceOperation: true}), /检查器/);
  const result = await service.push({serial: 'TARGET', directory: '/sdcard', files: [h.first], beforeDeviceOperation: () => { throw new Error('blocked'); }});
  assert.equal(result.results[0].status, 'failed'); assert.deepEqual(h.events, []);
});
