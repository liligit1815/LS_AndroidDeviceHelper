import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, readFile, writeFile, readdir, lstat, realpath, access, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

// Run with: node scripts/smoke-ocdt-ipc.mjs
// Exercises registered production handlers in a real Electron main process.
// The facade captures ipcMain.handle callbacks; no window/device/driver runs.
const filename = fileURLToPath(import.meta.url);
const repository = path.resolve(path.dirname(filename), '..');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function launch() {
  const temporaryParent = await realpath(os.tmpdir());
  const temporary = await mkdtemp(path.join(temporaryParent, 'lsadh-ocdt-ipc-'));
  const identity = await lstat(temporary);
  const validation = path.join(repository, 'external', 'validation');
  await mkdir(validation, {recursive: true});
  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const reportPath = path.join(validation, `ocdt-ipc-${runId}.json`);
  const logPath = path.join(validation, `ocdt-ipc-${runId}.log`);
  let output = '', report = null, childExit = null;
  try {
    await Promise.all(['profile', 'outputs', 'tools'].map(name => mkdir(path.join(temporary, name))));
    // Read the installed executable directly: importing the npm electron shim
    // may perform an unbounded automatic download when its binary is missing.
    const electronRoot = path.join(repository, 'node_modules', 'electron');
    const executableName = (await readFile(path.join(electronRoot, 'path.txt'), 'utf8')).trim();
    assert.equal(path.basename(executableName), executableName);
    const electronExecutable = path.join(electronRoot, 'dist', executableName);
    await access(electronExecutable);
    const env = {...process.env, LSADH_OCDT_SMOKE_TEMP: temporary};
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(electronExecutable, [filename, '--electron-worker'], {env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    childExit = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        output += '\nSmoke timeout after 45 seconds; terminating this Electron child.\n';
        child.kill();
      }, 45_000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', (code, signal) => { clearTimeout(timer); resolve({code, signal}); });
    });
    report = JSON.parse(await readFile(path.join(temporary, 'report.json'), 'utf8'));
    assert.equal(childExit.code, 0, `Electron smoke failed: ${output}`);
    assert.equal(report.ok, true, report.failure?.message);
  } catch (error) {
    report ??= {ok: false, failure: {name: error.name, message: error.message, stack: error.stack}};
    process.exitCode = 1;
  } finally {
    // Delete only the exact mkdtemp directory allocated by this launch. Resolve
    // and verify its identity again after Electron exits and releases its files.
    const relative = path.relative(temporaryParent, temporary);
    try {
      assert.ok(path.isAbsolute(temporary) && relative.startsWith('lsadh-ocdt-ipc-') && !relative.includes(path.sep) && !path.isAbsolute(relative));
      const current = await lstat(temporary);
      assert.ok(current.isDirectory() && !current.isSymbolicLink() && current.dev === identity.dev && current.ino === identity.ino);
      assert.equal(await realpath(temporary), temporary);
      await rm(temporary, {recursive: true, force: true});
      report.temporaryCleanup = 'removed';
    } catch (error) {
      report ??= {ok: false};
      report.temporaryCleanup = {status: 'failed', path: temporary, message: error.message};
      report.ok = false;
      process.exitCode = 1;
    }
    await writeFile(reportPath, `${JSON.stringify({...report, childExit}, null, 2)}\n`);
    await writeFile(logPath, output);
    console.log(`${report.ok ? 'PASS' : 'FAIL'} OCDT Electron IPC smoke: ${reportPath}`);
    console.log(`Electron log: ${logPath}`);
  }
}

async function worker() {
  const {app, BrowserWindow} = createRequire(import.meta.url)('electron');
  const temporary = process.env.LSADH_OCDT_SMOKE_TEMP;
  assert.ok(temporary && path.isAbsolute(temporary) && path.basename(temporary).startsWith('lsadh-ocdt-ipc-'), 'Worker requires its launcher-owned temporary directory');
  const profile = path.join(temporary, 'profile'), outputDirectory = path.join(temporary, 'outputs');
  // These directories were created before launch. Configure the isolated
  // profile synchronously, before the first await allows Electron to be ready.
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  app.disableHardwareAcceleration();
  const report = {ok: false, startedAt: new Date().toISOString(), runtime: {electron: process.versions.electron, node: process.versions.node, platform: process.platform, arch: process.arch}, checks: [], calls: [], limitations: ['Calls the real registered IPC callbacks through a capture facade; no renderer/preload transport is exercised.', 'No device access, external tool execution, driver installation or hardware compatibility validation.']};
  try {
    await app.whenReady();
    assert.equal(process.type, 'browser');
    const [{registerIpcHandlers}, {ServiceRegistry}, {OcdtService}] = await Promise.all([
      import('../desktop/ipc.mjs'), import('../desktop/core/service-registry.mjs'), import('../desktop/core/ocdt-service.mjs'),
    ]);
    const registry = new ServiceRegistry({toolRoot: path.join(temporary, 'tools'), backupJournalPath: path.join(profile, 'backups.json')});
    let executableRequests = 0;
    registry.executable = async () => { executableRequests++; throw new Error('External tools are forbidden in this smoke test'); };
    const handlers = new Map();
    registerIpcHandlers({
      ipcMain: {handle(channel, callback) { assert.ok(!handlers.has(channel)); handlers.set(channel, callback); }},
      dialog: {showOpenDialog() { throw new Error('Dialogs are forbidden in this smoke test'); }},
      registry, mainWindow: () => null, app, requestQuit: () => { throw new Error('Unexpected IPC quit'); },
    });
    assert.ok(await registry.ocdt() instanceof OcdtService);
    const allowed = new Set(['ocdt:analyze', 'ocdt:generate', 'ocdt:clone', 'tasks:list', 'tasks:cancel']);
    const invoke = async (channel, payload = {}) => {
      assert.ok(allowed.has(channel), `Forbidden smoke channel: ${channel}`);
      assert.ok(handlers.has(channel), `Missing production IPC handler: ${channel}`);
      const response = structuredClone(await handlers.get(channel)({}, structuredClone(payload)));
      report.calls.push({channel, ok: response.ok, ...(response.error ? {error: response.error} : {})});
      return response;
    };
    const idle = async () => {
      assert.deepEqual(await invoke('tasks:list'), {ok: true, data: []});
      assert.equal(registry.coordinator.controllers.size, 0);
      assert.equal(registry.coordinator.inflightRuns.size, 0);
    };
    const check = async (name, operation) => {
      await operation();
      await idle();
      report.checks.push(name);
      console.log(`PASS ${name}`);
    };
    const requireSuccess = response => { assert.equal(response.ok, true, response.error?.message); return response.data; };
    const requireFailure = (response, code = 'UNEXPECTED_ERROR') => {
      assert.equal(response.ok, false); assert.equal(response.error.code, code);
      assert.equal(typeof response.error.name, 'string'); assert.equal(typeof response.error.message, 'string');
      assert.ok(!('stack' in response.error)); assert.ok(!('cause' in response.error));
      assert.deepEqual(JSON.parse(JSON.stringify(response)), response);
      return response.error;
    };
    // Fixed independent format vector, plus an opaque byte to test full cloning.
    const source = Buffer.alloc(128 * 1024);
    Buffer.from('5444434f010000001000000034000000', 'hex').copy(source);
    Buffer.from('35779796c476567615b6968757567656979687575676569796875756765697968757567656979687575676569796875756765697', 'hex').copy(source, 16);
    source[0x3000] = 0x78;
    const inputPath = path.join(temporary, 'source.img');
    await writeFile(inputPath, source);
    let analysis;
    await check('analyze returns the source hash and explicit unverified hardware state', async () => {
      analysis = requireSuccess(await invoke('ocdt:analyze', {inputPath}));
      assert.equal(analysis.sha256, hash(source));
      assert.equal(analysis.structurallyValid, true);
      assert.deepEqual(analysis.tdco.projectIds, [4660, 4660, 4660]);
      assert.equal(analysis.hardwareCompatibility, 'not-verified');
    });
    const generation = {layout: 'qcom-128k', projectId: 4661, variant: 'standard', osigMode: 'unsigned', outputDirectory, fileName: 'generated.img'};
    let generated;
    await check('generate publishes verified unsigned bytes through the real registry service', async () => {
      generated = requireSuccess(await invoke('ocdt:generate', generation));
      assert.equal(generated.operation, 'generate');
      assert.equal(generated.sha256, hash(await readFile(generated.path)));
      assert.deepEqual(generated.analysis.tdco.projectIds, [4661, 4661, 4661]);
      assert.ok(generated.analysis.osig.every(block => block.present && block.signatureStatus === 'absent'));
    });
    const clonePayload = {inputPath, expectedSourceSha256: analysis.sha256, outputDirectory, fileName: 'clone.img'};
    await check('clone preserves every byte including unmodeled data', async () => {
      const cloned = requireSuccess(await invoke('ocdt:clone', clonePayload));
      assert.equal(cloned.operation, 'clone'); assert.equal(cloned.sha256, analysis.sha256);
      assert.deepEqual(await readFile(cloned.path), source);
      assert.equal(cloned.sourcePreserved, true);
    });
    await check('existing output is refused and its original bytes remain unchanged', async () => {
      const before = await readFile(generated.path);
      const error = requireFailure(await invoke('ocdt:generate', {...generation, projectId: 2}));
      assert.match(error.message, /已存在/);
      assert.deepEqual(await readFile(generated.path), before);
    });
    await check('invalid path and stale source hash produce serialized public errors', async () => {
      assert.match(requireFailure(await invoke('ocdt:analyze', {inputPath: 'relative.img'})).message, /绝对路径/);
      assert.match(requireFailure(await invoke('ocdt:clone', {...clonePayload, expectedSourceSha256: '0'.repeat(64), fileName: 'stale.img'})).message, /SHA-256/);
      assert.match(requireFailure(await invoke('ocdt:generate', {...generation, sourceBuffer: source})).message, /sourcePath/);
    });
    for (const [channel, payload] of [
      ['ocdt:analyze', {inputPath}],
      ['ocdt:generate', {...generation, layout: 'mtk-8m', osigMode: 'none', fileName: 'cancelled.img'}],
      ['ocdt:clone', {...clonePayload, fileName: 'cancelled-clone.img'}],
    ]) {
      await check(`${channel} cancellation preserves its code and releases coordinator state`, async () => {
        // Task registration is synchronous; cancellation is requested before the
        // first file I/O finishes, without replacing or delaying the real service.
        const pending = invoke(channel, {...payload, signal: 'renderer value must be replaced by coordinator signal'});
        const active = requireSuccess(await invoke('tasks:list'));
        assert.equal(active.length, 1); assert.equal(active[0].cancellable, true);
        assert.equal(active[0].deviceKey, 'local:ocdt');
        const conflict = await invoke('ocdt:analyze', {inputPath});
        requireFailure(conflict, 'TASK_CONFLICT');
        assert.deepEqual(requireSuccess(await invoke('tasks:cancel', {id: active[0].id})), {requested: true});
        const error = requireFailure(await pending, 'OCDT_CANCELLED');
        assert.equal(error.name, 'AbortError');
      });
    }
    await check('all paths finish without devices, windows, settings writes or orphaned staging', async () => {
      assert.deepEqual(await readFile(inputPath), source);
      assert.deepEqual((await readdir(outputDirectory)).sort(), ['clone.img', 'generated.img']);
      assert.deepEqual([...registry.cache.keys()], ['ocdt']);
      assert.equal(executableRequests, 0);
      assert.equal(BrowserWindow.getAllWindows().length, 0);
      assert.ok(!(await readdir(profile)).includes('settings.json'));
    });
    report.ok = true;
    report.registeredHandlerCount = handlers.size;
    report.deviceToolsInvoked = executableRequests;
    report.generated = {size: generated.size, sha256: generated.sha256};
    report.sourceSha256 = analysis.sha256;
  } catch (error) {
    report.failure = {name: error.name, code: error.code ?? null, message: error.message, stack: error.stack};
    console.error(error);
  } finally {
    report.finishedAt = new Date().toISOString();
    await writeFile(path.join(temporary, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    app.exit(report.ok ? 0 : 1);
  }
}

if (process.versions.electron) {
  // Electron waits for its entry module to evaluate before emitting ready;
  // top-level awaiting worker() would deadlock its app.whenReady() call.
  worker().catch(error => { console.error(error); createRequire(import.meta.url)('electron').app.exit(1); });
} else await launch();
