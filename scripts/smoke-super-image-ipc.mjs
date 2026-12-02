import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, readFile, writeFile, readdir, lstat, realpath, access, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

// Actual Electron main + registered callback capture facade + ServiceRegistry.
// NOT renderer/preload cross-process E2E. No windows, drivers or device tools.
// Only the launcher runs Electron; the worker exercises local filesystem code.
const filename = fileURLToPath(import.meta.url), repository = path.resolve(path.dirname(filename), '..');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const MiB = 1024 * 1024;

async function launch() {
  const parent = await realpath(os.tmpdir()), temporary = await mkdtemp(path.join(parent, 'lsadh-super-ipc-')), identity = await lstat(temporary);
  const validation = path.join(repository, 'external', 'validation'); await mkdir(validation, {recursive: true});
  const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const reportPath = path.join(validation, `super-image-ipc-${id}.json`), logPath = path.join(validation, `super-image-ipc-${id}.log`);
  let output = '', report, childExit;
  try {
    await mkdir(path.join(temporary, 'profile'));
    const electron = path.join(repository, 'node_modules', 'electron'), executableName = (await readFile(path.join(electron, 'path.txt'), 'utf8')).trim();
    assert.equal(path.basename(executableName), executableName);
    const executable = path.join(electron, 'dist', executableName); await access(executable);
    const env = {...process.env, LSADH_SUPER_SMOKE_TEMP: temporary}; delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(executable, [filename, '--electron-worker'], {env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    const append = bytes => { output = (output + bytes).slice(-1024 * 1024); }; child.stdout.on('data', append); child.stderr.on('data', append);
    childExit = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { append('\nSuper smoke timeout; terminating the isolated fixture Electron process.\n'); child.kill(); }, 60_000);
      child.once('error', error => { clearTimeout(timer); reject(error); }); child.once('exit', (code, signal) => { clearTimeout(timer); resolve({code, signal}); });
    });
    report = JSON.parse(await readFile(path.join(temporary, 'report.json'), 'utf8'));
    assert.equal(childExit.code, 0, output); assert.equal(report.ok, true, report.failure?.message);
  } catch (error) {
    report ??= {}; report.ok = false;
    report.failure ??= {message: error.message, stack: error.stack}; process.exitCode = 1;
  }
  finally {
    try {
      const relative = path.relative(parent, temporary), current = await lstat(temporary);
      assert.ok(relative.startsWith('lsadh-super-ipc-') && !relative.includes(path.sep) && !path.isAbsolute(relative));
      assert.ok(current.isDirectory() && !current.isSymbolicLink() && current.dev === identity.dev && current.ino === identity.ino);
      assert.equal(await realpath(temporary), temporary); await rm(temporary, {recursive: true, force: true}); report.temporaryCleanup = 'removed';
    } catch (error) { report ??= {}; report.ok = false; report.temporaryCleanup = {status: 'failed', path: temporary, message: error.message}; process.exitCode = 1; }
    await writeFile(reportPath, JSON.stringify({...report, childExit}, null, 2) + '\n', {flag: 'wx'}); await writeFile(logPath, output, {flag: 'wx'});
    console.log(`${report.ok ? 'PASS' : 'FAIL'} Super Electron main IPC smoke (${report.checks?.length ?? 0} checks): ${reportPath}`);
    console.log(`Electron log: ${logPath}`);
  }
}

async function worker() {
  const {app, BrowserWindow} = createRequire(import.meta.url)('electron'), temporary = process.env.LSADH_SUPER_SMOKE_TEMP;
  assert.ok(temporary && path.isAbsolute(temporary) && path.basename(temporary).startsWith('lsadh-super-ipc-'));
  const profile = path.join(temporary, 'profile'), rootDirectory = path.join(temporary, '固件 sources'), output = path.join(temporary, 'output');
  app.setPath('userData', profile); app.setPath('sessionData', profile); app.disableHardwareAcceleration();
  const report = {ok: false, startedAt: new Date().toISOString(), runtime: {electron: process.versions.electron, node: process.versions.node, platform: process.platform, arch: process.arch}, checks: [], calls: [], limitations: [
    'Actual Electron main, registered callback capture facade, ServiceRegistry, SuperImageService, LP codec, definition importer and real temporary files; NOT renderer/preload cross-process E2E.',
    'Small synthetic single-block-device LP fixture with raw, CRC-checked Sparse and zero-length source partitions. No hardware, tool executable resolution, drivers or windows.',
    'Space shortage, clock expiry and deterministic progress-triggered cancellation are injected at service boundaries; no claim of physical disk exhaustion or vendor-image/device compatibility.',
    'Fixture inputs and outputs are deleted only after assertions and an exact temporary-directory identity check; the retained report records hashes and result facts, not reusable images.',
  ]};
  let registry, service, realToolRequests = 0, onUpdate = () => {}; const held = new Set();
  try {
    await app.whenReady(); assert.equal(process.type, 'browser');
    const [{registerIpcHandlers}, {ServiceRegistry}, {SuperImageService}, {listActiveCommands}, {sparseFixture}] = await Promise.all([
      import('../desktop/ipc.mjs'), import('../desktop/core/service-registry.mjs'), import('../desktop/core/super-image-service.mjs'), import('../desktop/core/command-runner.mjs'), import('../tests/helpers/super-fixture.mjs'),
    ]);
    const meta = path.join(rootDirectory, 'META'), images = path.join(rootDirectory, 'IMAGES');
    await Promise.all([mkdir(meta, {recursive: true}), mkdir(images, {recursive: true}), mkdir(output)]);
    const system = Buffer.alloc(4096, 0x35), vendor = sparseFixture([{type: 'fill', blocks: 256}, {type: 'zero', blocks: 255}, {type: 'raw', bytes: Buffer.alloc(4096, 0x77)}]);
    const systemPath = path.join(images, 'system.img'), vendorPath = path.join(images, 'vendor.img'), definitionPath = path.join(meta, 'super_def.json');
    const definition = {block_devices: [{name: 'super', size: 8 * MiB, alignment: 4096}], groups: [{name: 'main', maximum_size: 7 * MiB}], partitions: [
      {name: 'system_a', size: 8192, group_name: 'main', path: 'IMAGES/system.img'},
      {name: 'vendor_a', size: 2 * MiB, group_name: 'main', path: 'IMAGES/vendor.img'},
      {name: 'system_b', size: 0, group_name: 'main', path: ''},
    ]};
    const definitionBytes = Buffer.from(JSON.stringify(definition, null, 2));
    await Promise.all([writeFile(systemPath, system, {flag: 'wx'}), writeFile(vendorPath, vendor.bytes, {flag: 'wx'}), writeFile(definitionPath, definitionBytes, {flag: 'wx'})]);
    const expected = {system_a: Buffer.concat([system, Buffer.alloc(4096)]), vendor_a: vendor.raw, system_b: Buffer.alloc(0)}, partitions = Object.keys(expected);
    registry = new ServiceRegistry({toolRoot: path.join(temporary, 'NO-TOOLS')});
    registry.executable = async () => { realToolRequests++; throw new Error('Device tool resolution is forbidden by this offline smoke'); };
    const handlers = new Map(); registerIpcHandlers({ipcMain: {handle(channel, callback) { assert.ok(!handlers.has(channel)); handlers.set(channel, callback); }}, dialog: {showOpenDialog() { throw new Error('No dialogs allowed'); }}, registry, mainWindow: () => null, app, requestQuit() { throw new Error('No quit request expected'); }});
    const originalUpdate = registry.coordinator.update.bind(registry.coordinator);
    registry.coordinator.update = (id, data) => { originalUpdate(id, data); onUpdate(id, data); };
    const allowed = new Set(['super-image:inspect', 'super-image:extract', 'super-image:prepare-build', 'super-image:build', 'super-image:release', 'tasks:list', 'tasks:cancel', 'system:risk-status']);
    const invoke = async (channel, payload = {}) => {
      assert.ok(allowed.has(channel) && handlers.has(channel)); const response = structuredClone(await handlers.get(channel)({}, structuredClone(payload)));
      report.calls.push({channel, ok: response.ok, ...(response.error ? {error: response.error} : {})}); return response;
    };
    const good = response => { assert.equal(response.ok, true, response.error?.message); return response.data; };
    const bad = (response, code) => {
      assert.equal(response.ok, false); if (code) assert.equal(response.error.code, code);
      assert.ok(!('stack' in response.error) && !('cause' in response.error)); assert.deepEqual(JSON.parse(JSON.stringify(response)), response); return response.error;
    };
    const idle = async () => {
      assert.deepEqual(good(await invoke('tasks:list')), []); assert.equal(registry.coordinator.controllers.size, 0); assert.equal(registry.coordinator.inflightRuns.size, 0);
      assert.equal(service?.running.size ?? 0, 0); assert.equal(service?.controllers.size ?? 0, 0); assert.equal(listActiveCommands().length, 0); assert.equal(realToolRequests, 0);
    };
    const check = async (name, fn) => { await fn(); onUpdate = () => {}; await idle(); report.checks.push(name); console.log(`PASS ${name}`); };
    const untrusted = {signal: 'renderer-must-not-control-signals', onProgress: 'renderer-must-not-provide-functions'};
    const prepare = async () => good(await invoke('super-image:prepare-build', {definitionPath, rootDirectory, ...untrusted}));
    const buildArgs = (plan, format = 'raw') => ({planId: plan.planId, planHash: plan.planHash, outputDirectory: output, format, ...untrusted});
    const inspect = async (imagePath, slotNumber = 0) => good(await invoke('super-image:inspect', {imagePath, slotNumber, ...untrusted}));
    const extractArgs = (plan, selected = partitions) => ({inspectionId: plan.inspectionId, inspectionHash: plan.inspectionHash, outputDirectory: output, partitions: selected, ...untrusted});
    const manifest = async result => JSON.parse(await readFile(result.manifestPath, 'utf8'));
    let initial, rawResult, sparseResult;

    await check('prepare is offline, tracked, cancellable and independent of device risk authorization', async () => {
      assert.equal(good(await invoke('system:risk-status')).valid, false);
      const pending = invoke('super-image:prepare-build', {definitionPath, rootDirectory, ...untrusted});
      const [active] = good(await invoke('tasks:list')); assert.equal(active.type, 'firmware-super'); assert.equal(active.deviceKey, 'local:super-image'); assert.equal(active.cancellable, true);
      initial = good(await pending); service = await registry.superImage(); assert.ok(service instanceof SuperImageService); assert.deepEqual([...registry.cache.keys()], ['superImage']);
      assert.equal(initial.canBuild, true); assert.equal(initial.sourceFiles.length, 3); assert.equal(initial.sourceFiles[0].sha256, hash(definitionBytes));
      assert.deepEqual(initial.images.map(row => row.format), ['raw', 'sparse', 'empty']); assert.deepEqual(initial.images.map(row => row.paddingBytes), [4096, 0, 0]);
      for (const row of initial.images) assert.equal(row.partitionSha256, hash(expected[row.partition]));
    });
    await check('raw build publishes verified bytes, all source identities and a complete manifest', async () => {
      rawResult = good(await invoke('super-image:build', buildArgs(initial))); assert.equal(rawResult.status, 'complete'); assert.equal(rawResult.cancelled, false);
      const bytes = await readFile(rawResult.imagePath); assert.equal(bytes.length, 8 * MiB); assert.equal(hash(bytes), rawResult.sha256); assert.equal(rawResult.expandedSha256, rawResult.sha256);
      assert.equal(rawResult.results[0].status, 'completed'); assert.equal(rawResult.results[0].partialPath, null); assert.equal(rawResult.results[0].bytesWritten, bytes.length);
      for (const row of rawResult.partitionVerification) { assert.equal(row.verified, true); assert.equal(row.sha256, hash(expected[row.name])); }
      const saved = await manifest(rawResult); assert.equal(saved.status, 'complete'); assert.equal(saved.sourceFiles.length, 3); assert.equal(saved.results[0].sha256, hash(bytes));
      bad(await invoke('super-image:build', buildArgs(initial)), 'SUPER_IMAGE_TOKEN');
    });
    await check('Sparse build has the exact raw expansion, CRC checkpoint and independently verified partitions', async () => {
      sparseResult = good(await invoke('super-image:build', buildArgs(await prepare(), 'sparse'))); assert.equal(sparseResult.status, 'complete');
      const bytes = await readFile(sparseResult.imagePath); assert.equal(bytes.readUInt32LE(0), 0xed26ff3a); assert.equal(hash(bytes), sparseResult.sha256); assert.ok(bytes.length < rawResult.expandedSize);
      assert.equal(sparseResult.expandedSha256, rawResult.expandedSha256); assert.equal(sparseResult.checksums.checkpointsVerified, 1); assert.notEqual(sparseResult.directory, rawResult.directory);
      assert.equal((await manifest(sparseResult)).format, 'sparse');
    });
    for (const [format, built, slotNumber] of [['raw', rawResult, 0], ['raw', rawResult, 1], ['sparse', sparseResult, 0], ['sparse', sparseResult, 1]]) {
      await check(`${format} slot ${slotNumber} inspection and extraction preserve exact partition bytes, padding and empty partition`, async () => {
        const plan = await inspect(built.imagePath, slotNumber); assert.equal(plan.canExtract, true); assert.equal(plan.selectedSlot, slotNumber); assert.equal(plan.source.format, format);
        assert.deepEqual(plan.partitions.map(row => row.name), partitions); assert.equal(plan.validation.checksumsVerified, true); assert.equal(plan.validation.allSlotsValid, true);
        const result = good(await invoke('super-image:extract', extractArgs(plan))); assert.equal(result.status, 'complete'); assert.equal(result.selectedSlot, slotNumber);
        for (const row of result.results) { assert.equal(row.status, 'completed'); assert.equal(row.bytesWritten, expected[row.name].length); assert.equal(row.sha256, hash(expected[row.name])); assert.deepEqual(await readFile(row.path), expected[row.name]); assert.equal(row.partialPath, null); }
        const saved = await manifest(result); assert.equal(saved.status, 'complete'); assert.equal(saved.selectedSlot, slotNumber); assert.equal(saved.results.length, 3);
        bad(await invoke('super-image:extract', extractArgs(plan)), 'SUPER_IMAGE_TOKEN');
      });
    }
    await check('build digest mismatch, release and expiry cannot reuse a plan token', async () => {
      const plan = await prepare(); bad(await invoke('super-image:build', {...buildArgs(plan), planHash: 'forged'}), 'SUPER_IMAGE_TOKEN');
      assert.equal(good(await invoke('super-image:release', {planId: plan.planId})).released, true); assert.equal(good(await invoke('super-image:release', {planId: plan.planId})).released, false);
      bad(await invoke('super-image:build', buildArgs(plan)), 'SUPER_IMAGE_TOKEN');
      const expiring = await prepare(), original = service.now; service.now = () => expiring.expiresAt;
      try { bad(await invoke('super-image:build', buildArgs(expiring)), 'SUPER_IMAGE_TOKEN'); } finally { service.now = original; }
    });
    await check('extract digest mismatch, release and expiry cannot reuse an inspection token', async () => {
      const plan = await inspect(rawResult.imagePath); bad(await invoke('super-image:extract', {...extractArgs(plan), inspectionHash: 'forged'}), 'SUPER_IMAGE_TOKEN');
      assert.equal(good(await invoke('super-image:release', {inspectionId: plan.inspectionId})).released, true); bad(await invoke('super-image:extract', extractArgs(plan)), 'SUPER_IMAGE_TOKEN');
      const expiring = await inspect(rawResult.imagePath), original = service.now; service.now = () => expiring.expiresAt;
      try { bad(await invoke('super-image:extract', extractArgs(expiring)), 'SUPER_IMAGE_TOKEN'); } finally { service.now = original; }
    });
    await check('changed build source fails before output and preserves publicError.superResult', async () => {
      const plan = await prepare(), before = await readdir(output); await writeFile(systemPath, Buffer.alloc(system.length, 0x36));
      try {
        const error = bad(await invoke('super-image:build', buildArgs(plan)), 'SUPER_IMAGE_SOURCE_CHANGED'), result = error.superResult;
        assert.equal(result.operation, 'build'); assert.equal(result.planId, plan.planId); assert.equal(result.planHash, plan.planHash); assert.equal(result.status, 'failed'); assert.equal(result.cancelled, false);
        assert.equal(result.directory, null); assert.equal(result.results[0].bytesWritten, 0); assert.equal(result.cleanup.status, 'not-created'); assert.deepEqual(await readdir(output), before);
      } finally { await writeFile(systemPath, system); }
    });
    await check('changed extraction source stops before output without altering the original completed build', async () => {
      const copy = path.join(temporary, 'changed-super.img'), bytes = await readFile(rawResult.imagePath); await writeFile(copy, bytes, {flag: 'wx'});
      const plan = await inspect(copy), before = await readdir(output); bytes[bytes.length - 1] ^= 1; await writeFile(copy, bytes);
      const error = bad(await invoke('super-image:extract', extractArgs(plan)), 'SUPER_IMAGE_SOURCE_CHANGED'); assert.equal(error.superResult.inspectionId, plan.inspectionId); assert.equal(error.superResult.directory, null); assert.deepEqual(await readdir(output), before);
      assert.equal(hash(await readFile(rawResult.imagePath)), rawResult.sha256);
    });
    await check('insufficient space rejects both build and extract before creating an output directory', async () => {
      const plan = await prepare(), inspected = await inspect(rawResult.imagePath), before = await readdir(output), original = service.getAvailableBytes; service.getAvailableBytes = async () => 1n;
      try {
        for (const response of [await invoke('super-image:build', buildArgs(plan)), await invoke('super-image:extract', extractArgs(inspected))]) {
          const result = bad(response, 'SUPER_IMAGE_SPACE').superResult; assert.equal(result.status, 'failed'); assert.equal(result.directory, null); assert.equal(result.cleanup.status, 'not-created');
        }
        assert.deepEqual(await readdir(output), before);
      } finally { service.getAvailableBytes = original; }
    });
    await check('coordinator cancellation interrupts inspection and returns no reusable token', async () => {
      let cancelled = false; const before = service.inspections.size;
      onUpdate = (id, data) => { if (!cancelled && data.phase === 'hashing-source') { cancelled = true; registry.coordinator.cancel(id); } };
      bad(await invoke('super-image:inspect', {imagePath: rawResult.imagePath, ...untrusted}), 'SUPER_IMAGE_CANCELLED'); assert.equal(cancelled, true); assert.equal(service.inspections.size, before);
    });
    await check('cancelled build retains a real partial row and incomplete manifest through IPC', async () => {
      const plan = await prepare(); let cancelled = false;
      onUpdate = (id, data) => { if (!cancelled && data.phase === 'building-super') { cancelled = true; registry.coordinator.cancel(id); } };
      const error = bad(await invoke('super-image:build', buildArgs(plan)), 'SUPER_IMAGE_CANCELLED'), result = error.superResult, row = result.results[0];
      assert.equal(cancelled, true); assert.equal(error.name, 'AbortError'); assert.equal(result.status, 'cancelled'); assert.equal(result.cancelled, true); assert.equal(result.imagePath, null); assert.equal(result.cleanup.status, 'retained');
      assert.equal(row.status, 'cancelled'); assert.equal(row.bytesWritten, MiB); assert.equal(row.path, null); assert.equal((await lstat(row.partialPath)).size, row.bytesWritten);
      const saved = await manifest(result); assert.equal(saved.status, 'cancelled'); assert.equal(saved.results[0].bytesWritten, row.bytesWritten); assert.equal(saved.results[0].path, null);
      report.cancelledBuild = {status: result.status, bytesWritten: row.bytesWritten, partialSha256: hash(await readFile(row.partialPath)), manifestStatus: saved.status};
    });
    await check('cancelled extraction keeps completed, partial and pending rows distinct with real files', async () => {
      const plan = await inspect(sparseResult.imagePath, 1); let cancelled = false;
      onUpdate = (id, data) => { if (!cancelled && data.phase === 'extracting-partition' && data.partition === 'vendor_a') { cancelled = true; registry.coordinator.cancel(id); } };
      const error = bad(await invoke('super-image:extract', extractArgs(plan)), 'SUPER_IMAGE_CANCELLED'), result = error.superResult;
      assert.equal(cancelled, true); assert.equal(result.status, 'cancelled'); assert.equal(result.cancelled, true); assert.deepEqual(result.results.map(row => row.status), ['completed', 'cancelled', 'pending']);
      const [completed, partial, pending] = result.results; assert.deepEqual(await readFile(completed.path), expected.system_a); assert.equal(completed.sha256, hash(expected.system_a));
      assert.equal(partial.bytesWritten, MiB); assert.equal((await lstat(partial.partialPath)).size, MiB); assert.deepEqual(await readFile(partial.partialPath), expected.vendor_a.subarray(0, MiB)); assert.equal(partial.path, null);
      assert.equal(pending.bytesWritten, 0); assert.equal(pending.path, null); assert.equal(pending.partialPath, null);
      const saved = await manifest(result); assert.deepEqual(saved.results.map(row => row.status), ['completed', 'cancelled', 'pending']); assert.equal(saved.status, 'cancelled');
      report.cancelledExtraction = {statuses: result.results.map(row => row.status), bytesWritten: result.results.map(row => row.bytesWritten), completedSha256: completed.sha256, partialSha256: hash(await readFile(partial.partialPath)), manifestStatus: saved.status};
    });
    await check('concurrent Super tasks conflict while cancellation waits for the owned local operation', async () => {
      const plan = await prepare(); let entered, release;
      const arrived = new Promise(resolve => { entered = resolve; }), blocked = new Promise(resolve => { release = resolve; }), original = service.getAvailableBytes;
      service.getAvailableBytes = async () => { entered(); await blocked; return 1024n ** 3n; }; held.add(release);
      const pending = invoke('super-image:build', buildArgs(plan));
      try {
        await arrived; const [active] = good(await invoke('tasks:list')); assert.equal(active.type, 'firmware-super'); assert.equal(active.deviceKey, 'local:super-image');
        bad(await invoke('super-image:inspect', {imagePath: rawResult.imagePath}), 'TASK_CONFLICT'); bad(await invoke('super-image:prepare-build', {definitionPath, rootDirectory}), 'TASK_CONFLICT'); bad(await invoke('super-image:build', buildArgs(plan)), 'TASK_CONFLICT');
        good(await invoke('tasks:cancel', {id: active.id})); assert.equal(good(await invoke('tasks:list')).length, 1); assert.equal(service.running.size, 1);
      } finally { release(); held.delete(release); service.getAvailableBytes = original; }
      const error = bad(await pending, 'SUPER_IMAGE_CANCELLED'); assert.equal(error.superResult.directory, null); assert.equal(error.superResult.results[0].bytesWritten, 0);
    });
    await check('registry shutdown waits for cancelled local output and clears all plans, tasks and controllers', async () => {
      const plan = await prepare(); await inspect(rawResult.imagePath); await prepare(); let shutdown;
      onUpdate = (_id, data) => { if (data.phase === 'building-super') shutdown ??= registry.shutdown({taskCleanupMs: 2000}); };
      const error = bad(await invoke('super-image:build', buildArgs(plan)), 'SUPER_IMAGE_CANCELLED'); assert.equal(error.superResult.status, 'cancelled'); assert.equal((await manifest(error.superResult)).status, 'cancelled');
      const stopped = await shutdown; assert.deepEqual(stopped.pendingTasks, []); assert.equal(service.inspections.size, 0); assert.equal(service.plans.size, 0); assert.equal(service.disposed, true); assert.equal(registry.cache.has('superImage'), false);
      assert.equal(BrowserWindow.getAllWindows().length, 0); assert.equal(realToolRequests, 0); assert.equal(listActiveCommands().length, 0);
      assert.deepEqual(await readFile(systemPath), system); assert.deepEqual(await readFile(vendorPath), vendor.bytes); assert.deepEqual(await readFile(definitionPath), definitionBytes);
    });
    report.ok = true; report.realToolRequests = realToolRequests; report.registeredHandlerCount = handlers.size;
    report.fixture = {rootLayout: 'META/super_def.json + IMAGES/{system,vendor}.img', definitionSha256: hash(definitionBytes), sourceRawSha256: hash(system), sourceSparseSha256: hash(vendor.bytes), partitionHashes: Object.fromEntries(partitions.map(name => [name, hash(expected[name])])), rawSuperSha256: rawResult.sha256, sparseSuperSha256: sparseResult.sha256, expandedBytes: rawResult.expandedSize};
  } catch (error) { report.failure = {name: error.name, code: error.code ?? null, message: error.message, stack: error.stack}; console.error(error); }
  finally {
    onUpdate = () => {}; for (const release of held) release();
    if (registry) {
      for (const controller of registry.coordinator.controllers.values()) controller.abort(); await service?.dispose(); await registry.coordinator.waitForRuns({timeoutMs: 2000});
      report.cleanupState = {tasks: registry.coordinator.list().length, controllers: registry.coordinator.controllers.size, inflight: registry.coordinator.inflightRuns.size, serviceRunning: service?.running.size ?? 0, serviceControllers: service?.controllers.size ?? 0, servicePlans: service?.plans.size ?? 0, serviceInspections: service?.inspections.size ?? 0};
    }
    report.realToolRequests = realToolRequests; report.finishedAt = new Date().toISOString(); await writeFile(path.join(temporary, 'report.json'), JSON.stringify(report, null, 2) + '\n'); app.exit(report.ok ? 0 : 1);
  }
}

if (process.versions.electron) worker().catch(error => { console.error(error); createRequire(import.meta.url)('electron').app.exit(1); });
else await launch();
