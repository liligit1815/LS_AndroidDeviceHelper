import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {crc32} from 'node:zlib';
import {setImmediate as yieldLoop} from 'node:timers/promises';
import {open, lstat, realpath, statfs, mkdtemp, writeFile, link, unlink} from 'node:fs/promises';
import {requireWritableDirectory} from './validators.mjs';

const MAGIC = 0xed26ff3a, MAX_BYTES = 16 * 1024 ** 4, BUFFER_SIZE = 1024 * 1024;
const clone = value => structuredClone(value);
const digest = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const fail = (suffix, message, cause) => Object.assign(new Error(message, cause ? {cause} : undefined), {code: `SPARSE_IMAGE_${suffix}`});
const abort = signal => { if (signal?.aborted) throw Object.assign(fail('CANCELLED', 'Sparse 镜像处理已取消，已产生的文件和实际状态会保留'), {name: 'AbortError'}); };
const progress = (callback, data) => { try { callback?.(clone(data)); } catch { /* A renderer callback cannot control the conversion. */ } };
const identity = stat => Object.fromEntries(['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].map(key => [key, String(stat[key])]));
const same = (left, right) => JSON.stringify(identity(left)) === JSON.stringify(identity(right));
const absolute = value => { if (typeof value !== 'string' || !path.isAbsolute(value) || /[\0\r\n]/.test(value)) throw fail('PATH', '请选择有效的绝对文件或目录路径'); return path.resolve(value); };
const hex32 = value => value.toString(16).padStart(8, '0');

/** Android libsparse 1.x wire format, independently implemented from its spec. */
export function parseSparseHeader(header, fileSize, {maxExpandedSize = MAX_BYTES} = {}) {
  if (!Buffer.isBuffer(header) || header.length < 4 || header.readUInt32LE(0) !== MAGIC) throw fail('NOT_SPARSE', '输入不是 Android Sparse 镜像；raw 镜像无需展开');
  if (header.length < 28 || !Number.isSafeInteger(fileSize) || fileSize < 28 || fileSize > MAX_BYTES) throw fail('TRUNCATED', 'Sparse 文件头不完整或文件大小超限');
  if (!Number.isSafeInteger(maxExpandedSize) || maxExpandedSize < 1 || maxExpandedSize > MAX_BYTES) throw fail('LIMIT', '展开容量上限无效');
  const majorVersion = header.readUInt16LE(4), minorVersion = header.readUInt16LE(6), fileHeaderSize = header.readUInt16LE(8), chunkHeaderSize = header.readUInt16LE(10);
  const blockSize = header.readUInt32LE(12), totalBlocks = header.readUInt32LE(16), totalChunks = header.readUInt32LE(20), imageChecksum = header.readUInt32LE(24);
  const expanded = BigInt(blockSize) * BigInt(totalBlocks);
  if (majorVersion !== 1) throw fail('VERSION', '只支持 Android Sparse 1.x 主版本');
  if (fileHeaderSize < 28 || chunkHeaderSize < 12 || fileHeaderSize > fileSize || !blockSize || blockSize % 4 || !totalBlocks || !totalChunks ||
    BigInt(fileHeaderSize) + BigInt(totalChunks) * BigInt(chunkHeaderSize) > BigInt(fileSize)) throw fail('HEADER', 'Sparse 文件头尺寸、块大小或块汇总无效');
  if (expanded > BigInt(maxExpandedSize)) throw fail('LIMIT', 'Sparse 展开容量超出安全上限');
  return {format: 'android-sparse', majorVersion, minorVersion, fileHeaderSize, chunkHeaderSize, blockSize, totalBlocks, totalChunks, expandedSize: Number(expanded), imageChecksum};
}

/**
 * Reads every source byte once, verifies all CRC checkpoints and produces the
 * expanded byte stream in bounded buffers. DONT_CARE is explicitly all zeros.
 * Optional sink is internal, never renderer supplied.
 */
export async function inspectSparseImage({imagePath, signal, onProgress, sink, maxExpandedSize = MAX_BYTES} = {}) {
  abort(signal); const lexical = absolute(imagePath), original = await lstat(lexical, {bigint: true});
  if (!original.isFile() || original.isSymbolicLink()) throw fail('SOURCE', '输入必须是普通 Sparse 文件，不能是符号链接');
  const canonical = await realpath(lexical), handle = await open(canonical, 'r');
  try {
    const before = await handle.stat({bigint: true}), fileSize = Number(before.size);
    if (!same(before, original) || !before.isFile() || !Number.isSafeInteger(fileSize) || fileSize < 4 || fileSize > MAX_BYTES) throw fail('SOURCE', '输入文件在打开时变化或大小无效');
    let sourcePosition = 0, outputPosition = 0, runningCrc = 0, yieldedAt = 0;
    const sourceHash = createHash('sha256'), outputHash = createHash('sha256');
    async function read(length) {
      abort(signal);
      if (!Number.isSafeInteger(length) || length < 0 || length > BUFFER_SIZE || sourcePosition + length > fileSize) throw fail('TRUNCATED', 'Sparse 数据长度越界或文件截断');
      const data = Buffer.allocUnsafe(length); let consumed = 0;
      while (consumed < length) { const {bytesRead} = await handle.read(data, consumed, length - consumed, sourcePosition + consumed); if (!bytesRead) throw fail('TRUNCATED', 'Sparse 数据提前结束'); consumed += bytesRead; }
      sourceHash.update(data); sourcePosition += length; return data;
    }
    const header = parseSparseHeader(await read(Math.min(28, fileSize)), fileSize, {maxExpandedSize});
    if (header.fileHeaderSize > 28) await read(header.fileHeaderSize - 28);
    const chunkCounts = {raw: 0, fill: 0, dontCare: 0, crc32: 0};
    let parsedBlocks = 0, checkpoints = 0;
    async function emit(data, chunkIndex) {
      abort(signal); outputHash.update(data); runningCrc = crc32(data, runningCrc);
      if (sink) await sink(data, outputPosition);
      outputPosition += data.length;
      progress(onProgress, {phase: sink ? 'expanding' : 'inspecting-sparse', imagePath: canonical, bytes: outputPosition, totalBytes: header.expandedSize, sourceBytes: sourcePosition, sourceTotalBytes: fileSize, chunkIndex, totalChunks: header.totalChunks});
      if (outputPosition - yieldedAt >= 4 * BUFFER_SIZE) { await yieldLoop(); yieldedAt = outputPosition; }
      abort(signal);
    }
    for (let index = 0; index < header.totalChunks; index++) {
      const raw = await read(header.chunkHeaderSize), type = raw.readUInt16LE(0), reserved = raw.readUInt16LE(2), blocks = raw.readUInt32LE(4), totalSize = raw.readUInt32LE(8);
      const outputBytesBig = BigInt(blocks) * BigInt(header.blockSize), dataSize = totalSize - header.chunkHeaderSize;
      if (reserved !== 0 || totalSize < header.chunkHeaderSize || sourcePosition + dataSize > fileSize || parsedBlocks + blocks > header.totalBlocks || outputBytesBig > BigInt(header.expandedSize - outputPosition)) throw fail('CHUNK', `Sparse 第 ${index + 1} 块的长度、保留字段或块汇总无效`);
      const outputBytes = Number(outputBytesBig);
      if (type === 0xcac4) {
        if (blocks !== 0 || dataSize !== 4) throw fail('CHUNK', 'CRC32 块必须包含 4 字节校验值且不产生输出块');
        const expected = (await read(4)).readUInt32LE(0);
        if (expected !== runningCrc) throw fail('CRC_MISMATCH', `Sparse 第 ${index + 1} 块的 CRC32 与此前累计展开数据不符`);
        chunkCounts.crc32++; checkpoints++; continue;
      }
      if (!blocks) throw fail('CHUNK', 'Sparse 数据块不能为空');
      if (type === 0xcac1) {
        if (dataSize !== outputBytes) throw fail('CHUNK', 'RAW 块数据长度与展开字节数不符');
        chunkCounts.raw++;
        for (let remaining = outputBytes; remaining;) { const bytes = await read(Math.min(BUFFER_SIZE, remaining)); await emit(bytes, index); remaining -= bytes.length; }
      } else if (type === 0xcac2 || type === 0xcac3) {
        if (dataSize !== (type === 0xcac2 ? 4 : 0)) throw fail('CHUNK', 'FILL 或 DONT_CARE 块含错误的数据长度');
        const fill = type === 0xcac2 ? await read(4) : Buffer.alloc(4);
        const bytes = Buffer.allocUnsafe(Math.min(BUFFER_SIZE, outputBytes)); bytes.fill(fill);
        chunkCounts[type === 0xcac2 ? 'fill' : 'dontCare']++;
        for (let remaining = outputBytes; remaining;) { const part = bytes.subarray(0, Math.min(bytes.length, remaining)); await emit(part, index); remaining -= part.length; }
      } else throw fail('CHUNK_TYPE', `未知 Sparse 块类型 0x${type.toString(16)}`);
      parsedBlocks += blocks;
    }
    if (sourcePosition !== fileSize || parsedBlocks !== header.totalBlocks || outputPosition !== header.expandedSize) throw fail('LENGTH', 'Sparse 文件尾、块数量或展开长度与文件头不符');
    if (header.imageChecksum !== 0 && header.imageChecksum !== runningCrc) throw fail('CRC_MISMATCH', 'Sparse 文件头中的完整镜像 CRC32 不匹配');
    const after = await handle.stat({bigint: true}), afterPath = await lstat(lexical, {bigint: true});
    if (!same(before, after) || !same(before, afterPath) || await realpath(lexical) !== canonical) throw fail('SOURCE_CHANGED', '读取期间源镜像发生变化，结果无效');
    abort(signal);
    return {...header, source: {path: canonical, fileSize, sha256: sourceHash.digest('hex'), identity: identity(after)}, chunkCounts, expandedSha256: outputHash.digest('hex'),
      checksums: {algorithm: 'CRC-32/ISO-HDLC', expandedCrc32: hex32(runningCrc), header: header.imageChecksum === 0 ? 'not-present' : 'verified', checkpointsVerified: checkpoints}, dontCare: 'zero-filled'};
  } finally { await handle.close(); }
}

async function sourceSnapshot(filename, signal) {
  const beforePath = await lstat(filename, {bigint: true}); if (!beforePath.isFile() || beforePath.isSymbolicLink()) throw fail('SOURCE_CHANGED', '源镜像不再是原普通文件');
  const canonical = await realpath(filename), handle = await open(canonical, 'r');
  try {
    const before = await handle.stat({bigint: true}); if (!same(beforePath, before) || before.size < 0n || before.size > BigInt(MAX_BYTES)) throw fail('SOURCE_CHANGED', '源镜像打开时变化或长度超限');
    const hash = createHash('sha256'), buffer = Buffer.alloc(BUFFER_SIZE); let offset = 0;
    while (offset < Number(before.size)) { abort(signal); const {bytesRead} = await handle.read(buffer, 0, Math.min(buffer.length, Number(before.size) - offset), offset); if (!bytesRead) throw fail('SOURCE_CHANGED', '源镜像被截断'); hash.update(buffer.subarray(0, bytesRead)); offset += bytesRead; }
    if (!same(before, await handle.stat({bigint: true})) || !same(before, await lstat(filename, {bigint: true})) || canonical !== await realpath(filename)) throw fail('SOURCE_CHANGED', '源镜像读取期间变化');
    return {path: canonical, fileSize: Number(before.size), sha256: hash.digest('hex'), identity: identity(before)};
  } finally { await handle.close(); }
}

export class SparseImageService {
  constructor({now = Date.now, ttlMs = 30 * 60_000, closeManifestFile = handle => handle.close(), getAvailableBytes = async directory => { const fs = await statfs(directory, {bigint: true}); return fs.bavail * fs.bsize; }} = {}) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || typeof now !== 'function' || typeof getAvailableBytes !== 'function' || typeof closeManifestFile !== 'function') throw fail('INPUT', 'Sparse 服务参数无效');
    this.now = now; this.ttlMs = ttlMs; this.getAvailableBytes = getAvailableBytes; this.closeManifestFile = closeManifestFile; this.inspections = new Map(); this.running = new Map(); this.controllers = new Map(); this.disposed = false;
  }
  async inspect({imagePath, signal, onProgress} = {}) {
    if (this.disposed) throw fail('STOPPED', 'Sparse 服务已停止');
    const jobId = randomUUID(), controller = new AbortController(); this.controllers.set(jobId, controller);
    signal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const running = (async () => {
    const info = await inspectSparseImage({imagePath, signal, onProgress});
    const createdAt = this.now(), inspectionId = randomUUID();
    const result = {...info, inspectionId, createdAt, expiresAt: createdAt + this.ttlMs, canExpand: true}; result.inspectionHash = digest(result);
    for (const [id, value] of this.inspections) if (value.expiresAt <= createdAt) this.inspections.delete(id);
    if (this.inspections.size >= 64) this.inspections.delete(this.inspections.keys().next().value);
    if (this.disposed) throw fail('STOPPED', 'Sparse 服务已停止');
    this.inspections.set(inspectionId, clone(result)); return clone(result);
    })();
    this.running.set(jobId, running);
    try { return await running; } finally { this.running.delete(jobId); this.controllers.delete(jobId); }
  }
  release({inspectionId} = {}) { return this.inspections.delete(inspectionId); }
  async expand({inspectionId, inspectionHash, outputDirectory, signal, onProgress} = {}) {
    const plan = this.inspections.get(inspectionId);
    if (this.disposed || !plan || this.now() >= plan.expiresAt || inspectionHash !== plan.inspectionHash) throw fail('TOKEN', 'Sparse 预检不存在、已消费、过期或摘要不符');
    const output = absolute(outputDirectory); this.inspections.delete(inspectionId);
    const controller = new AbortController(); this.controllers.set(inspectionId, controller);
    signal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const result = {inspectionId, inspectionHash, directory: null, imagePath: null, partialPath: null, manifestPath: null, status: 'running', cancelled: false, bytesWritten: 0, expandedSize: plan.expandedSize, cleanup: {status: 'not-created'}};
    const running = (async () => {
      let destination, owned, manifest, manifestHandle, manifestIdentity;
      const closeManifest = async () => {
        const handle = manifestHandle; manifestHandle = null;
        if (handle) try { await this.closeManifestFile(handle); }
        catch (error) { result.warnings ??= []; result.warnings.push({code: 'SPARSE_IMAGE_MANIFEST_CLOSE', message: `关闭本次清单句柄时返回错误：${error.message}`, manifestPath: result.manifestPath}); }
      };
      async function assertOwned() {
        const current = await lstat(result.directory, {bigint: true});
        if (!current.isDirectory() || current.isSymbolicLink() || String(current.dev) !== owned.dev || String(current.ino) !== owned.ino || await realpath(result.directory) !== result.directory) throw fail('OUTPUT_CHANGED', '本次展开目录身份变化，已停止输出');
      }
      async function saveManifest(value) {
        await assertOwned(); const current = await lstat(result.manifestPath, {bigint: true});
        if (!current.isFile() || current.isSymbolicLink() || String(current.dev) !== manifestIdentity.dev || String(current.ino) !== manifestIdentity.ino) throw fail('OUTPUT_CHANGED', '本次清单文件身份变化');
        const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n'); await manifestHandle.truncate(0); let offset = 0;
        while (offset < bytes.length) { const {bytesWritten} = await manifestHandle.write(bytes, offset, bytes.length - offset, offset); if (!bytesWritten) throw fail('OUTPUT', '清单写入未前进'); offset += bytesWritten; }
        await manifestHandle.sync();
      }
      try {
        abort(signal); const root = await realpath(await requireWritableDirectory(output));
        const rootIdentity = await lstat(root, {bigint: true});
        const source = await sourceSnapshot(plan.source.path, signal);
        if (JSON.stringify(source) !== JSON.stringify(plan.source)) throw fail('SOURCE_CHANGED', '源 Sparse 镜像与预检不符，请重新分析');
        const free = await this.getAvailableBytes(root);
        if (!(typeof free === 'bigint' || typeof free === 'number' && Number.isSafeInteger(free)) || BigInt(free) < BigInt(plan.expandedSize) + 1024n * 1024n) throw fail('SPACE', '输出磁盘空间不足或无法确认可用空间');
        const rootNow = await lstat(root, {bigint: true});
        if (!rootNow.isDirectory() || rootNow.isSymbolicLink() || rootNow.dev !== rootIdentity.dev || rootNow.ino !== rootIdentity.ino || await realpath(root) !== root) throw fail('OUTPUT_CHANGED', '输出父目录身份变化');
        abort(signal); result.directory = await mkdtemp(path.join(root, 'Sparse_')); result.cleanup = {status: 'retained', reason: '只保留本次新建的展开目录，不覆盖已有文件'};
        owned = identity(await lstat(result.directory, {bigint: true})); await assertOwned();
        result.partialPath = path.join(result.directory, 'image.raw.img.part'); result.manifestPath = path.join(result.directory, 'manifest.json'); result.cleanup = {status: 'retained', reason: '只保留本次新建的展开目录，不覆盖已有文件'};
        await writeFile(path.join(result.directory, '.lsadh-owned.json'), JSON.stringify({kind: 'sparse-expansion', inspectionId, directory: result.directory, dev: owned.dev, ino: owned.ino}) + '\n', {flag: 'wx'});
        manifest = {schemaVersion: 1, operation: 'android-sparse-expand', complete: false, status: 'running', inspectionId, inspectionHash, source: plan.source, expandedSize: plan.expandedSize, expectedSha256: plan.expandedSha256, dontCare: 'zero-filled', chunkCounts: plan.chunkCounts, checksums: plan.checksums, bytesWritten: 0};
        manifestHandle = await open(result.manifestPath, 'wx'); manifestIdentity = identity(await manifestHandle.stat({bigint: true})); await saveManifest(manifest);
        destination = await open(result.partialPath, 'wx');
        const actual = await inspectSparseImage({imagePath: plan.source.path, signal, onProgress, sink: async (data, offset) => {
          abort(signal); let written = 0;
          while (written < data.length) { const {bytesWritten} = await destination.write(data, written, data.length - written, offset + written); if (!bytesWritten) throw fail('OUTPUT', '展开镜像写入没有前进'); written += bytesWritten; result.bytesWritten += bytesWritten; }
        }});
        if (JSON.stringify(actual.source) !== JSON.stringify(plan.source) || actual.expandedSize !== plan.expandedSize || actual.expandedSha256 !== plan.expandedSha256) throw fail('SOURCE_CHANGED', '展开数据与预检摘要不符');
        await destination.sync(); await destination.close(); destination = null; await assertOwned();
        const verified = await sourceSnapshot(result.partialPath, signal);
        if (verified.fileSize !== plan.expandedSize || verified.sha256 !== plan.expandedSha256) throw fail('VERIFY', '展开文件的完整读回摘要不符');
        // Revalidate source after output verification, not only while decoding it.
        if (JSON.stringify(await sourceSnapshot(plan.source.path, signal)) !== JSON.stringify(plan.source)) throw fail('SOURCE_CHANGED', '输出校验期间源 Sparse 镜像发生变化');
        abort(signal); await assertOwned();
        const finalPath = path.join(result.directory, 'image.raw.img'); await link(result.partialPath, finalPath); result.imagePath = finalPath;
        result.sha256 = verified.sha256; result.source = clone(plan.source); result.status = 'complete';
        manifest = {...manifest, complete: true, status: 'complete', bytesWritten: result.bytesWritten, imagePath: finalPath, sha256: verified.sha256};
        // The manifest is exclusively owned; a failure to update it keeps a
        // failed result even if the independently verified raw file was linked.
        await saveManifest(manifest);
        try { await unlink(result.partialPath); result.partialPath = null; } catch (error) { result.cleanup.reason = `raw 已验证，临时硬链接清理失败：${error.message}`; }
        result.manifest = manifest; await closeManifest(); progress(onProgress, {phase: 'complete', bytes: result.bytesWritten, totalBytes: plan.expandedSize, directory: result.directory});
        return clone(result);
      } catch (error) {
        try { await destination?.close(); } catch { /* preserve original error */ }
        const actualError = error.code?.startsWith('SPARSE_IMAGE_') ? error : fail(signal?.aborted ? 'CANCELLED' : 'FAILED', error.message, error);
        if (actualError.code === 'SPARSE_IMAGE_CANCELLED') actualError.name = 'AbortError';
        result.status = actualError.code === 'SPARSE_IMAGE_CANCELLED' ? 'cancelled' : 'failed'; result.cancelled = result.status === 'cancelled'; result.error = {code: actualError.code, message: actualError.message};
        if (manifest && result.manifestPath) {
          try { manifest = {...manifest, complete: false, status: result.status, bytesWritten: result.bytesWritten, error: result.error}; await saveManifest(manifest); result.manifest = manifest; }
          catch (manifestError) { result.manifestError = manifestError.message; }
        }
        await closeManifest(); actualError.expansionResult = clone(result); throw actualError;
      } finally { await closeManifest(); }
    })();
    this.running.set(inspectionId, running);
    try { return await running; } finally { this.running.delete(inspectionId); this.controllers.delete(inspectionId); }
  }
  async dispose() { this.disposed = true; this.inspections.clear(); for (const controller of this.controllers.values()) controller.abort(); await Promise.allSettled(this.running.values()); }
}
