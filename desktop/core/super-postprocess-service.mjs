import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {lstat, realpath, readdir, open, mkdtemp, writeFile, link, unlink, rmdir} from 'node:fs/promises';
import {setImmediate as yieldLoop} from 'node:timers/promises';

const BUFFER = 1024 * 1024, MAX_ENTRIES = 20000;
const clone = value => structuredClone(value), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sha = value => createHash('sha256').update(value).digest('hex'), digest = value => sha(JSON.stringify(value));
const fail = (code, message) => Object.assign(new Error(message), {code: `SUPER_POSTPROCESS_${code}`});
const abort = signal => { if (signal?.aborted) throw Object.assign(fail('CANCELLED', '后处理已取消；已删除内容不可恢复，实际结果已保留'), {name: 'AbortError'}); };
const progress = (callback, value) => { try { callback?.(clone(value)); } catch {} };
const identity = info => Object.fromEntries(['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].map(key => [key, String(info[key])]));
const nodeIdentity = info => ({dev: String(info.dev), ino: String(info.ino)});
const key = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
const inside = (root, file) => { const relative = path.relative(key(root), key(file)); return relative === '' || relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative); };
const absolute = value => { if (typeof value !== 'string' || !path.isAbsolute(value) || /[\0\r\n]/.test(value)) throw fail('INPUT', '请选择明确的绝对路径'); return path.resolve(value); };

// Walk every path component: a canonical leaf alone cannot reveal an ancestor
// junction. Never use recursive deletion, glob expansion or shell operations.
async function node(filename, kind) {
  const requested = absolute(filename), parsed = path.parse(requested); let current = parsed.root, info = await lstat(current, {bigint: true});
  for (const component of requested.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, component); info = await lstat(current, {bigint: true});
    if (info.isSymbolicLink()) throw fail('PATH', `路径包含链接或 junction：${current}`);
  }
  if (!info.isDirectory() && !info.isFile() || kind === 'directory' && !info.isDirectory() || kind === 'file' && !info.isFile() || key(await realpath(requested)) !== key(requested)) throw fail('PATH', `路径类型或实际位置不符：${requested}`);
  return {path: await realpath(requested), kind: info.isDirectory() ? 'directory' : 'file', identity: identity(info), nodeIdentity: nodeIdentity(info), sizeBytes: info.isFile() ? Number(info.size) : 0};
}
async function snapshot(filename, signal, onProgress) {
  abort(signal); const before = await node(filename, 'file'), handle = await open(before.path, 'r'), hash = createHash('sha256'), buffer = Buffer.alloc(BUFFER);
  try {
    if (!same(identity(await handle.stat({bigint: true})), before.identity)) throw fail('SOURCE_CHANGED', '文件打开时已变化');
    for (let offset = 0; offset < before.sizeBytes;) {
      abort(signal); const {bytesRead} = await handle.read(buffer, 0, Math.min(buffer.length, before.sizeBytes - offset), offset); if (!bytesRead) throw fail('SOURCE_CHANGED', '文件已截断');
      hash.update(buffer.subarray(0, bytesRead)); offset += bytesRead; progress(onProgress, {phase: 'postprocess-hashing', path: before.path, bytes: offset, totalBytes: before.sizeBytes}); await yieldLoop();
    }
    if (!same(identity(await handle.stat({bigint: true})), before.identity) || !same((await node(filename, 'file')).identity, before.identity)) throw fail('SOURCE_CHANGED', '文件读取期间已变化');
    return {...before, sha256: hash.digest('hex')};
  } finally { await handle.close(); }
}
async function verify(file, signal, full = false) {
  const current = full ? await snapshot(file.path, signal) : await node(file.path, file.kind ?? 'file');
  if (key(current.path) !== key(file.path) || !same(current.identity, file.identity) || full && current.sha256 !== file.sha256) throw fail('SOURCE_CHANGED', `来源与已审阅快照不符：${file.path}`);
}
async function safeDirectory(directory, expected) {
  const actual = await node(directory, 'directory'); if (expected && !same(actual.nodeIdentity, expected.nodeIdentity)) throw fail('SOURCE_CHANGED', `目录身份已变化：${directory}`); return actual;
}
async function rootMembers(root) {
  const result = [];
  for (const name of (await readdir(root)).sort()) { const item = await node(path.join(root, name)); result.push({name, kind: item.kind, identity: item.kind === 'directory' ? item.nodeIdentity : item.identity}); }
  return result;
}
async function tree(root, protectedDirectory, signal) {
  const entries = [];
  async function visit(directory, depth) {
    abort(signal); if (depth > 64) throw fail('LIMIT', 'IMAGES 目录嵌套过深');
    for (const name of (await readdir(directory)).sort()) {
      abort(signal); const item = await node(path.join(directory, name));
      if (!inside(root, item.path)) throw fail('PATH', '来源越出固定 IMAGES 根目录');
      entries.push({...item, relativePath: path.relative(root, item.path), protected: inside(protectedDirectory, item.path)});
      if (entries.length > MAX_ENTRIES) throw fail('LIMIT', `后处理最多审阅 ${MAX_ENTRIES} 个条目`);
      if (item.kind === 'directory' && !inside(protectedDirectory, item.path)) await visit(item.path, depth + 1);
    }
  }
  await visit(root, 0); return entries;
}
const structural = entry => ({relativePath: entry.relativePath, kind: entry.kind, identity: entry.kind === 'directory' ? entry.nodeIdentity : entry.identity});

export class SuperPostprocessService {
  constructor({now = Date.now, ttlMs = 30 * 60_000} = {}) {
    this.now = now; this.ttlMs = ttlMs; this.receipts = new Map(); this.plans = new Map(); this.running = new Map(); this.controllers = new Map(); this.disposed = false; this.executing = false;
  }
  remember(map, id, value) { if (this.disposed) throw fail('STOPPED', '后处理服务已关闭'); for (const [key, item] of map) if (item.expiresAt <= this.now()) map.delete(key); if (map.size >= 32) map.delete(map.keys().next().value); map.set(id, value); }
  get(map, id, hash, hashKey) { const value = map.get(id); if (!value || value[hashKey] !== hash || value.expiresAt <= this.now()) throw fail('TOKEN', '成功构造凭据或后处理计划已失效、已消费或摘要不符'); return value; }
  job(signal, action) {
    if (this.disposed) return Promise.reject(fail('STOPPED', '后处理服务已关闭'));
    const id = randomUUID(), controller = new AbortController(), active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal; this.controllers.set(id, controller);
    const pending = Promise.resolve().then(() => { abort(active); return action(active); }).finally(() => { this.controllers.delete(id); this.running.delete(id); }); this.running.set(id, pending); return pending;
  }
  // Main-process-only: SuperImageService calls this after verified publication.
  // No renderer channel may expose arbitrary receipt registration.
  async registerBuild({rootDirectory, processedPartitions, sourceFiles, outputPath, outputSha256, outputDirectory, manifestPath}) {
    const root = await safeDirectory(rootDirectory), output = await snapshot(outputPath), owned = await safeDirectory(outputDirectory), manifest = await snapshot(manifestPath);
    if (output.sha256 !== outputSha256 || !inside(owned.path, output.path) || !inside(owned.path, manifest.path)) throw fail('RECEIPT', '成功构造输出与登记凭据不符');
    const candidate = path.join(root.path, 'IMAGES'); let images, diagnostics = [];
    try { images = await safeDirectory(candidate); } catch (error) { diagnostics = [{severity: 'error', code: 'SUPER_POSTPROCESS_IMAGES_UNAVAILABLE', message: `成功 Super 已保留；固定固件根目录的 IMAGES 不可用：${error.message}`}]; }
    const normalizedSources = sourceFiles.map(source => ({path: source.path, kind: 'file', identity: clone(source.identity), sha256: source.sha256, sizeBytes: source.fileSize}));
    const createdAt = this.now(), buildId = randomUUID(), receipt = {buildId, createdAt, expiresAt: createdAt + this.ttlMs, root, images, processedPartitions: [...new Set(processedPartitions)], sourceFiles: normalizedSources, output, owned, manifest, diagnostics};
    receipt.buildHash = digest(receipt); this.remember(this.receipts, buildId, receipt);
    return {buildId, buildHash: receipt.buildHash, postprocessAvailable: Boolean(images), postprocessDiagnostics: clone(diagnostics)};
  }
  async assertReceipt(receipt, removed = new Set(), signal, full = false) {
    await safeDirectory(receipt.root.path, receipt.root); await safeDirectory(receipt.images.path, receipt.images); await safeDirectory(receipt.owned.path, receipt.owned);
    await verify(receipt.output, signal, full); await verify(receipt.manifest, signal, full);
    for (const source of receipt.sourceFiles) if (!removed.has(key(source.path))) await verify(source, signal, full);
  }
  async assertTree(plan, removed, signal) {
    await this.assertReceipt(plan.receipt, removed, signal);
    const currentRoot = await rootMembers(plan.rootDirectory);
    if (!same(currentRoot, plan.rootMembers)) throw fail('SOURCE_CHANGED', '固件根目录的相邻条目已改变');
    const actual = await tree(plan.imagesDirectory, plan.receipt.owned.path, signal), expected = plan.entries.filter(entry => !removed.has(key(entry.path)));
    if (!same(actual.map(structural), expected.map(structural))) throw fail('SOURCE_CHANGED', 'IMAGES 中出现新增、缺失、替换或改变的条目');
  }
  prepare({buildId, buildHash, cleanup = false, filterXml = false, xmlOutputDirectory, signal, onProgress} = {}) { return this.job(signal, async active => {
    if (this.executing) throw fail('BUSY', '后处理正在执行，不能同时替换审阅计划');
    if (typeof cleanup !== 'boolean' || typeof filterXml !== 'boolean' || !cleanup && !filterXml) throw fail('INPUT', '请明确选择清理或筛选 XML，默认不执行任何一项');
    const receipt = this.get(this.receipts, buildId, buildHash, 'buildHash'); if (!receipt.images) throw fail('IMAGES_UNAVAILABLE', '构造时没有可用的固定 IMAGES 目录，不能猜测清理位置');
    await this.assertReceipt(receipt, new Set(), active, true);
    const xmlRoot = filterXml ? await safeDirectory(absolute(xmlOutputDirectory)) : null;
    if (xmlRoot && (inside(receipt.root.path, xmlRoot.path) || inside(xmlRoot.path, receipt.root.path))) throw fail('PATH', 'XML 目标必须位于来源固件目录之外，不能形成来源或待删除目录循环');
    const entries = await tree(receipt.images.path, receipt.owned.path, active), members = await rootMembers(receipt.root.path), processed = new Set(receipt.processedPartitions.map(value => value.toLowerCase())), top = entries.filter(entry => !entry.relativePath.includes(path.sep));
    const selectedDirectories = cleanup ? top.filter(entry => entry.kind === 'directory' && (path.basename(entry.path).toLowerCase().startsWith('my') || processed.has(path.basename(entry.path).toLowerCase()))) : [];
    const issues = [];
    for (const directory of selectedDirectories) if (inside(directory.path, receipt.owned.path) || inside(receipt.owned.path, directory.path)) issues.push({severity: 'error', code: 'SUPER_POSTPROCESS_OUTPUT_PROTECTED', message: `清理候选包含成功 Super 输出目录，已阻断：${directory.relativePath}`});
    const items = [];
    for (const entry of entries) {
      const name = path.basename(entry.path), isTop = !entry.relativePath.includes(path.sep), isSuper = entry.kind === 'file' && isTop && name.toLowerCase() === 'super.img';
      const parentSelected = selectedDirectories.some(directory => inside(directory.path, entry.path));
      const deleteTopFile = cleanup && isTop && entry.kind === 'file' && !isSuper && (name.toLowerCase().startsWith('my') || processed.has(path.parse(name).name.toLowerCase()));
      const isXml = filterXml && isTop && entry.kind === 'file' && /^rawprogram.*_(?:BLANK_GPT|WIPE_PARTITIONS)\.xml$/i.test(name);
      if (!(parentSelected || deleteTopFile || isXml)) continue;
      if (inside(receipt.owned.path, entry.path) || key(entry.path) === key(receipt.output.path) || key(entry.path) === key(receipt.manifest.path)) { if (!issues.length) issues.push({severity: 'error', code: 'SUPER_POSTPROCESS_OUTPUT_PROTECTED', message: '候选包含成功构造的产物，不能执行'}); continue; }
      if (isXml && deleteTopFile) { issues.push({severity: 'error', code: 'SUPER_POSTPROCESS_CONFLICT', message: `同一文件同时匹配删除和 XML 搬移：${entry.relativePath}`}); continue; }
      const details = entry.kind === 'file' ? await snapshot(entry.path, active, onProgress) : entry;
      if (!same(details.identity, entry.identity)) throw fail('SOURCE_CHANGED', '候选文件在生成计划期间变化');
      items.push({...clone(details), id: `post-${items.length + 1}`, action: isXml ? 'move-xml' : entry.kind === 'file' ? 'delete-file' : 'delete-directory', relativePath: entry.relativePath, reason: isXml ? 'reference-rawprogram-filter' : parentSelected ? 'reference-selected-directory' : 'reference-top-file'});
    }
    // Freeze every leaf first, then remove only reviewed empty directories from
    // deepest to shallowest. XML moves preserve reference cleanup-before-filter.
    items.sort((a, b) => { const rank = item => item.action === 'delete-file' ? 0 : item.action === 'delete-directory' ? 1 : 2; return rank(a) - rank(b) || (a.action === 'delete-directory' ? b.relativePath.split(path.sep).length - a.relativePath.split(path.sep).length : 0) || a.relativePath.localeCompare(b.relativePath); });
    const createdAt = this.now(), postprocessId = randomUUID(), summary = {deleteFiles: 0, deleteDirectories: 0, deleteBytes: 0, moveFiles: 0, moveBytes: 0};
    for (const item of items) { if (item.action === 'delete-file') { summary.deleteFiles++; summary.deleteBytes += item.sizeBytes; } else if (item.action === 'delete-directory') summary.deleteDirectories++; else { summary.moveFiles++; summary.moveBytes += item.sizeBytes; } }
    const publicItems = items.map(({identity: _identity, nodeIdentity: _nodeIdentity, protected: _protected, ...item}) => item);
    const result = {postprocessId, buildId, buildHash, createdAt, expiresAt: Math.min(createdAt + this.ttlMs, receipt.expiresAt), rootDirectory: receipt.root.path, imagesDirectory: receipt.images.path, cleanup, filterXml, xmlOutputDirectory: xmlRoot?.path ?? null, items: publicItems, summary, diagnostics: issues, canExecute: !issues.some(issue => issue.severity === 'error'), snapshotHash: digest({entries: entries.map(structural), members})};
    result.postprocessHash = digest(result); const plan = {...clone(result), items, entries, rootMembers: members, receipt, xmlRoot}; await this.assertTree(plan, new Set(), active); abort(active);
    for (const [id, existing] of this.plans) if (existing.buildId === buildId) this.plans.delete(id);
    this.remember(this.plans, postprocessId, plan); progress(onProgress, {phase: 'postprocess-prepared', total: items.length}); return result;
  }); }
  execute({postprocessId, postprocessHash, confirmDelete = false, confirmMove = false, signal, onProgress} = {}) { return this.job(signal, async active => {
    if (this.executing) throw fail('BUSY', '另一项后处理正在执行');
    const plan = this.get(this.plans, postprocessId, postprocessHash, 'postprocessHash');
    if (!plan.canExecute || confirmDelete !== plan.cleanup || confirmMove !== plan.filterXml) throw fail('CONFIRMATION', '必须分别确认计划中的永久删除与 XML 搬移选项');
    this.get(this.receipts, plan.buildId, plan.buildHash, 'buildHash'); this.plans.delete(postprocessId); this.receipts.delete(plan.buildId); for (const [id, other] of this.plans) if (other.buildId === plan.buildId) this.plans.delete(id); this.executing = true;
    const result = {operation: 'postprocess', postprocessId, postprocessHash, buildId: plan.buildId, buildHash: plan.buildHash, status: 'running', cancelled: false, directory: null, manifestPath: null, results: plan.items.map(item => ({id: item.id, action: item.action, relativePath: item.relativePath, path: item.path, sizeBytes: item.sizeBytes, sha256: item.sha256, status: 'pending'})), warnings: [], deletedCount: 0, movedCount: 0};
    const removed = new Set(); let output, outputIdentity, marker, manifestHandle, manifestIdentity, caught;
    const assertOutput = async () => { await safeDirectory(result.directory, outputIdentity); await verify(marker); const file = await node(result.manifestPath, 'file'); if (!same(file.nodeIdentity, manifestIdentity)) throw fail('OUTPUT_CHANGED', '后处理清单路径被替换'); };
    const save = async () => { await assertOutput(); const bytes = Buffer.from(JSON.stringify({schemaVersion: 1, ...result}, null, 2) + '\n'); await manifestHandle.truncate(0); await writeAll(manifestHandle, bytes, 0); await manifestHandle.sync(); };
    try {
      await this.assertReceipt(plan.receipt, removed, active, true); await this.assertTree(plan, removed, active); abort(active);
      const outputRoot = plan.filterXml ? (await safeDirectory(plan.xmlRoot.path, plan.xmlRoot)).path : (await safeDirectory(plan.receipt.owned.path, plan.receipt.owned)).path;
      result.directory = await mkdtemp(path.join(outputRoot, 'Super_Postprocess_')); outputIdentity = await safeDirectory(result.directory); output = result.directory;
      const markerPath = path.join(output, '.lsadh-postprocess-owned.json'); await writeFile(markerPath, JSON.stringify({id: randomUUID(), kind: 'super-postprocess'}), {flag: 'wx'}); marker = await snapshot(markerPath);
      result.manifestPath = path.join(output, 'manifest.json'); manifestHandle = await open(result.manifestPath, 'wx'); manifestIdentity = nodeIdentity(await manifestHandle.stat({bigint: true})); await save();
      for (const [index, item] of plan.items.entries()) {
        abort(active); progress(onProgress, {phase: 'postprocess-before-item', action: item.action, path: item.path, completed: index, total: plan.items.length}); abort(active);
        await this.assertTree(plan, removed, active); await assertOutput(); const row = result.results[index];
        if (item.action === 'delete-directory') {
          await safeDirectory(item.path, item); if ((await readdir(item.path)).length) throw fail('SOURCE_CHANGED', '待删除目录出现未审阅的新内容'); abort(active); await rmdir(item.path); row.status = 'deleted'; removed.add(key(item.path)); result.deletedCount++;
        } else if (item.action === 'delete-file') {
          await verify(item, active, true); await this.assertTree(plan, removed, active); abort(active); await verify(item, active); await unlink(item.path); row.status = 'deleted'; removed.add(key(item.path)); result.deletedCount++;
        } else {
          await verify(item, active, true); row.partialPath = path.join(output, `${path.basename(item.path)}.partial`); row.bytesCopied = 0;
          let sourceHandle, destination;
          try {
            sourceHandle = await open(item.path, 'r'); if (!same(identity(await sourceHandle.stat({bigint: true})), item.identity)) throw fail('SOURCE_CHANGED', 'XML 复制打开时来源变化');
            destination = await open(row.partialPath, 'wx'); const buffer = Buffer.alloc(BUFFER);
            while (row.bytesCopied < item.sizeBytes) {
              abort(active); await assertOutput(); const {bytesRead} = await sourceHandle.read(buffer, 0, Math.min(BUFFER, item.sizeBytes - row.bytesCopied), row.bytesCopied); if (!bytesRead) throw fail('SOURCE_CHANGED', 'XML 复制来源被截断');
              await writeAll(destination, buffer.subarray(0, bytesRead), row.bytesCopied); row.bytesCopied += bytesRead; progress(onProgress, {phase: 'postprocess-copying', path: item.path, bytes: row.bytesCopied, totalBytes: item.sizeBytes, completed: index, total: plan.items.length}); await yieldLoop();
            }
            await destination.sync();
          } finally { const closed = await Promise.allSettled([sourceHandle?.close(), destination?.close()]); for (const state of closed) if (state.status === 'rejected') result.warnings.push({code: 'SUPER_POSTPROCESS_CLOSE', message: state.reason.message}); }
          const copied = await snapshot(row.partialPath, active); if (copied.sizeBytes !== item.sizeBytes || copied.sha256 !== item.sha256) throw fail('VERIFY', 'XML 复制读回摘要不符，来源保留');
          progress(onProgress, {phase: 'postprocess-publishing', path: item.path, completed: index, total: plan.items.length}); abort(active); await assertOutput(); await verify(copied, active, true);
          row.destinationPath = path.join(output, path.basename(item.path)); await link(row.partialPath, row.destinationPath);
          const published = await snapshot(row.destinationPath, active); if (published.sha256 !== item.sha256 || !same(published.nodeIdentity, copied.nodeIdentity)) throw fail('VERIFY', 'XML 发布对象不符，来源保留');
          row.status = 'copied'; row.destinationVerified = true;
          progress(onProgress, {phase: 'postprocess-copied', path: item.path, completed: index, total: plan.items.length}); abort(active);
          await this.assertTree(plan, removed, active); await assertOutput(); await verify(item, active, true); await verify(published, active, true); abort(active); await verify(item, active); await unlink(item.path); row.status = 'moved'; removed.add(key(item.path)); result.movedCount++;
          try { const remaining = await node(row.partialPath, 'file'); if (!same(remaining.nodeIdentity, published.nodeIdentity)) throw fail('OUTPUT_CHANGED', '同名临时文件已被替换，未删除'); await unlink(row.partialPath); row.partialPath = null; } catch (error) { result.warnings.push({code: 'SUPER_POSTPROCESS_PARTIAL_RETAINED', message: error.message, path: row.partialPath}); }
        }
        await save(); progress(onProgress, {phase: 'postprocess-item-complete', action: item.action, path: item.path, completed: index + 1, total: plan.items.length});
      }
      // Late cancellation after the last irreversible action cannot turn actual
      // completion into a fictitious cancelled move/delete.
      await this.assertTree(plan, removed); await verify(plan.receipt.output, undefined, true); result.status = 'complete'; await save(); progress(onProgress, {phase: 'postprocess-complete', completed: plan.items.length, total: plan.items.length, directory: result.directory}); return result;
    } catch (error) {
      caught = error; result.cancelled = error.name === 'AbortError' || error.code === 'SUPER_POSTPROCESS_CANCELLED'; result.status = result.cancelled ? 'cancelled' : result.results.some(row => ['deleted', 'moved', 'copied'].includes(row.status)) ? 'partial' : 'failed'; result.error = {code: error.code ?? 'SUPER_POSTPROCESS_FAILED', message: error.message};
      if (manifestHandle) try { await save(); } catch (failure) { result.manifestError = failure.message; result.directoryChanged = true; }
      error.postprocessResult = clone(result); throw error;
    } finally {
      if (manifestHandle) try { await manifestHandle.close(); } catch (error) { result.warnings.push({code: 'SUPER_POSTPROCESS_CLOSE', message: error.message}); }
      this.executing = false; if (caught) caught.postprocessResult = clone(result);
    }
  }); }
  release({buildId, postprocessId} = {}) { let released = buildId ? this.receipts.delete(buildId) : false; if (postprocessId) released = this.plans.delete(postprocessId) || released; if (buildId) for (const [id, plan] of this.plans) if (plan.buildId === buildId) { this.plans.delete(id); released = true; } return {released}; }
  async dispose() { this.disposed = true; this.receipts.clear(); this.plans.clear(); for (const controller of this.controllers.values()) controller.abort(); await Promise.allSettled([...this.running.values()]); }
}
async function writeAll(handle, bytes, offset) { let written = 0; while (written < bytes.length) { const result = await handle.write(bytes, written, bytes.length - written, offset + written); if (!result.bytesWritten) throw fail('OUTPUT', '写入未前进'); written += result.bytesWritten; } }
