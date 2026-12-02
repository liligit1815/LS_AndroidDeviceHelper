import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, readFile, writeFile, readdir, lstat, realpath, access, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

// Actual Electron main + production registration/registry/services; only device
// transports are simulated. This is not renderer/preload cross-process E2E.
const filename = fileURLToPath(import.meta.url), repository = path.resolve(path.dirname(filename), '..');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function launch() {
  const parent = await realpath(os.tmpdir()), temporary = await mkdtemp(path.join(parent, 'lsadh-gpt-ipc-')), identity = await lstat(temporary);
  const validation = path.join(repository, 'external', 'validation'); await mkdir(validation, {recursive: true});
  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const reportPath = path.join(validation, `adb-gpt-ipc-${runId}.json`), logPath = path.join(validation, `adb-gpt-ipc-${runId}.log`);
  let output = '', report, childExit;
  try {
    await Promise.all(['profile', 'outputs', 'tools'].map(name => mkdir(path.join(temporary, name))));
    const electron = path.join(repository, 'node_modules', 'electron'), executableName = (await readFile(path.join(electron, 'path.txt'), 'utf8')).trim();
    assert.equal(path.basename(executableName), executableName);
    const executable = path.join(electron, 'dist', executableName); await access(executable);
    const env = {...process.env, LSADH_GPT_SMOKE_TEMP: temporary}; delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(executable, [filename, '--electron-worker'], {env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    const append = bytes => { output = (output + bytes).slice(-1024 * 1024); }; child.stdout.on('data', append); child.stderr.on('data', append);
    childExit = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { append('\nSmoke timeout: terminate owned Electron fixture process.\n'); child.kill(); }, 45_000);
      child.once('error', error => { clearTimeout(timer); reject(error); }); child.once('exit', (code, signal) => { clearTimeout(timer); resolve({code, signal}); });
    });
    report = JSON.parse(await readFile(path.join(temporary, 'report.json'), 'utf8'));
    assert.equal(childExit.code, 0, output); assert.equal(report.ok, true, report.failure?.message);
  } catch (error) { report ??= {}; report.ok = false; report.failure ??= {message: error.message, stack: error.stack}; process.exitCode = 1; }
  finally {
    try {
      const relative = path.relative(parent, temporary), current = await lstat(temporary);
      assert.ok(path.isAbsolute(temporary) && relative.startsWith('lsadh-gpt-ipc-') && !relative.includes(path.sep) && !path.isAbsolute(relative));
      assert.ok(current.isDirectory() && !current.isSymbolicLink() && current.dev === identity.dev && current.ino === identity.ino); assert.equal(await realpath(temporary), temporary);
      await rm(temporary, {recursive: true, force: true}); report.temporaryCleanup = 'removed';
    } catch (error) { report ??= {}; report.ok = false; report.temporaryCleanup = {status: 'failed', path: temporary, message: error.message}; process.exitCode = 1; }
    await writeFile(reportPath, JSON.stringify({...report, childExit}, null, 2) + '\n', {flag: 'wx'}); await writeFile(logPath, output, {flag: 'wx'});
    console.log(`${report.ok ? 'PASS' : 'FAIL'} ADB GPT / Rawprogram Electron main IPC smoke: ${reportPath}`); console.log(`Electron log: ${logPath}`);
  }
}

async function worker() {
  const {app, BrowserWindow} = createRequire(import.meta.url)('electron'), temporary = process.env.LSADH_GPT_SMOKE_TEMP;
  assert.ok(temporary && path.isAbsolute(temporary) && path.basename(temporary).startsWith('lsadh-gpt-ipc-'));
  const profile = path.join(temporary, 'profile'); app.setPath('userData', profile); app.setPath('sessionData', profile); app.disableHardwareAcceleration();
  const report = {ok: false, startedAt: new Date().toISOString(), runtime: {electron: process.versions.electron, node: process.versions.node, platform: process.platform, arch: process.arch}, checks: [], calls: [], limitations: [
    'Real Electron main process with production registered callbacks, ServiceRegistry, AdbService parser, partition backup, GPT service and binary CRC parser. Capture facade is not renderer/preload cross-process E2E.',
    'Every device response, GPT binary range and raw partition transfer is a fixture. Zero actual device tools, phones, drivers, windows or device writes.',
    'Synthetic risk confirmation only exists in the disposable isolated profile and is not user consent for hardware access.',
  ]};
  let registry, partitions, gpt, realToolRequests = 0, reads = 0, ranges = 0, transfers = 0; const releases = new Set();
  try {
    await app.whenReady(); assert.equal(process.type, 'browser');
    const [{registerIpcHandlers}, {ServiceRegistry}, {AdbService}, {AdbGptService}, {makeGpt}, {RISK_TEXT}, {listActiveCommands}] = await Promise.all([
      import('../desktop/ipc.mjs'), import('../desktop/core/service-registry.mjs'), import('../desktop/core/adb-service.mjs'), import('../desktop/core/adb-gpt-service.mjs'), import('../tests/core/adb-gpt-fixture.mjs'), import('../shared/first-run.js'), import('../desktop/core/command-runner.mjs'),
    ]);
    registry = new ServiceRegistry({toolRoot: path.join(temporary, 'tools'), backupJournalPath: path.join(profile, 'backups.json')});
    registry.executable = async () => { realToolRequests++; throw new Error('Actual device executable forbidden'); };
    const handlers = new Map();
    registerIpcHandlers({ipcMain: {handle(channel, callback) { assert.ok(!handlers.has(channel)); handlers.set(channel, callback); }}, dialog: {showOpenDialog() { throw new Error('Dialogs forbidden'); }}, registry, mainWindow: () => null, app, requestQuit() { throw new Error('Unexpected quit'); }});
    const allowed = new Set(['gpt:scan', 'gpt:backup', 'gpt:release', 'partitions:scan', 'partitions:inspect-backup', 'partitions:backup', 'partitions:release', 'tasks:list', 'tasks:cancel', 'system:risk-status', 'system:confirm-risk', 'system:clear-risk']);
    const invoke = async (channel, payload = {}) => {
      assert.ok(allowed.has(channel) && handlers.has(channel)); const response = structuredClone(await handlers.get(channel)({}, structuredClone(payload)));
      report.calls.push({channel, ok: response.ok, ...(response.error ? {code: response.error.code} : {})}); return response;
    };
    const good = response => { assert.equal(response.ok, true, response.error?.message); return response.data; };
    const bad = (response, code) => { assert.equal(response.ok, false); if (code) assert.equal(response.error.code, code); assert.ok(!('stack' in response.error) && !('cause' in response.error)); assert.deepEqual(JSON.parse(JSON.stringify(response)), response); return response.error; };
    const idle = async () => { assert.deepEqual(good(await invoke('tasks:list')), []); assert.equal(registry.coordinator.controllers.size, 0); assert.equal(registry.coordinator.inflightRuns.size, 0); assert.equal(partitions?.running.size ?? 0, 0); assert.equal(gpt?.running.size ?? 0, 0); };
    const check = async (name, fn) => { await fn(); await idle(); report.checks.push(name); console.log(`PASS ${name}`); };
    await check('risk gate rejects all physical GPT and backup access before resolving tools', async () => {
      assert.equal(good(await invoke('system:risk-status')).valid, false);
      for (const channel of ['gpt:scan', 'gpt:backup', 'partitions:scan', 'partitions:backup']) bad(await invoke(channel, {serial: 'GPT-IPC', accessMode: 'su'}), 'RISK_CONFIRMATION_REQUIRED');
      assert.equal(realToolRequests, 0); assert.equal(registry.cache.size, 0); good(await invoke('system:confirm-risk', {acknowledged: true, phrase: RISK_TEXT}));
    });
    const fixture = makeGpt(), devicePath = '/sys/devices/platform/ufs/host0/target0:0:0/0:0:0:7', sysfsPath = `${devicePath}/block/sda`;
    const state = {accessMode: 'su', adbState: 'device', bootId: '12345678-1234-1234-1234-123456789abc', extraDm: false, corrupt: false, unknownLun: false};
    const identityFields = () => [state.accessMode, '0', 'GPT-IPC-HARDWARE', 'GPT-IPC-BOOT', state.bootId, 'gpt-ipc-fixture', 'vendor/gpt/ipc', '_a'];
    const baseProtocol = () => ['LSADH_PARTITIONS_V2', 'I', ...identityFields(), 'N', 'mnt:[100]', 'mnt:[1]',
      'T', 'sda', '8:0', sysfsPath, '', '', '', '', '',
      ...fixture.records.flatMap((row, index) => ['T', `sda${index + 1}`, `8:${index + 1}`, `${sysfsPath}/sda${index + 1}`, '', '', 'sda', '', '']),
      ...(state.extraDm ? ['T', 'dm-0', '253:0', '/sys/devices/virtual/block/dm-0', '', '', '', '', ''] : []),
      ...fixture.records.flatMap((row, index) => ['P', row.name, `/dev/block/by-name/${row.name}`, `/dev/block/sda${index + 1}`, `8:${index + 1}`, `${sysfsPath}/sda${index + 1}`, String(row.sectorCount), String(row.sectorCount * 512), '512', '']),
      ...(state.extraDm ? ['P', 'logical_a', '/dev/block/by-name/logical_a', '/dev/block/dm-0', 'fd:0', '/sys/devices/virtual/block/dm-0', '8', '4096', '512', ''] : []), 'E', ''].join('\0');
    const inventoryProtocol = () => ['LSADH_GPT_DISKS_V1', 'D', 'sda', '8:0', sysfsPath, String(fixture.full.length / 512), String(fixture.full.length), '512', '512', devicePath, state.unknownLun ? '' : '0:0:0:7',
      ...fixture.records.flatMap((row, index) => ['P', 'sda', `sda${index + 1}`, `8:${index + 1}`, `${sysfsPath}/sda${index + 1}`, String(index + 1), String(row.firstLba), String(row.sectorCount)]), 'E', ''].join('\0');
    const adb = new AdbService({executable: path.join(temporary, 'tools', 'FORBIDDEN-ADB.exe'), manageServerLogs: false, serverProbe: async () => ({running: false, adb: false, protocol: null}), runner: async (_executable, args) => {
      reads++;
      if (args.join(' ') === 'devices -l') return {exitCode: 0, stdout: `List of devices attached\nGPT-IPC ${state.adbState} product:fixture model:fixture device:fixture\n`, stderr: ''};
      assert.deepEqual(args.slice(0, 2), ['-s', 'GPT-IPC']); assert.ok(['shell', 'exec-out'].includes(args[2]));
      if (args[3].includes('LSADH_PARTITIONS_V2')) return {exitCode: 0, stdout: baseProtocol(), stderr: ''};
      assert.ok(args[3].includes('LSADH_GPT_DISKS_V1')); return {exitCode: 0, stdout: inventoryProtocol(), stderr: ''};
    }});
    registry.cache.set('adb', adb); partitions = await registry.partitions(); assert.equal(registry.cache.has('gpt'), false);
    gpt = await registry.gpt(); assert.ok(gpt instanceof AdbGptService); assert.equal(gpt.partitions, partitions);
    gpt.rangeReader = async ({serial, accessMode, startLba, sectorCount, signal}) => {
      assert.equal(serial, 'GPT-IPC'); assert.equal(accessMode, state.accessMode); assert.equal(signal?.aborted, false);
      const [task] = registry.coordinator.list(); assert.equal(task.deviceKey, 'GPT-IPC'); assert.equal(task.type, 'adb-partitions-read');
      ranges++; const bytes = Buffer.from(fixture.full.subarray(startLba * 512, (startLba + sectorCount) * 512));
      if (state.corrupt && startLba === 0 && bytes.length >= 1024) bytes[512 + 56] ^= 1;
      return bytes;
    };
    let transferBehavior = async ({destination, partition}) => writeFile(destination, Buffer.alloc(partition.size, 0xa5), {flag: 'wx'});
    partitions.transfer = async input => { transfers++; assert.equal(input.serial, 'GPT-IPC'); const [task] = registry.coordinator.list(); assert.equal(task.deviceKey, input.serial); assert.equal(task.type, 'adb-partitions-read'); return transferBehavior(input); };
    const scan = async () => good(await invoke('gpt:scan', {serial: 'GPT-IPC', accessMode: state.accessMode}));
    const gptOptions = snapshot => ({serial: 'GPT-IPC', accessMode: state.accessMode, scanId: snapshot.scanId, snapshotHash: snapshot.snapshotHash, outputDirectory: path.join(temporary, 'outputs')});
    const plan = async () => {
      const snapshot = good(await invoke('partitions:scan', {serial: 'GPT-IPC', accessMode: state.accessMode}));
      return good(await invoke('partitions:inspect-backup', {serial: 'GPT-IPC', accessMode: state.accessMode, scanId: snapshot.scanId, partitionIds: snapshot.partitions.map(item => item.id), includeRawprogram: true}));
    };
    const backupOptions = value => ({serial: value.serial, accessMode: value.accessMode, planId: value.planId, snapshotHash: value.snapshotHash, outputDirectory: path.join(temporary, 'outputs')});
    await check('GPT public scan omits raw bytes while real backup preserves exact original ranges and hashes', async () => {
      const snapshot = await scan(); assert.equal(snapshot.canBackup, true); assert.equal(snapshot.disks[0].lun, 7); assert.ok(snapshot.disks[0].artifacts.every(item => !('bytes' in item)));
      const result = good(await invoke('gpt:backup', gptOptions(snapshot))); assert.equal(result.complete, true); assert.equal(result.results.length, 2);
      for (const row of result.results) { assert.equal(hash(await readFile(row.path)), row.sha256); assert.equal(row.status, 'completed'); }
      bad(await invoke('gpt:backup', gptOptions(snapshot)), 'ADB_GPT_STALE');
    });
    await check('raw partition backup produces XML plus real primary/backup GPT, checksum list and provenance through IPC', async () => {
      const prepared = await plan(); assert.equal(prepared.includeRawprogram, true);
      const result = good(await invoke('partitions:backup', {...backupOptions(prepared), signal: 'cannot-inject', onProgress: 'cannot-inject', gptSnapshot: {lun: 0}}));
      assert.equal(result.complete, true); assert.equal(result.rawprogram.status, 'generated'); assert.equal(result.rawprogram.mappings.length, 2);
      for (const file of result.rawprogram.files) { assert.equal(path.dirname(file.path), result.directory); assert.equal(hash(await readFile(file.path)), file.sha256); }
      assert.match(await readFile(path.join(result.directory, 'rawprogram7.xml'), 'utf8'), /physical_partition_number="7"/);
      assert.equal(JSON.parse(await readFile(result.manifestPath, 'utf8')).rawprogram.status, 'generated');
    });
    await check('complete images with an unmapped dm entry report partial mapping and exclude it from XML', async () => {
      state.extraDm = true;
      try {
        const result = good(await invoke('partitions:backup', backupOptions(await plan()))); assert.equal(result.complete, true); assert.equal(result.results.length, 3); assert.equal(result.rawprogram.status, 'partial');
        assert.equal(result.rawprogram.excluded.length, 1); assert.equal(result.rawprogram.excluded[0].name, 'logical_a'); assert.doesNotMatch(await readFile(path.join(result.directory, 'rawprogram7.xml'), 'utf8'), /logical_a.img/);
      } finally { state.extraDm = false; }
    });
    await check('CRC rejection remains blocked and optional Rawprogram never turns invalid GPT into a guessed XML', async () => {
      state.corrupt = true;
      try {
        const snapshot = await scan(); assert.equal(snapshot.canBackup, false); assert.ok(snapshot.diagnostics.some(item => item.code === 'ADB_GPT_HEADER_CRC')); bad(await invoke('gpt:backup', gptOptions(snapshot)), 'ADB_GPT_INVALID');
        const result = good(await invoke('partitions:backup', backupOptions(await plan()))); assert.equal(result.complete, true); assert.equal(result.rawprogram.status, 'unavailable'); assert.ok(result.rawprogram.excluded.every(item => item.code === 'GPT_UNVERIFIED')); assert.equal((await readdir(result.directory)).some(name => name.endsWith('.xml')), false);
      } finally { state.corrupt = false; }
    });
    await check('unknown LUN keeps image backup complete and explicitly marks XML not applicable', async () => {
      state.unknownLun = true;
      try { const result = good(await invoke('partitions:backup', backupOptions(await plan()))); assert.equal(result.complete, true); assert.equal(result.rawprogram.status, 'not-applicable'); assert.ok(result.rawprogram.excluded.every(item => item.code === 'LUN_UNVERIFIED')); }
      finally { state.unknownLun = false; }
    });
    await check('partial read failure retains completed files and rawprogram unavailable in publicError.backup', async () => {
      let count = 0;
      transferBehavior = async ({destination, partition}) => { await writeFile(destination, Buffer.alloc(++count === 1 ? partition.size : 17), {flag: 'wx'}); };
      const error = bad(await invoke('partitions:backup', backupOptions(await plan()))); assert.equal(error.backup.complete, false); assert.deepEqual(error.backup.results.map(row => row.status), ['completed', 'incomplete']); assert.equal(error.backup.rawprogram.status, 'unavailable');
      assert.equal(error.backup.rawprogram.code, 'ADB_RAWPROGRAM_BACKUP_INCOMPLETE'); assert.equal((await readdir(error.backup.directory)).some(name => name.endsWith('.xml')), false);
      transferBehavior = async ({destination, partition}) => writeFile(destination, Buffer.alloc(partition.size, 0xa5), {flag: 'wx'});
    });
    await check('tasks:cancel stops held raw read and preserves finished image plus unavailable XML through public error', async () => {
      let arrived, release, count = 0; const ready = new Promise(resolve => { arrived = resolve; }), gate = new Promise(resolve => { release = resolve; }); releases.add(release);
      transferBehavior = async ({destination, partition, signal}) => { if (++count === 2) { arrived(); await gate; if (signal.aborted) throw Object.assign(new Error('fixture cancelled'), {name: 'AbortError'}); } await writeFile(destination, Buffer.alloc(partition.size), {flag: 'wx'}); };
      const prepared = await plan(), running = invoke('partitions:backup', backupOptions(prepared));
      try { await ready; const [task] = good(await invoke('tasks:list')); assert.equal(task.cancellable, true); good(await invoke('tasks:cancel', {id: task.id})); assert.equal(registry.coordinator.list().length, 1); }
      finally { release(); releases.delete(release); }
      const error = bad(await running, 'ADB_PARTITIONS_CANCELLED'); assert.equal(error.backup.cancelled, true); assert.deepEqual(error.backup.results.map(row => row.status), ['completed', 'cancelled']); assert.equal(error.backup.rawprogram.status, 'unavailable'); assert.equal((await readdir(error.backup.directory)).some(name => name.endsWith('.xml')), false);
      transferBehavior = async ({destination, partition}) => writeFile(destination, Buffer.alloc(partition.size, 0xa5), {flag: 'wx'});
    });
    await check('GPT post-save identity change retains failure manifest and finished GPT rows through public error', async () => {
      const snapshot = await scan(), update = registry.coordinator.update.bind(registry.coordinator); let changed = false;
      registry.coordinator.update = (id, progress) => { update(id, progress); if (!changed && progress.phase === 'saving-gpt' && progress.completed === 2) { state.bootId = 'aaaaaaaa-1234-1234-1234-123456789abc'; changed = true; } };
      try {
        const error = bad(await invoke('gpt:backup', gptOptions(snapshot)), 'ADB_GPT_CHANGED'); assert.equal(error.backup.complete, false); assert.equal(error.backup.results.length, 2); assert.ok(error.backup.results.every(row => row.status === 'completed')); assert.ok(error.backup.manifestPath); assert.equal(JSON.parse(await readFile(error.backup.manifestPath, 'utf8')).complete, false);
      } finally { registry.coordinator.update = update; state.bootId = '12345678-1234-1234-1234-123456789abc'; }
    });
    await check('strict serial/access/hash binding, release and expiry reject stale requests without tool escape', async () => {
      const snapshot = await scan(), before = reads;
      for (const extra of [{serial: 'OTHER'}, {accessMode: 'recovery'}, {snapshotHash: 'forged'}]) bad(await invoke('gpt:backup', {...gptOptions(snapshot), ...extra}), 'ADB_GPT_STALE'); assert.equal(reads, before);
      const released = good(await invoke('gpt:release', {scanId: snapshot.scanId})); assert.equal(released.released, true); bad(await invoke('gpt:backup', gptOptions(snapshot)), 'ADB_GPT_STALE');
      const expired = await scan(), now = gpt.now; gpt.now = () => expired.expiresAt + 1;
      try { bad(await invoke('gpt:backup', gptOptions(expired)), 'ADB_GPT_STALE'); } finally { gpt.now = now; }
      const prepared = await plan(); bad(await invoke('partitions:backup', {...backupOptions(prepared), includeRawprogram: false}));
    });
    await check('Recovery GPT scan uses fixed direct-root access and ordinary device state is rejected', async () => {
      state.accessMode = 'recovery'; state.adbState = 'recovery';
      try { const snapshot = await scan(); assert.equal(snapshot.accessMode, 'recovery'); state.adbState = 'device'; bad(await invoke('gpt:scan', {serial: 'GPT-IPC', accessMode: 'recovery'}), 'ADB_PARTITIONS_RECOVERY_REQUIRED'); }
      finally { state.accessMode = 'su'; state.adbState = 'device'; }
    });
    await check('all controllers and tasks close, isolated risk is cleared, and no tool or window was opened', async () => {
      good(await invoke('system:clear-risk')); assert.equal(good(await invoke('system:risk-status')).valid, false); assert.equal(realToolRequests, 0); assert.equal(listActiveCommands().length, 0); assert.equal(BrowserWindow.getAllWindows().length, 0);
      const result = await registry.shutdown(); assert.deepEqual(result.remaining, []); assert.deepEqual(result.pendingTasks, []);
    });
    report.ok = true; report.realToolRequests = realToolRequests; report.simulatedReads = reads; report.simulatedGptRanges = ranges; report.simulatedRawTransfers = transfers; report.registeredHandlerCount = handlers.size;
  } catch (error) { report.failure = {name: error.name, code: error.code ?? null, message: error.message, stack: error.stack}; console.error(error); }
  finally {
    for (const release of releases) release();
    if (registry) { for (const controller of registry.coordinator.controllers.values()) controller.abort(); await registry.coordinator.waitForRuns({timeoutMs: 2000}); report.cleanupState = {tasks: registry.coordinator.list().length, controllers: registry.coordinator.controllers.size, inflight: registry.coordinator.inflightRuns.size}; }
    report.finishedAt = new Date().toISOString(); await writeFile(path.join(temporary, 'report.json'), JSON.stringify(report, null, 2) + '\n'); app.exit(report.ok ? 0 : 1);
  }
}

if (process.versions.electron) worker().catch(error => { console.error(error); createRequire(import.meta.url)('electron').app.exit(1); });
else await launch();
