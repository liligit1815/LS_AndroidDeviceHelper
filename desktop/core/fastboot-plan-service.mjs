import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {open, lstat, realpath} from 'node:fs/promises';
import {startCommand} from './command-runner.mjs';
import {requireFastbootCommandSuccess} from './fastboot-service.mjs';
import {parseFastbootScript} from './fastboot-script-parser.mjs';
import {inspectSparseImage} from './sparse-image-service.mjs';
import {importRawprogramSource} from './fastboot-rawprogram-source.mjs';
import {importImageDirectorySource, verifyImageDirectorySource} from './fastboot-directory-source.mjs';

const PROTECTED = new Set(['persist', 'persistbak', 'ocdt', 'fsc', 'fsg', 'modemst1', 'modemst2', 'frp', 'devinfo', 'xbl', 'xbl_config', 'abl', 'bootloader', 'ptable', 'gpt']);
const DATA = new Set(['userdata', 'metadata', 'cache']);
const ACTIONS = new Set(['flash', 'erase', 'format', 'set-active', 'reboot', 'oem', 'flashing']);
const TARGET_FIELDS = ['partition', 'capacity', 'logical', 'requiredMode', 'hasSlot', 'fsType', 'eraseBlockSize', 'logicalBlockSize', 'maxDownloadSize', 'snapshotStatus', 'formatDisposition'];
const PLAN_TTL = 30 * 60_000, INSPECTION_TTL = 5 * 60_000;
const clone = value => structuredClone(value);
const digest = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const issue = (code, message, extra = {}) => ({severity: 'error', code, message, ...extra});
const failure = (code, message) => Object.assign(new Error(message), {code});
const abort = signal => { if (signal?.aborted) throw Object.assign(failure('FASTBOOT_PLAN_CANCELLED', '已取消后续步骤；已发送的写入命令会等待自然结束'), {name: 'AbortError'}); };
const reportProgress = (callback, value) => { try { callback?.(clone(value)); } catch { /* UI callbacks do not control a verified operation. */ } };
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
function pause(milliseconds, signal) {
  abort(signal);
  return new Promise((resolve, reject) => {
    const finish = () => { signal?.removeEventListener('abort', cancel); resolve(); };
    const timer = setTimeout(finish, milliseconds);
    const cancel = () => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); try { abort(signal); } catch (error) { reject(error); } };
    signal?.addEventListener('abort', cancel, {once: true});
    if (signal?.aborted) cancel();
  });
}
const basePartition = name => name.replace(/_[ab]$/, '').toLowerCase();
function partitionName(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value)) throw failure('FASTBOOT_PLAN_PARTITION_INVALID', '分区名称无效');
  return value;
}
function integer(value, label) {
  if (!(typeof value === 'number' && Number.isSafeInteger(value) || typeof value === 'string' && /^(?:0|[1-9]\d*)$/.test(value))) throw failure('FASTBOOT_PLAN_CHECK_INVALID', `${label}必须为非负十进制整数`);
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw failure('FASTBOOT_PLAN_CHECK_INVALID', `${label}超出有效范围`);
  return number;
}
function contained(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
function absolute(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\0\r\n]/.test(value)) throw failure('FASTBOOT_PLAN_PATH_INVALID', '请选择绝对文件路径');
  return path.resolve(value);
}
function resolveInput(root, scriptDirectory, value, fromScript = false) {
  if (typeof value !== 'string' || !value || /[\0\r\n]/.test(value)) throw failure('FASTBOOT_PLAN_PATH_INVALID', '镜像或检查文件路径无效');
  let candidate;
  if (/^%~dp0/i.test(value)) candidate = path.resolve(scriptDirectory, value.slice(5).replace(/^[\\/]+/, '').replace(/[\\/]/g, path.sep));
  else {
    if (/%|!/.test(value)) throw failure('FASTBOOT_PLAN_PATH_VARIABLE', '不展开环境变量或动态文件路径');
    if (fromScript && (path.isAbsolute(value) || /^[A-Za-z]:/.test(value))) throw failure('FASTBOOT_PLAN_PATH_OUTSIDE', 'BAT 镜像必须使用固件目录内的相对路径');
    candidate = path.resolve(root, value.replace(/[\\/]/g, path.sep));
  }
  if (!contained(root, candidate)) throw failure('FASTBOOT_PLAN_PATH_OUTSIDE', '文件路径超出所选固件目录');
  return candidate;
}
const fileIdentity = stat => ({dev: String(stat.dev), ino: String(stat.ino), size: String(stat.size), mtimeNs: String(stat.mtimeNs), ctimeNs: String(stat.ctimeNs)});
const sameIdentity = (left, right) => JSON.stringify(fileIdentity(left)) === JSON.stringify(fileIdentity(right));
async function readExact(handle, length, position) {
  const bytes = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const result = await handle.read(bytes, offset, length - offset, position + offset);
    if (!result.bytesRead) throw failure('FASTBOOT_PLAN_IMAGE_TRUNCATED', '镜像数据不完整');
    offset += result.bytesRead;
  }
  return bytes;
}
async function imageLayout(handle, size) {
  if (size < 4) throw failure('FASTBOOT_PLAN_IMAGE_TRUNCATED', '镜像文件不足 4 字节');
  const header = await readExact(handle, Math.min(28, size), 0);
  for (const magic of ['1f8b', '504b0304', 'fd377a585a00', '28b52ffd', '425a68', '377abcaf271c']) {
    if (header.subarray(0, magic.length / 2).toString('hex') === magic) throw failure('FASTBOOT_PLAN_IMAGE_COMPRESSED', '请先解压镜像；不直接刷入压缩文件');
  }
  if (header.readUInt32LE(0) !== 0xed26ff3a) return {format: 'raw', expandedSize: size};
  return {format: 'sparse'};
}
async function snapshot(filePath, root, {image = false, textLimit = null, signal, onProgress, includeMd5 = false} = {}) {
  abort(signal);
  const lexical = absolute(filePath);
  if (!contained(root, lexical)) throw failure('FASTBOOT_PLAN_PATH_OUTSIDE', '文件不在固件目录内');
  const beforePath = await lstat(lexical, {bigint: true});
  if (!beforePath.isFile() || beforePath.isSymbolicLink()) throw failure('FASTBOOT_PLAN_UNSAFE_FILE', '输入必须为常规文件，不能是符号链接');
  const canonical = await realpath(lexical);
  if (!contained(root, canonical)) throw failure('FASTBOOT_PLAN_PATH_OUTSIDE', '输入通过链接跳出了固件目录');
  const handle = await open(canonical, 'r');
  try {
    const before = await handle.stat({bigint: true}), size = Number(before.size);
    if (!sameIdentity(beforePath, before) || !Number.isSafeInteger(size) || size <= 0 || textLimit && size > textLimit) throw failure('FASTBOOT_PLAN_INPUT_INVALID', '文件长度无效或读取前已变化');
    let layout = image ? await imageLayout(handle, size) : {};
    if (layout.format === 'sparse') {
      try {
        const sparse = await inspectSparseImage({imagePath: canonical, signal, onProgress});
        if (!equal(sparse.source.identity, fileIdentity(before))) throw failure('FASTBOOT_PLAN_INPUT_CHANGED', 'Sparse 读取期间来源文件变化');
        layout = {format: 'sparse', expandedSize: sparse.expandedSize, expandedSha256: sparse.expandedSha256, checksums: sparse.checksums, dontCare: sparse.dontCare};
      } catch (error) {
        abort(signal);
        if (error.code?.startsWith('FASTBOOT_PLAN_')) throw error;
        throw Object.assign(failure('FASTBOOT_PLAN_SPARSE_INVALID', error.message), {sparseCode: error.code});
      }
    }
    const hash = createHash('sha256'), md5 = includeMd5 ? createHash('md5') : null, buffer = Buffer.alloc(Math.min(size, 1024 * 1024)), text = [];
    for (let position = 0; position < size;) {
      abort(signal);
      const {bytesRead} = await handle.read(buffer, 0, Math.min(buffer.length, size - position), position);
      if (!bytesRead) throw failure('FASTBOOT_PLAN_INPUT_CHANGED', '文件读取期间被截断');
      hash.update(buffer.subarray(0, bytesRead));
      md5?.update(buffer.subarray(0, bytesRead));
      if (textLimit) text.push(Buffer.from(buffer.subarray(0, bytesRead)));
      position += bytesRead;
      reportProgress(onProgress, {phase: 'hashing', path: canonical, processed: position, total: size, bytes: position, totalBytes: size});
    }
    const after = await handle.stat({bigint: true}), afterPath = await lstat(lexical, {bigint: true});
    if (!sameIdentity(before, after) || !sameIdentity(before, afterPath) || await realpath(lexical) !== canonical) throw failure('FASTBOOT_PLAN_INPUT_CHANGED', '文件读取期间发生变化');
    return {path: canonical, fileSize: size, sha256: hash.digest('hex'), ...(md5 ? {md5: md5.digest('hex')} : {}), identity: fileIdentity(after), ...layout, ...(textLimit ? {text: Buffer.concat(text).toString('utf8').replace(/^\uFEFF/, '')} : {})};
  } finally { await handle.close(); }
}

// startCommand uses argv and tracks the child for the application. Mutations
// have no cancellation signal or kill timer: cancellation waits for close.
function mutationRunner(executable, args) {
  return new Promise((resolve, reject) => {
    const {process: child} = startCommand(executable, args);
    let stdout = '', stderr = '', commandFailureDetected = false;
    const tails = {stdout: '', stderr: ''};
    const append = (current, chunk) => current + chunk.toString('utf8').slice(0, Math.max(0, 4 * 1024 * 1024 - current.length));
    const watch = (stream, chunk) => {
      const text = tails[stream] + chunk.toString('utf8');
      if (/\bFAILED\b|(?:^|\r?\n)\s*fastboot:\s*error:/i.test(text)) commandFailureDetected = true;
      tails[stream] = text.slice(-128);
    };
    child.stdout.on('data', chunk => { watch('stdout', chunk); stdout = append(stdout, chunk); });
    child.stderr.on('data', chunk => { watch('stderr', chunk); stderr = append(stderr, chunk); });
    child.once('error', reject);
    child.once('close', (exitCode, terminationSignal) => resolve({exitCode, stdout, stderr, terminationSignal, commandFailureDetected}));
  });
}

function normalizeStep(input, index) {
  if (!input || typeof input !== 'object') throw failure('FASTBOOT_PLAN_STEP_INVALID', '步骤必须是结构化对象');
  const step = {id: input.id ?? `manual-${index + 1}`, action: input.action};
  for (const key of ['line', 'partition', 'imagePath', 'slot', 'target', 'operation', 'provenance']) if (input[key] !== undefined) step[key] = clone(input[key]);
  if (typeof step.id !== 'string' || !/^[A-Za-z0-9_.:-]{1,80}$/.test(step.id) || !ACTIONS.has(step.action)) throw failure('FASTBOOT_PLAN_STEP_INVALID', '步骤 ID 或操作无效');
  if (['flash', 'erase', 'format'].includes(step.action)) step.partition = partitionName(step.partition);
  if (step.action === 'flash' && (typeof step.imagePath !== 'string' || !step.imagePath)) throw failure('FASTBOOT_PLAN_STEP_INVALID', '刷写步骤缺少镜像路径');
  if (step.action === 'set-active' && !['a', 'b'].includes(step.slot)) throw failure('FASTBOOT_PLAN_STEP_INVALID', '必须明确选择 A/B 槽位');
  if (step.action === 'reboot') {
    step.target ??= 'system';
    if (!['system', 'bootloader', 'fastbootd', 'recovery'].includes(step.target)) throw failure('FASTBOOT_PLAN_STEP_INVALID', '重启目标无效');
  }
  if (['oem', 'flashing'].includes(step.action)) {
    const allowed = step.action === 'oem' ? ['lock', 'unlock', 'cdms'] : ['lock', 'unlock', 'lock_critical', 'unlock_critical'];
    if (!allowed.includes(step.operation)) throw failure('FASTBOOT_PLAN_STEP_INVALID', 'OEM/flashing 操作不在明确白名单内');
  }
  return step;
}

function slotConstraint(value, step) {
  const fields = ['kind', 'groupId', 'basePartition', 'slot', 'requiredSlots', 'sourcePartition', 'sourceAlias'];
  if (!value || typeof value !== 'object' || Object.keys(value).some(key => !fields.includes(key)) || value.kind !== 'explicit-both' ||
    typeof value.groupId !== 'string' || !/^[A-Za-z0-9_.:-]{1,80}$/.test(value.groupId) || !['a', 'b'].includes(value.slot) || !equal(value.requiredSlots, ['a', 'b']) ||
    typeof value.basePartition !== 'string' || /_(?:a|b|ab)$/i.test(value.basePartition) || typeof value.sourcePartition !== 'string' ||
    value.sourcePartition.replace(/_ab$/i, '') !== value.basePartition || (value.sourceAlias !== undefined && (value.sourceAlias !== value.sourcePartition || !/_ab$/i.test(value.sourceAlias))) ||
    step.action !== 'flash' || step.partition !== `${value.basePartition}_${value.slot}`) throw failure('FASTBOOT_PLAN_SLOT_CONSTRAINT_INVALID', '目录双槽映射约束无效，不能转换成任意分区写入');
  partitionName(value.basePartition); return clone(value);
}

function collectSlotGroups(steps, diagnostics) {
  const grouped = new Map();
  for (const step of steps) if (step.slotConstraint) {
    const id = step.slotConstraint.groupId;
    if (!grouped.has(id)) grouped.set(id, []);
    grouped.get(id).push(step);
  }
  return [...grouped.entries()].map(([groupId, members]) => {
    const constraint = members[0].slotConstraint, selected = members.filter(step => step.selected);
    const normalized = ({slot, ...rest}) => rest;
    const structurallyValid = members.length === 2 && equal(members.map(step => step.slotConstraint.slot), ['a', 'b']) && members.every(step =>
      equal(normalized(step.slotConstraint), normalized(constraint)) && step.imagePath === members[0].imagePath && step.image?.path === members[0].image?.path &&
      step.image?.sha256 === members[0].image?.sha256 && step.requiredMode === members[0].requiredMode);
    if (!structurallyValid) diagnostics.push(issue('FASTBOOT_PLAN_DUAL_SLOT_INVALID', '双槽组必须是同一镜像、相同模式的明确 A/B 两项', {groupId}));
    const selectionStatus = selected.length === 0 ? 'omitted' : selected.length === 2 ? 'complete' : 'partial';
    if (selectionStatus === 'partial') diagnostics.push(issue('FASTBOOT_PLAN_DUAL_SLOT_PARTIAL', '双槽组不能只选一半；请同时选择 A/B 或整组取消', {groupId, stepIds: members.map(step => step.id)}));
    if (selectionStatus === 'complete') {
      if (new Set(selected.map(step => step.phaseId)).size !== 1) diagnostics.push(issue('FASTBOOT_PLAN_DUAL_SLOT_PHASE', '双槽目标必须在同一阶段全部完成容量与身份预检', {groupId}));
      const names = new Set([constraint.basePartition, `${constraint.basePartition}_a`, `${constraint.basePartition}_b`].map(name => name.toLowerCase()));
      if (steps.some(step => step.selected && !members.includes(step) && step.partition && names.has(step.partition.toLowerCase()))) diagnostics.push(issue('FASTBOOT_PLAN_DUAL_SLOT_CONFLICT', '双槽组与其它选中步骤可能写入相同分区，不能猜测覆盖顺序', {groupId}));
    }
    return {groupId, basePartition: constraint.basePartition, sourcePartition: constraint.sourcePartition, ...(constraint.sourceAlias ? {sourceAlias: constraint.sourceAlias} : {}), requiredSlots: ['a', 'b'],
      stepIds: members.map(step => step.id), partitions: members.map(step => step.partition), imagePath: members[0].image?.path ?? members[0].imagePath, imageSha256: members[0].image?.sha256 ?? null,
      selectionStatus, ...(selectionStatus === 'complete' ? {phaseId: selected[0].phaseId} : {})};
  });
}

function slotGroupResults(plan, result) {
  return plan.slotGroups.map(group => {
    const outcomes = group.stepIds.map((stepId, index) => { const row = result.results.find(item => item.stepId === stepId); return {stepId, slot: group.requiredSlots[index], partition: row?.partition ?? group.partitions[index], status: row?.status ?? 'skipped'}; });
    const completedSlots = outcomes.filter(row => row.status === 'success').map(row => row.slot);
    return {...clone(group), status: group.selectionStatus === 'omitted' ? 'omitted' : completedSlots.length === 2 ? 'completed' : completedSlots.length ? 'partial' : outcomes.some(row => row.status === 'failed') ? 'failed' : 'not-started', completedSlots, outcomes};
  });
}

function wipeConstraint(value, step) {
  if (!value || typeof value !== 'object' || Object.keys(value).some(key => !['kind', 'groupId', 'partition', 'allowRawMetadata'].includes(key)) ||
    value.kind !== 'directory-wipe' || value.groupId !== 'directory-wipe' || value.partition !== step.partition || !['frp', 'metadata', 'userdata', 'cache'].includes(step.partition) ||
    !['erase', 'format'].includes(step.action) || value.allowRawMetadata !== (step.partition === 'metadata')) throw failure('FASTBOOT_PLAN_WIPE_CONSTRAINT_INVALID', '目录清理约束无效');
  return clone(value);
}
function collectWipeGroups(steps, diagnostics) {
  const members = steps.filter(step => step.wipeConstraint);
  if (!members.length) return [];
  const selected = members.filter(step => step.selected), pairs = members.map(step => `${step.action}:${step.partition}`);
  const expected = [...(pairs.includes('erase:frp') ? ['erase:frp'] : []), 'erase:metadata', 'erase:userdata', 'format:userdata', ...(pairs.includes('erase:cache') ? ['erase:cache', 'format:cache'] : []), 'format:metadata'];
  if (!equal(pairs, expected) || members.some(step => step.requiredMode !== 'bootloader')) diagnostics.push(issue('FASTBOOT_PLAN_WIPE_CONSTRAINT_INVALID', '目录清理必须保留完整固定顺序与 Bootloader 模式要求'));
  const selectionStatus = !selected.length ? 'omitted' : selected.length === members.length ? 'complete' : 'partial';
  if (selectionStatus === 'partial') diagnostics.push(issue('FASTBOOT_PLAN_WIPE_PARTIAL', '清理组必须完整选择或整组取消；FRP 还须单独解除保护', {groupId: 'directory-wipe'}));
  if (selectionStatus === 'complete' && (new Set(selected.map(step => step.phaseId)).size !== 1 || steps.some(step => step.selected && step.action === 'flash' && steps.indexOf(step) > steps.indexOf(selected[0])))) diagnostics.push(issue('FASTBOOT_PLAN_WIPE_ORDER', '目录清理必须在全部镜像写入后、同一 Bootloader 阶段内顺序执行'));
  return [{groupId: 'directory-wipe', policy: 'violet-deduplicated-v1', stepIds: members.map(step => step.id), partitions: [...new Set(members.map(step => step.partition))], selectionStatus, ...(selectionStatus === 'complete' ? {phaseId: selected[0].phaseId} : {})}];
}
function wipeGroupResults(plan, result) {
  return plan.wipeGroups.map(group => {
    const rows = result.results.filter(row => group.stepIds.includes(row.stepId));
    const partitionResults = group.partitions.map(partition => {
      const related = rows.filter(row => row.requestedPartition === partition || row.partition === partition);
      const eraseStatus = related.find(row => row.action === 'erase')?.status ?? 'not-requested', formatStatus = related.find(row => row.action === 'format')?.status ?? 'not-requested';
      const status = group.selectionStatus === 'omitted' ? 'omitted' : formatStatus === 'success' ? 'formatted' : eraseStatus === 'success' ? ['not-applicable', 'not-requested'].includes(formatStatus) ? 'erased-only' : 'erased-but-not-formatted' : related.some(row => row.status === 'failed') ? 'failed' : 'not-started';
      return {partition, eraseStatus, formatStatus, status};
    });
    const done = rows.filter(row => ['success', 'not-applicable'].includes(row.status)).length;
    return {...clone(group), status: group.selectionStatus === 'omitted' ? 'omitted' : done === rows.length ? 'completed' : done ? 'partial' : rows.some(row => row.status === 'failed') ? 'failed' : 'not-started', partitionResults};
  });
}

export class FastbootPlanService {
  constructor({fastbootService, getFastbootService, createFormatService = async options => { const {FastbootFormatService} = await import('./fastboot-format-service.mjs'); return new FastbootFormatService(options); }, runner = mutationRunner, now = () => Date.now(), transitionTimeoutMs = 120_000, pollIntervalMs = 500, sleep = pause} = {}) {
    if (!fastbootService && typeof getFastbootService !== 'function') throw new Error('需要 FastbootService 或其惰性工厂');
    this.fastboot = fastbootService; this.getFastbootService = getFastbootService; this.createFormatService = createFormatService; this.runner = runner; this.now = now;
    if (!Number.isSafeInteger(transitionTimeoutMs) || transitionTimeoutMs < 1 || transitionTimeoutMs > 300_000 || !Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 1 || pollIntervalMs > 5_000 || typeof sleep !== 'function') throw new Error('模式切换等待参数无效');
    this.transitionTimeoutMs = transitionTimeoutMs; this.pollIntervalMs = pollIntervalMs; this.sleep = sleep;
    this.plans = new Map(); this.inspections = new Map(); this.busy = false;
  }

  async backend() {
    if (!this.fastboot) this.fastboot = await this.getFastbootService();
    if (!this.fastboot?.executable || typeof this.fastboot.getVariable !== 'function') throw new Error('Fastboot 服务不可用');
    return this.fastboot;
  }

  requirePlan(planId, planHash) {
    const plan = this.plans.get(planId);
    if (!plan || plan.planHash !== planHash || this.now() - plan.createdAt > PLAN_TTL) throw failure('FASTBOOT_PLAN_STALE', '计划不存在、已过期或校验值不匹配，请重新准备');
    return plan;
  }

  async prepare(options = {}) {
    try { return await this.prepareSource(options); } catch (error) { abort(options.signal); throw error; }
  }

  async prepareSource(options = {}) {
    abort(options.signal);
    let base;
    if (options.sourcePlanId !== undefined) {
      if (['scriptPath', 'steps', 'rawprogramPaths', 'imageDirectory', 'directoryOptions'].some(key => options[key] !== undefined)) throw failure('FASTBOOT_PLAN_SOURCE_REQUIRED', '衍生选择不能同时替换来源或双槽目录选项');
      base = clone(this.requirePlan(options.sourcePlanId, options.sourcePlanHash).base);
      // Derivation retains the original bytes' hash, but quickly rejects a
      // visibly changed source without re-reading multi-gigabyte images.
      if (base.directorySnapshot) await verifyImageDirectorySource(base.directorySnapshot, {signal: options.signal});
      const inputs = [...base.sourceFiles, ...base.checkFiles, ...base.steps.map(step => step.image)].filter(Boolean);
      for (const file of inputs) {
        abort(options.signal);
        const current = await lstat(file.path, {bigint: true});
        if (!current.isFile() || current.isSymbolicLink() || JSON.stringify(fileIdentity(current)) !== JSON.stringify(file.identity) || await realpath(file.path) !== file.path) throw failure('FASTBOOT_PLAN_INPUT_CHANGED', '来源文件已变化，请重新选择来源准备计划');
      }
    } else {
      const choices = ['scriptPath', 'steps', 'rawprogramPaths', 'imageDirectory'].filter(key => options[key] !== undefined);
      if (choices.length !== 1) throw failure('FASTBOOT_PLAN_SOURCE_REQUIRED', '请选择且只选择一种 BAT、手工步骤、Rawprogram XML 或镜像目录来源');
      const fromScript = choices[0] === 'scriptPath', fromRawprogram = choices[0] === 'rawprogramPaths', fromDirectory = choices[0] === 'imageDirectory';
      if (!fromDirectory && options.directoryOptions !== undefined) throw failure('FASTBOOT_PLAN_SOURCE_REQUIRED', '只有目录来源可以指定双槽和自动重启选项');
      if (fromDirectory ? !['images', 'ota'].includes(options.sourceKind) : options.sourceKind !== undefined) throw failure('FASTBOOT_PLAN_SOURCE_REQUIRED', '只有镜像目录可明确选择 images 或 ota 来源类型');
      const root = await realpath(absolute(options.rootDirectory ?? (fromScript ? path.dirname(absolute(options.scriptPath)) : fromDirectory ? options.imageDirectory : undefined)));
      if (!(await lstat(root)).isDirectory()) throw failure('FASTBOOT_PLAN_PATH_INVALID', '固件根目录不是目录');
      const source = fromScript ? await snapshot(absolute(options.scriptPath), root, {textLimit: 1024 * 1024, signal: options.signal, onProgress: options.onProgress}) : null;
      const parsed = fromScript ? parseFastbootScript(source.text) : fromRawprogram
        ? await importRawprogramSource({rawprogramPaths: options.rawprogramPaths, rootDirectory: root, signal: options.signal, onProgress: options.onProgress})
        : fromDirectory ? await importImageDirectorySource({imageDirectory: options.imageDirectory, sourceKind: options.sourceKind, directoryOptions: options.directoryOptions, expectedProduct: options.expectedProduct, signal: options.signal, onProgress: options.onProgress})
        : {steps: options.steps, checks: [], diagnostics: []};
      if (fromDirectory && parsed.rootDirectory !== root) throw failure('FASTBOOT_PLAN_PATH_OUTSIDE', '目录计划必须以所选镜像目录本身作为根目录');
      if (!Array.isArray(parsed.steps) || parsed.steps.length > 2000) throw failure('FASTBOOT_PLAN_STEP_INVALID', '步骤列表无效或超过 2000 步');
      base = {rootDirectory: root, source: source ? {...source, text: undefined} : null, sourceKind: fromScript ? 'bat' : fromRawprogram ? 'rawprogram' : fromDirectory ? options.sourceKind : 'manual',
        sourceFiles: source ? [{...source, text: undefined, kind: 'bat'}] : clone(parsed.sourceFiles ?? []), directorySnapshot: clone(parsed.directorySnapshot ?? null), directoryOptions: clone(parsed.directoryOptions ?? null), excluded: clone(parsed.excluded ?? []),
        steps: [], checks: clone(parsed.checks ?? []), diagnostics: clone(parsed.diagnostics ?? []), checkFiles: []};
      if (options.expectedProduct !== undefined) base.checks.push({kind: 'product', value: options.expectedProduct});
      if (options.maximumAnti !== undefined) base.checks.push({kind: 'anti', maximum: integer(options.maximumAnti, '固件 anti 上限')});
      const seen = new Set(), snapshots = new Map(), scriptDirectory = fromScript ? path.dirname(source.path) : root;
      for (const [index, raw] of parsed.steps.entries()) {
        const step = normalizeStep(raw, index);
        if (raw.slotConstraint !== undefined) {
          if (!fromDirectory) throw failure('FASTBOOT_PLAN_SLOT_CONSTRAINT_INVALID', '双槽组约束必须来自目录导入，不能由手工请求伪造');
          step.slotConstraint = slotConstraint(raw.slotConstraint, step);
        }
        if (raw.wipeConstraint !== undefined) {
          if (!fromDirectory) throw failure('FASTBOOT_PLAN_WIPE_CONSTRAINT_INVALID', '清理组约束必须来自目录导入，不能由请求伪造');
          step.wipeConstraint = wipeConstraint(raw.wipeConstraint, step);
        }
        if (fromDirectory && raw.requiredMode !== undefined) {
          if (!['bootloader', 'fastbootd'].includes(raw.requiredMode)) throw failure('FASTBOOT_PLAN_STEP_INVALID', '目录步骤的明确模式无效');
          step.requiredMode = raw.requiredMode;
        }
        if (!step.provenance) step.provenance = fromScript ? {sourceKind: 'bat', sourcePath: source.path, sourceLine: step.line} : {sourceKind: 'manual', row: index + 1};
        if (seen.has(step.id)) throw failure('FASTBOOT_PLAN_STEP_INVALID', '步骤 ID 重复');
        seen.add(step.id);
        if (step.action === 'flash') {
          try {
            const location = resolveInput(root, scriptDirectory, step.imagePath, fromScript);
            if (!snapshots.has(location)) snapshots.set(location, await snapshot(location, root, {image: true, signal: options.signal, onProgress: options.onProgress, includeMd5: fromRawprogram}));
            step.image = clone(snapshots.get(location));
            if (fromRawprogram) {
              const {declaredBytes, sparse, declaredHashes = []} = step.provenance;
              if (!Number.isSafeInteger(declaredBytes) || declaredBytes <= 0 || declaredBytes !== step.image.expandedSize) throw failure('FASTBOOT_PLAN_RAWPROGRAM_RANGE', 'Rawprogram 声明范围不等于完整镜像展开大小；不能当作完整命名分区镜像发送');
              if (typeof sparse === 'boolean' && sparse !== (step.image.format === 'sparse')) throw failure('FASTBOOT_PLAN_RAWPROGRAM_FORMAT', 'Rawprogram sparse 声明与实际镜像格式不一致');
              for (const declared of declaredHashes) if (!['sha256', 'md5'].includes(declared.algorithm) || step.image[declared.algorithm] !== declared.value.toLowerCase()) throw failure('FASTBOOT_PLAN_RAWPROGRAM_HASH', 'Rawprogram 声明的镜像校验值与实际文件不符');
            }
          } catch (error) {
            if (error.code === 'FASTBOOT_PLAN_CANCELLED') throw error;
            step.imageError = issue(error.code ?? 'FASTBOOT_PLAN_IMAGE_MISSING', error.message, {stepId: step.id, line: step.line});
          }
        }
        base.steps.push(step);
      }
      // Manual input must enforce the same CRC requirement as parsed BAT input.
      if (base.steps.some(step => step.action === 'flash' && /^(?:sparse)?crclist$/i.test(step.partition)) && !base.checks.some(check => check.kind === 'crc')) base.checks.push({kind: 'crc', value: '1'});
      for (const check of base.checks) {
        if (check.kind === 'anti' && check.versionFile) {
          try {
            const file = await snapshot(resolveInput(root, scriptDirectory, check.versionFile, fromScript), root, {textLimit: 4096, signal: options.signal, onProgress: options.onProgress});
            check.maximum = integer(file.text.trim(), 'anti_version.txt');
            base.checkFiles.push({...file, text: undefined});
            base.sourceFiles.push({...file, text: undefined, kind: 'anti-version'});
          } catch (error) {
            if (error.code === 'FASTBOOT_PLAN_CANCELLED') throw error;
            base.diagnostics.push(issue(error.code ?? 'FASTBOOT_PLAN_ANTI_FILE_INVALID', error.message));
          }
        }
        if (check.kind === 'product' && (typeof check.value !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(check.value))) base.diagnostics.push(issue('FASTBOOT_PLAN_PRODUCT_INVALID', '产品检查必须是明确的设备 product 字面值'));
        else if (check.kind === 'anti' && (!Number.isSafeInteger(check.maximum) || check.maximum < 0)) base.diagnostics.push(issue('FASTBOOT_PLAN_ANTI_INVALID', '无法确定固件 anti 上限'));
        else if (!['product', 'anti', 'crc'].includes(check.kind) || check.kind === 'crc' && String(check.value) !== '1') base.diagnostics.push(issue('FASTBOOT_PLAN_CHECK_UNSUPPORTED', '不能解释脚本的设备检查条件'));
      }
      const products = new Set(base.checks.filter(check => check.kind === 'product').map(check => check.value));
      if (products.size !== 1) base.diagnostics.push(issue('FASTBOOT_PLAN_PRODUCT_REQUIRED', products.size ? '来源有互相冲突的 product 条件' : '请提供固件要求的明确 product；不能从当前设备反推固件机型'));
      if (base.directorySnapshot) await verifyImageDirectorySource(base.directorySnapshot, {signal: options.signal});
    }
    const selection = options.selection ?? {}, explicit = selection.stepIds;
    const acknowledgedExclusions = selection.acknowledgedExclusions ?? [];
    if (!Array.isArray(acknowledgedExclusions) || acknowledgedExclusions.some(id => !base.excluded.some(item => item.id === id && item.acknowledgeable === true))) throw failure('FASTBOOT_PLAN_SELECTION_INVALID', '只能明确承认本计划中允许跳过的排除项');
    if (explicit !== undefined && (!Array.isArray(explicit) || explicit.some(id => !base.steps.some(step => step.id === id)))) throw failure('FASTBOOT_PLAN_SELECTION_INVALID', '所选步骤不属于此计划');
    if (selection.unprotectedPartitions !== undefined && !Array.isArray(selection.unprotectedPartitions)) throw failure('FASTBOOT_PLAN_SELECTION_INVALID', '解除保护列表无效');
    const unprotected = new Set((selection.unprotectedPartitions ?? []).map(partitionName));
    const excluded = base.excluded.map(item => ({...clone(item), ...(acknowledgedExclusions.includes(item.id) ? {severity: 'warning', acknowledged: true} : {acknowledged: false})}));
    const diagnostics = base.diagnostics.map(item => ({...clone(item), ...(excluded.some(exclusion => exclusion.acknowledged && exclusion.id === item.excludedId) ? {severity: 'warning', acknowledged: true} : {})}));
    const steps = base.steps.map(raw => {
      const step = clone(raw), reasons = [], name = step.partition ? basePartition(step.partition) : null;
      const protectedPartition = name && PROTECTED.has(name), protectionRemoved = unprotected.has(step.partition) || unprotected.has(name);
      const wipe = ['erase', 'format'].includes(step.action) || step.action === 'flash' && DATA.has(name);
      const lock = ['oem', 'flashing'].includes(step.action) && step.operation !== 'cdms';
      if (protectedPartition && !protectionRemoved) reasons.push('重要分区默认保护；需明确解除此分区保护');
      if (wipe && selection.includeDataWipe !== true) reasons.push('清除或覆盖数据默认不选择');
      if (lock && selection.includeRelock !== true) reasons.push('解锁/回锁默认不选择');
      if (explicit && !explicit.includes(step.id)) reasons.push('用户未选择此步骤');
      step.selected = reasons.length === 0; step.protected = Boolean(protectedPartition && !protectionRemoved); step.reasons = reasons;
      step.selectionRequired = {dataWipe: Boolean(wipe), relock: Boolean(lock), ...(protectedPartition ? {unprotectPartition: step.partition} : {})};
      if (step.selected && step.imageError) diagnostics.push(step.imageError);
      if (step.selected && /_ab$/i.test(step.partition ?? '')) diagnostics.push(issue('FASTBOOT_PLAN_AB_ALIAS_UNSUPPORTED', '_ab 厂商别名不等于标准 A/B 分区；请改用有来源依据的明确 _a/_b 手工步骤', {stepId: step.id}));
      return step;
    });
    const selected = steps.filter(step => step.selected), lastFlash = selected.findLastIndex(step => step.action === 'flash');
    if (lastFlash < 0) diagnostics.push(issue('FASTBOOT_PLAN_NO_FLASH', '至少选择一个有效镜像刷写步骤'));
    const phases = [{phaseId: 'phase-1', index: 0, mode: 'current', stepIds: [], enteredByStepId: null, transitionStepId: null}];
    selected.forEach((step, index) => {
      const phase = phases.at(-1);
      step.phaseId = phase.phaseId;
      phase.stepIds.push(step.id);
      if (step.requiredMode && phase.mode !== step.requiredMode) diagnostics.push(issue('FASTBOOT_PLAN_REQUIRED_TRANSITION', `${step.partition ?? step.action} 来源明确要求 ${step.requiredMode}，不能取消其进入该模式的步骤`, {stepId: step.id, phaseId: phase.phaseId}));
      if (step.action === 'reboot') {
        if (['bootloader', 'fastbootd'].includes(step.target)) {
          const nextPhaseId = `phase-${phases.length + 1}`;
          step.transition = {targetMode: step.target, nextPhaseId};
          phase.transitionStepId = step.id;
          phases.push({phaseId: nextPhaseId, index: phases.length, mode: step.target, stepIds: [], enteredByStepId: step.id, transitionStepId: null});
        } else if (index !== selected.length - 1) diagnostics.push(issue('FASTBOOT_PLAN_CROSS_MODE_UNSUPPORTED', `中途重启到 ${step.target} 后的重新连接流程尚未实现，不能继续其后的步骤`, {stepId: step.id}));
      }
      if (['oem', 'flashing'].includes(step.action) && /^(?:un)?lock/.test(step.operation) && index < lastFlash) diagnostics.push(issue('FASTBOOT_PLAN_LOCK_ORDER', '解锁/回锁只能是全部刷写成功后的明确后处理', {stepId: step.id}));
      step.postAction = index > lastFlash;
    });
    const slotGroups = collectSlotGroups(steps, diagnostics), requiresDualSlots = slotGroups.some(group => group.selectionStatus === 'complete'), wipeGroups = collectWipeGroups(steps, diagnostics);
    const plan = {planId: randomUUID(), createdAt: this.now(), rootDirectory: base.rootDirectory, source: base.source, sourceKind: base.sourceKind, sourceFiles: clone(base.sourceFiles), directorySnapshot: clone(base.directorySnapshot), directoryOptions: clone(base.directoryOptions), excluded,
      steps, phases, slotGroups, requiresDualSlots, wipeGroups, hasTransitions: phases.length > 1, checks: clone(base.checks), diagnostics, canInspect: !diagnostics.some(item => item.severity === 'error')};
    plan.planHash = digest({rootDirectory: plan.rootDirectory, source: plan.source, sourceKind: plan.sourceKind, sourceFiles: plan.sourceFiles, directorySnapshot: plan.directorySnapshot, directoryOptions: plan.directoryOptions, excluded, steps: plan.steps, phases, slotGroups, requiresDualSlots, wipeGroups, checks: plan.checks, diagnostics: plan.diagnostics});
    this.plans.set(plan.planId, {...clone(plan), base});
    while (this.plans.size > 32) this.plans.delete(this.plans.keys().next().value);
    abort(options.signal);
    reportProgress(options.onProgress, {phase: 'prepared', completed: steps.length, total: steps.length});
    return clone(plan);
  }

  async verifyInputs(plan, signal, step = null) {
    try { return await this.verifySourceInputs(plan, signal, step); } catch (error) { abort(signal); throw error; }
  }

  async verifySourceInputs(plan, signal, step = null) {
    if (plan.directorySnapshot) await verifyImageDirectorySource(plan.directorySnapshot, {signal});
    const selected = step ? (Array.isArray(step) ? step : [step]) : plan.steps.filter(item => item.selected);
    const files = [...plan.sourceFiles, ...plan.base.checkFiles, ...selected.map(item => item.image)].filter(Boolean);
    const seen = new Set();
    for (const file of files) {
      if (seen.has(file.path)) continue; seen.add(file.path);
      const current = await snapshot(file.path, plan.rootDirectory, {image: Boolean(file.format), signal});
      if (current.sha256 !== file.sha256 || JSON.stringify(current.identity) !== JSON.stringify(file.identity)) throw failure('FASTBOOT_PLAN_INPUT_CHANGED', `计划输入已变化，请重新准备：${file.path}`);
    }
    if (plan.directorySnapshot) await verifyImageDirectorySource(plan.directorySnapshot, {signal});
  }

  readOptions(deadline) {
    if (deadline === undefined) return undefined;
    const remaining = deadline - this.now();
    if (remaining <= 0) throw failure('FASTBOOT_PLAN_TRANSITION_TIMEOUT', '等待原设备进入目标 Fastboot 模式超时，未发送后续写入');
    return {timeoutMs: Math.min(3_000, remaining)};
  }
  async variable(serial, name, signal, deadline) {
    abort(signal);
    const result = await this.fastboot.getVariable(serial, name, this.readOptions(deadline));
    abort(signal);
    if (deadline !== undefined) this.readOptions(deadline);
    return result.value;
  }
  async identity(serial, checks, signal, slots = false, bindSlots = false, deadline) {
    if (typeof serial !== 'string' || !serial || /\s|\0/.test(serial) || serial.startsWith('-')) throw failure('FASTBOOT_PLAN_SERIAL_INVALID', '设备序列号无效');
    abort(signal);
    const devices = await this.fastboot.listDevices(this.readOptions(deadline));
    abort(signal);
    if (devices.filter(device => device.serial === serial).length !== 1) throw failure('FASTBOOT_PLAN_DEVICE_MISSING', '原目标未被唯一识别为在线 Fastboot 设备');
    const read = name => this.variable(serial, name, signal, deadline);
    const serialno = await read('serialno'), product = await read('product');
    const userspace = await read('is-userspace'), unlocked = await read('unlocked');
    if (serialno !== serial) throw failure('FASTBOOT_PLAN_IDENTITY_MISMATCH', 'getvar serialno 与所选 Fastboot 序列号不一致');
    if (!['yes', 'no'].includes(userspace) || !['yes', 'no'].includes(unlocked)) throw failure('FASTBOOT_PLAN_STATE_UNKNOWN', '设备没有确认模式或解锁状态');
    const identity = {serial, serialno, product, mode: userspace === 'yes' ? 'fastbootd' : 'bootloader', unlocked, currentSlot: null};
    for (const check of checks) {
      if (check.kind === 'product' && product !== check.value) throw failure('FASTBOOT_PLAN_PRODUCT_MISMATCH', `设备 product=${product}，计划要求 ${check.value}`);
      if (check.kind === 'anti') {
        const value = integer(await read('anti'), '设备 anti');
        if (value > check.maximum) throw failure('FASTBOOT_PLAN_ROLLBACK_BLOCKED', `设备 anti=${value} 高于固件 ${check.maximum}，已阻断回滚`);
        identity.anti = value;
      }
      if (check.kind === 'crc') {
        identity.crc = await read('crc');
        if (identity.crc !== '1') throw failure('FASTBOOT_PLAN_CRC_UNVERIFIED', '设备未明确报告 crc: 1，不能发送 CRC 分区');
      }
    }
    if (slots || bindSlots) {
      const count = await read('slot-count'), hasBoot = await read('has-slot:boot');
      if (count === '2' && hasBoot === 'yes') {
        identity.currentSlot = await read('current-slot');
        if (!['a', 'b'].includes(identity.currentSlot)) throw failure('FASTBOOT_PLAN_SLOT_UNKNOWN', '设备当前槽位信息未获确认');
      } else if (slots || count !== '0' || hasBoot !== 'no') throw failure('FASTBOOT_PLAN_SLOT_UNKNOWN', '设备未确认双槽位，或明确的无槽位状态');
      if (bindSlots) { identity.slotCount = Number(count); identity.hasSlotBoot = hasBoot; }
    }
    return identity;
  }

  async waitForMode(plan, expected, targetMode, phaseId, signal, progress) {
    const deadline = this.now() + this.transitionTimeoutMs;
    while (true) {
      abort(signal);
      progress({phase: 'waiting-for-mode', phaseId, targetMode, remainingMs: Math.max(0, deadline - this.now())});
      const options = this.readOptions(deadline);
      // Only the original serial is eligible. Other online devices are never
      // association candidates, even when exactly one of them is present.
      const devices = await this.fastboot.listDevices(options);
      abort(signal);
      this.readOptions(deadline);
      const matches = devices.filter(device => device.serial === expected.serial);
      if (matches.length > 1) throw failure('FASTBOOT_PLAN_IDENTITY_MISMATCH', '模式切换后出现重复目标序列号，已停止');
      if (matches.length === 1) {
        const fresh = await this.identity(expected.serial, plan.checks, signal, expected.currentSlot !== null, true, deadline);
        if (!equal({...fresh, mode: expected.mode}, expected)) throw failure('FASTBOOT_PLAN_IDENTITY_CHANGED', '模式切换后设备身份、解锁、槽位、anti 或 CRC 发生变化，未授权后续写入');
        if (fresh.mode === targetMode) return fresh;
      }
      await this.sleep(Math.max(1, Math.min(this.pollIntervalMs, deadline - this.now())), signal);
    }
  }

  async targetInfo(serial, step, currentSlot, signal) {
    const base = step.partition.replace(/_[ab]$/, ''), hasSlot = await this.variable(serial, `has-slot:${base}`, signal);
    if (!['yes', 'no'].includes(hasSlot)) throw failure('FASTBOOT_PLAN_SLOT_UNKNOWN', `无法确认 ${base} 的槽位属性`);
    if (/_[ab]$/.test(step.partition) && hasSlot !== 'yes') throw failure('FASTBOOT_PLAN_SLOT_UNKNOWN', `设备没有确认 ${base} 支持槽位`);
    if (hasSlot === 'yes' && !currentSlot) throw failure('FASTBOOT_PLAN_SLOT_REQUIRED', '此分区需要明确且可验证的当前槽位');
    const partition = hasSlot === 'yes' && !/_[ab]$/.test(step.partition) ? `${step.partition}_${currentSlot}` : step.partition;
    const logicalValue = await this.variable(serial, `is-logical:${partition}`, signal);
    if (!['yes', 'no'].includes(logicalValue)) throw failure('FASTBOOT_PLAN_LOGICAL_UNKNOWN', `无法确认 ${partition} 是否为逻辑分区`);
    const {capacity} = await this.fastboot.getPartitionCapacity(serial, partition);
    abort(signal);
    if (!Number.isSafeInteger(capacity) || capacity <= 0) throw failure('FASTBOOT_PLAN_CAPACITY_UNKNOWN', `无法确认 ${partition} 的可信容量`);
    const result = {partition, capacity, logical: logicalValue === 'yes', requiredMode: logicalValue === 'yes' ? 'fastbootd' : step.requiredMode ?? 'bootloader', hasSlot};
    if (step.action === 'format' || step.wipeConstraint) {
      result.snapshotStatus = await this.variable(serial, 'snapshot-update-status', signal);
      if (result.snapshotStatus !== 'none') throw failure('FASTBOOT_PLAN_SNAPSHOT_BLOCKED', `snapshot-update-status=${result.snapshotStatus ?? '未知'}；仅明确 none 可进行清理/格式化`);
      result.fsType = await this.variable(serial, `partition-type:${partition}`, signal);
      if (!['raw', 'ext4', 'f2fs'].includes(result.fsType)) throw failure('FASTBOOT_PLAN_FILESYSTEM_UNKNOWN', `${partition} 未明确报告受支持的分区类型`);
      if (step.action === 'format') {
        if (result.fsType === 'raw') {
          if (step.wipeConstraint?.allowRawMetadata !== true || step.partition !== 'metadata') throw failure('FASTBOOT_PLAN_FORMAT_UNSUPPORTED', `${partition} 报告 raw，不能声称格式化或自动降级为擦除`);
          result.formatDisposition = 'raw-erase-only';
        } else {
          const block = async name => {
            const value = await this.variable(serial, name, signal);
            if (typeof value !== 'string' || !/^(?:0x[0-9a-fA-F]+|[0-9]+)$/.test(value)) throw failure('FASTBOOT_PLAN_FORMAT_GEOMETRY', `${name} 未返回明确字节数`);
            const number = Number(value);
            if (!Number.isSafeInteger(number) || number < 512 || number > 0xffffffff || !Number.isInteger(Math.log2(number))) throw failure('FASTBOOT_PLAN_FORMAT_GEOMETRY', `${name} 不是支持的块大小`);
            return number;
          };
          result.eraseBlockSize = await block('erase-block-size'); result.logicalBlockSize = await block('logical-block-size');
          if (capacity > 16 * 1024 ** 4 || capacity % 4096 || result.eraseBlockSize < result.logicalBlockSize || result.eraseBlockSize % result.logicalBlockSize || capacity % result.eraseBlockSize || capacity % result.logicalBlockSize) throw failure('FASTBOOT_PLAN_FORMAT_GEOMETRY', '格式化容量或块几何不满足完整对齐要求');
          result.formatDisposition = 'generated-image';
          const maximum = await this.variable(serial, 'max-download-size', signal);
          result.maxDownloadSize = typeof maximum === 'string' && /^(?:0x[0-9a-fA-F]+|[0-9]+)$/.test(maximum) ? Number(maximum) : NaN;
          if (!Number.isSafeInteger(result.maxDownloadSize) || result.maxDownloadSize < 8192) throw failure('FASTBOOT_PLAN_FORMAT_GEOMETRY', 'max-download-size 未提供足以传输 4096 字节块及 Sparse 头的可信容量');
        }
      }
    }
    return result;
  }

  async inspectPhase(plan, phase, identity, signal, getFormatService) {
    const steps = [], diagnostics = [];
    let formatTools;
    let currentSlot = identity.currentSlot;
    for (const step of plan.steps.filter(item => phase.stepIds.includes(item.id))) {
      const inspected = {stepId: step.id, action: step.action, phaseId: phase.phaseId, verification: 'verified', currentSlot, ...(step.slotConstraint ? {slotConstraint: clone(step.slotConstraint)} : {}), ...(step.wipeConstraint ? {wipeConstraint: clone(step.wipeConstraint)} : {})};
      steps.push(inspected);
      try {
        abort(signal);
        if (step.slotConstraint && (identity.slotCount !== 2 || identity.hasSlotBoot !== 'yes' || !['a', 'b'].includes(currentSlot))) throw failure('FASTBOOT_PLAN_DUAL_SLOT_UNVERIFIED', '双槽组要求真实 slot-count:2、has-slot:boot:yes 和有效当前槽位');
        if (step.partition) Object.assign(inspected, await this.targetInfo(identity.serial, step, currentSlot, signal));
        else if (['set-active', 'oem', 'flashing'].includes(step.action)) inspected.requiredMode = 'bootloader';
        if (['flash', 'erase', 'format', 'set-active'].includes(step.action) && identity.unlocked !== 'yes') throw failure('FASTBOOT_PLAN_LOCKED', 'Bootloader 未明确解锁，不能写入或切换槽位');
        if (step.action === 'set-active' && !currentSlot) throw failure('FASTBOOT_PLAN_SLOT_UNKNOWN', '切槽步骤要求已确认的 A/B 设备');
        if (step.image && step.image.expandedSize > inspected.capacity) throw failure('FASTBOOT_PLAN_IMAGE_TOO_LARGE', `镜像展开大小 ${step.image.expandedSize} 超过 ${inspected.partition} 容量 ${inspected.capacity}，不能通过确认放行`);
        if (inspected.requiredMode && inspected.requiredMode !== identity.mode) throw failure('FASTBOOT_PLAN_CROSS_MODE_REQUIRED', `${inspected.partition ?? step.action} 要求 ${inspected.requiredMode}，阶段当前为 ${identity.mode}；请提供明确的模式切换步骤`);
        if (step.action === 'set-active') currentSlot = step.slot;
      } catch (error) {
        inspected.verification = 'blocked';
        diagnostics.push(issue(error.code ?? 'FASTBOOT_PLAN_INSPECTION_FAILED', error.message, {phaseId: phase.phaseId, stepId: step.id}));
        if (error.code === 'FASTBOOT_PLAN_CANCELLED') {
          error.phaseReport = {...clone(phase), mode: identity.mode, status: 'failed', steps: clone(steps), diagnostics: clone(diagnostics)};
          throw error;
        }
      }
    }
    const types = [...new Set(steps.filter(step => step.action === 'format' && step.verification === 'verified' && step.formatDisposition === 'generated-image').map(step => step.fsType))];
    if (types.length && !diagnostics.length) {
      let helper;
      try {
        helper = getFormatService ? await getFormatService() : await this.createFormatService({fastbootPath: this.fastboot.executable});
        formatTools = await helper.inspectTools({types, signal});
        abort(signal);
      } catch (error) {
        if (signal?.aborted) {
          try { abort(signal); } catch (cancelled) {
            cancelled.phaseReport = {...clone(phase), mode: identity.mode, status: 'failed', steps: clone(steps), diagnostics: [issue(cancelled.code, cancelled.message, {phaseId: phase.phaseId})]};
            throw cancelled;
          }
        }
        diagnostics.push(issue(error.code ?? 'FASTBOOT_PLAN_FORMAT_TOOLS', error.message, {phaseId: phase.phaseId}));
      } finally {
        if (helper && !getFormatService) {
          try { await helper.dispose(); } catch (error) { diagnostics.push(issue('FASTBOOT_PLAN_FORMAT_CLEANUP', error.message, {phaseId: phase.phaseId})); }
        }
      }
    }
    return {...clone(phase), mode: identity.mode, status: diagnostics.length ? 'blocked' : 'verified', steps, diagnostics, ...(formatTools ? {formatTools: clone(formatTools)} : {})};
  }

  async inspect({planId, planHash, serial, signal} = {}) {
    if (this.busy) throw failure('FASTBOOT_PLAN_BUSY', '已有批量检查或刷写任务');
    this.busy = true;
    try {
      const plan = this.requirePlan(planId, planHash), diagnostics = clone(plan.diagnostics), steps = [];
      const phases = plan.phases.map(phase => ({...clone(phase), status: 'pending', steps: [], diagnostics: []}));
      let identity = null;
      if (plan.canInspect) {
        try {
          await this.backend();
          await this.verifyInputs(plan, signal);
          identity = await this.identity(serial, plan.checks, signal, plan.requiresDualSlots, plan.hasTransitions || plan.requiresDualSlots);
          if (identity.unlocked !== 'yes') throw failure('FASTBOOT_PLAN_LOCKED', 'Bootloader 未明确解锁，不能开始批量刷写');
          const initialSteps = plan.steps.filter(step => step.phaseId === plan.phases[0].phaseId);
          let requiresSlots = initialSteps.some(step => step.action === 'set-active' || /_[ab]$/.test(step.partition ?? ''));
          if (!requiresSlots && !plan.hasTransitions) {
            for (const step of initialSteps.filter(step => step.partition)) {
              const has = await this.variable(serial, `has-slot:${step.partition}`, signal);
              if (!['yes', 'no'].includes(has)) throw failure('FASTBOOT_PLAN_SLOT_UNKNOWN', `无法确认 ${step.partition} 的槽位属性`);
              if (has === 'yes') requiresSlots = true;
            }
          }
          if (requiresSlots) identity = await this.identity(serial, plan.checks, signal, true, plan.hasTransitions || plan.requiresDualSlots);
          phases[0] = await this.inspectPhase(plan, plan.phases[0], identity, signal);
          diagnostics.push(...phases[0].diagnostics);
          // Future geometry is deliberately not queried in the wrong mode.
          // It must become a complete verified phase after the explicit reboot.
          for (const phase of phases.slice(1)) {
            phase.steps = plan.steps.filter(step => phase.stepIds.includes(step.id)).map(step => ({stepId: step.id, action: step.action, phaseId: phase.phaseId, verification: 'pending-phase', currentSlot: null, ...(step.slotConstraint ? {slotConstraint: clone(step.slotConstraint)} : {}), ...(step.wipeConstraint ? {wipeConstraint: clone(step.wipeConstraint)} : {}),
              ...(step.partition ? {requestedPartition: step.partition, partition: null, capacity: null, logical: null, requiredMode: phase.mode, hasSlot: null} : {})}));
          }
        } catch (error) {
          if (error.code === 'FASTBOOT_PLAN_CANCELLED') throw error;
          const diagnostic = issue(error.code ?? 'FASTBOOT_PLAN_INSPECTION_FAILED', error.message, {phaseId: phases[0].phaseId});
          phases[0].status = 'blocked'; phases[0].diagnostics.push(diagnostic); diagnostics.push(diagnostic);
        }
      }
      for (const phase of phases) steps.push(...phase.steps);
      const pendingPhaseCount = phases.filter(phase => phase.status === 'pending').length;
      const slotGroups = plan.slotGroups.map(group => ({...clone(group), verification: group.selectionStatus === 'omitted' ? 'omitted' : group.selectionStatus !== 'complete' || !identity ? 'blocked' : phases.find(phase => phase.phaseId === group.phaseId)?.status === 'pending' ? 'pending-phase' : group.stepIds.every(id => steps.some(step => step.stepId === id && step.verification === 'verified')) ? 'verified' : 'blocked', targets: steps.filter(step => group.stepIds.includes(step.stepId)).map(clone)}));
      const wipeGroups = plan.wipeGroups.map(group => ({...clone(group), verification: group.selectionStatus === 'omitted' ? 'omitted' : group.selectionStatus !== 'complete' || !identity ? 'blocked' : phases.find(phase => phase.phaseId === group.phaseId)?.status === 'pending' ? 'pending-phase' : phases.find(phase => phase.phaseId === group.phaseId)?.status === 'verified' ? 'verified' : 'blocked', targets: steps.filter(step => group.stepIds.includes(step.stepId)).map(clone)}));
      const result = {inspectionId: randomUUID(), planId, planHash, serial, identity, steps, phases, slotGroups, wipeGroups, diagnostics, canExecute: Boolean(identity) && !diagnostics.some(item => item.severity === 'error'), createdAt: this.now(),
        requiresPhaseVerification: plan.hasTransitions, pendingPhaseCount,
        confirmationNotice: plan.hasTransitions ? `还有 ${pendingPhaseCount} 个阶段需切换模式后检查原序列号、身份、全部分区和镜像。若后续阶段检查失败，先前已成功的写入不会撤销；不会发送该阶段任何写入。` : null};
      result.inspectionHash = digest(result);
      this.inspections.set(result.inspectionId, clone(result));
      while (this.inspections.size > 32) this.inspections.delete(this.inspections.keys().next().value);
      return clone(result);
    } finally { this.busy = false; }
  }

  async execute({planId, planHash, inspectionId, inspectionHash, serial, confirmed, signal, onProgress} = {}) {
    if (confirmed !== true) throw failure('FASTBOOT_PLAN_CONFIRMATION_REQUIRED', '请核对固定计划、设备和所有步骤后明确确认');
    if (this.busy) throw failure('FASTBOOT_PLAN_BUSY', '已有批量检查或刷写任务');
    const plan = this.requirePlan(planId, planHash), inspection = this.inspections.get(inspectionId);
    if (!inspection || inspection.inspectionHash !== inspectionHash || inspection.planId !== planId || inspection.planHash !== planHash || !inspection.canExecute || this.now() - inspection.createdAt > INSPECTION_TTL) throw failure('FASTBOOT_PLAN_INSPECTION_STALE', '设备检查不存在、未通过或已过期，请重新检查');
    if (typeof serial !== 'string' || serial !== inspection.serial) throw failure('FASTBOOT_PLAN_IDENTITY_MISMATCH', '执行序列号必须与预检绑定的设备完全一致');
    this.inspections.delete(inspectionId); // One-use even when a later input/state check fails.
    this.busy = true;
    const result = {planId, planHash, serial: inspection.serial, status: 'running', cancelled: false, completed: 0, total: plan.steps.filter(step => step.selected).length,
      formatPreparation: [], cleanupWarnings: [],
      phases: plan.phases.map(phase => ({...clone(phase), status: 'pending', steps: [], diagnostics: []})),
      results: plan.steps.map(step => ({stepId: step.id, action: step.action, phaseId: step.phaseId ?? null, ...(step.partition ? {partition: step.partition, requestedPartition: step.partition} : {}), status: 'skipped', reason: step.selected ? '尚未执行' : step.reasons.join('；')}))};
    let current = null, activePhase = null, commandSent = false, expected = clone(inspection.identity);
    let formatter, caughtError;
    const preparations = [];
    const getFormatter = async () => formatter ??= await this.createFormatService({fastbootPath: this.fastboot.executable});
    const progress = value => reportProgress(onProgress, value);
    try {
      abort(signal);
      await this.verifyInputs(plan, signal);
      for (const phase of plan.phases) {
        activePhase = result.phases.find(item => item.phaseId === phase.phaseId);
        current = null; commandSent = false;
        // A final mode reboot already verified this empty destination phase.
        // No remaining operation may turn a fully completed plan into cancelled.
        if (phase.stepIds.length === 0 && phase.enteredByStepId && result.results.some(item => item.stepId === phase.enteredByStepId && item.transitionVerified)) {
          activePhase.mode = expected.mode; activePhase.status = 'verified';
          continue;
        }
        abort(signal);
        progress({phase: 'verifying-phase', phaseId: phase.phaseId, targetMode: expected.mode, completed: result.completed, total: result.total});
        const phaseIdentity = await this.identity(serial, plan.checks, signal, expected.currentSlot !== null, plan.hasTransitions || plan.requiresDualSlots);
        if (!equal(phaseIdentity, expected) || phase.mode !== 'current' && phase.mode !== phaseIdentity.mode) throw failure('FASTBOOT_PLAN_IDENTITY_CHANGED', '阶段开始前设备身份或模式已变化');
        Object.assign(activePhase, await this.inspectPhase(plan, phase, phaseIdentity, signal, getFormatter));
        if (activePhase.diagnostics.length) throw failure(activePhase.diagnostics[0].code, activePhase.diagnostics[0].message);
        if (phase.index === 0) {
          for (const checked of activePhase.steps) {
            const original = inspection.steps.find(item => item.stepId === checked.stepId);
            for (const field of [...TARGET_FIELDS, 'currentSlot']) if (checked[field] !== original?.[field]) throw failure('FASTBOOT_PLAN_PARTITION_CHANGED', '当前阶段的已检查目标属性发生变化');
          }
          if (!equal(activePhase.formatTools, inspection.phases[0].formatTools)) throw failure('FASTBOOT_PLAN_FORMAT_TOOLS_CHANGED', '格式化工具或配置与检查时不一致');
        }
        const phaseSteps = plan.steps.filter(step => phase.stepIds.includes(step.id));
        // No mutation in this phase may precede validation of all its targets
        // and all its images, including inputs changed during device queries.
        await this.verifyInputs(plan, signal, phaseSteps);
        let preparation;
        const formats = activePhase.steps.filter(step => step.action === 'format' && step.formatDisposition === 'generated-image');
        if (formats.length) {
          const record = {phaseId: phase.phaseId, status: 'preparing', images: []}; result.formatPreparation.push(record);
          try {
            progress({phase: 'preparing-format-images', phaseId: phase.phaseId, completed: result.completed, total: result.total});
            const helper = await getFormatter();
            preparation = await helper.prepare({targets: formats.map(({partition, fsType, capacity, eraseBlockSize, logicalBlockSize}) => ({partition, fsType, capacity, eraseBlockSize, logicalBlockSize})), signal, onProgress: value => progress({...value, phaseId: phase.phaseId})});
            preparations.push({preparation, record});
            if (!preparation?.id || !Array.isArray(preparation.images) || preparation.images.length !== formats.length || new Set(preparation.images.map(image => image.partition)).size !== formats.length) throw failure('FASTBOOT_PLAN_FORMAT_IMAGE_INVALID', '生成器没有返回完整且唯一的分区镜像');
            await helper.verify(preparation, {signal});
            for (const image of preparation.images) {
              const target = formats.find(step => step.partition === image.partition);
              if (!target || image.fsType !== target.fsType || image.capacity !== target.capacity || !Number.isSafeInteger(image.fileSize) || image.fileSize <= 0 || !Number.isSafeInteger(image.expandedSize) || image.expandedSize !== target.capacity || image.format !== 'sparse' || !/^[a-f0-9]{64}$/.test(image.sha256) || typeof image.path !== 'string' || !path.isAbsolute(image.path)) throw failure('FASTBOOT_PLAN_FORMAT_IMAGE_INVALID', '生成镜像与固定格式化目标不一致，必须是完整已验 Sparse');
            }
            if (preparation.tools && !equal(preparation.tools, activePhase.formatTools)) throw failure('FASTBOOT_PLAN_FORMAT_TOOLS_CHANGED', '本地生成期间工具或配置变化');
            record.status = 'prepared'; record.id = preparation.id;
            record.images = preparation.images.map(({partition, path: filePath, fsType, capacity, fileSize, expandedSize, sha256, format}) => ({partition, path: filePath, fsType, capacity, fileSize, expandedSize, sha256, format, verified: true}));
            abort(signal);
          } catch (error) { record.status = 'failed'; record.error = {code: error.code ?? 'FASTBOOT_PLAN_FORMAT_PREPARATION', message: error.message}; if (error.formatResult) record.failureResult = clone(error.formatResult); if (signal?.aborted) abort(signal); throw error; }
          // Generation may be lengthy. Recheck the entire phase after it, not
          // merely the first erase target, and do not accept drift as a baseline.
          const generatedIdentity = await this.identity(serial, plan.checks, signal, expected.currentSlot !== null, plan.hasTransitions || plan.requiresDualSlots);
          if (!equal(generatedIdentity, expected)) throw failure('FASTBOOT_PLAN_IDENTITY_CHANGED', '生成格式化镜像期间设备身份变化，尚未擦除');
          const afterGeneration = await this.inspectPhase(plan, phase, generatedIdentity, signal, getFormatter);
          if (afterGeneration.diagnostics.length) throw failure(afterGeneration.diagnostics[0].code, afterGeneration.diagnostics[0].message);
          if (!equal(afterGeneration.formatTools, activePhase.formatTools)) throw failure('FASTBOOT_PLAN_FORMAT_TOOLS_CHANGED', '生成结束后工具或配置变化');
          for (const after of afterGeneration.steps) {
            const before = activePhase.steps.find(step => step.stepId === after.stepId);
            for (const field of [...TARGET_FIELDS, 'currentSlot']) if (after[field] !== before?.[field]) throw failure('FASTBOOT_PLAN_PARTITION_CHANGED', '生成结束后本阶段目标属性变化，尚未擦除');
          }
        }
        activePhase.status = 'verified';
        for (const step of phaseSteps) {
          current = result.results.find(item => item.stepId === step.id);
          commandSent = false;
          abort(signal);
          progress({phase: 'verifying', stepId: step.id, completed: result.completed, total: result.total});
          const fresh = await this.identity(inspection.serial, plan.checks, signal, expected.currentSlot !== null, plan.hasTransitions || plan.requiresDualSlots);
          if (!equal(fresh, expected)) throw failure('FASTBOOT_PLAN_IDENTITY_CHANGED', '设备身份、模式、解锁状态、回滚信息或当前槽位已变化');
          if (['flash', 'erase', 'format', 'set-active'].includes(step.action) && fresh.unlocked !== 'yes') throw failure('FASTBOOT_PLAN_LOCKED', '目标未明确解锁，已阻断后续写入');
          const preparedTarget = activePhase.steps.find(item => item.stepId === step.id);
          let target = null;
          if (step.partition) {
            target = await this.targetInfo(inspection.serial, step, expected.currentSlot, signal);
            for (const field of TARGET_FIELDS) if (target[field] !== preparedTarget[field]) throw failure('FASTBOOT_PLAN_PARTITION_CHANGED', `${step.partition} 的已检查目标属性发生变化`);
            if (target.requiredMode !== fresh.mode) throw failure('FASTBOOT_PLAN_CROSS_MODE_REQUIRED', '当前模式不满足分区写入要求');
            if (step.image && step.image.expandedSize > target.capacity) throw failure('FASTBOOT_PLAN_IMAGE_TOO_LARGE', '镜像超出分区容量，已阻断');
          }
          // Device queries can take seconds. Re-hash after those queries so a
          // file edited while querying cannot be sent using an earlier hash.
          await this.verifyInputs(plan, signal, step);
          if (preparation) await formatter.verify(preparation, {signal});
          abort(signal);
          if (step.action === 'format' && target.formatDisposition === 'raw-erase-only') {
            const erased = result.results.some(row => row.action === 'erase' && row.requestedPartition === 'metadata' && row.phaseId === phase.phaseId && row.status === 'success');
            if (!erased) throw failure('FASTBOOT_PLAN_RAW_METADATA_NOT_ERASED', 'raw metadata 必须先有本组实际成功擦除，不能声称已完成');
            current.status = 'not-applicable'; current.effect = 'raw-erase-only'; current.fsType = 'raw'; current.reason = '设备明确报告 raw；已擦除，不适用文件系统格式化'; result.completed++; current = null;
            continue;
          }
          let args;
          if (step.action === 'flash') args = ['flash', target.partition, step.image.path];
          else if (step.action === 'erase') args = ['erase', target.partition];
          else if (step.action === 'format') {
            const image = preparation?.images.find(item => item.partition === target.partition);
            if (!image) throw failure('FASTBOOT_PLAN_FORMAT_IMAGE_INVALID', '缺少已验证的本地格式化镜像');
            const sparseLimit = Math.min(target.maxDownloadSize, 1024 ** 3);
            current.formatImage = {partition: image.partition, fsType: image.fsType, capacity: image.capacity, fileSize: image.fileSize, expandedSize: image.expandedSize, sha256: image.sha256, format: image.format, verified: true, sparseLimit};
            args = ['-S', String(sparseLimit), 'flash', target.partition, image.path];
          }
          else if (step.action === 'set-active') args = ['set_active', step.slot];
          else if (step.action === 'reboot') args = step.target === 'system' ? ['reboot'] : ['reboot', step.target === 'fastbootd' ? 'fastboot' : step.target];
          else args = [step.action, step.operation];
          const waiting = () => progress({phase: 'waiting-for-current-step', stepId: step.id, completed: result.completed, total: result.total});
          let response;
          signal?.addEventListener('abort', waiting, {once: true});
          try {
            progress({phase: 'running', stepId: step.id, completed: result.completed, total: result.total, cancellableAtBoundary: true});
            abort(signal);
            commandSent = true;
            response = await this.runner(this.fastboot.executable, ['-s', inspection.serial, ...args], {mutation: true});
          } finally { signal?.removeEventListener('abort', waiting); }
          const output = requireFastbootCommandSuccess(step.action, response);
          if (response?.exitCode !== 0 || response?.terminationSignal || response?.commandFailureDetected) throw failure('FASTBOOT_PLAN_COMMAND_INCOMPLETE', '写入进程未正常成功退出或包含失败结果，已停止后续步骤');
          if (!/\bOKAY\b/i.test(output)) throw failure('FASTBOOT_PLAN_SUCCESS_UNCONFIRMED', '工具未返回明确 OKAY，已停止后续步骤');
          current.output = output; current.commandAccepted = true;
          if (target) current.partition = target.partition;
          if (step.action === 'format') { current.effect = 'formatted'; current.fsType = target.fsType; }
          else if (step.action === 'erase') current.effect = 'erased';
          if (step.action === 'set-active') {
            const actual = await this.variable(inspection.serial, 'current-slot');
            if (actual !== step.slot) throw failure('FASTBOOT_PLAN_SLOT_VERIFY_FAILED', '切换槽位后设备未报告预期槽位');
            expected.currentSlot = step.slot;
          }
          if (['oem', 'flashing'].includes(step.action) && ['lock', 'unlock'].includes(step.operation)) {
            const actual = await this.variable(inspection.serial, 'unlocked');
            const wanted = step.operation === 'lock' ? 'no' : 'yes';
            if (actual !== wanted) throw failure('FASTBOOT_PLAN_LOCK_VERIFY_FAILED', '命令已发送，但设备未确认预期 Bootloader 锁状态');
            expected.unlocked = wanted;
          }
          if (step.transition) {
            current.transition = clone(step.transition);
            expected = await this.waitForMode(plan, expected, step.transition.targetMode, step.transition.nextPhaseId, signal, value => progress({...value, completed: result.completed, total: result.total}));
            current.transitionVerified = true;
            current.observedIdentity = clone(expected);
          }
          current.status = 'success'; delete current.reason;
          result.completed++;
          current = null;
        }
      }
      // Once every selected command completed successfully, a late cancel must
      // not misreport an already completed plan as unexecuted.
      result.status = 'success'; result.slotGroups = slotGroupResults(plan, result); result.wipeGroups = wipeGroupResults(plan, result); progress({phase: 'completed', completed: result.completed, total: result.total});
      return result;
    } catch (error) {
      caughtError = error;
      if (signal?.aborted && error.name === 'AbortError') error.code = 'FASTBOOT_PLAN_CANCELLED';
      const cancelled = error.code === 'FASTBOOT_PLAN_CANCELLED';
      result.status = cancelled ? 'cancelled' : 'failed'; result.cancelled = cancelled;
      if (activePhase) {
        if (error.phaseReport?.phaseId === activePhase.phaseId) Object.assign(activePhase, error.phaseReport);
        activePhase.status = 'failed';
        if (!activePhase.diagnostics.some(item => item.code === error.code && item.message === error.message)) activePhase.diagnostics.push(issue(error.code ?? 'FASTBOOT_PLAN_EXECUTION_FAILED', error.message, {phaseId: activePhase.phaseId, ...(current ? {stepId: current.stepId} : {})}));
      }
      if (current && current.status !== 'success' && (!cancelled || commandSent)) {
        current.status = commandSent ? 'failed' : 'skipped';
        current.error = {code: error.code ?? 'FASTBOOT_PLAN_COMMAND_FAILED', message: error.message};
        if (error.output) current.output = error.output;
        if (commandSent) delete current.reason;
        else current.reason = '发送前检查失败，未发送';
      }
      for (const entry of result.results) if (entry.reason === '尚未执行') entry.reason = cancelled ? '取消后未发送' : '前序失败，未发送';
      result.slotGroups = slotGroupResults(plan, result);
      result.wipeGroups = wipeGroupResults(plan, result);
      error.planResult = clone(result); progress({phase: result.status, completed: result.completed, total: result.total});
      throw error;
    } finally {
      const warning = (error, phaseId) => result.cleanupWarnings.push({code: error.code ?? 'FASTBOOT_PLAN_FORMAT_CLEANUP', message: error.message ?? String(error), ...(phaseId ? {phaseId} : {})});
      for (const {preparation, record} of preparations) {
        try {
          record.cleanup = await formatter.disposePreparation(preparation);
          for (const message of record.cleanup?.warnings ?? []) warning(typeof message === 'string' ? {message} : message, record.phaseId);
        } catch (error) { record.cleanup = {status: 'failed'}; warning(error, record.phaseId); }
      }
      if (formatter) {
        try {
          const cleanup = await formatter.dispose();
          for (const record of result.formatPreparation) {
            const finalCleanup = cleanup?.cleanup?.find(item => item.directory === record.failureResult?.directory);
            if (finalCleanup) record.cleanup = clone(finalCleanup);
          }
          for (const message of cleanup?.warnings ?? []) warning(typeof message === 'string' ? {message} : message);
        } catch (error) { warning(error); }
      }
      if (caughtError) caughtError.planResult = clone(result);
      this.busy = false;
    }
  }

  release({planId, inspectionId} = {}) {
    if (this.busy) throw failure('FASTBOOT_PLAN_BUSY', '请等待检查或执行结束后再释放计划');
    const released = planId ? this.plans.delete(planId) : false;
    const inspectionReleased = inspectionId ? this.inspections.delete(inspectionId) : false;
    for (const [id, inspection] of this.inspections) if (inspection.planId === planId) this.inspections.delete(id);
    return {released, inspectionReleased};
  }

  async exportScript({planId, planHash, serial, confirmed, outputDirectory, signal, onProgress} = {}) {
    if (confirmed !== true) throw failure('FASTBOOT_PLAN_CONFIRMATION_REQUIRED', '请确认导出计划、固定序列号及运行时检查说明');
    if (typeof serial !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(serial) || serial.startsWith('-')) throw failure('FASTBOOT_PLAN_SERIAL_INVALID', '脚本必须绑定明确的设备序列号');
    if (this.busy) throw failure('FASTBOOT_PLAN_BUSY', '已有批量检查、刷写或导出任务');
    const plan = this.requirePlan(planId, planHash);
    if (!plan.canInspect) throw failure('FASTBOOT_PLAN_EXPORT_BLOCKED', '计划存在未处理的来源或步骤错误，不能导出可执行脚本');
    const selected = plan.steps.filter(step => step.selected);
    if (plan.wipeGroups.length || selected.some((step, index) => step.action !== 'flash' && !(step.action === 'reboot' && (['bootloader', 'fastbootd'].includes(step.target) || ['system', 'recovery'].includes(step.target) && index === selected.length - 1)))) throw failure('FASTBOOT_EXPORT_UNSUPPORTED', '清理/格式化计划（包括已略过清理组）仅支持应用内执行；脚本不支持擦除、切槽或 OEM 操作');
    this.busy = true;
    try {
      abort(signal);
      await this.verifyInputs(plan, signal);
      await this.backend(); // Resolves the installed local tool; never queries a phone.
      const {exportFastbootPlanScript} = await import('./fastboot-script-export.mjs');
      const {base, ...publicPlan} = plan;
      return await exportFastbootPlanScript({plan: clone(publicPlan), serial, fastbootPath: this.fastboot.executable, outputDirectory, signal, onProgress});
    } catch (error) {
      if (signal?.aborted) {
        try { abort(signal); } catch (cancelled) { if (error.exportResult) cancelled.exportResult = clone(error.exportResult); throw cancelled; }
      }
      throw error;
    }
    finally { this.busy = false; }
  }
}
