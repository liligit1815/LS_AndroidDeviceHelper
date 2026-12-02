import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, realpath, lstat, open, link, unlink} from 'node:fs/promises';
import {startCommand} from './command-runner.mjs';
import {shellQuote} from './adb-files-service.mjs';
import {AdbPartitionsService, requireAdbPartitionAccess} from './adb-partitions-service.mjs';
import {parseGptHeader, validateGpt} from './gpt-format.mjs';

const MAX_CAPTURE = 32 * 1024 * 1024, MAX_DISKS = 64, MAX_SIZE = 16 * 1024 ** 4;
const MAX_SNAPSHOT = 64 * 1024 * 1024;
const IDENTITY = ['deviceSerial', 'bootSerial', 'bootId', 'productDevice', 'fingerprint', 'slotSuffix', 'accessMode', 'rootUid'];
const clone = value => structuredClone(value);
const hash = value => createHash('sha256').update(Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');
const fail = (suffix, message) => Object.assign(new Error(message), {code: `ADB_GPT_${suffix}`});
const abort = signal => { if (signal?.aborted) throw Object.assign(fail('CANCELLED', 'GPT 只读任务已取消，未完成文件不作为有效备份'), {name: 'AbortError'}); };
const progress = (callback, value) => { try { callback?.(clone(value)); } catch { /* Observers cannot change device operations. */ } };
const identityKey = identity => JSON.stringify(IDENTITY.map(field => identity[field]));
const diagnostic = (code, message, extra = {}) => ({severity: 'error', code, message, ...extra});
function binding(serial, accessMode) {
  if (typeof serial !== 'string' || !/^[A-Za-z0-9_.:[\]-]{1,128}$/.test(serial) || serial.startsWith('-') || !['su', 'recovery'].includes(accessMode)) throw fail('BINDING', '必须明确指定有效序列号及 Root/Recovery 访问方式');
}
function validateIdentity(identity, accessMode) {
  if (!identity || identity.accessMode !== accessMode || identity.rootUid !== 0 || IDENTITY.slice(0, 6).some(field => typeof identity[field] !== 'string' || /[\x00-\x1f\x7f]/.test(identity[field])) ||
    !identity.productDevice || !identity.fingerprint || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(identity.bootId) || ![identity.deviceSerial, identity.bootSerial].some(value => value && !/^(unknown|null)$/i.test(value))) throw fail('IDENTITY', '设备未提供完整 Root、启动和产品身份');
}
const command = (script, mode) => `${mode === 'su' ? 'su' : 'sh'} -c ${shellQuote(script)}`;
function identityLines(identity) {
  return ['[ "$(id -u)" = 0 ] || exit 71', `[ "$(cat /proc/sys/kernel/random/boot_id)" = ${shellQuote(identity.bootId)} ] || exit 72`,
    ...[['ro.serialno', 'deviceSerial'], ['ro.boot.serialno', 'bootSerial'], ['ro.product.device', 'productDevice'], ['ro.build.fingerprint', 'fingerprint'], ['ro.boot.slot_suffix', 'slotSuffix']].map(([property, field]) => `[ "$(getprop ${property})" = ${shellQuote(identity[field])} ] || exit 72`)];
}
function kernel(value) { if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw fail('INVENTORY', '物理块节点名称无效'); return value; }
function uint(value, label, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > max) throw fail('INVENTORY', `${label}不是可信整数`);
  return Number(value);
}
function sysfs(value, name) {
  if (typeof value !== 'string' || !/^\/sys\/devices\/[A-Za-z0-9_./:@+-]+\/block\/[A-Za-z0-9_./:@+-]+$/.test(value) || value.split('/').some(part => ['.', '..'].includes(part)) || !value.endsWith(`/${name}`)) throw fail('INVENTORY', 'sysfs 身份路径无效');
  return value;
}
function numbers(hex) {
  if (!/^[a-f\d]{1,8}:[a-f\d]{1,8}$/i.test(hex)) throw fail('INVENTORY', '块节点 dev_t 无效');
  const [major, minor] = hex.split(':').map(value => Number.parseInt(value, 16));
  if (major > 4095 || minor > 1048575) throw fail('INVENTORY', '块节点 dev_t 超出范围');
  return {major, minor};
}

export function buildAdbGptInventoryScript({identity, nodes}) {
  validateIdentity(identity, identity.accessMode);
  if (!Array.isArray(nodes) || nodes.length > MAX_DISKS) throw fail('INVENTORY', '物理磁盘数量超限');
  const lines = ['set -e', 'export LC_ALL=C', ...identityLines(identity), "printf 'LSADH_GPT_DISKS_V1\\000'"];
  for (const node of nodes) {
    const name = kernel(node.kernelName), sys = shellQuote(sysfs(node.sysfsPath, name)), block = shellQuote(`/dev/block/${name}`);
    lines.push(`[ ! -f ${sys}/partition ] && [ -b ${block} ] || exit 73`,
      `[ "$(readlink -f /sys/class/block/${name})" = ${sys} ] && [ "$(readlink -f ${block})" = ${block} ] || exit 73`,
      `device=$(readlink -f ${sys}/device 2>/dev/null || true); subsystem=""; scsi=""`,
      'if [ -n "$device" ] && [ -d "$device" ]; then subsystem=$(readlink -f "$device/subsystem" 2>/dev/null || true); address=${device##*/}; if [ "$subsystem" = /sys/bus/scsi ] && [ "$(readlink -f "/sys/class/scsi_device/$address/device" 2>/dev/null || true)" = "$device" ]; then scsi=$address; fi; fi',
      `printf 'D\\000${name}\\000%s\\000%s\\000%s\\000%s\\000%s\\000%s\\000%s\\000%s\\000' "$(stat -c '%t:%T' ${block})" "$(readlink -f /sys/class/block/${name})" "$(cat ${sys}/size)" "$(blockdev --getsize64 ${block})" "$(blockdev --getss ${block})" "$(cat ${sys}/queue/physical_block_size)" "$device" "$scsi"`,
      `for child in ${sys}/*; do [ -f "$child/partition" ] || continue; childname=\${child##*/}; case "$childname" in ""|*[!A-Za-z0-9_-]*) exit 73;; esac`,
      '  [ "$(readlink -f "/sys/class/block/$childname")" = "$child" ] && [ -b "/dev/block/$childname" ] || exit 73',
      `  printf 'P\\000${name}\\000%s\\000%s\\000%s\\000%s\\000%s\\000%s\\000' "$childname" "$(stat -c '%t:%T' "/dev/block/$childname")" "$child" "$(cat "$child/partition")" "$(cat "$child/start")" "$(cat "$child/size")"`, 'done');
  }
  lines.push(...identityLines(identity), "printf 'E\\000'"); return lines.join('\n');
}

export function parseAdbGptInventory(output, snapshot) {
  if (typeof output !== 'string' || output.length > 2 * 1024 ** 2) throw fail('INVENTORY', 'GPT 磁盘信息输出无效');
  const values = output.split('\0');
  if (values.pop() !== '' || values.shift() !== 'LSADH_GPT_DISKS_V1') throw fail('INVENTORY', 'GPT 磁盘信息协议不完整');
  const disks = [], records = new Set(); let ended = false;
  while (values.length) {
    const type = values.shift();
    if (type === 'E') { if (values.length) throw fail('INVENTORY', 'GPT 磁盘信息尾部多余内容'); ended = true; break; }
    if (type === 'D') {
      if (values.length < 9 || disks.length >= MAX_DISKS) throw fail('INVENTORY', 'GPT 磁盘记录截断或超限');
      const kernelName = kernel(values.shift()), deviceNumberHex = values.shift(), {major, minor} = numbers(deviceNumberHex), sysfsPath = sysfs(values.shift(), kernelName);
      const sectors512 = uint(values.shift(), 'sysfs 容量', MAX_SIZE / 512), size = uint(values.shift(), '磁盘字节容量', MAX_SIZE), sectorSize = uint(values.shift(), '逻辑块大小', 65536), physicalBlockSize = uint(values.shift(), '物理块大小', 65536);
      const devicePath = values.shift(), address = values.shift(), node = snapshot.topology.nodes.find(node => node.kernelName === kernelName);
      if (!size || sectors512 * 512 !== size || ![512, 4096].includes(sectorSize) || size % sectorSize || physicalBlockSize < sectorSize || (physicalBlockSize & (physicalBlockSize - 1)) || !node || node.major !== major || node.minor !== minor || node.sysfsPath !== sysfsPath || node.parent || node.slaves.length || sysfsPath.startsWith('/sys/devices/virtual/') || !sysfsPath.endsWith(`/block/${kernelName}`) || records.has(`${major}:${minor}`)) throw fail('INVENTORY', '物理盘容量、父盘或 sysfs/dev_t 证据不一致');
      if (devicePath && (!/^\/sys\/devices\/[A-Za-z0-9_./:@+-]+$/.test(devicePath) || devicePath.split('/').some(part => ['.', '..'].includes(part)))) throw fail('INVENTORY', '磁盘设备路径无效');
      let lun = null, lunEvidence = null;
      if (address) {
        if (!/^(0|[1-9]\d*):(0|[1-9]\d*):(0|[1-9]\d*):(0|[1-9]\d*)$/.test(address) || !devicePath.endsWith(`/${address}`) || sysfsPath !== `${devicePath}/block/${kernelName}` || address.split(':').some(value => !Number.isSafeInteger(Number(value)))) throw fail('INVENTORY', 'SCSI H:C:T:L 来源无效');
        lun = Number(address.split(':').at(-1));
        lunEvidence = {kind: 'scsi-address', address, devicePath};
        // Extended/well-known SCSI addresses are still useful evidence for a
        // read-only backup, but not a Firehose physical partition number.
        if (lun > 255) lun = null;
      }
      records.add(`${major}:${minor}`);
      disks.push({id: hash(`${kernelName}\0${major}:${minor}\0${sysfsPath}`).slice(0, 24), kernelName, blockPath: `/dev/block/${kernelName}`, major, minor, deviceNumberHex, sysfsPath, sectorSize, physicalBlockSize, sectors512, size, totalSectors: size / sectorSize, lun, lunEvidence, devicePath, partitionNodes: []});
    } else if (type === 'P') {
      if (values.length < 7) throw fail('INVENTORY', 'GPT 子分区记录截断');
      const parent = kernel(values.shift()), kernelName = kernel(values.shift()), deviceNumberHex = values.shift(), {major, minor} = numbers(deviceNumberHex), sysfsPath = sysfs(values.shift(), kernelName);
      const partitionNumber = uint(values.shift(), '内核分区编号', 131072), startBytes = uint(values.shift(), '内核分区起始') * 512, size = uint(values.shift(), '内核分区长度', MAX_SIZE / 512) * 512;
      const disk = disks.find(disk => disk.kernelName === parent), node = snapshot.topology.nodes.find(node => node.kernelName === kernelName);
      if (!disk || !partitionNumber || disk.partitionNodes.some(item => item.partitionNumber === partitionNumber) || !size || !Number.isSafeInteger(startBytes + size) || startBytes + size > disk.size || startBytes % disk.sectorSize || size % disk.sectorSize || records.has(`${major}:${minor}`) || !node || node.parent !== parent || node.major !== major || node.minor !== minor || node.sysfsPath !== sysfsPath || sysfsPath !== `${disk.sysfsPath}/${kernelName}`) throw fail('INVENTORY', 'GPT 子分区起始范围或实际父盘无法确认');
      records.add(`${major}:${minor}`); disk.partitionNodes.push({kernelName, blockPath: `/dev/block/${kernelName}`, major, minor, deviceNumberHex, sysfsPath, parentMajor: disk.major, parentMinor: disk.minor, startBytes, size, partitionNumber, gptIndex: null});
    } else throw fail('INVENTORY', 'GPT 磁盘信息包含未知记录');
  }
  if (!ended) throw fail('INVENTORY', 'GPT 磁盘信息缺少结束标志');
  for (const disk of disks) if (snapshot.topology.nodes.some(node => node.parent === disk.kernelName && !disk.partitionNodes.some(partition => partition.kernelName === node.kernelName))) throw fail('INVENTORY', '物理磁盘信息缺少已枚举的内核子分区');
  return disks.sort((a, b) => a.kernelName.localeCompare(b.kernelName));
}

export function buildAdbGptRangeScript({identity, disk, startLba, sectorCount}) {
  validateIdentity(identity, identity.accessMode); kernel(disk.kernelName); sysfs(disk.sysfsPath, disk.kernelName); numbers(disk.deviceNumberHex);
  if (disk.blockPath !== `/dev/block/${disk.kernelName}` || ![512, 4096].includes(disk.sectorSize) || !Number.isSafeInteger(disk.size) || disk.size <= 0 || disk.size / disk.sectorSize !== disk.totalSectors || !Number.isSafeInteger(startLba) || startLba < 0 || !Number.isSafeInteger(sectorCount) || sectorCount < 1 || startLba + sectorCount > disk.totalSectors || sectorCount * disk.sectorSize > MAX_CAPTURE) throw fail('RANGE', 'GPT 只读范围无效或超出元数据读取上限');
  const sys = shellQuote(disk.sysfsPath), block = shellQuote(disk.blockPath);
  const facts = [`[ "$(readlink -f /sys/class/block/${disk.kernelName})" = ${sys} ] && [ ! -f ${sys}/partition ] || exit 73`,
    `[ "$(readlink -f /sys/dev/block/${disk.major}:${disk.minor})" = ${sys} ] || exit 73`,
    `[ "$(stat -Lc '%t:%T' /proc/self/fd/3)" = '${disk.deviceNumberHex}' ] || exit 73`,
    `[ "$(blockdev --getsize64 /proc/self/fd/3)" = '${disk.size}' ] && [ "$(blockdev --getss /proc/self/fd/3)" = '${disk.sectorSize}' ] || exit 73`,
    `[ "$(cat ${sys}/size)" = '${disk.sectors512}' ] || exit 73`];
  return ['set -e', ...identityLines(identity), `[ "$(readlink -f ${block})" = ${block} ] && [ -b ${block} ] || exit 73`, `exec 3<${block}`, ...facts,
    `dd if=/proc/self/fd/3 bs=${disk.sectorSize} skip=${startLba} count=${sectorCount}`, ...facts, ...identityLines(identity)].join('\n');
}

export async function readAdbGptRange({adb, serial, accessMode, identity, disk, startLba, sectorCount, signal, onProgress, start = startCommand}) {
  binding(serial, accessMode); abort(signal); await requireAdbPartitionAccess(adb, serial, {accessMode, signal});
  const script = buildAdbGptRangeScript({identity, disk, startLba, sectorCount}), expected = sectorCount * disk.sectorSize;
  const runtime = await adb.getRuntimeDirectory?.(); abort(signal);
  return new Promise((resolve, reject) => {
    const child = start(adb.executable, ['-s', serial, 'exec-out', command(script, accessMode)], {env: runtime ? {TMPDIR: runtime, TMP: runtime, TEMP: runtime} : undefined}).process;
    let chunks = [], bytes = 0, stderr = '', error, forced;
    const stop = reason => { error ??= reason; child.kill('SIGTERM'); forced ??= setTimeout(() => child.kill('SIGKILL'), 1000); };
    const cancel = () => { try { abort(signal); } catch (reason) { stop(reason); } };
    const timer = setTimeout(() => stop(fail('READ_TIMEOUT', 'GPT 范围读取超时')), 120_000);
    const finish = () => { clearTimeout(timer); clearTimeout(forced); signal?.removeEventListener('abort', cancel); };
    child.stdout.on('data', chunk => { bytes += chunk.length; if (bytes > expected) stop(fail('READ_SIZE', 'GPT 范围返回了多余字节')); else chunks.push(Buffer.from(chunk)); progress(onProgress, {phase: 'reading-gpt', diskId: disk.id, bytes: Math.min(bytes, expected), totalBytes: expected, startLba, sectorCount}); });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString('utf8')).slice(0, 16384); });
    child.once('error', reason => { finish(); reject(error ?? reason); });
    child.once('close', (exitCode, terminationSignal) => {
      finish();
      if (error) return reject(error);
      if (exitCode !== 0 || terminationSignal || bytes !== expected) return reject(Object.assign(fail('READ_FAILED', 'GPT 范围读取未完整成功'), {exitCode, stderr}));
      resolve(Buffer.concat(chunks)); chunks = [];
    });
    signal?.addEventListener('abort', cancel, {once: true}); if (signal?.aborted) cancel();
  });
}

function publicDisk(disk) { return {...clone({...disk, artifacts: undefined}), artifacts: disk.artifacts.map(({bytes, ...artifact}) => clone(artifact))}; }
function copySnapshot(snapshot) { return {...clone(snapshot), disks: snapshot.disks.map(disk => ({...clone(disk), artifacts: disk.artifacts.map(artifact => ({...clone(artifact), bytes: Buffer.from(artifact.bytes)}))}))}; }
export async function writeAdbGptFile(filename, bytes, {openFile = open} = {}) {
  const file = await openFile(filename, 'wx'); let original, warning = null;
  try { await file.writeFile(bytes); await file.sync(); } catch (error) { original = error; }
  try { await file.close(); } catch (error) {
    warning = `GPT 文件句柄收尾失败：${error.message}`;
    if (original) original.cleanupWarnings = [...(original.cleanupWarnings ?? []), warning];
  }
  if (original) throw original;
  // A successful write + fsync is not undone by a subsequent close error.
  return warning;
}

export class AdbGptService {
  constructor({adb, partitions = new AdbPartitionsService({adb}), rangeReader = readAdbGptRange, writeFile = writeAdbGptFile, now = Date.now, ttlMs = 5 * 60_000} = {}) {
    if (!adb?.execute || !partitions?.readSnapshot || typeof rangeReader !== 'function' || typeof writeFile !== 'function' || !Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > 30 * 60_000) throw fail('CONFIG', 'GPT 服务配置无效');
    this.adb = adb; this.partitions = partitions; this.rangeReader = rangeReader; this.writeFile = writeFile; this.now = now; this.ttlMs = ttlMs; this.scans = new Map(); this.running = new Map(); this.readJobs = new Map(); this.disposed = false;
  }
  async inventory(serial, accessMode, signal) {
    binding(serial, accessMode); abort(signal); if (this.disposed) throw fail('STOPPED', 'GPT 服务已停止');
    const snapshot = await this.partitions.readSnapshot(serial, signal, {accessMode}); validateIdentity(snapshot.identity, accessMode);
    if (snapshot.protocolVersion !== 2 || snapshot.topology?.complete !== true) throw fail('INVENTORY', 'GPT 读取需要完整 V2 块拓扑');
    const nodes = snapshot.topology.nodes.filter(node => !node.parent && !node.slaves.length && !node.sysfsPath.startsWith('/sys/devices/virtual/') && node.sysfsPath.endsWith(`/block/${node.kernelName}`));
    const response = await this.adb.execute(['-s', serial, 'exec-out', command(buildAdbGptInventoryScript({identity: snapshot.identity, nodes}), accessMode)], {signal, timeoutMs: 45_000, maxOutputChars: 2 * 1024 ** 2});
    abort(signal);
    if (response.exitCode !== 0 || response.terminationSignal || response.stderr?.trim()) throw fail('INVENTORY', '物理磁盘核查未完整成功');
    const disks = parseAdbGptInventory(response.stdout, snapshot);
    if (disks.length !== nodes.length || nodes.some(node => !disks.some(disk => disk.kernelName === node.kernelName))) throw fail('INVENTORY', '物理磁盘核查缺少枚举目标');
    return {identity: snapshot.identity, disks, partitions: snapshot.partitions};
  }
  async readDisk(serial, accessMode, identity, disk, signal, onProgress) {
    const read = async (startLba, sectorCount) => {
      abort(signal); const bytes = await this.rangeReader({adb: this.adb, serial, accessMode, identity, disk, startLba, sectorCount, signal, onProgress}); abort(signal);
      if (!Buffer.isBuffer(bytes) || bytes.length !== sectorCount * disk.sectorSize) throw fail('READ_SIZE', 'GPT 二进制范围长度不符'); return bytes;
    };
    const beginning = await read(0, 2), sectorSize = disk.sectorSize;
    if (beginning.subarray(sectorSize, sectorSize + 8).toString('ascii') !== 'EFI PART') {
      const ending = await read(disk.totalSectors - 1, 1);
      if (ending.subarray(0, 8).toString('ascii') === 'EFI PART' || beginning.subarray(446, 510).some((byte, index) => index % 16 === 4 && byte === 0xee)) throw fail('SIGNATURE', '磁盘有 GPT 迹象，但主 Header 不完整；不能作为无 GPT 略过');
      return {...disk, status: 'not-gpt', artifacts: [], canGenerateRawprogram: false};
    }
    const primary = parseGptHeader(beginning.subarray(sectorSize), {sectorSize, totalSectors: disk.totalSectors, role: 'primary'});
    const ending = await read(disk.totalSectors - 1, 1), backup = parseGptHeader(ending, {sectorSize, totalSectors: disk.totalSectors, role: 'backup'});
    const mainCount = primary.entryArrayLba + primary.entryArraySectors, backupCount = disk.totalSectors - backup.entryArrayLba;
    if (mainCount * sectorSize > MAX_CAPTURE || backupCount * sectorSize > MAX_CAPTURE) throw fail('RANGE', 'GPT 元数据及间隙超出只读范围上限；不会退化为全盘下载');
    const mainBytes = await read(0, mainCount), backupBytes = await read(backup.entryArrayLba, backupCount);
    if (!mainBytes.subarray(0, sectorSize * 2).equals(beginning) || !backupBytes.subarray(-sectorSize).equals(ending)) throw fail('CHANGED', 'GPT Header 在读取期间发生变化');
    const gpt = validateGpt({mbr: mainBytes.subarray(0, sectorSize), primaryHeader: mainBytes.subarray(sectorSize, sectorSize * 2), backupHeader: backupBytes.subarray(-sectorSize),
      primaryEntries: mainBytes.subarray(primary.entryArrayLba * sectorSize, primary.entryArrayLba * sectorSize + primary.entryArrayBytes), backupEntries: backupBytes.subarray(0, backup.entryArrayBytes), sectorSize, totalSectors: disk.totalSectors});
    const partitionNodes = disk.partitionNodes.map(node => {
      const matching = gpt.partitions.filter(entry => entry.index === node.partitionNumber && entry.firstLba * sectorSize === node.startBytes && entry.sectorCount * sectorSize === node.size);
      return {...node, gptIndex: matching.length === 1 ? matching[0].index : null, mappingReason: matching.length === 1 ? 'kernel-parent-number-start-size-and-gpt-crc' : 'kernel-partition-range-does-not-match-gpt'};
    });
    return {...disk, status: 'verified', gpt, partitionNodes, canGenerateRawprogram: disk.lun !== null,
      artifacts: [{kind: 'primary', startLba: 0, sectorCount: mainCount, bytes: mainBytes}, {kind: 'backup', startLba: backup.entryArrayLba, sectorCount: backupCount, bytes: backupBytes}].map(artifact => ({...artifact, byteLength: artifact.bytes.length, sha256: hash(artifact.bytes)}))};
  }
  async capture({serial, accessMode, signal, onProgress}) {
    const before = await this.inventory(serial, accessMode, signal), disks = [], diagnostics = [];
    for (const disk of before.disks) {
      progress(onProgress, {phase: 'checking-gpt', diskId: disk.id, completed: disks.length, total: before.disks.length});
      try {
        disks.push(await this.readDisk(serial, accessMode, before.identity, disk, signal, onProgress));
        if (disks.reduce((sum, disk) => sum + disk.artifacts.reduce((total, item) => total + item.byteLength, 0), 0) > MAX_SNAPSHOT) throw fail('MEMORY_LIMIT', '本次 GPT 元数据总量超过 64 MiB，已停止读取');
      }
      catch (error) { abort(signal); if (error.code === 'ADB_GPT_MEMORY_LIMIT') throw error; diagnostics.push(diagnostic(error.code ?? 'ADB_GPT_INVALID', error.message, {diskId: disk.id})); disks.push({...disk, status: 'invalid', artifacts: [], canGenerateRawprogram: false}); }
    }
    const after = await this.inventory(serial, accessMode, signal);
    if (identityKey(before.identity) !== identityKey(after.identity) || hash(before.disks) !== hash(after.disks)) throw fail('CHANGED', 'GPT 读取前后设备身份、物理磁盘或内核分区范围变化');
    const lunCounts = new Map(), guidOwners = new Map();
    for (const disk of disks) {
      if (disk.lun !== null) lunCounts.set(disk.lun, (lunCounts.get(disk.lun) ?? 0) + 1);
      if (disk.gpt) for (const guid of [disk.gpt.diskGuid, ...disk.gpt.partitions.map(entry => entry.uniqueGuid)]) { const owners = guidOwners.get(guid) ?? []; owners.push(disk); guidOwners.set(guid, owners); }
    }
    for (const [guid, owners] of guidOwners) if (owners.length > 1) {
      for (const disk of owners) { disk.status = 'invalid'; disk.canGenerateRawprogram = false; }
      diagnostics.push(diagnostic('ADB_GPT_GUID', '多个磁盘的 GPT 唯一 GUID 重复，不能作为可信映射', {guid}));
    }
    for (const disk of disks) {
      if (disk.lun !== null && lunCounts.get(disk.lun) > 1) {
        disk.lun = null; disk.canGenerateRawprogram = false;
        diagnostics.push({severity: 'warning', code: 'ADB_GPT_LUN_AMBIGUOUS', message: '多个物理盘报告相同 SCSI LUN，不能确定 Firehose physical_partition_number', diskId: disk.id});
      } else if (disk.lun === null) diagnostics.push({severity: 'warning', code: 'ADB_GPT_LUN_UNKNOWN', message: '没有可信 SCSI LUN 来源；可以备份 GPT，不能生成刷写 XML', diskId: disk.id});
    }
    const partitions = before.partitions.map(partition => {
      const matches = disks.filter(disk => disk.status === 'verified').flatMap(disk => disk.partitionNodes.filter(node => node.major === partition.major && node.minor === partition.minor && node.blockPath === partition.blockPath && node.size === partition.size && node.gptIndex !== null).map(node => ({disk, node})));
      const match = matches.length === 1 ? matches[0] : null;
      return {partitionId: partition.id, name: partition.name, blockPath: partition.blockPath, major: partition.major, minor: partition.minor, size: partition.size, diskId: match?.disk.id ?? null, gptIndex: match?.node.gptIndex ?? null, mapped: Boolean(match), reason: match ? 'exact-dev_t-parent-start-size' : 'no-unique-physical-gpt-mapping'};
    });
    const result = {serial, accessMode, identity: before.identity, disks, partitions, diagnostics, canBackup: disks.some(disk => disk.status === 'verified') && !disks.some(disk => disk.status === 'invalid')};
    result.snapshotHash = hash({...result, disks: disks.map(publicDisk)}); return result;
  }
  async trackRead(options, work) {
    binding(options.serial, options.accessMode); if (this.disposed) throw fail('STOPPED', 'GPT 服务已停止');
    const id = randomUUID(), controller = new AbortController(), signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
    const promise = (async () => { try { abort(signal); return await work({...options, signal}); } catch (error) { abort(signal); throw error; } })();
    this.readJobs.set(id, {controller, promise});
    try { return await promise; } finally { this.readJobs.delete(id); }
  }
  async scan(options = {}) {
    return this.trackRead(options, async request => {
      const captured = await this.capture(request); abort(request.signal);
      if (this.disposed) throw fail('STOPPED', 'GPT 服务已停止');
      const createdAt = this.now(), result = {...captured, scanId: randomUUID(), createdAt, expiresAt: createdAt + this.ttlMs};
      for (const [id, record] of this.scans) if (record.expiresAt <= createdAt) this.scans.delete(id);
      const sizeOf = snapshot => snapshot.disks.reduce((sum, disk) => sum + disk.artifacts.reduce((total, artifact) => total + artifact.byteLength, 0), 0);
      while (this.scans.size >= 8 || [...this.scans.values()].reduce((sum, record) => sum + sizeOf(record), 0) + sizeOf(result) > 128 * 1024 * 1024) this.scans.delete(this.scans.keys().next().value);
      this.scans.set(result.scanId, result); return {...clone({...result, disks: undefined}), disks: result.disks.map(publicDisk)};
    });
  }
  resolveSnapshot({serial, accessMode, scanId, snapshotHash}) {
    binding(serial, accessMode); const snapshot = this.scans.get(scanId);
    if (this.disposed || !snapshot || snapshot.expiresAt <= this.now() || snapshot.serial !== serial || snapshot.accessMode !== accessMode || snapshot.snapshotHash !== snapshotHash) throw fail('STALE', 'GPT 扫描已过期、被消费或与设备/hash 不符');
    return copySnapshot(snapshot);
  }
  async verifySnapshot(options) {
    const expected = this.resolveSnapshot(options);
    return this.trackRead(options, async request => {
      const current = await this.capture(request); abort(request.signal);
      if (current.snapshotHash !== expected.snapshotHash) throw fail('CHANGED', 'GPT、分区映射或原设备身份已变化');
      return copySnapshot({...current, scanId: expected.scanId, createdAt: expected.createdAt, expiresAt: expected.expiresAt});
    });
  }
  async backup(options = {}) {
    const expected = this.resolveSnapshot(options);
    if (!expected.canBackup) throw fail('INVALID', 'GPT 扫描未全部通过，不能生成有效备份');
    if (this.running.has(options.serial)) throw fail('BUSY', '该设备已有 GPT 备份');
    this.scans.delete(options.scanId);
    const controller = new AbortController(), signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
    const promise = this.runBackup(expected, {...options, signal}).finally(() => this.running.delete(options.serial));
    this.running.set(options.serial, {controller, promise}); return promise;
  }
  async runBackup(expected, {outputDirectory, signal, onProgress}) {
    let directory, manifest, directoryIdentity;
    const diagnostics = clone(expected.diagnostics);
    const recordWarning = message => diagnostics.push({severity: 'warning', code: 'ADB_GPT_CLEANUP', message});
    const durableNew = async (filename, bytes) => { const warning = await this.writeFile(filename, bytes); if (warning) recordWarning(warning); };
    const assertOwned = async () => { const current = await lstat(directory); if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== directoryIdentity.dev || current.ino !== directoryIdentity.ino || await realpath(directory) !== directory) throw fail('OUTPUT_CHANGED', '本次 GPT 输出目录身份变化'); };
    try {
      abort(signal);
      if (typeof outputDirectory !== 'string' || !path.isAbsolute(outputDirectory)) throw fail('OUTPUT', '请选择 GPT 备份输出目录');
      const parent = await realpath(outputDirectory); if (!(await lstat(parent)).isDirectory()) throw fail('OUTPUT', '输出路径不是目录');
      const fresh = await this.capture({serial: expected.serial, accessMode: expected.accessMode, signal, onProgress});
      if (fresh.snapshotHash !== expected.snapshotHash) throw fail('CHANGED', '确认后的 GPT 或设备身份发生变化');
      directory = await mkdtemp(path.join(parent, 'GPT_Backup_')); directoryIdentity = await lstat(directory);
      manifest = {format: 'LSADH_ADB_GPT_BACKUP_V1', complete: false, state: 'writing', serial: expected.serial, accessMode: expected.accessMode, source: clone(expected.identity), snapshotHash: expected.snapshotHash, createdAt: new Date(this.now()).toISOString(), consistency: 'live-read-not-atomic', disks: fresh.disks.map(publicDisk), diagnostics, results: []};
      await assertOwned(); await durableNew(path.join(directory, 'manifest.started.json'), JSON.stringify(manifest, null, 2));
      for (const disk of fresh.disks.filter(disk => disk.status === 'verified')) for (const artifact of disk.artifacts) {
        abort(signal); await assertOwned(); const fileName = `gpt_${artifact.kind}_${disk.kernelName}.bin`, partial = `.${fileName}.${randomUUID()}.partial`;
        const row = {id: `${disk.id}:${artifact.kind}`, name: `${disk.kernelName} ${artifact.kind} GPT`, diskId: disk.id, fileName, filename: fileName, path: path.join(directory, fileName), kind: artifact.kind, startLba: artifact.startLba, sectorCount: artifact.sectorCount, sectorSize: disk.sectorSize, size: artifact.byteLength, sha256: artifact.sha256, status: 'writing', partialFile: partial}; manifest.results.push(row);
        await durableNew(path.join(directory, partial), artifact.bytes); abort(signal); await assertOwned();
        const partialPath = path.join(directory, partial), original = await lstat(partialPath, {bigint: true});
        if (!original.isFile() || original.isSymbolicLink()) throw fail('OUTPUT_CHANGED', 'GPT 临时文件不再是普通文件');
        const local = await open(partialPath, 'r'); let bytes;
        const fileKey = stat => JSON.stringify(['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].map(field => String(stat[field])));
        try { bytes = await local.readFile(); if (fileKey(await local.stat({bigint: true})) !== fileKey(original)) throw fail('OUTPUT_CHANGED', 'GPT 临时文件读取期间改变'); } finally { await local.close(); }
        if (hash(bytes) !== artifact.sha256 || bytes.length !== artifact.byteLength) throw fail('OUTPUT_CHANGED', 'GPT 临时文件字节校验失败');
        if (fileKey(await lstat(partialPath, {bigint: true})) !== fileKey(original)) throw fail('OUTPUT_CHANGED', 'GPT 临时文件发布前改变');
        await link(path.join(directory, partial), path.join(directory, fileName)); row.status = 'completed'; row.published = true; delete row.partialFile;
        try { await unlink(path.join(directory, partial)); } catch (error) { row.retainedPartialFile = partial; row.warning = `有效 GPT 已发布，临时硬链接未能清理：${error.message}`; }
        progress(onProgress, {phase: 'saving-gpt', completed: manifest.results.filter(row => row.status === 'completed').length, total: fresh.disks.filter(disk => disk.status === 'verified').length * 2});
      }
      const after = await this.capture({serial: expected.serial, accessMode: expected.accessMode, signal, onProgress});
      if (after.snapshotHash !== expected.snapshotHash) throw fail('CHANGED', '保存前后 GPT、设备身份或映射发生变化，不能宣称完整备份');
      for (const row of manifest.results) {
        abort(signal); await assertOwned(); const stat = await lstat(row.path);
        if (!stat.isFile() || stat.isSymbolicLink()) throw fail('OUTPUT_CHANGED', '已发布 GPT 文件类型变化');
        const handle = await open(row.path, 'r'); try { const bytes = await handle.readFile(); if (bytes.length !== row.size || hash(bytes) !== row.sha256) throw fail('OUTPUT_CHANGED', '已发布 GPT 文件字节变化'); } finally { await handle.close(); }
      }
      abort(signal); await assertOwned(); manifest.complete = true; manifest.state = 'complete'; manifest.finishedAt = new Date(this.now()).toISOString();
      await durableNew(path.join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2));
      return {directory, manifestPath: path.join(directory, 'manifest.json'), complete: true, results: clone(manifest.results), source: clone(expected.identity), diagnostics: clone(diagnostics), accessMode: expected.accessMode, consistency: manifest.consistency};
    } catch (original) {
      let error = original; if (signal?.aborted) { try { abort(signal); } catch (cancelled) { error = cancelled; } }
      for (const warning of original.cleanupWarnings ?? []) recordWarning(warning);
      if (manifest) {
        manifest.state = error.code === 'ADB_GPT_CANCELLED' ? 'cancelled' : 'failed'; manifest.complete = false; manifest.error = {code: error.code ?? 'ADB_GPT_FAILED', message: error.message};
        for (const row of manifest.results) if (row.status === 'writing') row.status = 'incomplete';
        let manifestPath = null;
        try { await assertOwned(); manifestPath = path.join(directory, 'manifest.json'); await durableNew(manifestPath, JSON.stringify(manifest, null, 2)); } catch { manifestPath = null; }
        error.backup = {directory, manifestPath, complete: false, cancelled: manifest.state === 'cancelled', accessMode: expected.accessMode, diagnostics: clone(diagnostics), results: clone(manifest.results), consistency: manifest.consistency};
      }
      throw error;
    }
  }
  release({scanId} = {}) { return {released: this.scans.delete(scanId)}; }
  async dispose() { this.disposed = true; this.scans.clear(); const jobs = [...this.running.values(), ...this.readJobs.values()]; for (const job of jobs) job.controller.abort(); await Promise.allSettled(jobs.map(job => job.promise)); }
}
