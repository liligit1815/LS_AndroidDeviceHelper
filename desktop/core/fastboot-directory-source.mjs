import path from 'node:path';
import {createHash} from 'node:crypto';
import {lstat, open, readdir, realpath} from 'node:fs/promises';

const fail = (code, message) => Object.assign(new Error(message), {code});
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const identity = s => ({dev: String(s.dev), ino: String(s.ino), size: String(s.size), mtimeNs: String(s.mtimeNs), ctimeNs: String(s.ctimeNs)});
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const abort = signal => { if (signal?.aborted) throw Object.assign(fail('FASTBOOT_DIRECTORY_CANCELLED', '已取消目录读取'), {name: 'AbortError'}); };
const compare = (a, b) => a.toLowerCase().localeCompare(b.toLowerCase(), 'en') || a.localeCompare(b, 'en');
const progress = (callback, event) => { try { callback?.(event); } catch {} };

function options(value) {
  if (value === undefined) return {dualSlotPartitions: [], autoReboot: false};
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['dualSlotPartitions', 'autoReboot', 'wipe'].includes(key))) throw fail('FASTBOOT_DIRECTORY_OPTIONS_INVALID', '目录选项只能包含双槽来源列表、自动重启和明确的清数据配置');
  const selected = value.dualSlotPartitions === undefined ? [] : value.dualSlotPartitions, autoReboot = value.autoReboot === undefined ? false : value.autoReboot;
  if (!Array.isArray(selected) || selected.length > 2000 || selected.some(name => typeof name !== 'string' || name.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name) || /_(?:a|b|ab)$/i.test(name.replace(/_ab$/i, ''))) || new Set(selected.map(name => name.toLowerCase())).size !== selected.length || typeof autoReboot !== 'boolean') throw fail('FASTBOOT_DIRECTORY_OPTIONS_INVALID', '双槽来源不能重复、为空、已指向 _a/_b 或叠加槽位后缀；自动重启必须为布尔值');
  const result = {dualSlotPartitions: [...selected], autoReboot};
  if (Object.hasOwn(value, 'wipe')) {
    const wipe = value.wipe, keys = ['enabled', 'includeFrp', 'includeCache'];
    if (!wipe || typeof wipe !== 'object' || Array.isArray(wipe) || Object.keys(wipe).some(key => !keys.includes(key) || typeof wipe[key] !== 'boolean')) throw fail('FASTBOOT_DIRECTORY_OPTIONS_INVALID', '清数据选项只接受 enabled、includeFrp、includeCache 布尔值');
    result.wipe = Object.fromEntries(keys.map(key => [key, Object.hasOwn(wipe, key) ? wipe[key] : false]));
  }
  return result;
}

// This is a reviewed, deduplicated policy, not an opaque invocation of -w.
// Metadata's explicit format candidate remains visible until device inspection
// proves ext4/f2fs or records raw as not applicable; unknown is never a skip.
function wipeSteps(wipe, sourceKind, snapshotHash) {
  const provenance = {sourceKind, directorySnapshotHash: snapshotHash, operation: 'explicit-directory-wipe', policy: 'violet-deduplicated-v1', includeFrp: wipe.includeFrp, includeCache: wipe.includeCache};
  const step = (action, partition) => ({
    id: `directory-wipe-${action}-${partition}`, action, partition, requiredMode: 'bootloader',
    wipeConstraint: {kind: 'directory-wipe', groupId: 'directory-wipe', partition, allowRawMetadata: partition === 'metadata'},
    provenance: {...provenance},
  });
  return [
    {id: 'directory-mode-wipe-bootloader', action: 'reboot', target: 'bootloader', provenance: {...provenance}},
    ...(wipe.includeFrp ? [step('erase', 'frp')] : []),
    step('erase', 'metadata'), step('erase', 'userdata'), step('format', 'userdata'),
    ...(wipe.includeCache ? [step('erase', 'cache'), step('format', 'cache')] : []),
    step('format', 'metadata'),
  ];
}

// A slotless target may resolve to either slot on the device. Keep that
// uncertainty visible by rejecting collisions with explicit targets offline.
function mappingConflict(left, right) {
  const a = left.partition.toLowerCase(), b = right.partition.toLowerCase();
  if (a === b) return true;
  return !/_[ab]$/.test(a) && [`${a}_a`, `${a}_b`].includes(b) || !/_[ab]$/.test(b) && [`${b}_a`, `${b}_b`].includes(a);
}

async function members(root, signal) {
  abort(signal);
  const names = (await readdir(root)).sort(compare);
  if (names.length > 10000) throw fail('FASTBOOT_DIRECTORY_TOO_LARGE', '目录包含超过 10000 项');
  const result = [];
  for (const name of names) {
    abort(signal);
    const info = await lstat(path.join(root, name), {bigint: true});
    const type = info.isSymbolicLink() ? 'link' : info.isFile() ? 'file' : info.isDirectory() ? 'directory' : 'other';
    result.push({name, type, identity: type === 'directory' ? {dev: String(info.dev), ino: String(info.ino)} : identity(info)});
  }
  return result;
}

/** Snapshot top-level membership. No recursive traversal and no device access. */
export async function verifyImageDirectorySource(snapshot, {signal} = {}) {
  abort(signal);
  const {rootDirectory, directoryIdentity, members: expected, sha256} = snapshot ?? {};
  if (typeof rootDirectory !== 'string' || !Array.isArray(expected) || sha256 !== hash({rootDirectory, directoryIdentity, members: expected})) throw fail('FASTBOOT_DIRECTORY_SNAPSHOT_INVALID', '目录快照无效');
  const current = await lstat(rootDirectory, {bigint: true});
  if (!current.isDirectory() || current.isSymbolicLink() || await realpath(rootDirectory) !== rootDirectory || !equal(directoryIdentity, {dev: String(current.dev), ino: String(current.ino)}) || !equal(expected, await members(rootDirectory, signal))) throw fail('FASTBOOT_DIRECTORY_CHANGED', '镜像目录成员或文件身份已变化，请重新准备计划');
  return {verified: true, sha256};
}

async function readFileSnapshot(file, {signal, limit = null, text = false} = {}) {
  const before = await lstat(file, {bigint: true});
  if (!before.isFile() || before.isSymbolicLink() || await realpath(file) !== file || !Number.isSafeInteger(Number(before.size)) || limit !== null && before.size > BigInt(limit)) throw fail('FASTBOOT_DIRECTORY_UNSAFE_FILE', '来源必须为大小有效的普通文件');
  const handle = await open(file, 'r'), digest = createHash('sha256'), buffers = [];
  try {
    if (!equal(identity(before), identity(await handle.stat({bigint: true})))) throw fail('FASTBOOT_DIRECTORY_CHANGED', '读取前文件身份变化');
    const buffer = Buffer.alloc(1024 * 1024); let offset = 0;
    while (offset < Number(before.size)) {
      abort(signal);
      const {bytesRead} = await handle.read(buffer, 0, Math.min(buffer.length, Number(before.size) - offset), offset);
      if (!bytesRead) throw fail('FASTBOOT_DIRECTORY_CHANGED', '来源文件截断');
      digest.update(buffer.subarray(0, bytesRead)); if (text) buffers.push(Buffer.from(buffer.subarray(0, bytesRead))); offset += bytesRead;
    }
    if (!equal(identity(before), identity(await handle.stat({bigint: true}))) || !equal(identity(before), identity(await lstat(file, {bigint: true})))) throw fail('FASTBOOT_DIRECTORY_CHANGED', '读取期间来源文件变化');
    return {path: file, fileSize: Number(before.size), sha256: digest.digest('hex'), identity: identity(before), ...(text ? {text: Buffer.concat(buffers).toString('utf8')} : {})};
  } finally { await handle.close(); }
}

export async function importImageDirectorySource({imageDirectory, sourceKind = 'images', expectedProduct, directoryOptions, signal, onProgress} = {}) {
  abort(signal);
  const requestedOptions = options(directoryOptions);
  if (!['images', 'ota'].includes(sourceKind)) throw fail('FASTBOOT_DIRECTORY_KIND_INVALID', '未知目录来源类型');
  if (typeof imageDirectory !== 'string' || !path.isAbsolute(imageDirectory) || /[\0\r\n]/.test(imageDirectory)) throw fail('FASTBOOT_DIRECTORY_PATH_INVALID', '请选择镜像目录绝对路径');
  const requested = path.resolve(imageDirectory), before = await lstat(requested, {bigint: true});
  if (!before.isDirectory() || before.isSymbolicLink()) throw fail('FASTBOOT_DIRECTORY_PATH_INVALID', '不能使用目录链接');
  const rootDirectory = await realpath(requested), rootInfo = await lstat(rootDirectory, {bigint: true});
  const directoryIdentity = {dev: String(rootInfo.dev), ino: String(rootInfo.ino)};
  const listing = await members(rootDirectory, signal);
  const directorySnapshot = {rootDirectory, directoryIdentity, members: listing};
  directorySnapshot.sha256 = hash(directorySnapshot);
  const excluded = [], diagnostics = [], sourceFiles = [], candidates = [], checks = [];
  if (typeof expectedProduct !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(expectedProduct)) diagnostics.push({severity: 'error', code: 'FASTBOOT_DIRECTORY_PRODUCT_REQUIRED', message: '目录无法证明固件机型，请填写来源明确要求的 product'});
  else checks.push({kind: 'product', value: expectedProduct});
  const exclude = (entry, code, message, acknowledgeable = true) => {
    const item = {id: `directory-excluded-${excluded.length + 1}`, code, message, sourcePath: path.join(rootDirectory, entry.name), partition: path.parse(entry.name).name, acknowledgeable, severity: 'error'};
    excluded.push(item);
    diagnostics.push({...item, excludedId: item.id});
  };
  for (const entry of listing.filter(item => /\.(?:img|bin)$/i.test(item.name))) {
    const partition = path.parse(entry.name).name;
    if (entry.type !== 'file') { exclude(entry, 'FASTBOOT_DIRECTORY_UNSAFE_FILE', '镜像必须为普通文件，目录或链接不能被刷写', false); continue; }
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(partition)) { exclude(entry, 'FASTBOOT_DIRECTORY_PARTITION_INVALID', '文件名无法映射为明确的 Fastboot 分区'); continue; }
    candidates.push({entry, partition});
  }
  const groups = new Map();
  for (const item of candidates) { const key = item.partition.toLowerCase(); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(item); }
  const requestedDual = new Set(requestedOptions.dualSlotPartitions.map(name => name.toLowerCase()));
  for (const name of requestedDual) if (!groups.has(name)) throw fail('FASTBOOT_DIRECTORY_OPTIONS_INVALID', `双槽来源不属于本次目录中的有效镜像：${name}`);
  const normalizedOptions = {...requestedOptions, dualSlotPartitions: requestedOptions.dualSlotPartitions.map(name => groups.get(name.toLowerCase())[0].partition).sort(compare)};
  const unique = [];
  for (const group of groups.values()) {
    if (group.length > 1) for (const item of group) exclude(item.entry, 'FASTBOOT_DIRECTORY_DUPLICATE_PARTITION', '多个文件映射到同名分区，全部排除，不能按扫描顺序任选');
    else if (/_ab$/i.test(group[0].partition) && !requestedDual.has(group[0].partition.toLowerCase())) exclude(group[0].entry, 'FASTBOOT_DIRECTORY_AB_ALIAS', '_ab 是厂商别名；可明确选择此来源解释为 A/B 两槽，再分别核查真实槽位与容量');
    else unique.push(group[0]);
  }
  let report = null;
  if (sourceKind === 'ota') {
    const found = listing.find(item => item.name.toLowerCase() === 'extraction-report.json');
    if (found) {
      if (found.name !== 'extraction-report.json' || found.type !== 'file') throw fail('FASTBOOT_DIRECTORY_REPORT_INVALID', 'Payload 报告名称或文件类型无效');
      const file = await readFileSnapshot(path.join(rootDirectory, found.name), {signal, limit: 1024 * 1024, text: true});
      try { report = JSON.parse(file.text); } catch { throw fail('FASTBOOT_DIRECTORY_REPORT_INVALID', 'Payload 提取报告不是有效 JSON'); }
      delete file.text; sourceFiles.push(file);
      if (!report || !Array.isArray(report.partitions) || !report.partitions.length || report.partitions.length > 1024 || typeof report.createdAt !== 'string' || !Number.isFinite(Date.parse(report.createdAt))) throw fail('FASTBOOT_DIRECTORY_REPORT_INVALID', 'Payload 提取报告结构无效');
      const names = new Set();
      for (const part of report.partitions) {
        if (!part || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(part.name) || names.has(part.name.toLowerCase()) || !Number.isSafeInteger(part.size) || part.size <= 0 || !/^[a-f0-9]{64}$/.test(part.sha256) || typeof part.verifiedAgainstSource !== 'boolean') throw fail('FASTBOOT_DIRECTORY_REPORT_INVALID', 'Payload 报告分区、长度或摘要无效');
        names.add(part.name.toLowerCase());
        const entry = listing.find(item => item.name === `${part.name}.img`);
        if (!entry || entry.type !== 'file') throw fail('FASTBOOT_DIRECTORY_REPORT_MISMATCH', `Payload 报告镜像缺失：${part.name}.img`);
        const file = await readFileSnapshot(path.join(rootDirectory, entry.name), {signal});
        if (file.fileSize !== part.size || file.sha256 !== part.sha256) throw fail('FASTBOOT_DIRECTORY_REPORT_MISMATCH', `Payload 报告与实际镜像不符：${part.name}`);
      }
      const actual = listing.filter(item => /\.(img|bin)$/i.test(item.name));
      if (actual.some(item => !report.partitions.some(part => item.name === `${part.name}.img`))) throw fail('FASTBOOT_DIRECTORY_REPORT_MISMATCH', '目录含提取报告未列出的镜像，不能混用来源');
    } else diagnostics.push({severity: 'warning', code: 'FASTBOOT_DIRECTORY_OTA_UNVERIFIED', message: '外来解包目录没有本工具提取报告；仅能校验本地文件，来源机型与兼容性未验证'});
  }
  const mappings = unique.map((item, index) => {
    const {partition} = item, dual = requestedDual.has(partition.toLowerCase()), basePartition = /_ab$/i.test(partition) ? partition.slice(0, -3) : partition;
    const groupId = `directory-dual-${index + 1}`;
    return {...item, targets: dual ? ['a', 'b'].map(slot => ({partition: `${basePartition}_${slot}`, slotConstraint: {kind: 'explicit-both', groupId, basePartition, slot, requiredSlots: ['a', 'b'], sourcePartition: partition, ...(/_ab$/i.test(partition) ? {sourceAlias: partition} : {})}})) : [{partition}]};
  });
  if (mappings.reduce((count, item) => count + item.targets.length, 0) > 2000) throw fail('FASTBOOT_DIRECTORY_TOO_LARGE', '映射后的镜像步骤超过 2000 条，请缩小来源目录');
  const conflicting = new Set();
  for (let i = 0; i < mappings.length; i++) for (let j = i + 1; j < mappings.length; j++) {
    if (mappings[i].targets.some(left => mappings[j].targets.some(right => mappingConflict(left, right)))) { conflicting.add(mappings[i]); conflicting.add(mappings[j]); }
  }
  for (const item of conflicting) exclude(item.entry, 'FASTBOOT_DIRECTORY_MAPPING_CONFLICT', '来源镜像映射到相同或可能重叠的槽位目标；整组排除，不能猜测选用哪个文件');
  const flashes = mappings.filter(item => !conflicting.has(item)).flatMap(({entry, partition: sourcePartition, targets}, index) => targets.map(({partition, slotConstraint}) => ({
    id: `directory-image-${index + 1}${slotConstraint ? `-${slotConstraint.slot}` : ''}`, action: 'flash', partition, imagePath: path.join(rootDirectory, entry.name), ...(slotConstraint ? {slotConstraint} : {}), provenance: {
      sourceKind, sourcePartition, relativePath: entry.name, directorySnapshotHash: directorySnapshot.sha256,
      verification: report ? (report.partitions.find(item => item.name === sourcePartition)?.verifiedAgainstSource ? 'payload-report-source-hash' : 'payload-report-local-hash') : 'unverified-directory',
      ...(report ? {reportPath: 'extraction-report.json', reportedSha256: report.partitions.find(item => item.name === sourcePartition)?.sha256} : {}),
      ...(slotConstraint ? {slotMapping: 'explicit-both', slotGroupId: slotConstraint.groupId, targetSlot: slotConstraint.slot} : {}),
    },
  })));
  let steps = [...flashes];
  if (sourceKind === 'ota') {
    const bootloader = flashes.filter(item => /^(?:super|modem)(?:_[ab])?$/i.test(item.partition)).sort((a, b) => (a.partition.startsWith('super') ? 0 : 1) - (b.partition.startsWith('super') ? 0 : 1) || compare(a.partition, b.partition));
    const fastbootd = flashes.filter(item => !bootloader.includes(item));
    for (const step of bootloader) step.requiredMode = 'bootloader';
    for (const step of fastbootd) step.requiredMode = 'fastbootd';
    steps = [...(bootloader.length ? [{id: 'directory-mode-bootloader', action: 'reboot', target: 'bootloader'}, ...bootloader] : []), ...(fastbootd.length ? [{id: 'directory-mode-fastbootd', action: 'reboot', target: 'fastbootd'}, ...fastbootd] : [])];
  }
  if (flashes.length && normalizedOptions.wipe?.enabled) {
    steps.push(...wipeSteps(normalizedOptions.wipe, sourceKind, directorySnapshot.sha256));
    diagnostics.push({severity: 'warning', code: 'FASTBOOT_DIRECTORY_WIPE_DEDUPLICATED', message: '清数据采用明确的去重流程：metadata/userdata 各擦除一次，userdata 必须格式化，metadata 仅在设备明确报告 raw 时免格式化；与 Violet 的重复 erase 加 -w 命令序列不同'});
    if (!normalizedOptions.wipe.includeCache) diagnostics.push({severity: 'warning', code: 'FASTBOOT_DIRECTORY_WIPE_CACHE_EXCLUDED', message: '未选择 cache：本计划明确排除 cache 擦除和格式化，不代表已完成包含 cache 的完整 -w 范围'});
    if (!normalizedOptions.wipe.includeFrp) diagnostics.push({severity: 'info', code: 'FASTBOOT_DIRECTORY_WIPE_FRP_EXCLUDED', message: '未选择 FRP：本计划不会擦除 FRP；FRP 是参考项目额外的敏感操作，不属于 -w 的默认目标'});
  }
  if (flashes.length && normalizedOptions.autoReboot) steps.push({id: 'directory-final-reboot', action: 'reboot', target: 'system', provenance: {sourceKind, directorySnapshotHash: directorySnapshot.sha256, operation: 'explicit-auto-reboot'}});
  if (!flashes.length) diagnostics.push({severity: 'error', code: 'FASTBOOT_DIRECTORY_EMPTY', message: '目录没有可映射的 .img 或 .bin 普通文件'});
  if (steps.length > 2000) throw fail('FASTBOOT_DIRECTORY_TOO_LARGE', '映射后的刷写、清数据与模式步骤超过 2000 条，请缩小来源目录');
  await verifyImageDirectorySource(directorySnapshot, {signal});
  progress(onProgress, {phase: 'directory-imported', completed: flashes.length, total: flashes.length});
  return {rootDirectory, sourceKind, steps, checks, sourceFiles, excluded, diagnostics, directorySnapshot, directoryOptions: normalizedOptions};
}
