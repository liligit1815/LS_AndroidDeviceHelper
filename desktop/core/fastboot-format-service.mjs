import path from 'node:path';
import os from 'node:os';
import {createHash, randomUUID} from 'node:crypto';
import {lstat, open, realpath, statfs, mkdtemp, readdir, readFile, writeFile, rm} from 'node:fs/promises';
import {startCommand} from './command-runner.mjs';
import {inspectSparseImage} from './sparse-image-service.mjs';

const REVISION = 'a3b721a32242006b59cb12bd62c9133632af3a2d', MAX_BYTES = 16 * 1024 ** 4;
const clone = value => structuredClone(value), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = (suffix, message, cause) => Object.assign(new Error(message, cause ? {cause} : undefined), {code: `FASTBOOT_FORMAT_${suffix}`});
const abort = signal => { if (signal?.aborted) throw Object.assign(fail('CANCELLED', '离线文件系统生成已取消'), {name: 'AbortError'}); };
const identity = info => Object.fromEntries(['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].map(key => [key, String(info[key])]));
const directoryIdentity = info => ({dev: String(info.dev), ino: String(info.ino)});
const contentIdentity = value => Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'ctimeNs'));
const absolute = value => { if (typeof value !== 'string' || !path.isAbsolute(value) || /[\0\r\n]/.test(value)) throw fail('PATH_INVALID', '需要明确的本地绝对路径'); return path.resolve(value); };
const progress = (callback, data) => { try { callback?.(clone(data)); } catch {} };

// Local generators may be cancelled. Wait for process close before any cleanup;
// the generic runCommand abort path resolves before the child has fully exited.
async function generatorRunner(executable, args, options = {}) {
  abort(options.signal);
  // AOSP ext4 supplies MKE2FS_CONFIG as its explicit environment. Retain only
  // Windows loader essentials alongside it, not inherited MKE2FS_* overrides.
  const env = options.env ? {...Object.fromEntries(Object.keys(process.env).map(key => [key, undefined])), SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, ...options.env} : undefined;
  const {process: child} = startCommand(executable, args, {...options, env});
  return new Promise((resolve, reject) => {
    let stdout = '', stderr = '', stopped = null;
    child.stdout.on('data', bytes => { stdout = (stdout + bytes).slice(0, 65536); });
    child.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(0, 65536); });
    const stop = reason => { stopped ??= reason; try { child.kill(); } catch {} };
    const cancel = () => stop('cancelled'), timer = setTimeout(() => stop('timeout'), options.timeoutMs ?? 30 * 60_000);
    const finish = () => { clearTimeout(timer); options.signal?.removeEventListener('abort', cancel); };
    child.once('error', error => { finish(); reject(fail('TOOL_START_FAILED', `无法启动文件系统生成器：${error.message}`, error)); });
    child.once('close', (exitCode, terminationSignal) => {
      finish();
      if (stopped === 'cancelled') { try { abort(options.signal); } catch (error) { reject(error); return; } }
      if (stopped === 'timeout') { reject(fail('TOOL_TIMEOUT', '本地生成器超时，已停止且等待退出')); return; }
      resolve({exitCode, terminationSignal, stdout, stderr});
    });
    options.signal?.addEventListener('abort', cancel, {once: true}); if (options.signal?.aborted) cancel();
  });
}

async function regularSnapshot(filename, signal, {limit = MAX_BYTES} = {}) {
  abort(signal); const file = absolute(filename), before = await lstat(file, {bigint: true});
  if (!before.isFile() || before.isSymbolicLink() || await realpath(file) !== file || before.size < 1n || before.size > BigInt(limit)) throw fail('UNSAFE_FILE', '依赖或产物必须为原路径的非空普通文件');
  const handle = await open(file, 'r');
  try {
    if (!same(identity(before), identity(await handle.stat({bigint: true})))) throw fail('INPUT_CHANGED', '打开文件前身份发生变化');
    const digest = createHash('sha256'), bytes = Buffer.alloc(1024 * 1024); let offset = 0;
    while (offset < Number(before.size)) { abort(signal); const {bytesRead} = await handle.read(bytes, 0, Math.min(bytes.length, Number(before.size) - offset), offset); if (!bytesRead) throw fail('INPUT_CHANGED', '文件被截断'); digest.update(bytes.subarray(0, bytesRead)); offset += bytesRead; }
    if (!same(identity(before), identity(await handle.stat({bigint: true}))) || !same(identity(before), identity(await lstat(file, {bigint: true}))) || await realpath(file) !== file) throw fail('INPUT_CHANGED', '读取期间文件发生变化');
    return {path: file, fileSize: Number(before.size), sha256: digest.digest('hex'), identity: identity(before)};
  } finally { await handle.close(); }
}
async function unchanged(file, signal) {
  const fresh = await regularSnapshot(file.path, signal);
  if (!same(fresh.identity, file.identity) || fresh.sha256 !== file.sha256) throw Object.assign(fail('INPUT_CHANGED', `生成工具、配置或镜像已经变化：${file.path}`), {expectedIdentity: file.identity, actualIdentity: fresh.identity, expectedSha256: file.sha256, actualSha256: fresh.sha256});
}
async function dependencyFiles(root, signal) {
  const names = (await readdir(root)).filter(name => /\.dll$/i.test(name)).sort();
  if (names.length > 128) throw fail('TOOLS_UNAVAILABLE', '工具目录包含过多动态依赖，不能完成有限核验');
  const files = [];
  for (const name of names) files.push(await regularSnapshot(path.join(root, name), signal, {limit: 256 * 1024 ** 2}));
  return files;
}
async function directory(value) {
  const location = absolute(value), info = await lstat(location, {bigint: true});
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(location) !== location) throw fail('UNSAFE_DIRECTORY', '目录不能通过链接或重解析路径定位');
  return {path: location, identity: directoryIdentity(info)};
}
function targetValue(input) {
  if (!input || typeof input.partition !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(input.partition) || !['ext4', 'f2fs'].includes(input.fsType)) throw fail('TARGET_INVALID', '只接受明确分区的 ext4 或 f2fs 文件系统');
  const {capacity, eraseBlockSize, logicalBlockSize} = input;
  const power = number => Number.isSafeInteger(number) && number >= 512 && number <= 0xffffffff && (BigInt(number) & (BigInt(number) - 1n)) === 0n;
  if (!Number.isSafeInteger(capacity) || capacity <= 0 || capacity > MAX_BYTES || capacity % 4096 || !power(eraseBlockSize) || !power(logicalBlockSize) || eraseBlockSize < logicalBlockSize || eraseBlockSize % logicalBlockSize || capacity % eraseBlockSize || capacity % logicalBlockSize) throw fail('GEOMETRY_INVALID', '容量须 4096 对齐，设备块大小须为有效幂次且整除容量');
  return {partition: input.partition, fsType: input.fsType, capacity, eraseBlockSize, logicalBlockSize};
}
function invocation(target, file, tool) {
  if (target.fsType === 'f2fs') return {args: ['-S', String(target.capacity), '-g', 'android', file], env: undefined};
  const stride = Math.max(2, Math.floor(target.logicalBlockSize / 4096)), stripe = Math.max(stride, Math.floor(target.eraseBlockSize / 4096));
  return {args: ['-t', 'ext4', '-b', '4096', '-E', `android_sparse,stride=${stride},stripe-width=${stripe}`, '-O', 'uninit_bg', file, String(target.capacity / 4096)], env: {MKE2FS_CONFIG: tool.configuration.path}};
}
function commandSucceeded(result) {
  if (result?.exitCode !== 0 || result.terminationSignal) throw fail('GENERATOR_FAILED', `本地文件系统生成器失败：${String(result?.stderr || result?.stdout || '没有完整的成功退出状态').slice(0, 4096)}`);
}
function filesystemGeometry(prefix, target) {
  const offset = 1024;
  if (target.fsType === 'ext4') {
    if (prefix.readUInt16LE(offset + 56) !== 0xef53 || prefix.readUInt32LE(offset + 24) !== 2) throw fail('FILESYSTEM_INVALID', '生成产物没有预期的 ext4 超级块或 4096 字节块大小');
    const high = prefix.readUInt32LE(offset + 96) & 0x80 ? prefix.readUInt32LE(offset + 0x150) : 0;
    const blocks = BigInt(prefix.readUInt32LE(offset + 4)) + (BigInt(high) << 32n);
    if (blocks * 4096n !== BigInt(target.capacity)) throw fail('FILESYSTEM_INVALID', 'ext4 超级块容量与目标不一致');
    return {magic: 'ef53', blockSize: 4096, blocks: Number(blocks)};
  }
  if (prefix.readUInt32LE(offset) !== 0xf2f52010 || prefix.readUInt32LE(offset + 16) !== 12 || prefix.readBigUInt64LE(offset + 36) * 4096n !== BigInt(target.capacity)) throw fail('FILESYSTEM_INVALID', 'f2fs 超级块、块大小或容量与目标不一致');
  return {magic: 'f2f52010', blockSize: 4096, blocks: target.capacity / 4096};
}

export class FastbootFormatService {
  #preparations = new Map(); #jobs = new Set(); #disposed = false;
  constructor({fastbootPath, runner = generatorRunner, tempRoot = os.tmpdir(), getAvailableBytes = async root => { const info = await statfs(root, {bigint: true}); return info.bavail * info.bsize; }} = {}) {
    this.fastbootPath = absolute(fastbootPath); this.runner = runner; this.tempRoot = absolute(tempRoot); this.getAvailableBytes = getAvailableBytes;
    if (typeof runner !== 'function' || typeof getAvailableBytes !== 'function') throw fail('INPUT_INVALID', '生成器 runner 或空间读取器无效');
  }
  #job(signal, operation) {
    if (this.#disposed) return Promise.reject(fail('DISPOSED', '文件系统生成服务已经关闭'));
    const controller = new AbortController(), combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const job = {controller, promise: null};
    job.promise = Promise.resolve().then(() => operation(combined)).finally(() => this.#jobs.delete(job)); this.#jobs.add(job); return job.promise;
  }
  inspectTools({types, signal} = {}) { return this.#job(signal, active => this.#inspectTools(types, active)); }
  async #inspectTools(types, signal) {
    abort(signal);
    if (!Array.isArray(types) || !types.length || types.some(type => !['ext4', 'f2fs'].includes(type))) throw fail('TYPE_UNSUPPORTED', '请选择 ext4 或 f2fs 生成器');
    let fastboot, root;
    try { root = await directory(path.dirname(this.fastbootPath)); fastboot = await regularSnapshot(this.fastbootPath, signal); } catch (error) { abort(signal); throw fail('TOOLS_UNAVAILABLE', 'Fastboot 本地文件不存在或不可验证', error); }
    const beforeDependencies = await dependencyFiles(root.path, signal);
    const tools = [];
    for (const fsType of [...new Set(types)].sort()) {
      abort(signal); let tool, configuration = null;
      try {
        tool = await regularSnapshot(path.join(root.path, fsType === 'ext4' ? 'mke2fs.exe' : 'make_f2fs.exe'), signal);
        if (fsType === 'ext4') {
          configuration = await regularSnapshot(path.join(root.path, 'mke2fs.conf'), signal, {limit: 4 * 1024 * 1024}); configuration.version = configuration.sha256;
          const configText = await readFile(configuration.path, 'utf8');
          if (/^\s*(?:include|includedir)\s+/im.test(configText)) throw fail('CONFIG_UNSUPPORTED', '生成配置引用了外部文件，无法只凭当前目录确认完整配置');
          await unchanged(configuration, signal);
        }
      } catch (error) { abort(signal); throw fail('TOOLS_UNAVAILABLE', `${fsType} 同目录生成器或配置缺失，未生成任何文件系统`, error); }
      const result = await this.runner(tool.path, ['-V'], {signal, timeoutMs: 15000, env: configuration ? {MKE2FS_CONFIG: configuration.path} : undefined, cwd: root.path});
      commandSucceeded(result);
      const version = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim();
      if (!version || version.length > 16384 || !(fsType === 'ext4' ? /mke2fs\s+\d/i : /(?:mkfs\.f2fs|f2fs-tools).*\d/i).test(version)) throw fail('VERSION_UNKNOWN', `${fsType} 未返回可辨认的本地版本，不能确认生成器可用`);
      // Windows can add executable metadata on first launch, changing ctime
      // without changing the file object, mtime or bytes. Bind the post-probe
      // snapshot only after verifying all of those content/identity fields.
      const afterProbe = await regularSnapshot(tool.path, signal);
      if (afterProbe.sha256 !== tool.sha256 || !same(contentIdentity(afterProbe.identity), contentIdentity(tool.identity))) throw fail('INPUT_CHANGED', '版本探测期间生成器文件发生变化');
      tool = afterProbe;
      if (configuration) await unchanged(configuration, signal);
      tools.push({...tool, fsType, version, configuration});
    }
    await unchanged(fastboot, signal);
    const dependencies = await dependencyFiles(root.path, signal);
    if (!same(beforeDependencies.map(file => ({path: file.path, sha256: file.sha256, identity: contentIdentity(file.identity)})), dependencies.map(file => ({path: file.path, sha256: file.sha256, identity: contentIdentity(file.identity)})))) throw fail('INPUT_CHANGED', '版本探测期间同目录动态依赖变化');
    return {available: true, sourceRevision: REVISION, fastboot, tools, dependencies};
  }
  async #verifyTools(evidence, signal) {
    for (const item of [evidence.fastboot, ...evidence.tools.flatMap(tool => [tool, tool.configuration])].filter(Boolean)) await unchanged(item, signal);
    if (!same(await dependencyFiles(path.dirname(evidence.fastboot.path), signal), evidence.dependencies)) throw fail('INPUT_CHANGED', '同目录动态依赖的成员、身份或摘要发生变化');
  }
  async #owned(record) {
    const current = await directory(record.directory);
    if (!same(current.identity, record.directoryIdentity)) throw fail('OWNERSHIP_CHANGED', '暂存目录已被移动或替换');
    const marker = await regularSnapshot(record.marker.path);
    if (!same(marker.identity, record.marker.identity) || marker.sha256 !== record.marker.sha256) throw fail('OWNERSHIP_CHANGED', '暂存目录归属标记已变化');
  }
  async #cleanup(record) {
    if (record.removed) return {status: 'already-disposed', directory: record.directory};
    try {
      await this.#owned(record);
      for (const name of await readdir(record.directory)) {
        const entry = await lstat(path.join(record.directory, name));
        if (!entry.isFile() || entry.isSymbolicLink()) throw fail('OWNERSHIP_CHANGED', '暂存内含非预期目录或链接，保留供核查');
      }
      await this.#owned(record);
      await rm(record.directory, {recursive: true, force: false}); record.removed = true;
      return {status: 'removed', directory: record.directory};
    } catch (error) { return {status: 'retained', directory: record.directory, warnings: [error.message], code: error.code ?? 'FASTBOOT_FORMAT_CLEANUP_FAILED'}; }
  }
  prepare({targets, signal, onProgress} = {}) { return this.#job(signal, async active => {
    abort(active);
    if (!Array.isArray(targets) || !targets.length || targets.length > 128 || this.#preparations.size >= 32) throw fail('TARGET_INVALID', '生成目标为空、过多或未释放准备过多');
    const chosen = targets.map(targetValue);
    if (new Set(chosen.map(item => item.partition.toLowerCase())).size !== chosen.length) throw fail('TARGET_INVALID', '不能重复生成同名目标');
    const evidence = await this.#inspectTools(chosen.map(item => item.fsType), active), temp = await directory(this.tempRoot);
    const availableBytes = BigInt(await this.getAvailableBytes(temp.path));
    const requiredMinimumBytes = BigInt(Math.min(chosen.reduce((total, item) => total + Math.min(item.capacity, 64 * 1024 ** 2), 0), 512 * 1024 ** 2) + 16 * 1024 ** 2);
    if (availableBytes < requiredMinimumBytes) throw fail('NO_SPACE', '主机暂存空间不足，尚未擦除任何设备分区');
    let record, createdDirectory;
    try {
      const id = randomUUID(), location = await mkdtemp(path.join(temp.path, '.lsadh-format-')); createdDirectory = location;
      const directoryInfo = await directory(location);
      record = {id, directory: location, directoryIdentity: directoryInfo.identity, marker: null, evidence, images: [], result: null, removed: false};
      this.#preparations.set(id, record);
      const markerPath = path.join(location, '.lsadh-format-owner.json'), markerText = JSON.stringify({id, nonce: randomUUID()});
      await writeFile(markerPath, markerText, {flag: 'wx'});
      record.marker = await regularSnapshot(markerPath);
      for (const [index, target] of chosen.entries()) {
        abort(active); await this.#owned(record); await this.#verifyTools(evidence, active);
        if (BigInt(await this.getAvailableBytes(location)) < 16n * 1024n ** 2n) throw fail('NO_SPACE', '预生成期间主机空间不足，尚未执行设备擦除');
        const file = path.join(location, `${String(index + 1).padStart(3, '0')}-${target.partition}.img`), tool = evidence.tools.find(item => item.fsType === target.fsType);
        const placeholder = await open(file, 'wx'), emptyIdentity = identity(await placeholder.stat({bigint: true})); await placeholder.close(); await this.#owned(record);
        const command = invocation(target, file, tool);
        progress(onProgress, {phase: 'generating-filesystem', partition: target.partition, completed: index, total: chosen.length});
        await this.#owned(record); await this.#verifyTools(evidence, active);
        const empty = await lstat(file, {bigint: true});
        if (!empty.isFile() || empty.isSymbolicLink() || await realpath(file) !== file || !same(identity(empty), emptyIdentity)) throw fail('OWNERSHIP_CHANGED', '本次生成目标文件被替换，未运行生成器');
        const response = await this.runner(tool.path, command.args, {...command, cwd: location, signal: active, timeoutMs: 30 * 60_000});
        commandSucceeded(response); abort(active); await this.#owned(record); await this.#verifyTools(evidence, active);
        const produced = await regularSnapshot(file, active), prefix = Buffer.alloc(8192);
        const sparse = await inspectSparseImage({imagePath: file, signal: active, maxExpandedSize: target.capacity, sink: (data, offset) => { if (offset < prefix.length) data.copy(prefix, offset, 0, Math.min(data.length, prefix.length - offset)); }, onProgress: event => progress(onProgress, {...event, phase: 'verifying-generated-filesystem', partition: target.partition})});
        if (sparse.expandedSize !== target.capacity || sparse.blockSize !== 4096 || sparse.source.sha256 !== produced.sha256 || !same(sparse.source.identity, produced.identity)) throw fail('IMAGE_INVALID', '生成镜像的 Sparse 块大小、展开容量或来源身份不符');
        const geometry = filesystemGeometry(prefix, target);
        record.images.push({...target, ...produced, format: 'sparse', expandedSize: sparse.expandedSize, expandedSha256: sparse.expandedSha256, checksums: sparse.checksums, filesystem: geometry, generator: {path: tool.path, sha256: tool.sha256, version: tool.version}, invocation: {args: command.args, env: command.env ?? {}}});
        progress(onProgress, {phase: 'filesystem-ready', partition: target.partition, completed: index + 1, total: chosen.length});
      }
      await this.#owned(record); await this.#verifyTools(evidence, active);
      const manifestPath = path.join(record.directory, 'manifest.json'), manifestText = JSON.stringify({sourceRevision: REVISION, id: record.id, tools: evidence, images: record.images}, null, 2);
      await writeFile(manifestPath, manifestText, {flag: 'wx'}); record.manifest = await regularSnapshot(manifestPath, active);
      record.result = {id: record.id, directory: record.directory, manifestPath, tools: evidence, images: record.images, space: {availableBytes: String(availableBytes), requiredMinimumBytes: String(requiredMinimumBytes), policy: 'minimum-staging-reserve; generator failures still precede all erases'}, status: 'ready'};
      await this.#verifyRecord(record, active); abort(active); return clone(record.result);
    } catch (error) {
      let final = error;
      if (active.aborted) { try { abort(active); } catch (cancelled) { final = cancelled; } }
      if (record) { const cleanup = await this.#cleanup(record); final.formatResult = {id: record.id, directory: record.directory, images: clone(record.images), status: active.aborted ? 'cancelled' : 'failed', cancelled: active.aborted, cleanup}; if (record.removed) this.#preparations.delete(record.id); }
      else if (createdDirectory) final.formatResult = {directory: createdDirectory, images: [], status: active.aborted ? 'cancelled' : 'failed', cancelled: active.aborted, cleanup: {status: 'retained', directory: createdDirectory, warnings: ['暂存目录创建后未取得完整归属证据，没有尝试清理该路径']}};
      throw final;
    }
  }); }
  #require(preparation) {
    const record = this.#preparations.get(preparation?.id);
    if (!record || !record.result || !same(preparation, record.result)) throw fail('PREPARATION_INVALID', '准备记录不存在或已被修改，不能使用 renderer 构造的镜像');
    return record;
  }
  async #verifyRecord(record, signal) {
    abort(signal); await this.#owned(record); await this.#verifyTools(record.evidence, signal);
    for (const image of record.images) await unchanged(image, signal);
    if (record.manifest) await unchanged(record.manifest, signal);
    await this.#owned(record); return {verified: true, id: record.id};
  }
  verify(preparation, {signal} = {}) { return this.#job(signal, active => this.#verifyRecord(this.#require(preparation), active)); }
  async disposePreparation(preparation) {
    const record = this.#require(preparation), result = await this.#cleanup(record);
    if (record.removed) this.#preparations.delete(record.id);
    return result;
  }
  async dispose() {
    this.#disposed = true;
    for (const job of this.#jobs) job.controller.abort();
    await Promise.allSettled([...this.#jobs].map(job => job.promise));
    const results = [];
    for (const record of this.#preparations.values()) results.push(await this.#cleanup(record));
    this.#preparations.clear();
    return {status: 'disposed', cleanup: results, warnings: results.flatMap(item => item.warnings ?? [])};
  }
}
