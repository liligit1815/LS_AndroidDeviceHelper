import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, readFile, writeFile, readdir, lstat, realpath, access, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {readdirSync, renameSync, writeFileSync} from 'node:fs';

// Real Electron main/registered callbacks/registry/local filesystem service.
// Callback capture facade; NOT renderer/preload cross-process transport E2E.
// No hardware tools are resolved or invoked. All files stay in an owned temp.
const filename = fileURLToPath(import.meta.url), repository = path.resolve(path.dirname(filename), '..');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
// Static independently constructed RAW + CRC + FILL + DONT_CARE + CRC vector.
const SMALL = Buffer.from('3aff26ed010000001c000c0004000000080000000500000014396f3cc1ca0000040000001c00000030313233343536373839414243444546c4ca00000000000010000000b5373c98c2ca0000020000001000000012345678c3ca0000020000000c000000c4ca0000000000001000000014396f3c', 'hex');
const RAW = Buffer.from('3031323334353637383941424344454612345678123456780000000000000000', 'hex');
function holeFixture(bytes = 8 * 1024 * 1024) {
  const header = Buffer.alloc(28), chunk = Buffer.alloc(12); header.writeUInt32LE(0xed26ff3a); header.writeUInt16LE(1, 4); header.writeUInt16LE(28, 8); header.writeUInt16LE(12, 10); header.writeUInt32LE(4, 12); header.writeUInt32LE(bytes / 4, 16); header.writeUInt32LE(1, 20);
  chunk.writeUInt16LE(0xcac3); chunk.writeUInt32LE(bytes / 4, 4); chunk.writeUInt32LE(12, 8); return Buffer.concat([header, chunk]);
}

async function launch() {
  const parent = await realpath(os.tmpdir()), temporary = await mkdtemp(path.join(parent, 'lsadh-sparse-ipc-')), identity = await lstat(temporary);
  const validation = path.join(repository, 'external', 'validation'); await mkdir(validation, {recursive: true});
  const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const reportPath = path.join(validation, `sparse-image-ipc-${id}.json`), logPath = path.join(validation, `sparse-image-ipc-${id}.log`);
  let output = '', report, childExit;
  try {
    await Promise.all(['profile', 'input', 'output'].map(name => mkdir(path.join(temporary, name))));
    const electron = path.join(repository, 'node_modules', 'electron'), executableName = (await readFile(path.join(electron, 'path.txt'), 'utf8')).trim(); assert.equal(path.basename(executableName), executableName);
    const executable = path.join(electron, 'dist', executableName); await access(executable);
    const env = {...process.env, LSADH_SPARSE_SMOKE_TEMP: temporary}; delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(executable, [filename, '--electron-worker'], {env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    const append = bytes => { output = (output + bytes).slice(-1024 * 1024); }; child.stdout.on('data', append); child.stderr.on('data', append);
    childExit = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { append('\nSparse smoke timeout; terminating isolated local fixture Electron process.\n'); child.kill(); }, 45_000);
      child.once('error', error => { clearTimeout(timer); reject(error); }); child.once('exit', (code, signal) => { clearTimeout(timer); resolve({code, signal}); });
    });
    report = JSON.parse(await readFile(path.join(temporary, 'report.json'), 'utf8')); assert.equal(childExit.code, 0, output); assert.equal(report.ok, true, report.failure?.message);
  } catch (error) { report ??= {ok: false, failure: {message: error.message, stack: error.stack}}; process.exitCode = 1; }
  finally {
    try {
      const relative = path.relative(parent, temporary), current = await lstat(temporary);
      assert.ok(relative.startsWith('lsadh-sparse-ipc-') && !relative.includes(path.sep) && !path.isAbsolute(relative)); assert.ok(current.isDirectory() && !current.isSymbolicLink() && current.dev === identity.dev && current.ino === identity.ino); assert.equal(await realpath(temporary), temporary);
      await rm(temporary, {recursive: true, force: true}); report.temporaryCleanup = 'removed';
    } catch (error) { report ??= {}; report.ok = false; report.temporaryCleanup = {status: 'failed', path: temporary, message: error.message}; process.exitCode = 1; }
    await writeFile(reportPath, JSON.stringify({...report, childExit}, null, 2) + '\n', {flag: 'wx'}); await writeFile(logPath, output, {flag: 'wx'});
    console.log(`${report.ok ? 'PASS' : 'FAIL'} Sparse image Electron main IPC smoke: ${reportPath}`); console.log(`Electron log: ${logPath}`);
  }
}

async function worker() {
  const {app, BrowserWindow} = createRequire(import.meta.url)('electron'), temporary = process.env.LSADH_SPARSE_SMOKE_TEMP;
  assert.ok(temporary && path.isAbsolute(temporary) && path.basename(temporary).startsWith('lsadh-sparse-ipc-'));
  const profile = path.join(temporary, 'profile'), source = path.join(temporary, 'input', 'fixture.sparse'), holes = path.join(temporary, 'input', 'holes.sparse'), output = path.join(temporary, 'output');
  app.setPath('userData', profile); app.setPath('sessionData', profile); app.disableHardwareAcceleration();
  const report = {ok: false, startedAt: new Date().toISOString(), runtime: {electron: process.versions.electron, node: process.versions.node, platform: process.platform, arch: process.arch}, checks: [], calls: [], limitations: [
    'Real Electron main, ServiceRegistry, actual SparseImageService and local filesystem operations. Callback capture facade does not exercise renderer/preload cross-process transport.',
    'Static independent Sparse vector plus a locally generated DONT_CARE fixture; no ADB/Fastboot/hardware commands, drivers, device connections or windows.',
  ]};
  let registry, service, realToolRequests = 0, onUpdate = () => {}; const held = new Set();
  try {
    await app.whenReady(); assert.equal(process.type, 'browser');
    const [{registerIpcHandlers}, {ServiceRegistry}, {SparseImageService}, {listActiveCommands}] = await Promise.all([import('../desktop/ipc.mjs'), import('../desktop/core/service-registry.mjs'), import('../desktop/core/sparse-image-service.mjs'), import('../desktop/core/command-runner.mjs')]);
    registry = new ServiceRegistry({toolRoot: path.join(temporary, 'NO-TOOLS')}); registry.executable = async () => { realToolRequests++; throw new Error('Hardware tool resolution is forbidden'); };
    const handlers = new Map(); registerIpcHandlers({ipcMain: {handle(channel, callback) { assert.ok(!handlers.has(channel)); handlers.set(channel, callback); }}, dialog: {showOpenDialog() { throw new Error('No dialogs allowed'); }}, registry, mainWindow: () => null, app, requestQuit() { throw new Error('No quit handler expected'); }});
    const originalUpdate = registry.coordinator.update.bind(registry.coordinator); registry.coordinator.update = (id, data) => { originalUpdate(id, data); onUpdate(id, data); };
    const allowed = new Set(['sparse-image:inspect', 'sparse-image:expand', 'sparse-image:release', 'tasks:list', 'tasks:cancel', 'system:risk-status']);
    const invoke = async (channel, payload = {}) => { assert.ok(allowed.has(channel) && handlers.has(channel)); const response = structuredClone(await handlers.get(channel)({}, structuredClone(payload))); report.calls.push({channel, ok: response.ok, ...(response.error ? {error: response.error} : {})}); return response; };
    const good = response => { assert.equal(response.ok, true, response.error?.message); return response.data; };
    const bad = (response, code) => { assert.equal(response.ok, false); if (code) assert.equal(response.error.code, code); assert.ok(!('stack' in response.error) && !('cause' in response.error)); assert.deepEqual(JSON.parse(JSON.stringify(response)), response); return response.error; };
    const idle = async () => { assert.deepEqual(good(await invoke('tasks:list')), []); assert.equal(registry.coordinator.controllers.size, 0); assert.equal(registry.coordinator.inflightRuns.size, 0); assert.equal(service?.running.size ?? 0, 0); assert.equal(service?.controllers.size ?? 0, 0); };
    const check = async (name, fn) => { await fn(); onUpdate = () => {}; await idle(); report.checks.push(name); console.log(`PASS ${name}`); };
    await writeFile(source, SMALL, {flag: 'wx'}); await writeFile(holes, holeFixture(), {flag: 'wx'});
    const inspect = async (imagePath = source) => good(await invoke('sparse-image:inspect', {imagePath, signal: 'untrusted-renderer-signal', onProgress: 'untrusted-renderer-callback'}));
    const args = plan => ({inspectionId: plan.inspectionId, inspectionHash: plan.inspectionHash, outputDirectory: output, signal: 'untrusted-renderer-signal', onProgress: 'untrusted-renderer-callback'});
    let initial;
    await check('offline inspection uses actual lazy registry and needs no device consent or hardware', async () => {
      assert.equal(good(await invoke('system:risk-status')).valid, false); const pending = invoke('sparse-image:inspect', {imagePath: source});
      const [active] = good(await invoke('tasks:list')); assert.equal(active.type, 'firmware-sparse'); assert.equal(active.deviceKey, 'local:sparse-image'); assert.equal(active.cancellable, true);
      initial = good(await pending); service = await registry.sparseImage(); assert.ok(service instanceof SparseImageService); assert.deepEqual([...registry.cache.keys()], ['sparseImage']); assert.equal(realToolRequests, 0);
      assert.equal(initial.source.sha256, hash(SMALL)); assert.equal(initial.expandedSha256, hash(RAW)); assert.equal(initial.expandedSize, RAW.length); assert.equal(initial.checksums.checkpointsVerified, 2);
    });
    await check('complete expansion publishes exact zero-filled raw and manifest in a new directory', async () => {
      const result = good(await invoke('sparse-image:expand', args(initial))); assert.equal(result.status, 'complete'); assert.equal(result.cancelled, false); assert.equal(result.sha256, hash(RAW)); assert.equal(result.partialPath, null);
      assert.deepEqual(await readFile(result.imagePath), RAW); assert.deepEqual(await readFile(source), SMALL); const manifest = JSON.parse(await readFile(result.manifestPath, 'utf8')); assert.equal(manifest.complete, true); assert.equal(manifest.dontCare, 'zero-filled'); assert.equal(manifest.source.sha256, hash(SMALL));
      bad(await invoke('sparse-image:expand', args(initial)), 'SPARSE_IMAGE_TOKEN');
    });
    await check('bad digest, release and expiry never reuse a confirmation', async () => {
      const plan = await inspect(); bad(await invoke('sparse-image:expand', {...args(plan), inspectionHash: 'forged'}), 'SPARSE_IMAGE_TOKEN'); assert.equal(good(await invoke('sparse-image:release', {inspectionId: plan.inspectionId})).released, true);
      bad(await invoke('sparse-image:expand', args(plan)), 'SPARSE_IMAGE_TOKEN'); const expiring = await inspect(), realNow = service.now; service.now = () => expiring.expiresAt;
      try { bad(await invoke('sparse-image:expand', args(expiring)), 'SPARSE_IMAGE_TOKEN'); } finally { service.now = realNow; }
    });
    await check('raw and damaged checksum inputs are rejected by the real parser', async () => {
      const rawPath = path.join(temporary, 'input', 'already-raw.img'), corruptPath = path.join(temporary, 'input', 'corrupt.sparse'); await writeFile(rawPath, RAW, {flag: 'wx'}); const corrupt = Buffer.from(SMALL); corrupt[24] ^= 1; await writeFile(corruptPath, corrupt, {flag: 'wx'});
      bad(await invoke('sparse-image:inspect', {imagePath: rawPath}), 'SPARSE_IMAGE_NOT_SPARSE'); bad(await invoke('sparse-image:inspect', {imagePath: corruptPath}), 'SPARSE_IMAGE_CRC_MISMATCH');
    });
    await check('source changes and insufficient space preserve truthful error.expansionResult across IPC', async () => {
      const plan = await inspect(), before = await readdir(output); await writeFile(source, Buffer.concat([SMALL, Buffer.from('changed')]));
      let error = bad(await invoke('sparse-image:expand', args(plan)), 'SPARSE_IMAGE_SOURCE_CHANGED'); assert.equal(error.expansionResult.inspectionId, plan.inspectionId); assert.equal(error.expansionResult.inspectionHash, plan.inspectionHash); assert.equal(error.expansionResult.directory, null); assert.equal(error.expansionResult.bytesWritten, 0); assert.equal(error.expansionResult.cleanup.status, 'not-created'); assert.deepEqual(await readdir(output), before); await writeFile(source, SMALL);
      const noSpace = await inspect(), original = service.getAvailableBytes; service.getAvailableBytes = async () => 1n;
      try { error = bad(await invoke('sparse-image:expand', args(noSpace)), 'SPARSE_IMAGE_SPACE'); assert.equal(error.expansionResult.status, 'failed'); assert.equal(error.expansionResult.cancelled, false); } finally { service.getAvailableBytes = original; }
    });
    await check('cancelling inspection uses the coordinator signal and releases its task/controller', async () => {
      let cancelled = false; onUpdate = (id, data) => { if (!cancelled && data.phase === 'inspecting-sparse') { cancelled = true; registry.coordinator.cancel(id); } };
      bad(await invoke('sparse-image:inspect', {imagePath: holes, signal: 'renderer-signal'}), 'SPARSE_IMAGE_CANCELLED'); assert.equal(cancelled, true);
    });
    await check('cancelling expansion retains exact partial byte count and incomplete manifest paths across IPC', async () => {
      const plan = await inspect(holes); let cancelled = false; onUpdate = (id, data) => { if (!cancelled && data.phase === 'expanding') { cancelled = true; registry.coordinator.cancel(id); } };
      const error = bad(await invoke('sparse-image:expand', args(plan)), 'SPARSE_IMAGE_CANCELLED'), result = error.expansionResult;
      assert.equal(error.name, 'AbortError'); assert.equal(result.status, 'cancelled'); assert.equal(result.cancelled, true); assert.equal(result.bytesWritten, 1024 * 1024); assert.equal(result.cleanup.status, 'retained'); assert.equal(result.imagePath, null); assert.equal((await lstat(result.partialPath)).size, result.bytesWritten);
      const manifest = JSON.parse(await readFile(result.manifestPath, 'utf8')); assert.equal(manifest.complete, false); assert.equal(manifest.status, 'cancelled'); assert.equal(manifest.bytesWritten, result.bytesWritten);
    });
    await check('concurrent local Sparse tasks are excluded while the actual service owns an expansion', async () => {
      const plan = await inspect(); let entered, release; const arrived = new Promise(resolve => { entered = resolve; }), blocked = new Promise(resolve => { release = resolve; }); const original = service.getAvailableBytes;
      service.getAvailableBytes = async () => { entered(); await blocked; return 1024n ** 3n; }; held.add(release);
      const pending = invoke('sparse-image:expand', args(plan));
      try { await arrived; const [active] = good(await invoke('tasks:list')); assert.equal(active.type, 'firmware-sparse'); bad(await invoke('sparse-image:inspect', {imagePath: source}), 'TASK_CONFLICT'); bad(await invoke('sparse-image:expand', args(plan)), 'TASK_CONFLICT'); good(await invoke('tasks:cancel', {id: active.id})); }
      finally { release(); held.delete(release); service.getAvailableBytes = original; }
      const error = bad(await pending, 'SPARSE_IMAGE_CANCELLED'); assert.equal(error.expansionResult.bytesWritten, 0); assert.equal(error.expansionResult.directory, null);
    });
    await check('manifest replacement stays untouched and its publication failure is serialized truthfully', async () => {
      const plan = await inspect(), before = new Set(await readdir(output)); let replacement;
      onUpdate = (_id, data) => {
        if (data.phase !== 'expanding' || data.bytes !== data.totalBytes || replacement) return;
        const directory = path.join(output, readdirSync(output).find(name => !before.has(name))); replacement = path.join(directory, 'manifest.json'); renameSync(replacement, path.join(directory, 'original-manifest.json')); writeFileSync(replacement, 'unrelated replacement');
      };
      const error = bad(await invoke('sparse-image:expand', args(plan)), 'SPARSE_IMAGE_OUTPUT_CHANGED'); assert.equal(error.expansionResult.status, 'failed'); assert.equal(error.expansionResult.manifestPath, replacement); assert.equal(error.expansionResult.error.code, 'SPARSE_IMAGE_OUTPUT_CHANGED'); assert.equal(await readFile(replacement, 'utf8'), 'unrelated replacement');
      assert.equal(typeof error.expansionResult.manifestError, 'string');
    });
    await check('manifest close warning preserves complete raw and is retained on cancelled IPC outcomes', async () => {
      const close = service.closeManifestFile; service.closeManifestFile = async handle => { await handle.close(); throw new Error('injected close failure'); };
      try {
        let plan = await inspect(); const result = good(await invoke('sparse-image:expand', args(plan))); assert.equal(result.status, 'complete'); assert.equal(result.warnings[0].code, 'SPARSE_IMAGE_MANIFEST_CLOSE');
        plan = await inspect(holes); let cancelled = false; onUpdate = (id, data) => { if (!cancelled && data.phase === 'expanding') { cancelled = true; registry.coordinator.cancel(id); } };
        const error = bad(await invoke('sparse-image:expand', args(plan)), 'SPARSE_IMAGE_CANCELLED'); assert.equal(error.expansionResult.warnings[0].code, 'SPARSE_IMAGE_MANIFEST_CLOSE');
      } finally { service.closeManifestFile = close; }
    });
    await check('registry shutdown aborts owned offline output and waits for manifest/task cleanup', async () => {
      const plan = await inspect(holes); let shutdown;
      onUpdate = (_id, data) => { if (data.phase === 'expanding') shutdown ??= registry.shutdown({taskCleanupMs: 2000}); };
      const error = bad(await invoke('sparse-image:expand', args(plan)), 'SPARSE_IMAGE_CANCELLED'); assert.equal(error.expansionResult.status, 'cancelled'); assert.equal(JSON.parse(await readFile(error.expansionResult.manifestPath, 'utf8')).complete, false);
      const stopped = await shutdown; assert.deepEqual(stopped.pendingTasks, []); assert.equal(service.inspections.size, 0); assert.equal(registry.cache.has('sparseImage'), false); assert.equal(listActiveCommands().length, 0); assert.equal(realToolRequests, 0); assert.equal(BrowserWindow.getAllWindows().length, 0);
    });
    report.ok = true; report.realToolRequests = realToolRequests; report.registeredHandlerCount = handlers.size; report.fixture = {sourceSha256: hash(SMALL), expandedSha256: hash(RAW), expandedBytes: RAW.length};
  } catch (error) { report.failure = {name: error.name, code: error.code ?? null, message: error.message, stack: error.stack}; console.error(error); }
  finally {
    onUpdate = () => {}; for (const release of held) release();
    if (registry) { for (const controller of registry.coordinator.controllers.values()) controller.abort(); await service?.dispose(); await registry.coordinator.waitForRuns({timeoutMs: 2000}); report.cleanupState = {tasks: registry.coordinator.list().length, controllers: registry.coordinator.controllers.size, inflight: registry.coordinator.inflightRuns.size}; }
    report.finishedAt = new Date().toISOString(); await writeFile(path.join(temporary, 'report.json'), JSON.stringify(report, null, 2) + '\n'); app.exit(report.ok ? 0 : 1);
  }
}

if (process.versions.electron) worker().catch(error => { console.error(error); createRequire(import.meta.url)('electron').app.exit(1); });
else await launch();
