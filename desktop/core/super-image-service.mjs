import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {crc32} from 'node:zlib';
import {setImmediate as yieldLoop} from 'node:timers/promises';
import {open, lstat, realpath, statfs, mkdtemp, writeFile, link, unlink} from 'node:fs/promises';
import {inspectSparseImage, parseSparseHeader} from './sparse-image-service.mjs';
import {readLpGeometry, parseLpImageMetadata, buildLpLayout} from './lp-image-format.mjs';
import {importSuperDefinition} from './super-definition-source.mjs';
import {SuperPostprocessService} from './super-postprocess-service.mjs';

const BUFFER = 1024 * 1024, MAX_SIZE = 16 * 1024 ** 4, MAX_PREFIX = 64 * BUFFER, MAX_INDEX = 262144;
const clone = value => structuredClone(value), hash = value => createHash('sha256').update(value).digest('hex');
const digest = value => hash(JSON.stringify(value));
const fail = (code, message, cause) => Object.assign(new Error(message, cause ? {cause} : undefined), {code: `SUPER_IMAGE_${code}`});
const abort = signal => { if (signal?.aborted) throw Object.assign(fail('CANCELLED', 'Super 镜像任务已取消；保留本次实际生成的文件状态'), {name: 'AbortError'}); };
const progress = (callback, value) => { try { callback?.(clone(value)); } catch {} };
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const identity = stat => Object.fromEntries(['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].map(key => [key, String(stat[key])]));
const absolute = value => { if (typeof value !== 'string' || !path.isAbsolute(value) || /[\0\r\n]/.test(value)) throw fail('INPUT', '请选择有效绝对路径'); return path.resolve(value); };
const safeSize = value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_SIZE;
const filenameSafe = name => typeof name === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(name) && !/[. ]$/.test(name) && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name);
async function writeAll(handle, data, offset) {
  let written = 0;
  while (written < data.length) { const result = await handle.write(data, written, data.length - written, offset + written); if (!result.bytesWritten) throw fail('OUTPUT', '输出写入没有前进'); written += result.bytesWritten; }
}
async function readExact(handle, length, position) {
  if (!Number.isSafeInteger(length) || length < 0 || length > MAX_PREFIX || !safeSize(position)) throw fail('LIMIT', '读取范围超限');
  const bytes = Buffer.alloc(length); let offset = 0;
  while (offset < length) { const {bytesRead} = await handle.read(bytes, offset, length - offset, position + offset); if (!bytesRead) throw fail('SOURCE_CHANGED', '读取文件提前结束'); offset += bytesRead; }
  return bytes;
}
async function fileSnapshot(filename, {signal, onProgress} = {}) {
  abort(signal); const requestedPath = absolute(filename), beforePath = await lstat(requestedPath, {bigint: true}), canonical = await realpath(requestedPath);
  if (!beforePath.isFile() || beforePath.isSymbolicLink() || !safeSize(Number(beforePath.size))) throw fail('INPUT', '来源必须是容量受限的普通文件，不能是链接');
  const handle = await open(canonical, 'r');
  try {
    const before = await handle.stat({bigint: true}); if (!equal(identity(beforePath), identity(before))) throw fail('SOURCE_CHANGED', '来源打开时变化');
    const fileSize = Number(before.size), digest = createHash('sha256'), buffer = Buffer.alloc(BUFFER);
    for (let offset = 0; offset < fileSize;) {
      abort(signal); const {bytesRead} = await handle.read(buffer, 0, Math.min(buffer.length, fileSize - offset), offset); if (!bytesRead) throw fail('SOURCE_CHANGED', '来源被截断');
      digest.update(buffer.subarray(0, bytesRead)); offset += bytesRead;
      progress(onProgress, {phase: 'hashing-source', path: canonical, bytes: offset, totalBytes: fileSize}); if (offset % (4 * BUFFER) === 0) await yieldLoop();
    }
    if (!equal(identity(before), identity(await handle.stat({bigint: true}))) || !equal(identity(before), identity(await lstat(requestedPath, {bigint: true}))) || await realpath(requestedPath) !== canonical) throw fail('SOURCE_CHANGED', '来源读取期间变化');
    abort(signal); return {path: canonical, requestedPath, fileSize, sha256: digest.digest('hex'), identity: identity(before)};
  } finally { await handle.close(); }
}
async function verifyFile(file, signal, onProgress) {
  const current = await fileSnapshot(file.requestedPath ?? file.path, {signal, onProgress});
  if (current.path !== file.path || current.fileSize !== file.fileSize || current.sha256 !== file.sha256 || !equal(current.identity, file.identity)) throw fail('SOURCE_CHANGED', `来源与已保存快照不符：${file.path}`);
}
async function imageSnapshot(imagePath, {signal, onProgress, maxExpandedSize = MAX_SIZE} = {}) {
  abort(signal); const requestedPath = absolute(imagePath), preliminary = await lstat(requestedPath, {bigint: true});
  if (!preliminary.isFile() || preliminary.isSymbolicLink() || !safeSize(Number(preliminary.size)) || !safeSize(maxExpandedSize)) throw fail('INPUT', '来源必须是容量受限的普通文件');
  const handle = await open(await realpath(requestedPath), 'r');
  try {
    if (!equal(identity(preliminary), identity(await handle.stat({bigint: true})))) throw fail('SOURCE_CHANGED', '镜像头读取前来源变化');
    const head = await readExact(handle, Math.min(28, Number(preliminary.size)), 0), isSparse = head.length >= 4 && head.readUInt32LE(0) === 0xed26ff3a;
    // Reject impossible inputs from their actual header/stat before hashing
    // gigabytes of RAW data or a tiny Sparse file's enormous virtual zeros.
    const header = isSparse ? parseSparseHeader(head, Number(preliminary.size)) : null;
    if ((header?.expandedSize ?? Number(preliminary.size)) > maxExpandedSize) throw fail('FORMAT', '镜像大于定义容量，不自动扩大分区');
    if (header?.totalChunks > MAX_INDEX) throw fail('LIMIT', `Sparse 索引最多支持 ${MAX_INDEX} 个块，未展开或写入任何文件`);
    const source = await fileSnapshot(requestedPath, {signal, onProgress});
    if (!equal(source.identity, identity(preliminary))) throw fail('SOURCE_CHANGED', '镜像头与完整来源快照不符');
    if (!isSparse) {
      if (['1f8b', '504b0304', 'fd377a585a00', '28b52ffd', '425a68', '377abcaf271c'].some(magic => head.subarray(0, magic.length / 2).toString('hex') === magic)) throw fail('FORMAT', '请先解压归档文件，不能把压缩数据作为 raw 分区字节');
      return {...source, format: 'raw', expandedSize: source.fileSize, expandedSha256: source.sha256, index: null};
    }
    const sparse = await inspectSparseImage({imagePath: source.path, signal, maxExpandedSize, onProgress: value => progress(onProgress, {...value, phase: 'verifying-sparse'})});
    if (sparse.source.sha256 !== source.sha256 || !equal(sparse.source.identity, source.identity)) throw fail('SOURCE_CHANGED', 'Sparse 来源在校验前变化');
    // The shared strict parser above owns validation. This bounded index only
    // maps its verified RAW/FILL/ZERO bytes for random partition reads.
    const index = []; let input = header.fileHeaderSize, output = 0;
    for (let chunk = 0; chunk < header.totalChunks; chunk++) {
      abort(signal); const item = await readExact(handle, header.chunkHeaderSize, input), type = item.readUInt16LE(0), length = item.readUInt32LE(4) * header.blockSize, total = item.readUInt32LE(8);
      if (total < header.chunkHeaderSize || input + total > source.fileSize || !safeSize(output + length)) throw fail('SOURCE_CHANGED', '索引读取期间 Sparse 边界变化');
      if (type !== 0xcac4) {
        const segment = {start: output, length, type: type === 0xcac1 ? 'raw' : type === 0xcac2 ? 'fill' : type === 0xcac3 ? 'zero' : null, inputOffset: input + header.chunkHeaderSize};
        if (!segment.type) throw fail('SOURCE_CHANGED', 'Sparse 索引块类型变化');
        if (segment.type === 'fill') segment.fill = (await readExact(handle, 4, segment.inputOffset)).toString('hex');
        index.push(segment); output += length;
      }
      input += total;
    }
    if (input !== source.fileSize || output !== sparse.expandedSize || !equal(identity(await handle.stat({bigint: true})), source.identity)) throw fail('SOURCE_CHANGED', 'Sparse 索引与已验证内容不符');
    await verifyFile(source, signal);
    return {...source, format: 'sparse', expandedSize: sparse.expandedSize, expandedSha256: sparse.expandedSha256, checksums: sparse.checksums, dontCare: sparse.dontCare, index};
  } finally { await handle.close(); }
}
function publicImage(image) { const {index, ...result} = image; return clone(result); }
async function imageReader(image) {
  const handle = await open(image.path, 'r');
  if (!equal(identity(await handle.stat({bigint: true})), image.identity)) { await handle.close(); throw fail('SOURCE_CHANGED', '来源打开时与计划不符'); }
  return {close: () => handle.close(), read: async (offset, length, signal) => {
    abort(signal); if (!safeSize(offset) || !Number.isSafeInteger(length) || length < 0 || length > MAX_PREFIX || offset + length > image.expandedSize) throw fail('FORMAT', '镜像读取范围越界');
    if (!image.index) return readExact(handle, length, offset);
    const bytes = Buffer.alloc(length); let completed = 0;
    let low = 0, high = image.index.length;
    while (low < high) { const middle = Math.floor((low + high) / 2), segment = image.index[middle]; if (segment.start + segment.length <= offset) low = middle + 1; else high = middle; }
    for (let i = low; completed < length; i++) {
      abort(signal); const segment = image.index[i], position = offset + completed;
      if (!segment || position < segment.start || position >= segment.start + segment.length) throw fail('FORMAT', 'Sparse 索引无法覆盖请求');
      const within = position - segment.start, count = Math.min(length - completed, segment.length - within);
      if (segment.type === 'raw') (await readExact(handle, count, segment.inputOffset + within)).copy(bytes, completed);
      else if (segment.type === 'fill') { const pattern = Buffer.from(segment.fill, 'hex'); for (let n = 0; n < count; n++) bytes[completed + n] = pattern[(within + n) % 4]; }
      completed += count;
    }
    return bytes;
  }};
}
async function parseImageMetadata(image, slotNumber, signal) {
  const reader = await imageReader(image);
  try {
    if (image.expandedSize < 12288) throw fail('FORMAT', '镜像太短，缺少完整 Super 几何');
    const geometry = readLpGeometry(await reader.read(0, 12288, signal));
    if (!Number.isSafeInteger(geometry.metadataRegionSize) || geometry.metadataRegionSize > MAX_PREFIX || geometry.metadataRegionSize > image.expandedSize) throw fail('LIMIT', 'Super 元数据区域过大或越界');
    const prefix = await reader.read(0, geometry.metadataRegionSize, signal);
    return {metadata: parseLpImageMetadata(prefix, {imageSize: image.expandedSize, slotNumber}), prefix};
  } finally { await reader.close(); }
}
function unsupported(metadata, expandedSize) {
  if (metadata.blockDevices.length !== 1 || metadata.blockDevices[0].sizeBytes !== expandedSize || metadata.partitions.some(partition => partition.extents.some(extent => extent.type === 'linear' && extent.targetSource !== 0))) return [{severity: 'error', code: 'SUPER_IMAGE_UNSUPPORTED', message: '当前仅支持一个物理块设备的完整 Super 镜像；不从跨设备 extents 猜测其它来源'}];
  if (metadata.blockDevices.some(device => device.flags !== 0) || metadata.groups.some(group => group.flags !== 0) || metadata.partitions.some(partition => partition.attributes & 2)) return [{severity: 'error', code: 'SUPER_IMAGE_UNSUPPORTED', message: '来源使用槽后缀重写标记；当前保留元数据分析，不猜测目标分区或设备名称'}];
  if (new Set(metadata.partitions.map(partition => partition.name.toLowerCase())).size !== metadata.partitions.length) return [{severity: 'error', code: 'SUPER_IMAGE_UNSUPPORTED', message: '分区名称在 Windows 文件系统中发生大小写冲突，不能完整提取'}];
  return [];
}
function diagnostics(metadata) { return (metadata.warnings ?? []).map(value => typeof value === 'string' ? {severity: 'warning', code: 'SUPER_IMAGE_METADATA_WARNING', message: value} : {severity: 'warning', ...clone(value)}); }
async function partitionHash(reader, partition, signal, onProgress) {
  const digest = createHash('sha256'); let bytes = 0;
  for (const extent of partition.extents) {
    if (!['linear', 'zero'].includes(extent.type) || extent.targetSource !== 0) throw fail('UNSUPPORTED', '分区包含未知或跨设备 extent');
    const size = extent.numSectors * 512;
    for (let offset = 0; offset < size; offset += BUFFER) {
      abort(signal); const count = Math.min(BUFFER, size - offset), data = extent.type === 'zero' ? Buffer.alloc(count) : await reader.read(extent.startSector * 512 + offset, count, signal);
      digest.update(data); bytes += count; progress(onProgress, {phase: 'verifying-partition', partition: partition.name, bytes, totalBytes: partition.sizeBytes}); await yieldLoop();
    }
  }
  if (bytes !== partition.sizeBytes) throw fail('VERIFY', '分区 extent 合计大小不符');
  return digest.digest('hex');
}
async function virtualReader(layout, images) {
  const readers = new Map(), byName = new Map(images.map(item => [item.partition, item.image]));
  try { for (const {partition, image} of images) readers.set(partition, await imageReader(image)); }
  catch (error) { await Promise.allSettled([...readers.values()].map(reader => reader.close())); throw error; }
  const segments = [{offsetBytes: 0, lengthBytes: layout.prefix.length, bytes: layout.prefix}, ...layout.placements].sort((a, b) => a.offsetBytes - b.offsetBytes);
  return {close: () => Promise.allSettled([...readers.values()].map(reader => reader.close())), read: async (offset, length, signal) => {
    abort(signal); const result = Buffer.alloc(length);
    for (const segment of segments) {
      if (segment.offsetBytes >= offset + length) break;
      if (segment.offsetBytes + segment.lengthBytes <= offset) continue;
      const start = Math.max(offset, segment.offsetBytes), count = Math.min(offset + length, segment.offsetBytes + segment.lengthBytes) - start, inside = start - segment.offsetBytes;
      if (segment.bytes) segment.bytes.copy(result, start - offset, inside, inside + count);
      else {
        if (segment.sourceIndex !== 0) throw fail('UNSUPPORTED', '构造布局包含跨设备 placement');
        const image = byName.get(segment.partitionName), inputOffset = segment.partitionOffsetBytes + inside;
        if (!image) throw fail('INPUT', `布局分区缺少已绑定镜像：${segment.partitionName}`);
        if (inputOffset < image.expandedSize) (await readers.get(segment.partitionName).read(inputOffset, Math.min(count, image.expandedSize - inputOffset), signal)).copy(result, start - offset);
      }
    }
    return result;
  }};
}
async function writeSuper(handle, reader, imageSize, format, row, output, signal, onProgress) {
  const digest = createHash('sha256'), zeros = Buffer.alloc(BUFFER); let checksum = 0, chunks = 0, zeroBlocks = 0, physical = format === 'sparse' ? 28 : 0;
  const append = async data => { await output.assert(); await writeAll(handle, data, physical); physical += data.length; row.bytesWritten = physical; };
  const flushZeros = async () => {
    if (!zeroBlocks) return;
    const chunk = Buffer.alloc(16); chunk.writeUInt16LE(0xcac2); chunk.writeUInt32LE(zeroBlocks, 4); chunk.writeUInt32LE(16, 8); await append(chunk); chunks++; zeroBlocks = 0;
  };
  if (format === 'sparse') await writeAll(handle, Buffer.alloc(28), 0);
  for (let offset = 0; offset < imageSize; offset += BUFFER) {
    abort(signal); const data = await reader.read(offset, Math.min(BUFFER, imageSize - offset), signal); digest.update(data); checksum = crc32(data, checksum);
    if (format === 'raw') await append(data);
    else if (data.equals(zeros.subarray(0, data.length))) { zeroBlocks += data.length / 4096; if (zeroBlocks >= 0xffffffff - BUFFER / 4096) await flushZeros(); }
    else {
      await flushZeros(); const chunk = Buffer.alloc(12); chunk.writeUInt16LE(0xcac1); chunk.writeUInt32LE(data.length / 4096, 4); chunk.writeUInt32LE(data.length + 12, 8); await append(chunk); await append(data); chunks++;
    }
    progress(onProgress, {phase: 'building-super', bytes: offset + data.length, totalBytes: imageSize, outputBytes: row.bytesWritten}); await yieldLoop();
  }
  if (format === 'sparse') {
    await flushZeros(); const crc = Buffer.alloc(16); crc.writeUInt16LE(0xcac4); crc.writeUInt32LE(16, 8); crc.writeUInt32LE(checksum, 12); await append(crc); chunks++;
    if (chunks > MAX_INDEX) throw fail('LIMIT', '生成 Sparse 块数超过可复核索引上限，保留未发布文件');
    const header = Buffer.alloc(28); header.writeUInt32LE(0xed26ff3a); header.writeUInt16LE(1, 4); header.writeUInt16LE(28, 8); header.writeUInt16LE(12, 10); header.writeUInt32LE(4096, 12); header.writeUInt32LE(imageSize / 4096, 16); header.writeUInt32LE(chunks, 20); header.writeUInt32LE(checksum, 24); await writeAll(handle, header, 0);
  }
  await handle.sync(); return {expandedSha256: digest.digest('hex'), expandedSize: imageSize, fileSize: physical, ...(format === 'sparse' ? {checksums: {algorithm: 'CRC-32/ISO-HDLC', expandedCrc32: checksum.toString(16).padStart(8, '0'), checkpointsVerified: 1}, chunks} : {})};
}
function sparseOutputBound(layout, images) {
  const byName = new Map(images.map(item => [item.partition, item.image])), ranges = [{start: 0, end: layout.prefix.length}];
  for (const placement of layout.placements) {
    const image = byName.get(placement.partitionName), bytes = Math.max(0, Math.min(placement.lengthBytes, (image?.expandedSize ?? 0) - placement.partitionOffsetBytes));
    if (bytes) ranges.push({start: placement.offsetBytes, end: placement.offsetBytes + bytes});
  }
  const rounded = ranges.map(({start, end}) => ({start: Math.floor(start / BUFFER) * BUFFER, end: Math.min(layout.imageSize, Math.ceil(end / BUFFER) * BUFFER)})).sort((a, b) => a.start - b.start), merged = [];
  for (const range of rounded) { const last = merged.at(-1); if (last && range.start <= last.end) last.end = Math.max(last.end, range.end); else merged.push({...range}); }
  const payload = merged.reduce((sum, range) => sum + range.end - range.start, 0), rawChunks = merged.reduce((sum, range) => sum + Math.ceil((range.end - range.start) / BUFFER), 0);
  // A single nonzero byte makes its complete 1 MiB writer block RAW. Account
  // for the union of those blocks, each chunk header and intervening ZERO runs.
  return payload + rawChunks * 12 + (merged.length + 1) * 16 + 28 + 16;
}

class OwnedOutput {
  constructor(result) { this.result = result; this.handle = null; }
  async create(root) {
    const before = await lstat(root, {bigint: true}); if (!before.isDirectory() || before.isSymbolicLink() || await realpath(root) !== root) throw fail('INPUT', '输出必须为真实目录');
    this.result.directory = await mkdtemp(path.join(root, 'Super_')); this.identity = identity(await lstat(this.result.directory, {bigint: true}));
    if (!equal(identity(before), identity(await lstat(root, {bigint: true})))) {
      // Creating our directory legitimately changes the parent's timestamps.
      const after = await lstat(root, {bigint: true}); if (before.dev !== after.dev || before.ino !== after.ino || await realpath(root) !== root) throw fail('OUTPUT_CHANGED', '输出父目录已被替换');
    }
    this.result.cleanup = {status: 'retained', reason: '保留本次独立输出及真实部分结果，不覆盖已有文件'};
    this.markerPath = path.join(this.result.directory, '.lsadh-owned.json'); this.markerText = JSON.stringify({id: randomUUID(), kind: 'super-image-output'});
    await writeFile(this.markerPath, this.markerText, {flag: 'wx'}); this.marker = await fileSnapshot(this.markerPath);
    this.result.manifestPath = path.join(this.result.directory, 'manifest.json'); this.handle = await open(this.result.manifestPath, 'wx'); this.manifestIdentity = identity(await this.handle.stat({bigint: true}));
    await this.save();
  }
  async assert() {
    const directory = await lstat(this.result.directory, {bigint: true});
    if (!directory.isDirectory() || directory.isSymbolicLink() || String(directory.dev) !== this.identity.dev || String(directory.ino) !== this.identity.ino || await realpath(this.result.directory) !== this.result.directory) throw fail('OUTPUT_CHANGED', '本次输出目录已移动或替换，旧路径不再证明产物位置');
    try { await verifyFile(this.marker); } catch (error) { throw fail('OUTPUT_CHANGED', '输出归属标记变化，旧路径不再证明产物位置', error); }
  }
  async save() {
    await this.assert(); const current = await lstat(this.result.manifestPath, {bigint: true});
    if (!current.isFile() || current.isSymbolicLink() || String(current.dev) !== this.manifestIdentity.dev || String(current.ino) !== this.manifestIdentity.ino) throw fail('OUTPUT_CHANGED', '本次清单被替换');
    const bytes = Buffer.from(JSON.stringify({schemaVersion: 1, ...this.result}, null, 2) + '\n'); await this.handle.truncate(0); await writeAll(this.handle, bytes, 0); await this.handle.sync();
  }
  async close() { if (this.handle) { const handle = this.handle; this.handle = null; try { await handle.close(); } catch (error) { this.result.warnings.push({code: 'SUPER_IMAGE_CLOSE', message: error.message}); } } }
  async publish(row, finalName, verified, signal) {
    await this.assert(); await verifyFile(verified, signal); abort(signal);
    const final = path.join(this.result.directory, finalName); await link(row.partialPath, final); row.path = final; row.pathVerified = false;
    await this.assert();
    // Adding our hard link changes ctime on Windows. Dev/ino, size, mtime and
    // the complete digest must still be exactly those of the verified partial.
    const linked = await fileSnapshot(final), contentIdentity = value => Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'ctimeNs'));
    if (linked.fileSize !== verified.fileSize || linked.sha256 !== verified.sha256 || !equal(contentIdentity(linked.identity), contentIdentity(verified.identity))) throw fail('VERIFY', '发布链接的实际文件与已回读临时文件不符，未标记完成');
    row.status = 'completed'; row.pathVerified = true;
    try {
      await this.assert(); const partial = await lstat(row.partialPath, {bigint: true});
      if (!partial.isFile() || partial.isSymbolicLink() || await realpath(row.partialPath) !== row.partialPath || String(partial.dev) !== linked.identity.dev || String(partial.ino) !== linked.identity.ino) throw fail('OUTPUT_CHANGED', '同名临时文件已被替换，不删除未知对象');
      await unlink(row.partialPath); row.partialPath = null;
    } catch (error) { this.result.warnings.push({code: 'SUPER_IMAGE_PARTIAL_LINK_RETAINED', message: error.message, path: row.partialPath}); }
  }
}

export class SuperImageService {
  constructor({now = Date.now, ttlMs = 30 * 60_000, getAvailableBytes = async directory => { const value = await statfs(directory, {bigint: true}); return value.bavail * value.bsize; }} = {}) {
    if (typeof now !== 'function' || !Number.isSafeInteger(ttlMs) || ttlMs <= 0 || typeof getAvailableBytes !== 'function') throw fail('INPUT', 'Super 服务参数无效');
    this.now = now; this.ttlMs = ttlMs; this.getAvailableBytes = getAvailableBytes; this.inspections = new Map(); this.plans = new Map(); this.running = new Map(); this.controllers = new Map(); this.disposed = false;
    this.postprocess = new SuperPostprocessService({now, ttlMs});
  }
  job(signal, operation) {
    if (this.disposed) return Promise.reject(fail('STOPPED', 'Super 服务已停止'));
    const id = randomUUID(), controller = new AbortController(), active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    this.controllers.set(id, controller);
    const promise = Promise.resolve().then(() => { abort(active); return operation(active); }).catch(error => {
      if (active.aborted && (error.name === 'AbortError' || error.code === 'ABORT_ERR')) { const cancelled = Object.assign(fail('CANCELLED', 'Super 镜像任务已取消', error), {name: 'AbortError'}); if (error.superResult) cancelled.superResult = error.superResult; throw cancelled; }
      throw error;
    }).finally(() => { this.controllers.delete(id); this.running.delete(id); });
    this.running.set(id, promise); return promise;
  }
  remember(map, id, value) { if (this.disposed) throw fail('STOPPED', 'Super 服务已停止'); for (const [key, item] of map) if (item.expiresAt <= this.now()) map.delete(key); if (map.size >= 32) map.delete(map.keys().next().value); map.set(id, value); }
  consume(map, id, expected, key) {
    const item = map.get(id); if (!item || item[key] !== expected || this.now() >= item.expiresAt) throw fail('TOKEN', '预检/计划不存在、已消费、过期或摘要不符'); map.delete(id); return item;
  }
  async space(root, bytes) { const value = await this.getAvailableBytes(root); if (!(typeof value === 'bigint' || Number.isSafeInteger(value)) || BigInt(value) < BigInt(bytes) + 1024n * 1024n) throw fail('SPACE', '可用空间不足或无法确认；尚未创建输出'); }
  inspect({imagePath, slotNumber = 0, signal, onProgress} = {}) { return this.job(signal, async active => {
    const source = await imageSnapshot(imagePath, {signal: active, onProgress}); progress(onProgress, {phase: 'reading-metadata'});
    const {metadata} = await parseImageMetadata(source, slotNumber, active); await verifyFile(source, active); abort(active);
    const issues = [...diagnostics(metadata), ...unsupported(metadata, source.expandedSize)], inspectionId = randomUUID(), createdAt = this.now();
    const result = {...clone(metadata), source: publicImage(source), inspectionId, createdAt, expiresAt: createdAt + this.ttlMs, diagnostics: issues, canExtract: !issues.some(row => row.severity === 'error')};
    result.inspectionHash = digest(result); this.remember(this.inspections, inspectionId, {...clone(result), privateImage: source}); return result;
  }); }
  prepareBuild({definitionPath, rootDirectory, signal, onProgress} = {}) { return this.job(signal, async active => {
    const imported = await importSuperDefinition({definitionPath, rootDirectory, signal: active, onProgress}), definition = imported.definition;
    const privateImages = [], images = [], sourceFiles = clone(imported.sourceFiles);
    for (const partition of definition.partitions) {
      abort(active); let image = null, paddedHash = createHash('sha256');
      if (partition.imagePath) {
        image = await imageSnapshot(partition.imagePath, {signal: active, onProgress, maxExpandedSize: partition.sizeBytes});
        if (partition.imageSource?.identity && !equal(partition.imageSource.identity, image.identity)) throw fail('SOURCE_CHANGED', '定义解析后分区镜像发生变化');
        if (image.expandedSize > partition.sizeBytes) throw fail('FORMAT', `${partition.name} 镜像大于定义容量，不自动扩大分区`);
        const reader = await imageReader(image);
        try { for (let offset = 0; offset < image.expandedSize; offset += BUFFER) { paddedHash.update(await reader.read(offset, Math.min(BUFFER, image.expandedSize - offset), active)); await yieldLoop(); } } finally { await reader.close(); }
        sourceFiles.push(publicImage(image)); privateImages.push({partition: partition.name, image});
      } else if (partition.sizeBytes !== 0) throw fail('INPUT', `${partition.name} 非零分区缺少实际镜像`);
      const paddingBytes = partition.sizeBytes - (image?.expandedSize ?? 0);
      for (let remaining = paddingBytes; remaining > 0; remaining -= BUFFER) { abort(active); paddedHash.update(Buffer.alloc(Math.min(BUFFER, remaining))); await yieldLoop(); }
      images.push({partition: partition.name, ...(image ? publicImage(image) : {path: null, format: 'empty', fileSize: 0, expandedSize: 0, sha256: hash(Buffer.alloc(0)), expandedSha256: hash(Buffer.alloc(0))}), paddingBytes, partitionSha256: paddedHash.digest('hex')});
      progress(onProgress, {phase: 'preparing-build', partition: partition.name, completed: images.length, total: definition.partitions.length});
    }
    const layout = buildLpLayout(definition), {prefix, ...publicLayout} = layout;
    publicLayout.groups = clone(layout.metadata.groups); publicLayout.blockDevices = clone(layout.metadata.blockDevices);
    for (const source of sourceFiles) await verifyFile(source, active); abort(active);
    const planId = randomUUID(), createdAt = this.now(), result = {planId, createdAt, expiresAt: createdAt + this.ttlMs, rootDirectory: imported.rootDirectory, sourceFiles, definition: clone(definition), images, layout: clone(publicLayout), diagnostics: clone(imported.diagnostics ?? []), excluded: clone(imported.excluded ?? []), canBuild: !(imported.diagnostics ?? []).some(row => row.severity === 'error')};
    result.planHash = digest(result); this.remember(this.plans, planId, {...clone(result), privateImages, privateLayout: layout}); return result;
  }); }

  extract({inspectionId, inspectionHash, partitions, outputDirectory, signal, onProgress} = {}) { return this.job(signal, async active => {
    const plan = this.consume(this.inspections, inspectionId, inspectionHash, 'inspectionHash');
    if (!plan.canExtract) throw fail('UNSUPPORTED', '此镜像没有可执行的单设备提取布局');
    if (!Array.isArray(partitions) || !partitions.length || new Set(partitions).size !== partitions.length || partitions.some(name => !plan.partitions.some(partition => partition.name === name))) throw fail('INPUT', '请选择该预检内唯一且明确的分区');
    const selected = partitions.map(name => plan.partitions.find(partition => partition.name === name));
    if (selected.some(partition => !filenameSafe(partition.name)) || new Set(partitions.map(name => name.toLowerCase())).size !== partitions.length) throw fail('UNSUPPORTED', '所选 LP 分区名称无法安全映射为 Windows 文件名（保留设备名或大小写冲突）');
    const result = {operation: 'extract', inspectionId, inspectionHash, source: clone(plan.source), selectedSlot: plan.selectedSlot, directory: null, manifestPath: null, status: 'running', cancelled: false, results: selected.map(partition => ({name: partition.name, partition: partition.name, sizeBytes: partition.sizeBytes, bytesWritten: 0, status: 'pending', path: null, partialPath: null})), warnings: [], cleanup: {status: 'not-created'}};
    const output = new OwnedOutput(result); let reader, destination, caughtError;
    try {
      await verifyFile(plan.privateImage, active); const root = await realpath(absolute(outputDirectory)); await this.space(root, selected.reduce((sum, partition) => sum + partition.sizeBytes, 0)); abort(active);
      await output.create(root); reader = await imageReader(plan.privateImage);
      for (const [index, partition] of selected.entries()) {
        abort(active); await output.assert(); const row = result.results[index]; row.status = 'incomplete'; row.partialPath = path.join(result.directory, `${partition.name}.img.partial`); destination = await open(row.partialPath, 'wx'); const expected = createHash('sha256');
        for (const extent of partition.extents) {
          if (!['linear', 'zero'].includes(extent.type) || extent.targetSource !== 0) throw fail('UNSUPPORTED', '不能从跨设备或未知 extent 提取');
          const length = extent.numSectors * 512;
          for (let offset = 0; offset < length; offset += BUFFER) {
            abort(active); const count = Math.min(BUFFER, length - offset), data = extent.type === 'zero' ? Buffer.alloc(count) : await reader.read(extent.startSector * 512 + offset, count, active);
            await output.assert(); await writeAll(destination, data, row.bytesWritten); expected.update(data); row.bytesWritten += data.length;
            progress(onProgress, {phase: 'extracting-partition', partition: partition.name, bytes: row.bytesWritten, totalBytes: partition.sizeBytes, completed: index, total: selected.length}); await yieldLoop();
          }
        }
        await destination.sync(); await destination.close(); destination = null;
        const checked = await fileSnapshot(row.partialPath, {signal: active});
        if (checked.fileSize !== partition.sizeBytes || checked.sha256 !== expected.digest('hex')) throw fail('VERIFY', '提取分区读回大小或 SHA-256 不符');
        row.sha256 = checked.sha256; await verifyFile(plan.privateImage, active); abort(active); progress(onProgress, {phase: 'publishing', partition: partition.name}); abort(active);
        await output.publish(row, `${partition.name}.img`, checked, active); await output.save();
      }
      result.status = 'complete'; await output.save(); progress(onProgress, {phase: 'complete', completed: selected.length, total: selected.length, directory: result.directory}); return result;
    } catch (error) { caughtError = await this.outputFailure(error, active, result, output); throw caughtError; }
    finally { for (const closer of [() => destination?.close(), () => reader?.close(), () => output.close()]) try { await closer(); } catch (error) { result.warnings.push({code: 'SUPER_IMAGE_CLOSE', message: error.message}); } if (caughtError) caughtError.superResult = clone(result); }
  }); }

  build({planId, planHash, outputDirectory, format = 'raw', signal, onProgress} = {}) { return this.job(signal, async active => {
    const plan = this.consume(this.plans, planId, planHash, 'planHash');
    if (!plan.canBuild || !['raw', 'sparse'].includes(format)) throw fail('INPUT', '构造计划不可执行或输出格式无效');
    const layout = plan.privateLayout;
    if (!safeSize(layout.imageSize) || layout.imageSize <= 0 || layout.imageSize % 4096 || layout.imageSize / 4096 > 0xffffffff) throw fail('LIMIT', '构造大小不满足 4096 字节块与 Sparse 表达上限');
    const row = {name: 'super', status: 'pending', path: null, partialPath: null, bytesWritten: 0, sizeBytes: null};
    const result = {operation: 'build', planId, planHash, format, directory: null, imagePath: null, manifestPath: null, expandedSize: layout.imageSize, sourceFiles: clone(plan.sourceFiles), definition: clone(plan.definition), status: 'running', cancelled: false, results: [row], partitionVerification: [], warnings: [], cleanup: {status: 'not-created'}};
    const output = new OwnedOutput(result); let virtual, handle, builtReader, caughtError;
    try {
      for (const source of plan.sourceFiles) await verifyFile(source, active);
      const root = await realpath(absolute(outputDirectory));
      const sparseBound = sparseOutputBound(layout, plan.privateImages);
      await this.space(root, format === 'raw' ? layout.imageSize : sparseBound); abort(active); await output.create(root);
      row.status = 'incomplete'; row.partialPath = path.join(result.directory, `super.${format}.img.partial`); handle = await open(row.partialPath, 'wx'); virtual = await virtualReader(layout, plan.privateImages);
      const written = await writeSuper(handle, virtual, layout.imageSize, format, row, output, active, onProgress); await handle.close(); handle = null; await virtual.close(); virtual = null; await output.assert();
      progress(onProgress, {phase: 'verifying-output', bytes: 0, totalBytes: row.bytesWritten}); const built = await imageSnapshot(row.partialPath, {signal: active, onProgress});
      if (built.expandedSize !== layout.imageSize || built.expandedSha256 !== written.expandedSha256 || built.format !== format) throw fail('VERIFY', '构造产物读回与写入摘要或格式不符');
      const parsed = await parseImageMetadata(built, 0, active);
      if (!parsed.prefix.equals(layout.prefix) || unsupported(parsed.metadata, built.expandedSize).length) throw fail('VERIFY', '构造产物元数据区域、两份几何或物理盘布局不符');
      for (let slotNumber = 0; slotNumber < parsed.metadata.geometry.metadataSlotCount; slotNumber++) parseLpImageMetadata(parsed.prefix, {imageSize: built.expandedSize, slotNumber});
      builtReader = await imageReader(built);
      for (const partition of parsed.metadata.partitions) {
        const expected = plan.images.find(image => image.partition === partition.name); if (!expected) throw fail('VERIFY', '产物多出未计划分区');
        const actual = await partitionHash(builtReader, partition, active, onProgress);
        if (actual !== expected.partitionSha256 || partition.sizeBytes !== plan.definition.partitions.find(item => item.name === partition.name)?.sizeBytes) throw fail('VERIFY', `${partition.name} 镜像字节或零填充读回不符`);
        result.partitionVerification.push({name: partition.name, sizeBytes: partition.sizeBytes, sha256: actual, sourceImageSha256: expected.sha256, sourceExpandedSha256: expected.expandedSha256, paddingBytes: expected.paddingBytes, verified: true});
      }
      if (result.partitionVerification.length !== plan.images.length) throw fail('VERIFY', '产物缺少计划分区');
      for (const source of plan.sourceFiles) await verifyFile(source, active);
      await verifyFile(built, active); await builtReader.close(); builtReader = null;
      row.sizeBytes = built.fileSize; row.sha256 = built.sha256; row.expandedSha256 = built.expandedSha256; row.expandedSize = built.expandedSize;
      result.expandedSha256 = built.expandedSha256; result.sha256 = built.sha256; result.metadata = clone(parsed.metadata); result.checksums = clone(built.checksums ?? null);
      abort(active); progress(onProgress, {phase: 'publishing'}); abort(active); await output.publish(row, `super.${format}.img`, built, active); result.imagePath = row.path; result.status = 'complete'; await output.save();
      try { Object.assign(result, await this.postprocess.registerBuild({rootDirectory: plan.rootDirectory, processedPartitions: plan.definition.partitions.map(partition => partition.name), sourceFiles: plan.sourceFiles, outputPath: result.imagePath, outputSha256: result.sha256, outputDirectory: result.directory, manifestPath: result.manifestPath})); }
      catch (error) { result.postprocessAvailable = false; result.postprocessDiagnostics = [{severity: 'error', code: error.code ?? 'SUPER_POSTPROCESS_RECEIPT', message: `Super 构造已完成，后处理凭据未创建：${error.message}`}]; }
      progress(onProgress, {phase: 'complete', bytes: row.bytesWritten, totalBytes: row.bytesWritten, directory: result.directory}); return result;
    } catch (error) { caughtError = await this.outputFailure(error, active, result, output); throw caughtError; }
    finally { for (const closer of [() => handle?.close(), () => virtual?.close(), () => builtReader?.close(), () => output.close()]) try { await closer(); } catch (error) { result.warnings.push({code: 'SUPER_IMAGE_CLOSE', message: error.message}); } if (caughtError) caughtError.superResult = clone(result); }
  }); }

  async outputFailure(error, signal, result, output) {
    const cancelled = error.name === 'AbortError' || error.code === 'SUPER_IMAGE_CANCELLED';
    const actual = cancelled ? Object.assign(fail('CANCELLED', 'Super 镜像任务取消，部分结果保留', error), {name: 'AbortError'}) : error;
    result.status = cancelled ? 'cancelled' : 'failed'; result.cancelled = cancelled; result.error = {code: actual.code ?? 'SUPER_IMAGE_FAILED', message: actual.message};
    for (const row of result.results) if (row.status === 'incomplete' && cancelled) row.status = 'cancelled';
    if (result.directory && output.identity) { try { await output.assert(); } catch { result.directoryChanged = true; } }
    if (actual.code === 'SUPER_IMAGE_OUTPUT_CHANGED' || result.directoryChanged) { result.directoryChanged = true; for (const row of result.results) row.pathVerified = false; }
    if (output.handle) { try { await output.save(); } catch (failure) { result.manifestError = failure.message; } }
    actual.superResult = clone(result); return actual;
  }
  // The postprocessor tracks its own jobs and dispose() waits for them.
  preparePostprocess(options = {}) {
    if (this.disposed) return Promise.reject(fail('STOPPED', 'Super 服务已停止'));
    return this.postprocess.prepare(options);
  }
  executePostprocess(options = {}) {
    if (this.disposed) return Promise.reject(fail('STOPPED', 'Super 服务已停止'));
    return this.postprocess.execute(options);
  }
  release({inspectionId, planId, buildId, postprocessId} = {}) { const a = inspectionId ? this.inspections.delete(inspectionId) : false, b = planId ? this.plans.delete(planId) : false, c = this.postprocess.release({buildId, postprocessId}).released; return {released: a || b || c}; }
  async dispose() { this.disposed = true; this.inspections.clear(); this.plans.clear(); for (const controller of this.controllers.values()) controller.abort(); await Promise.allSettled([this.postprocess.dispose(), ...this.running.values()]); }
}
