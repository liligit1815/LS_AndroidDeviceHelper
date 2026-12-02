import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, readFile, writeFile, lstat, realpath, access, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

// Real Electron main + production registered callbacks and ServiceRegistry.
// Capture facade: this is not a renderer/preload cross-process transport test.
// Every device read/write is an injected fixture. No ADB executable may resolve.
const filename = fileURLToPath(import.meta.url), repository = path.resolve(path.dirname(filename), '..');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function launch() {
  const parent = await realpath(os.tmpdir()), temporary = await mkdtemp(path.join(parent, 'lsadh-partition-write-ipc-')), identity = await lstat(temporary);
  const validation = path.join(repository, 'external', 'validation'); await mkdir(validation, {recursive: true});
  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const reportPath = path.join(validation, `adb-partition-write-ipc-${runId}.json`), logPath = path.join(validation, `adb-partition-write-ipc-${runId}.log`);
  let output = '', report, childExit;
  try {
    await Promise.all(['profile', 'images', 'tools'].map(name => mkdir(path.join(temporary, name))));
    const electron = path.join(repository, 'node_modules', 'electron'), executableName = (await readFile(path.join(electron, 'path.txt'), 'utf8')).trim();
    assert.equal(path.basename(executableName), executableName);
    const executable = path.join(electron, 'dist', executableName); await access(executable);
    const env = {...process.env, LSADH_PARTITION_WRITE_SMOKE_TEMP: temporary}; delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(executable, [filename, '--electron-worker'], {env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    const append = bytes => { output = (output + bytes).slice(-1024 * 1024); }; child.stdout.on('data', append); child.stderr.on('data', append);
    childExit = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { append('\nSmoke timeout: terminate isolated Electron fixture process.\n'); child.kill(); }, 45_000);
      child.once('error', error => { clearTimeout(timer); reject(error); }); child.once('exit', (code, signal) => { clearTimeout(timer); resolve({code, signal}); });
    });
    report = JSON.parse(await readFile(path.join(temporary, 'report.json'), 'utf8'));
    assert.equal(childExit.code, 0, output); assert.equal(report.ok, true, report.failure?.message);
  } catch (error) { report ??= {}; report.ok = false; report.failure ??= {message: error.message, stack: error.stack}; process.exitCode = 1; }
  finally {
    try {
      const relative = path.relative(parent, temporary), current = await lstat(temporary);
      assert.ok(path.isAbsolute(temporary) && relative.startsWith('lsadh-partition-write-ipc-') && !relative.includes(path.sep) && !path.isAbsolute(relative));
      assert.ok(current.isDirectory() && !current.isSymbolicLink() && current.dev === identity.dev && current.ino === identity.ino); assert.equal(await realpath(temporary), temporary);
      await rm(temporary, {recursive: true, force: true}); report.temporaryCleanup = 'removed';
    } catch (error) { report ??= {}; report.ok = false; report.temporaryCleanup = {status: 'failed', path: temporary, message: error.message}; process.exitCode = 1; }
    await writeFile(reportPath, JSON.stringify({...report, childExit}, null, 2) + '\n', {flag: 'wx'}); await writeFile(logPath, output, {flag: 'wx'});
    console.log(`${report.ok ? 'PASS' : 'FAIL'} ADB partition write Electron main IPC smoke: ${reportPath}`); console.log(`Electron log: ${logPath}`);
  }
}

async function worker() {
  const {app, BrowserWindow} = createRequire(import.meta.url)('electron'), temporary = process.env.LSADH_PARTITION_WRITE_SMOKE_TEMP;
  assert.ok(temporary && path.isAbsolute(temporary) && path.basename(temporary).startsWith('lsadh-partition-write-ipc-'));
  const profile = path.join(temporary, 'profile'); app.setPath('userData', profile); app.setPath('sessionData', profile); app.disableHardwareAcceleration();
  const report = {ok: false, startedAt: new Date().toISOString(), runtime: {electron: process.versions.electron, node: process.versions.node, platform: process.platform, arch: process.arch}, checks: [], calls: [], simulatedWrites: [], limitations: [
    'Real Electron main process, production registered callbacks, ServiceRegistry and actual partition scanner/parser/writer; capture facade does not exercise renderer/preload cross-process transport.',
    'All ADB reads, push, staging and target writes are simulated. No actual device tools, device connections, drivers or windows are used.',
    'Risk confirmation exists only as a synthetic fixture inside this disposable isolated Electron profile; it is not a user consent record.',
  ]};
  let registry, service, reads = 0, realToolRequests = 0; const held = new Set();
  try {
    await app.whenReady(); assert.equal(process.type, 'browser');
    const [{registerIpcHandlers}, {ServiceRegistry}, {AdbService}, {AdbPartitionWriteService}, {RISK_TEXT}, {listActiveCommands}] = await Promise.all([
      import('../desktop/ipc.mjs'), import('../desktop/core/service-registry.mjs'), import('../desktop/core/adb-service.mjs'), import('../desktop/core/adb-partition-write-service.mjs'), import('../shared/first-run.js'), import('../desktop/core/command-runner.mjs'),
    ]);
    registry = new ServiceRegistry({toolRoot: path.join(temporary, 'tools'), backupJournalPath: path.join(profile, 'backups.json')});
    registry.executable = async () => { realToolRequests++; throw new Error('Real device tools forbidden in this smoke'); };
    const handlers = new Map();
    registerIpcHandlers({ipcMain: {handle(channel, callback) { assert.ok(!handlers.has(channel)); handlers.set(channel, callback); }}, dialog: {showOpenDialog() { throw new Error('No dialogs allowed'); }}, registry, mainWindow: () => null, app, requestQuit() { throw new Error('Unexpected quit'); }});
    const allowed = new Set(['partitions:scan', 'partitions:inspect-write', 'partitions:write', 'partitions:release-write', 'tasks:list', 'tasks:cancel', 'system:risk-status', 'system:confirm-risk', 'system:clear-risk']);
    const invoke = async (channel, payload = {}) => {
      assert.ok(allowed.has(channel) && handlers.has(channel)); const response = structuredClone(await handlers.get(channel)({}, structuredClone(payload)));
      report.calls.push({channel, ok: response.ok, ...(response.error ? {error: response.error} : {})}); return response;
    };
    const good = response => { assert.equal(response.ok, true, response.error?.message); return response.data; };
    const bad = (response, code) => { assert.equal(response.ok, false); if (code) assert.equal(response.error.code, code); assert.ok(!('stack' in response.error) && !('cause' in response.error)); assert.deepEqual(JSON.parse(JSON.stringify(response)), response); return response.error; };
    const idle = async () => { assert.deepEqual(good(await invoke('tasks:list')), []); assert.equal(registry.coordinator.controllers.size, 0); assert.equal(registry.coordinator.inflightRuns.size, 0); assert.equal(service?.running.size ?? 0, 0); };
    const check = async (name, fn) => { await fn(); await idle(); report.checks.push(name); console.log(`PASS ${name}`); };
    const imagePath = path.join(temporary, 'images', 'raw.img'), image = Buffer.from('independent-ipc-fixture-raw-image'); await writeFile(imagePath, image, {flag: 'wx'});
    const state = {accessMode: 'su', adbState: 'device', bootId: '12345678-1234-1234-1234-123456789abc', bootSerial: 'BOOT-A', firstName: 'boot_a'};
    const protocol = () => ['LSADH_PARTITIONS_V2', 'I', state.accessMode, '0', 'HARDWARE-A', state.bootSerial, state.bootId, 'ipc_fixture_device', 'vendor/ipc/build', '_a', 'N', 'mnt:[100]', 'mnt:[1]',
      'T', 'sda', '8:0', '/sys/devices/platform/test/block/sda', '', '', '', '', '',
      ...[1, 2, 3].flatMap(i => ['T', `sda${i}`, `8:${i}`, `/sys/devices/platform/test/block/sda/sda${i}`, '', '', 'sda', '', '']),
      ...[state.firstName, 'vendor_boot_a', 'dtbo_a'].flatMap((name, i) => ['P', name, `/dev/block/by-name/${name}`, `/dev/block/sda${i + 1}`, `8:${i + 1}`, `/sys/devices/platform/test/block/sda/sda${i + 1}`, '8', '4096', '512', '']), 'E', ''].join('\0');
    await check('risk gate prevents scan, inspection and write before any tool lookup', async () => {
      assert.equal(good(await invoke('system:risk-status')).valid, false);
      for (const channel of ['partitions:scan', 'partitions:inspect-write', 'partitions:write']) bad(await invoke(channel, {serial: 'SMOKE-A', accessMode: 'su'}), 'RISK_CONFIRMATION_REQUIRED');
      assert.equal(realToolRequests, 0); assert.equal(registry.cache.size, 0);
      good(await invoke('system:confirm-risk', {acknowledged: true, phrase: RISK_TEXT}));
    });
    const pushed = new Map();
    const adb = new AdbService({executable: path.join(temporary, 'tools', 'DO-NOT-EXECUTE-adb.exe'), manageServerLogs: false, serverProbe: async () => ({running: false, adb: false, protocol: null}), runner: async (executable, args) => {
      assert.equal(executable, path.join(temporary, 'tools', 'DO-NOT-EXECUTE-adb.exe')); reads++;
      if (args.join(' ') === 'devices -l') return {exitCode: 0, stdout: `List of devices attached\nSMOKE-A ${state.adbState} product:fixture model:fixture device:fixture transport_id:1\n`, stderr: ''};
      assert.deepEqual(args.slice(0, 2), ['-s', 'SMOKE-A']);
      if (args[2] === 'push') { assert.equal(args[3], imagePath); pushed.set(args[4], await readFile(args[3])); return {exitCode: 0, stdout: '1 file pushed.\n', stderr: ''}; }
      assert.ok(['shell', 'exec-out'].includes(args[2])); const script = args[3];
      if (script.includes('LSADH_PARTITIONS_V2')) { assert.equal(args[2], 'shell'); return {exitCode: 0, stdout: protocol(), stderr: ''}; }
      if (script.includes('LSADH_SWAPS_V1')) return {exitCode: 0, stdout: state.swapOutput ?? 'LSADH_SWAPS_V1\0H\0E\0', stderr: ''};
      assert.equal(args[2], 'exec-out');
      if (script.includes('LSADH_STAGE_V1')) { const nonce = script.match(/lsadh-partition-write-([a-f\d-]{36})/)[1]; return {exitCode: 0, stdout: `LSADH_STAGE_V1 ${nonce} 1:123\n`, stderr: ''}; }
      if (script.includes('LSADH_CLEANED_V1')) return {exitCode: 0, stdout: 'LSADH_CLEANED_V1\n', stderr: ''};
      throw new Error('Unexpected fixture device command');
    }});
    registry.cache.set('adb', adb); service = await registry.partitionWrites(); assert.ok(service instanceof AdbPartitionWriteService);
    let writeBehavior = async call => call.success;
    service.runner = async (executable, args, options) => {
      assert.equal(executable, adb.executable); assert.deepEqual(args.slice(0, 3), ['-s', 'SMOKE-A', 'exec-out']); assert.deepEqual(options, {mutation: true});
      const script = args[3], prefix = script.match(/LSADH_WRITE_V1 [a-f\d-]{36}/)[0], bytes = Number(script.match(/STARTED (\d+)/)[1]), source = [...pushed.keys()].find(file => script.includes(file));
      const expected = script.includes('dd if=/dev/zero of=/proc/self/fd/3') ? hash(Buffer.alloc(bytes)) : hash(pushed.get(source));
      const tasks = registry.coordinator.list(); assert.equal(tasks.length, 1); assert.equal(tasks[0].type, 'adb-partitions-write'); assert.equal(tasks[0].deviceKey, 'SMOKE-A'); assert.equal(tasks[0].cancellable, true);
      assert.equal(tasks[0].progress.plannedBytes, bytes); assert.equal(tasks[0].progress.bytes, undefined);
      report.simulatedWrites.push({prefix, bytes, accessMode: state.accessMode, taskId: tasks[0].id});
      return writeBehavior({prefix, bytes, index: report.simulatedWrites.length, success: {exitCode: 0, stdout: `${prefix} PRECHECK\n${prefix} STARTED ${bytes}\n${prefix} VERIFIED ${bytes} ${expected}\n`, stderr: ''}});
    };
    const scan = async () => good(await invoke('partitions:scan', {serial: 'SMOKE-A', accessMode: state.accessMode}));
    const inspect = async (extra = {}) => { const snapshot = await scan(); return good(await invoke('partitions:inspect-write', {serial: 'SMOKE-A', accessMode: state.accessMode, items: snapshot.partitions.map(partition => ({partitionId: partition.id, action: 'write', imagePath})), ...extra})); };
    const execution = (plan, extra = {}) => ({serial: plan.serial, accessMode: plan.accessMode, inspectionId: plan.inspectionId, inspectionHash: plan.inspectionHash, confirmed: true, ...extra});
    await check('actual registry scanner and writer bind source hashes, target IDs and protected partitions', async () => {
      state.firstName = 'persist'; const plan = await inspect(); assert.equal(plan.canExecute, false); assert.ok(plan.items.some(item => item.protected));
      bad(await invoke('partitions:write', execution(plan)), 'ADB_PARTITION_WRITE_CONFIRMATION'); assert.equal(report.simulatedWrites.length, 0); state.firstName = 'boot_a';
    });
    await check('active or unverifiable swap blocks inspection and a newly active swap invalidates execution', async () => {
      const snapshot = await scan(), items = snapshot.partitions.map(partition => ({partitionId: partition.id, action: 'write', imagePath}));
      const activeSwap = ['LSADH_SWAPS_V1', 'H', 'P', '/dev/block/sda1', '/dev/block/sda1', '8:1', '4', '0', '-2', 'E', ''].join('\0');
      for (const [output, code] of [[activeSwap, 'ADB_PARTITION_WRITE_ACTIVE_SWAP'], ['LSADH_SWAPS_V1\0H\0', 'ADB_PARTITION_WRITE_SWAP_UNKNOWN']]) {
        state.swapOutput = output;
        bad(await invoke('partitions:inspect-write', {serial: 'SMOKE-A', accessMode: 'su', items}), code);
        assert.equal(report.simulatedWrites.length, 0);
      }
      delete state.swapOutput;
      const plan = await inspect(); state.swapOutput = activeSwap;
      const error = bad(await invoke('partitions:write', execution(plan)), 'ADB_PARTITION_WRITE_ACTIVE_SWAP');
      assert.equal(error.writeResult.completed, 0); assert.ok(error.writeResult.results.every(row => !row.commandSent));
      assert.equal(report.simulatedWrites.length, 0); delete state.swapOutput;
    });
    await check('wrong serial, access, digest and missing confirmation cannot invoke any device write', async () => {
      const plan = await inspect(), before = reads;
      for (const extra of [{serial: 'SMOKE-B'}, {accessMode: 'recovery'}, {inspectionHash: 'forged'}, {confirmed: false}]) bad(await invoke('partitions:write', execution(plan, extra)), 'ADB_PARTITION_WRITE_CONFIRMATION');
      assert.equal(reads, before); assert.equal(report.simulatedWrites.length, 0);
      registry.coordinator.start({id: 'sentinel', deviceKey: 'SMOKE-A', type: 'adb-files-read'});
      try {
        bad(await invoke('partitions:write', execution(plan)), 'TASK_CONFLICT');
        bad(await invoke('partitions:write', execution(plan, {serial: 'SMOKE-B'})), 'ADB_PARTITION_WRITE_CONFIRMATION');
        assert.deepEqual(registry.coordinator.list().map(task => task.id), ['sentinel']); assert.equal(reads, before);
      } finally { registry.coordinator.finish('sentinel'); }
    });
    await check('successful raw writes consume one confirmation and retain verified outcomes through IPC', async () => {
      const plan = await inspect(), before = report.simulatedWrites.length;
      assert.ok(plan.items.every(item => item.image.sha256 === hash(image)));
      const result = good(await invoke('partitions:write', execution(plan, {signal: 'renderer-cannot-inject-signal', onProgress: 'renderer-cannot-inject-callback'})));
      assert.equal(result.completed, 3); assert.equal(result.status, 'success'); assert.equal(result.cancelled, false); assert.equal(result.cleanup.status, 'cleaned');
      assert.ok(result.results.every(row => row.status === 'success' && row.verified)); assert.equal(report.simulatedWrites.length - before, 3);
      bad(await invoke('partitions:write', execution(plan)), 'ADB_PARTITION_WRITE_TOKEN');
    });
    await check('partial uncertain result survives public error serialization and prevents remaining commands', async () => {
      const plan = await inspect(), before = report.simulatedWrites.length;
      writeBehavior = async call => call.index - before === 2 ? {exitCode: null, stdout: `${call.prefix} PRECHECK\n${call.prefix} STARTED ${call.bytes}\n`, stderr: 'simulated transport loss'} : call.success;
      const error = bad(await invoke('partitions:write', execution(plan)), 'ADB_PARTITION_WRITE_VERIFY_FAILED');
      assert.equal(error.writeResult.inspectionId, plan.inspectionId); assert.equal(error.writeResult.inspectionHash, plan.inspectionHash); assert.equal(error.writeResult.serial, 'SMOKE-A'); assert.equal(error.writeResult.accessMode, 'su');
      assert.equal(error.writeResult.completed, 1); assert.equal(error.writeResult.cancelled, false); assert.deepEqual(error.writeResult.results.map(row => row.status), ['success', 'uncertain', 'skipped']); assert.equal(report.simulatedWrites.length - before, 2);
      writeBehavior = async call => call.success;
    });
    await check('task cancellation waits for the current write, reports its success and skips later items', async () => {
      const plan = await inspect(), before = report.simulatedWrites.length; let entered, release;
      const arrived = new Promise(resolve => { entered = resolve; }), blocked = new Promise(resolve => { release = resolve; }); held.add(release);
      writeBehavior = async call => { entered(); await blocked; return call.success; };
      const pending = invoke('partitions:write', execution(plan)); let settled = false; pending.finally(() => { settled = true; });
      try {
        await arrived; const [active] = good(await invoke('tasks:list')); good(await invoke('tasks:cancel', {id: active.id})); await new Promise(resolve => setImmediate(resolve));
        assert.equal(settled, false); const [waiting] = good(await invoke('tasks:list')); assert.equal(waiting.progress.phase, 'waiting-for-current-step'); assert.equal(waiting.id, active.id);
        const pauseDepth = registry.coordinator.pauseDepth;
        await assert.rejects(registry.shutdown({graceMs: 1, forceMs: 1}), {code: 'ACTIVE_DEVICE_WRITE'});
        assert.equal(registry.coordinator.pauseDepth, pauseDepth); assert.equal(registry.coordinator.acceptingTasks, true);
        assert.equal(service.disposed, false); assert.equal((await registry.partitions()).disposed, false);
        assert.equal(registry.coordinator.list()[0].id, active.id); assert.equal(settled, false);
        bad(await invoke('partitions:scan', {serial: 'SMOKE-A', accessMode: 'su'}), 'TASK_CONFLICT'); bad(await invoke('partitions:write', execution(plan)), 'TASK_CONFLICT');
      } finally { release(); held.delete(release); }
      const error = bad(await pending, 'ADB_PARTITION_WRITE_CANCELLED'); assert.equal(error.writeResult.cancelled, true); assert.equal(error.writeResult.completed, 1); assert.deepEqual(error.writeResult.results.map(row => row.status), ['success', 'skipped', 'skipped']); assert.equal(error.writeResult.cleanup.status, 'cleaned'); assert.equal(report.simulatedWrites.length - before, 1);
      writeBehavior = async call => call.success;
    });
    await check('changed local bytes and expired confirmation stop before the first write with clean task state', async () => {
      const plan = await inspect(), before = report.simulatedWrites.length;
      await writeFile(imagePath, Buffer.alloc(image.length, 0x66));
      const error = bad(await invoke('partitions:write', execution(plan)), 'ADB_PARTITION_WRITE_IMAGE_CHANGED');
      assert.equal(error.writeResult.completed, 0); assert.ok(error.writeResult.results.every(row => row.status === 'skipped' && !row.commandSent));
      assert.equal(report.simulatedWrites.length, before); await writeFile(imagePath, image);
      const expired = await inspect(), now = service.now;
      service.now = () => expired.expiresAt + 1;
      try { bad(await invoke('partitions:write', execution(expired)), 'ADB_PARTITION_WRITE_TOKEN'); } finally { service.now = now; }
      assert.equal(report.simulatedWrites.length, before);
    });
    await check('pre-write rejection is failed while a transport loss without STARTED stays explicitly uncertain', async () => {
      for (const mode of ['precheck', 'transport']) {
        const plan = await inspect(), before = report.simulatedWrites.length;
        writeBehavior = async call => mode === 'precheck' ? {exitCode: 73, stdout: `${call.prefix} PRECHECK\n`, stderr: 'simulated target gate'} : {exitCode: null, stdout: '', stderr: 'simulated transport loss'};
        const error = bad(await invoke('partitions:write', execution(plan)), 'ADB_PARTITION_WRITE_VERIFY_FAILED');
        assert.equal(error.writeResult.results[0].status, mode === 'precheck' ? 'failed' : 'uncertain');
        assert.equal(error.writeResult.results[0].writeStarted, mode === 'precheck' ? false : null);
        assert.ok(error.writeResult.results.slice(1).every(row => row.status === 'skipped' && !row.commandSent));
        assert.equal(report.simulatedWrites.length - before, 1);
      }
      writeBehavior = async call => call.success;
    });
    await check('Recovery requires discovered recovery state and full erase is explicit zero-fill', async () => {
      state.accessMode = 'recovery'; state.adbState = 'recovery'; const snapshot = await scan();
      const plan = await inspect({items: [{partitionId: snapshot.partitions[0].id, action: 'erase'}]});
      const result = good(await invoke('partitions:write', execution(plan))); assert.equal(result.results[0].bytes, 4096); assert.equal(result.results[0].sha256, hash(Buffer.alloc(4096))); assert.equal(result.results[0].action, 'erase');
      const second = await inspect(); state.adbState = 'device'; const before = report.simulatedWrites.length;
      const error = bad(await invoke('partitions:write', execution(second))); assert.equal(error.writeResult.completed, 0); assert.equal(report.simulatedWrites.length, before);
      state.accessMode = 'su'; state.adbState = 'device';
    });
    await check('release and service disposal invalidate outstanding confirmations without leaks', async () => {
      const plan = await inspect(); good(await invoke('partitions:release-write', {inspectionId: plan.inspectionId})); bad(await invoke('partitions:write', execution(plan)), 'ADB_PARTITION_WRITE_TOKEN');
      const pending = await inspect(); await service.dispose(); assert.equal(service.inspections.size, 0); bad(await invoke('partitions:write', execution(pending)), 'ADB_PARTITION_WRITE_TOKEN');
      good(await invoke('system:clear-risk')); assert.equal(good(await invoke('system:risk-status')).valid, false); assert.equal(realToolRequests, 0); assert.equal(listActiveCommands().length, 0); assert.equal(BrowserWindow.getAllWindows().length, 0); assert.deepEqual(await readFile(imagePath), image);
      const shutdown = await registry.shutdown(); assert.deepEqual(shutdown.remaining, []); assert.deepEqual(shutdown.pendingTasks, []);
    });
    report.ok = true; report.realToolRequests = realToolRequests; report.simulatedReadCount = reads; report.registeredHandlerCount = handlers.size;
  } catch (error) { report.failure = {name: error.name, code: error.code ?? null, message: error.message, stack: error.stack}; console.error(error); }
  finally {
    for (const release of held) release();
    if (registry) { for (const controller of registry.coordinator.controllers.values()) controller.abort(); await registry.coordinator.waitForRuns({timeoutMs: 2000}); report.cleanupState = {tasks: registry.coordinator.list().length, controllers: registry.coordinator.controllers.size, inflight: registry.coordinator.inflightRuns.size}; }
    report.finishedAt = new Date().toISOString(); await writeFile(path.join(temporary, 'report.json'), JSON.stringify(report, null, 2) + '\n'); app.exit(report.ok ? 0 : 1);
  }
}

if (process.versions.electron) worker().catch(error => { console.error(error); createRequire(import.meta.url)('electron').app.exit(1); });
else await launch();
