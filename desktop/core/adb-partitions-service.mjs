import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {createReadStream, createWriteStream} from 'node:fs';
import {mkdtemp, realpath, lstat, statfs, open, link, unlink} from 'node:fs/promises';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {startCommand} from './command-runner.mjs';
import {shellQuote, requireWindowsFilename} from './adb-files-service.mjs';
import {requireWritableDirectory} from './validators.mjs';
import {buildRawprogramBundle} from './rawprogram-export.mjs';

const PREFIX = 'LSADH_PARTITIONS_V2';
const MAX_SIZE = 16 * 1024 ** 4;
const MAX_RECORDS = 4096;
const CONSISTENCY = 'live-read-not-atomic';
const LIVE_NOTICE = '这是活动设备的原始分区读取；本地 SHA-256 校验输出文件，不证明分区在同一时间点的一致性。';
const IDENTITY_FIELDS = ['deviceSerial', 'bootSerial', 'bootId', 'productDevice', 'fingerprint', 'slotSuffix'];
const digest = data => createHash('sha256').update(data).digest('hex');
const clone = value => structuredClone(value);

function serialValue(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.:[\]-]{1,128}$/.test(value) || value.startsWith('-')) throw new Error('必须明确指定有效的 ADB 目标序列号');
  return value;
}
function accessValue(value = 'su') {
  if (!['su', 'recovery'].includes(value)) throw new Error('分区访问方式必须明确为 su 或 recovery');
  return value;
}
export async function requireAdbPartitionAccess(adb, serial, {accessMode = 'su', signal} = {}) {
  serialValue(serial); accessValue(accessMode); abort(signal);
  if (accessMode === 'su') return {accessMode, method: 'su-root-uid'};
  if (typeof adb?.listDevices !== 'function') throw new Error('Recovery 分区访问需要真实 ADB 设备发现结果');
  const discovery = await adb.listDevices({timeoutMs: 15_000}); abort(signal);
  const matches = discovery?.devices?.filter(device => device.serial === serial);
  if (discovery?.conflict || !Array.isArray(matches) || matches.length !== 1 || matches[0].state !== 'recovery') {
    const error = new Error('目标设备未被唯一确认为 Recovery ADB，已停止；不会自动改用 su');
    error.code = 'ADB_PARTITIONS_RECOVERY_REQUIRED'; throw error;
  }
  return {accessMode, method: 'adb-devices-recovery-and-direct-root-uid', serial, state: 'recovery'};
}
function accessCommand(script, accessMode) { return `${accessValue(accessMode) === 'su' ? 'su' : 'sh'} -c ${shellQuote(script)}`; }
function cancelled(error, signal) {
  if (signal?.aborted || error?.name === 'AbortError' || ['COMMAND_ABORTED', 'ADB_PARTITIONS_CANCELLED'].includes(error?.code)) {
    const result = new Error('分区备份已取消，已完成和未完成结果保留在任务目录', {cause: error});
    result.name = 'AbortError'; result.code = 'ADB_PARTITIONS_CANCELLED'; return result;
  }
  return error;
}
function abort(signal) { if (signal?.aborted) throw cancelled(signal.reason, signal); }
function uint(text, label, maximum = Number.MAX_SAFE_INTEGER) {
  if (typeof text !== 'string' || !/^(?:0|[1-9]\d*)$/.test(text)) throw new Error(`${label}不是有效非负十进制整数`);
  const value = BigInt(text);
  if (value > BigInt(maximum)) throw new Error(`${label}超出支持的整数范围`);
  return Number(value);
}
function field(value, label, maximum = 512) {
  if (typeof value !== 'string' || value.length > maximum || /[\x00-\x1f\x7f]/.test(value)) throw new Error(`${label}字段无效`);
  return value;
}
function partitionName(name) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(name) || ['.', '..'].includes(name)) throw new Error('分区名无效');
  return name;
}
function blockPath(value) {
  if (!/^\/dev\/block\/[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Error('分区实际路径必须是 /dev/block 下的直接块节点');
  return value;
}
function safeByName(value, name) {
  if (!/^\/dev\/block\/[A-Za-z0-9_./:@+-]+$/.test(value) || value.split('/').some(part => part === '.' || part === '..') ||
    !value.endsWith(`/by-name/${name}`)) throw new Error('by-name 来源路径无效');
  return value;
}
function identityKey(identity) { return JSON.stringify([...IDENTITY_FIELDS, 'accessMode', 'rootUid'].map(key => identity[key])); }
function partitionKey(partition) {
  return JSON.stringify(['name', 'blockPath', 'kernelName', 'deviceNumberHex', 'sysfsPath', 'sectors', 'size', 'logicalBlockSize', 'mounted', 'mountPoints', 'holders', 'slaves', 'relatedNodes', 'relatedMounts', 'topologyHash', 'topologyComplete'].map(key => partition[key]));
}
function kernelValue(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Error('块设备拓扑节点名无效');
  return value;
}
function sysfsValue(value, kernel) {
  if (typeof value !== 'string' || !/^\/sys\/devices\/[A-Za-z0-9_./:@+-]+\/block\/[A-Za-z0-9_./:@+-]+$/.test(value) ||
    value.split('/').some(part => ['.', '..'].includes(part)) || value.split('/').at(-1) !== kernel) throw new Error('sysfs 设备路径与实际块节点不一致');
  return value;
}
function parseMounts(mounts) {
  if (typeof mounts !== 'string' || mounts.length > 16384 || /[\0\r]/.test(mounts)) throw new Error('mountinfo 记录无效');
  return mounts ? [...new Set(mounts.split('\n').map(value => {
    if (!value.startsWith('/') || /[\x00-\x1f]/.test(value)) throw new Error('mountinfo 挂载点无效');
    return value.replace(/\\(040|011|012|134)/g, (_, octal) => String.fromCharCode(Number.parseInt(octal, 8)));
  }))].sort() : [];
}
function parseRelations(value) {
  if (typeof value !== 'string' || value.length > 65536) throw new Error('块设备拓扑关系无效');
  const nodes = value ? value.split('\n').map(kernelValue) : [];
  if (new Set(nodes).size !== nodes.length) throw new Error('块设备拓扑包含重复关系');
  return nodes.sort();
}

// Only read-only probes. by-name aliases are resolved to a real block node,
// correlated with sysfs major:minor and checked against two size sources.
export function buildAdbPartitionScanScript({accessMode = 'su'} = {}) {
  accessValue(accessMode);
  return [
    'set -e',
    'rootuid=$(id -u)',
    '[ "$rootuid" = 0 ] || { echo LSADH_ROOT_REQUIRED >&2; exit 71; }',
    '[ -r /proc/self/mountinfo ] && [ -r /proc/1/mountinfo ] || { echo LSADH_MOUNTINFO_REQUIRED >&2; exit 72; }',
    'self_mountinfo=$(cat /proc/self/mountinfo); init_mountinfo=$(cat /proc/1/mountinfo)',
    '[ -n "$self_mountinfo" ] && [ -n "$init_mountinfo" ] || exit 72',
    `printf '${PREFIX}\\000I\\000${accessMode}\\000%s\\000' "$rootuid"`,
    ...['ro.serialno', 'ro.boot.serialno'].map(prop => `printf '%s\\000' "$(getprop ${prop})"`),
    'printf \'%s\\000\' "$(cat /proc/sys/kernel/random/boot_id)"',
    ...['ro.product.device', 'ro.build.fingerprint', 'ro.boot.slot_suffix'].map(prop => `printf '%s\\000' "$(getprop ${prop})"`),
    'printf \'N\\000%s\\000%s\\000\' "$(readlink /proc/self/ns/mnt)" "$(readlink /proc/1/ns/mnt)"',
    '[ -d /sys/class/block ] && [ -r /sys/class/block ] && [ -x /sys/class/block ] || exit 76',
    'for entry in /sys/class/block/*; do',
    '  [ -e "$entry" ] || exit 76',
    '  kernel=${entry##*/}; syspath=$(readlink -f "$entry")',
    '  case "$kernel" in ""|*[!A-Za-z0-9_-]*) exit 76;; esac',
    '  case "$syspath" in /sys/devices/*/block/*) ;; *) exit 76;; esac',
    '  [ "${syspath##*/}" = "$kernel" ] || exit 76',
    '  devnum=$(cat "$syspath/dev")',
    '  [ "$(readlink -f "/sys/dev/block/$devnum")" = "$syspath" ] || exit 76',
    '  parent=""; if [ -f "$syspath/partition" ]; then parentpath=${syspath%/*}; parent=${parentpath##*/}; fi',
    '  for relation in holders slaves; do',
    '    if [ "$relation" = slaves ] && [ -n "$parent" ] && [ ! -e "$syspath/slaves" ] && [ ! -L "$syspath/slaves" ]; then continue; fi',
    '    [ -d "$syspath/$relation" ] && [ -r "$syspath/$relation" ] && [ -x "$syspath/$relation" ] || exit 76',
    '  done',
    '  holders=$(for related in "$syspath"/holders/*; do',
    '    [ -e "$related" ] || { [ ! -L "$related" ] || exit 76; continue; }',
    '    key=${related##*/}; [ "$(readlink -f "$related")" = "$(readlink -f "/sys/class/block/$key")" ] || exit 76; printf \'%s\\n\' "$key"',
    '  done)',
    '  slaves=$(for related in "$syspath"/slaves/*; do',
    '    [ -e "$related" ] || { [ ! -L "$related" ] || exit 76; continue; }',
    '    key=${related##*/}; [ "$(readlink -f "$related")" = "$(readlink -f "/sys/class/block/$key")" ] || exit 76; printf \'%s\\n\' "$key"',
    '  done)',
    '  mounts=$(printf \'%s\\n\' "$self_mountinfo" | awk -v number="$devnum" \'$3 == number {print $5}\')',
    '  initmounts=$(printf \'%s\\n\' "$init_mountinfo" | awk -v number="$devnum" \'$3 == number {print $5}\')',
    '  printf \'T\\000%s\\000%s\\000%s\\000%s\\000%s\\000%s\\000%s\\000%s\\000\' "$kernel" "$devnum" "$syspath" "$holders" "$slaves" "$parent" "$mounts" "$initmounts"',
    'done',
    'for directory in /dev/block/by-name /dev/block/bootdevice/by-name /dev/block/platform/*/by-name /dev/block/platform/*/*/by-name /dev/block/platform/*/*/*/by-name; do',
    '  [ -d "$directory" ] || continue',
    '  for alias in "$directory"/*; do',
    '    [ -e "$alias" ] || [ -L "$alias" ] || continue',
    '    name=${alias##*/}',
    '    case "$name" in ""|*[!A-Za-z0-9_.-]*) printf \'S\\000%s\\000invalid-name\\000\' "$alias"; continue;; esac',
    '    node=$(readlink -f "$alias") || { printf \'S\\000%s\\000unresolved-alias\\000\' "$alias"; continue; }',
    '    case "$node" in /dev/block/*) ;; *) printf \'S\\000%s\\000outside-block-directory\\000\' "$alias"; continue;; esac',
    '    kernel=${node#/dev/block/}',
    '    case "$kernel" in ""|*[!A-Za-z0-9_-]*) printf \'S\\000%s\\000invalid-block-node\\000\' "$alias"; continue;; esac',
    '    [ -b "$node" ] || { printf \'S\\000%s\\000not-block-device\\000\' "$alias"; continue; }',
    '    devhex=$(stat -c \'%t:%T\' "$node")',
    '    majorhex=${devhex%:*}; minorhex=${devhex#*:}',
    '    case "$majorhex$minorhex" in ""|*[!0-9a-fA-F]*) exit 73;; esac',
    '    devnum="$((0x$majorhex)):$((0x$minorhex))"',
    '    syspath=$(readlink -f "/sys/dev/block/$devnum")',
    '    case "$syspath" in /sys/devices/*/block/*) ;; *) exit 74;; esac',
    '    [ "${syspath##*/}" = "$kernel" ] || exit 74',
    '    [ "$(cat "$syspath/dev")" = "$devnum" ] || exit 74',
    '    sectors=$(cat "$syspath/size")',
    '    bytes=$(blockdev --getsize64 "$node")',
    '    logical=$(blockdev --getss "$node")',
    '    mounts=$(printf \'%s\\n\' "$self_mountinfo" | awk -v number="$devnum" \'$3 == number {print $5}\')',
    '    printf \'P\\000%s\\000%s\\000%s\\000%s\\000%s\\000%s\\000%s\\000%s\\000%s\\000\' "$name" "$alias" "$node" "$devhex" "$syspath" "$sectors" "$bytes" "$logical" "$mounts"',
    '  done',
    'done',
    "printf 'E\\000'",
  ].join('\n');
}

export function parseAdbPartitionScan(output) {
  if (typeof output !== 'string' || output.length > 2 * 1024 ** 2) throw new Error('分区枚举输出无效或超限');
  const values = output.split('\0');
  if (values.pop() !== '' || values.shift() !== PREFIX || values.shift() !== 'I') throw new Error('未收到完整 Root 分区枚举协议；请检查 Root 授权和工具输出');
  const accessMode = accessValue(values.shift()), rootUid = values.shift();
  if (rootUid !== '0') throw new Error('分区扫描没有确认实际 Root UID 为 0');
  const identity = {...Object.fromEntries(IDENTITY_FIELDS.map(key => [key, field(values.shift(), key, key === 'fingerprint' ? 1024 : 256)])), accessMode, rootUid: 0};
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(identity.bootId) ||
    ![identity.deviceSerial, identity.bootSerial].some(value => value && !/^(unknown|null)$/i.test(value))) throw new Error('设备未提供可重验的启动身份或硬件序列号');
  if (!['', '_a', '_b', 'a', 'b'].includes(identity.slotSuffix)) throw new Error('设备槽位标识无效');
  if (values.shift() !== 'N') throw new Error('分区协议缺少完整挂载命名空间信息');
  const selfNamespace = values.shift(), initNamespace = values.shift();
  if (![selfNamespace, initNamespace].every(value => /^mnt:\[\d+\]$/.test(value))) throw new Error('挂载命名空间标识无效');
  const namespaces = {'root-shell-namespace': selfNamespace, 'init-namespace': initNamespace};
  const partitions = new Map(), names = new Map(), nodes = new Map(), numbers = new Set(), warnings = []; let records = 0, ended = false;
  while (values.length) {
    const type = values.shift();
    if (type === 'E') { if (values.length) throw new Error('分区协议结束后出现额外数据'); ended = true; break; }
    if (++records > MAX_RECORDS * 2) throw new Error('分区枚举数量超限');
    if (type === 'T') {
      if (values.length < 8 || nodes.size >= MAX_RECORDS) throw new Error('块设备拓扑截断或超限');
      const kernelName = kernelValue(values.shift()), deviceNumber = values.shift(), sysfsPath = sysfsValue(values.shift(), kernelName);
      if (typeof deviceNumber !== 'string' || !/^(?:0|[1-9]\d*):(?:0|[1-9]\d*)$/.test(deviceNumber)) throw new Error('拓扑设备编号无效');
      const [major, minor] = deviceNumber.split(':').map((value,index) => uint(value,'拓扑设备编号',index ? 1048575 : 4095));
      const holders = parseRelations(values.shift()), slaves = parseRelations(values.shift()), parentName = values.shift();
      const parent = parentName ? kernelValue(parentName) : null;
      const mountPoints = parseMounts(values.shift()), initMountPoints = parseMounts(values.shift());
      if (nodes.has(kernelName) || numbers.has(deviceNumber)) throw new Error('块设备拓扑节点或编号重复');
      if (selfNamespace === initNamespace && JSON.stringify(mountPoints) !== JSON.stringify(initMountPoints)) throw new Error('相同命名空间的挂载信息不一致');
      numbers.add(deviceNumber);
      nodes.set(kernelName, {kernelName, major, minor, deviceNumber, sysfsPath, holders, slaves, parent, children: [], mountPoints, initMountPoints});
      continue;
    }
    if (type === 'S') {
      const alias = field(values.shift(), '跳过路径', 1024), reason = field(values.shift(), '跳过原因');
      warnings.push({code: 'skipped-alias', alias, reason}); continue;
    }
    if (type !== 'P' || values.length < 9) throw new Error('分区记录已截断或含未知类型');
    const name = partitionName(values.shift()), alias = safeByName(values.shift(), name), node = blockPath(values.shift());
    const deviceNumberHex = values.shift(), sysfsPath = values.shift();
    if (!/^[a-f\d]{1,8}:[a-f\d]{1,8}$/i.test(deviceNumberHex)) throw new Error('块节点 major:minor 无效');
    const [major, minor] = deviceNumberHex.split(':').map(text => Number.parseInt(text, 16));
    if (major > 4095 || minor > 1048575) throw new Error('块设备编号超出 Linux dev_t 范围');
    const kernelName = node.slice('/dev/block/'.length);
    sysfsValue(sysfsPath, kernelName);
    const sectors = uint(values.shift(), '扇区数', MAX_SIZE / 512), size = uint(values.shift(), '容量', MAX_SIZE);
    const logicalBlockSize = uint(values.shift(), '逻辑块大小', 65536), mounts = values.shift();
    if (!size || sectors * 512 !== size || logicalBlockSize < 512 || (logicalBlockSize & (logicalBlockSize - 1)) || size % logicalBlockSize) throw new Error('块设备容量、sysfs 512 字节扇区数或逻辑块大小不一致');
    const mountPoints = parseMounts(mounts);
    const id = digest(`${node}\0${major}:${minor}`).slice(0, 24);
    const record = {id, name, aliases: [alias], blockPath: node, kernelName, deviceNumberHex, major, minor, sysfsPath, sectors, size, logicalBlockSize, mounted: mountPoints.length > 0, mountPoints, mountScope: 'root-shell-namespace', activity: 'unknown'};
    if (names.has(name) && names.get(name) !== id) throw new Error(`同名分区 ${name} 指向多个设备，已拒绝模糊选择`);
    names.set(name, id);
    const existing = partitions.get(id);
    if (existing) {
      const compare = {...record, name: existing.name};
      if (partitionKey(existing) !== partitionKey(compare)) throw new Error('同一块节点返回了不一致的几何或挂载信息');
      if (!existing.aliases.includes(alias)) existing.aliases.push(alias);
      if (name.localeCompare(existing.name, 'en') < 0) existing.name = name;
    } else partitions.set(id, record);
  }
  if (!ended || !partitions.size || !nodes.size) throw new Error('分区枚举未完整结束或没有通过核查的块分区/完整拓扑');
  for (const node of nodes.values()) {
    for (const [relation, inverse] of [['holders', 'slaves'], ['slaves', 'holders']]) for (const name of node[relation]) {
      if (name === node.kernelName || !nodes.has(name) || !nodes.get(name)[inverse].includes(node.kernelName)) throw new Error('块设备拓扑引用缺失或双向关系不一致');
    }
    if (node.parent) {
      const parent = nodes.get(node.parent);
      if (!parent || path.posix.dirname(node.sysfsPath) !== parent.sysfsPath) throw new Error('块设备拓扑父节点缺失或路径不一致');
      parent.children.push(node.kernelName);
    }
  }
  for (const node of nodes.values()) node.children.sort();
  // Reject cycles; a complete snapshot must not silently prune cyclic data.
  const completed = new Set(), visiting = new Set();
  const verifyNode = (name, depth = 0) => {
    if (visiting.has(name) || depth > 128) throw new Error('块设备拓扑存在循环或深度超限');
    if (completed.has(name)) return;
    visiting.add(name); for (const next of [...nodes.get(name).holders, ...nodes.get(name).children]) verifyNode(next, depth + 1);
    visiting.delete(name); completed.add(name);
  };
  for (const name of nodes.keys()) verifyNode(name);
  for (const partition of partitions.values()) {
    const node = nodes.get(partition.kernelName);
    if (!node || node.major !== partition.major || node.minor !== partition.minor || node.sysfsPath !== partition.sysfsPath || JSON.stringify(node.mountPoints) !== JSON.stringify(partition.mountPoints)) throw new Error('分区与完整块拓扑记录不一致');
    const related = new Set();
    const visit = (name, includeChildren = true) => {
      if (related.has(name)) return;
      related.add(name); const current = nodes.get(name);
      for (const next of current.holders) visit(next);
      if (includeChildren) for (const next of current.children) visit(next);
    };
    visit(node.kernelName);
    // A whole-disk mount/holder also affects its partition. Do not include
    // unrelated sibling partitions merely because their parent is the same disk.
    for (let ancestor = node.parent; ancestor; ancestor = nodes.get(ancestor).parent) visit(ancestor, false);
    const relatedNodes = [...related].sort(), relatedMounts = [];
    for (const name of relatedNodes) {
      const current = nodes.get(name);
      for (const [scope, points] of [['root-shell-namespace', current.mountPoints], ['init-namespace', current.initMountPoints]]) for (const mountPoint of points) {
        relatedMounts.push({kernelName: name, major: current.major, minor: current.minor, mountPoint, scope});
      }
    }
    Object.assign(partition, {holders: [...node.holders], slaves: [...node.slaves], relatedNodes, relatedMounts, topologyComplete: true,
      topologyHash: digest(JSON.stringify({namespaces, nodes: relatedNodes.map(name => nodes.get(name))})),
      activity: relatedMounts.length || relatedNodes.some(name => nodes.get(name).holders.length || nodes.get(name).slaves.length) ? 'observed-active' : 'unknown'});
  }
  const list = [...partitions.values()].map(partition => ({...partition, aliases: partition.aliases.sort()})).sort((a, b) => a.name.localeCompare(b.name, 'en'));
  return {protocolVersion: 2, accessMode, identity, partitions: list,
    topology: {complete: true, mountScopes: Object.keys(namespaces), namespaces, nodes: [...nodes.values()].sort((a,b) => a.kernelName.localeCompare(b.kernelName, 'en'))},
    warnings: [...warnings, {code: 'live-read', message: LIVE_NOTICE}, {code: 'mount-scope', message: '已读取 Root Shell 与 init 挂载命名空间及块设备关联；没有观察到挂载或关联也不证明其它进程/命名空间未使用此块设备。'}]};
}

export function buildAdbPartitionReadScript({identity, partition, accessMode = identity?.accessMode ?? 'su'}) {
  accessValue(accessMode);
  if (identity?.accessMode !== undefined && identity.accessMode !== accessMode) throw new Error('读取访问方式与已核查身份不一致');
  const node = blockPath(partition.blockPath);
  return [
    'set -e',
    '[ "$(id -u)" = 0 ] || exit 71',
    `[ "$(cat /proc/sys/kernel/random/boot_id)" = ${shellQuote(identity.bootId)} ] || exit 72`,
    `[ "$(getprop ro.serialno)" = ${shellQuote(identity.deviceSerial)} ] || exit 72`,
    `[ "$(getprop ro.boot.serialno)" = ${shellQuote(identity.bootSerial)} ] || exit 72`,
    `[ "$(readlink -f ${shellQuote(node)})" = ${shellQuote(node)} ] && [ -b ${shellQuote(node)} ] || exit 73`,
    `exec 3<${shellQuote(node)}`,
    '[ -b /proc/self/fd/3 ] || exit 73',
    `[ "$(stat -Lc '%t:%T' /proc/self/fd/3)" = ${shellQuote(partition.deviceNumberHex)} ] || exit 74`,
    `[ "$(blockdev --getsize64 /proc/self/fd/3)" = ${shellQuote(String(partition.size))} ] || exit 75`,
    // No device staging, mounts, writes or dd output target. Capacity is exact;
    // host-side byte counting additionally rejects short/oversized binary output.
    'exec cat /proc/self/fd/3',
  ].join('\n');
}

/** Binary-only transport; uses the application's tracked child-process registry. */
export async function streamAdbPartition({adb, serial, identity, partition, accessMode = identity?.accessMode ?? 'su', destination, signal, onProgress, timeoutMs = 12 * 60 * 60 * 1000, start = startCommand}) {
  serialValue(serial); abort(signal);
  accessValue(accessMode);
  if (identity?.accessMode !== undefined && identity.accessMode !== accessMode) throw new Error('传输访问方式与已核查身份不一致');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 24 * 60 * 60 * 1000) throw new Error('分区传输超时必须为 1 秒至 24 小时');
  if (!adb?.executable) throw new Error('ADB 执行文件不可用');
  await requireAdbPartitionAccess(adb, serial, {accessMode, signal});
  const runtime = await adb.getRuntimeDirectory?.();
  const env = runtime ? {TMPDIR: runtime, TMP: runtime, TEMP: runtime} : undefined;
  abort(signal);
  const command = start(adb.executable, ['-s', serial, 'exec-out', accessCommand(buildAdbPartitionReadScript({identity, partition, accessMode}), accessMode)], {env});
  const child = command.process; let stderr = '', received = 0, timedOut = false, forced;
  const exited = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, exitSignal) => resolve({code, exitSignal})); });
  exited.catch(() => {});
  child.stderr.on('data', data => { if (stderr.length < 16_384) stderr += data.toString('utf8').slice(0, 16_384 - stderr.length); });
  const stop = () => { command.stop(); forced ??= setTimeout(() => child.kill('SIGKILL'), 1500); forced.unref?.(); };
  const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
  const onAbort = () => stop(); signal?.addEventListener('abort', onAbort, {once: true});
  const counter = new Transform({transform(chunk, _encoding, done) {
    received += chunk.length;
    if (received > partition.size) { done(new Error('设备原始数据超过快照容量，已停止写入')); return; }
    try { onProgress?.({bytes: received, totalBytes: partition.size}); } catch { /* UI observer cannot corrupt a transfer. */ }
    done(null, chunk);
  }});
  try {
    abort(signal);
    await pipeline(child.stdout, counter, createWriteStream(destination, {flags: 'wx'}), {signal});
    const result = await exited;
    abort(signal);
    if (timedOut) throw new Error('分区原始读取超时');
    if (result.code !== 0 || stderr.trim()) throw new Error(`ADB 原始读取失败：${stderr.trim() || result.exitSignal || result.code}`);
    if (received !== partition.size) throw new Error(`原始分区读取不完整：预期 ${partition.size}，实际 ${received}`);
    await requireAdbPartitionAccess(adb, serial, {accessMode, signal});
    return {bytes: received, accessMode};
  } catch (error) { stop(); await exited.catch(() => {}); throw cancelled(error, signal); }
  finally { clearTimeout(timer); clearTimeout(forced); signal?.removeEventListener('abort', onAbort); }
}

async function hashFile(filePath, signal) {
  const hash = createHash('sha256'); let size = 0;
  for await (const chunk of createReadStream(filePath, {signal})) { abort(signal); hash.update(chunk); size += chunk.length; }
  return {size, sha256: hash.digest('hex')};
}
async function writeNewJson(filePath, data) {
  const handle = await open(filePath, 'wx');
  try { await handle.writeFile(JSON.stringify(data, null, 2) + '\n', 'utf8'); await handle.sync(); }
  finally { await handle.close(); }
}
async function writeNewBytes(filePath, data) {
  const handle = await open(filePath, 'wx');
  try { await handle.writeFile(data); await handle.sync(); }
  finally { await handle.close(); }
}
function rawprogramState(requested, status = requested ? 'pending' : 'not-requested', extra = {}) {
  return {requested, status, files: [], excluded: [], ...extra};
}
function gptEvidenceKey(snapshot) {
  const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).filter(key => key !== 'bytes').sort().map(key => [key, stable(value[key])])) : value;
  return digest(JSON.stringify(stable({serial: snapshot.serial, accessMode: snapshot.accessMode, identity: snapshot.identity, disks: [...snapshot.disks].sort((a,b) => String(a.id).localeCompare(String(b.id)))})));
}
async function verifyPublishedImage(filePath, expected, signal) {
  const changed = () => Object.assign(new Error('已发布的镜像在最终 Rawprogram 核查前发生变化'), {code: 'ADB_PARTITIONS_OUTPUT_CHANGED'});
  const initial = await lstat(filePath);
  if (!initial.isFile() || initial.isSymbolicLink() || initial.size !== expected.size) throw changed();
  const handle = await open(filePath, 'r');
  try {
    const same = value => value.isFile() && !value.isSymbolicLink() && ['dev','ino','size','mtimeMs','ctimeMs'].every(key => value[key] === initial[key]);
    if (!same(await handle.stat())) throw changed();
    const hash = createHash('sha256'); let size = 0;
    for await (const chunk of handle.createReadStream({autoClose: false, signal})) { abort(signal); hash.update(chunk); size += chunk.length; }
    if (!same(await handle.stat()) || !same(await lstat(filePath)) || size !== expected.size || hash.digest('hex') !== expected.sha256) throw changed();
    return {filePath, dev: initial.dev, ino: initial.ino, size: initial.size, mtimeMs: initial.mtimeMs, ctimeMs: initial.ctimeMs};
  } finally { await handle.close(); }
}

export class AdbPartitionsService {
  constructor({adb, transfer = streamAdbPartition, now = () => Date.now(), ttlMs = 5 * 60 * 1000, removePartial = unlink, getGptService} = {}) {
    if (typeof adb?.execute !== 'function') throw new Error('ADB 分区服务需要 AdbService');
    if (!Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > 10 * 60 * 1000) throw new Error('分区快照有效期必须为 1 毫秒至 10 分钟');
    if (typeof removePartial !== 'function') throw new Error('分区临时链接清理器无效');
    if (getGptService !== undefined && typeof getGptService !== 'function') throw new Error('GPT 证据服务工厂无效');
    this.adb = adb; this.transfer = transfer; this.now = now; this.ttlMs = ttlMs; this.removePartial = removePartial;
    this.getGptService = getGptService;
    this.scans = new Map(); this.plans = new Map(); this.running = new Map(); this.disposed = false;
  }
  prune() {
    if (this.disposed) throw new Error('分区服务已停止');
    for (const cache of [this.scans, this.plans]) for (const [id, value] of cache) if (value.expiresAt <= this.now()) cache.delete(id);
  }
  async readSnapshot(serial, signal, {accessMode = 'su'} = {}) {
    if (this.disposed) throw new Error('分区服务已停止');
    serialValue(serial); accessValue(accessMode); abort(signal);
    await requireAdbPartitionAccess(this.adb, serial, {accessMode, signal});
    const result = await this.adb.execute(['-s', serial, 'shell', accessCommand(buildAdbPartitionScanScript({accessMode}), accessMode)], {signal, timeoutMs: 45_000, maxOutputChars: 2 * 1024 ** 2});
    abort(signal);
    if (result.exitCode !== 0) {
      const error = new Error(`Root 分区核查失败：ADB 未正常结束（退出码 ${String(result.exitCode)}）`);
      error.code = 'ADB_PARTITIONS_SCAN_FAILED'; error.exitCode = result.exitCode ?? null; throw error;
    }
    if (result.stderr?.trim() || /(?:permission denied|not found|root.*denied)/i.test(result.stdout?.split('\0')[0] ?? '')) throw new Error(`Root 分区核查失败：${String(result.stderr || result.stdout).slice(0, 16384)}`);
    const snapshot = parseAdbPartitionScan(result.stdout);
    if (snapshot.accessMode !== accessMode) throw new Error('扫描返回的访问方式与请求不一致');
    const accessEvidence = await requireAdbPartitionAccess(this.adb, serial, {accessMode, signal});
    if (this.disposed) throw new Error('分区服务已停止');
    return {...snapshot, accessEvidence};
  }
  async scan({serial, signal, accessMode = 'su'} = {}) {
    this.prune(); serialValue(serial);
    const current = await this.readSnapshot(serial, signal, {accessMode}), scannedAt = this.now(), scanId = randomUUID();
    this.prune();
    const snapshotHash = digest(JSON.stringify({serial, identity: current.identity, partitions: current.partitions}));
    const result = {...current, serial, scanId, snapshotHash, scannedAt, expiresAt: scannedAt + this.ttlMs};
    while (this.scans.size >= 32) this.scans.delete(this.scans.keys().next().value);
    this.scans.set(scanId, clone(result)); return clone(result);
  }
  inspectBackup({serial, scanId, partitionIds, format = 'img', accessMode, includeRawprogram = false} = {}) {
    this.prune(); serialValue(serial);
    if (typeof includeRawprogram !== 'boolean') throw new Error('Rawprogram 导出选项必须明确为布尔值');
    const snapshot = this.scans.get(scanId);
    if (!snapshot || snapshot.serial !== serial) throw new Error('分区快照不存在、已过期或不属于当前设备，请重新扫描');
    if (accessMode !== undefined && accessValue(accessMode) !== snapshot.accessMode) throw new Error('备份检查的访问方式与扫描结果不一致，请重新扫描');
    if (!['img', 'bin'].includes(format) || !Array.isArray(partitionIds) || !partitionIds.length || partitionIds.length > 1024 || new Set(partitionIds).size !== partitionIds.length) throw new Error('备份格式或所选分区无效');
    const partitions = partitionIds.map(id => {
      const partition = snapshot.partitions.find(item => item.id === id);
      if (!partition) throw new Error('选择包含扫描结果之外的分区');
      return clone(partition);
    });
    let totalBytes = 0; const filenames = new Set();
    for (const partition of partitions) {
      partition.fileName = requireWindowsFilename(`${partition.name}.${format}`);
      if (filenames.has(partition.fileName.toLowerCase())) throw new Error('备份文件名在 Windows 下冲突，请缩小选择范围');
      filenames.add(partition.fileName.toLowerCase()); totalBytes += partition.size;
      if (!Number.isSafeInteger(totalBytes)) throw new Error('备份总大小超出安全整数范围');
    }
    const planId = randomUUID(), createdAt = this.now();
    const fields = {serial, accessMode: snapshot.accessMode, identity: clone(snapshot.identity), accessEvidence: clone(snapshot.accessEvidence), partitions, format, totalBytes, includeRawprogram};
    const result = {...fields, planId, scanId, snapshotHash: digest(JSON.stringify(fields)), sourceSnapshotHash: snapshot.snapshotHash,
      createdAt, expiresAt: Math.min(snapshot.expiresAt, createdAt + this.ttlMs), consistency: CONSISTENCY, notice: LIVE_NOTICE, warnings: clone(snapshot.warnings)};
    while (this.plans.size >= 32) this.plans.delete(this.plans.keys().next().value);
    this.plans.set(planId, clone(result)); return clone(result);
  }
  async verify(plan, signal) {
    const current = await this.readSnapshot(plan.serial, signal, {accessMode: plan.accessMode});
    if (identityKey(current.identity) !== identityKey(plan.identity)) throw new Error('设备身份、启动会话、系统版本或槽位已改变，请重新扫描');
    for (const expected of plan.partitions) {
      const found = current.partitions.find(item => item.id === expected.id);
      if (!found || partitionKey(found) !== partitionKey(expected)) throw new Error(`分区 ${expected.name} 的节点、容量或挂载状态已变化，请重新扫描`);
    }
    return current;
  }
  async captureGpt(plan, signal, service) {
    if (!service) {
      if (!this.getGptService) throw new Error('当前未接入 GPT 证据服务，镜像备份仍可进行');
      service = await this.getGptService();
    }
    if (typeof service?.scan !== 'function' || typeof service?.resolveSnapshot !== 'function') throw new Error('GPT 证据服务接口不可用');
    const view = await service.scan({serial: plan.serial, accessMode: plan.accessMode, signal}); abort(signal);
    const snapshot = service.resolveSnapshot({serial: plan.serial, accessMode: plan.accessMode, scanId: view.scanId, snapshotHash: view.snapshotHash});
    if (snapshot.serial !== plan.serial || snapshot.accessMode !== plan.accessMode || identityKey(snapshot.identity) !== identityKey(plan.identity)) {
      const error = new Error('GPT 来源设备、启动身份或访问方式与备份计划不一致'); error.code = 'ADB_PARTITIONS_GPT_IDENTITY_CHANGED'; throw error;
    }
    return {service, snapshot, evidenceKey: gptEvidenceKey(snapshot)};
  }
  async finishRawprogram(plan, manifest, directory, before, signal, assertOwnedDirectory) {
    if (!before) return manifest.rawprogram;
    const publishedXml = [], verifiedDependencies = [];
    try {
      const imageIdentities = [];
      for (const result of manifest.results) {
        await assertOwnedDirectory();
        imageIdentities.push(await verifyPublishedImage(path.join(directory, result.fileName), result, signal));
      }
      // Re-hashing large images can take time. Device/GPT revalidation comes last.
      const after = await this.captureGpt(plan, signal, before.service);
      if (after.snapshot.snapshotHash !== before.snapshot.snapshotHash || after.evidenceKey !== before.evidenceKey) throw new Error('备份前后的 GPT、真实分区位置或 LUN 证据发生变化，未生成 Rawprogram');
      await this.verify(plan, signal); abort(signal);
      const checkImageIdentities = async () => {
        for (const expected of imageIdentities) {
          const current = await lstat(expected.filePath);
          if (!current.isFile() || current.isSymbolicLink() || ['dev','ino','size','mtimeMs','ctimeMs'].some(key => current[key] !== expected[key])) {
            const error = new Error('已发布的镜像在最终 Rawprogram 核查期间发生变化'); error.code = 'ADB_PARTITIONS_OUTPUT_CHANGED'; throw error;
          }
        }
      };
      await checkImageIdentities();
      const bundle = buildRawprogramBundle({snapshot: after.snapshot, partitions: plan.partitions, results: manifest.results});
      const output = {...bundle, files: bundle.files.map(({bytes, ...file}) => ({...file, path: path.join(directory, file.fileName)})), evidence: {preflightScanId: before.snapshot.scanId, finalScanId: after.snapshot.scanId, snapshotHash: after.snapshot.snapshotHash, stableEvidenceHash: after.evidenceKey}};
      // Publish every dependency and its provenance before any XML refers to it.
      for (const file of bundle.files.filter(item => item.kind !== 'rawprogram')) {
        abort(signal); await assertOwnedDirectory();
        const filePath = path.join(directory, file.fileName); await writeNewBytes(filePath, file.bytes);
        const verified = await hashFile(filePath, signal);
        if (verified.size !== file.size || verified.sha256 !== file.sha256) throw new Error(`Rawprogram 依赖产物校验失败：${file.fileName}`);
        verifiedDependencies.push(output.files.find(item => item.fileName === file.fileName));
      }
      for (const file of bundle.files.filter(item => item.kind === 'rawprogram')) {
        abort(signal); await assertOwnedDirectory(); await checkImageIdentities();
        const temporary = path.join(directory, `.${file.fileName}.${randomUUID()}.part`), filePath = path.join(directory, file.fileName);
        await writeNewBytes(temporary, file.bytes);
        const verified = await hashFile(temporary, signal);
        if (verified.size !== file.size || verified.sha256 !== file.sha256) throw new Error(`Rawprogram XML 校验失败：${file.fileName}`);
        abort(signal); await assertOwnedDirectory(); await link(temporary, filePath);
        publishedXml.push({filePath, identity: await lstat(filePath)});
        try { await unlink(temporary); } catch (error) { (output.warnings ??= []).push({code: 'ADB_RAWPROGRAM_TEMP_RETAINED', fileName: path.basename(temporary), message: error.message}); }
      }
      return output;
    } catch (error) {
      const retainedXml = [];
      for (const owned of publishedXml) {
        try {
          await assertOwnedDirectory(); const current = await lstat(owned.filePath);
          if (current.dev !== owned.identity.dev || current.ino !== owned.identity.ino || current.isSymbolicLink()) throw new Error('XML 路径身份已变化');
          await unlink(owned.filePath);
        } catch { retainedXml.push(path.basename(owned.filePath)); }
      }
      manifest.rawprogram = rawprogramState(true, 'unavailable', {code: error.code || 'ADB_RAWPROGRAM_EXPORT_FAILED', reason: error.message, files: verifiedDependencies, retainedXml});
      abort(signal);
      if (['ADB_PARTITIONS_GPT_IDENTITY_CHANGED', 'ADB_PARTITIONS_OUTPUT_CHANGED'].includes(error.code)) throw error;
      return manifest.rawprogram;
    }
  }
  backup(options = {}) {
    this.prune(); const serial = serialValue(options.serial), plan = this.plans.get(options.planId);
    if (!plan || plan.serial !== serial || plan.snapshotHash !== options.snapshotHash) throw new Error('备份计划不存在、已过期、确认 hash 不符或设备不匹配');
    if (options.accessMode !== undefined && accessValue(options.accessMode) !== plan.accessMode) throw new Error('不能改变已确认备份计划的访问方式，请重新扫描');
    if (options.includeRawprogram !== undefined && options.includeRawprogram !== plan.includeRawprogram) throw new Error('不能改变已确认备份计划的 Rawprogram 导出选项');
    if (this.running.has(serial)) throw new Error('当前设备已有分区备份，请等待或取消后再试');
    this.plans.delete(options.planId);
    const controller = new AbortController(), signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    const promise = this.runBackup(plan, {...options, signal}).finally(() => this.running.delete(serial));
    this.running.set(serial, {controller, promise}); return promise;
  }
  async runBackup(plan, {outputDirectory, signal, onProgress, timeoutMs}) {
    let directory, manifest, assertOwnedDirectory, gptBefore;
    let rawprogram = rawprogramState(plan.includeRawprogram);
    try {
      abort(signal);
      if (typeof outputDirectory !== 'string' || !path.isAbsolute(outputDirectory) || /[\0\r\n]/.test(outputDirectory)) throw new Error('请选择绝对路径的本地备份目录');
      const root = await realpath(await requireWritableDirectory(outputDirectory)), fs = await statfs(root, {bigint: true});
      if (fs.bavail * fs.bsize < BigInt(plan.totalBytes) + 1024n * 1024n) throw new Error('电脑可用空间不足，未开始读取分区');
      await this.verify(plan, signal); abort(signal);
      if (plan.includeRawprogram) {
        try { gptBefore = await this.captureGpt(plan, signal); }
        catch (error) {
          abort(signal); if (error.code === 'ADB_PARTITIONS_GPT_IDENTITY_CHANGED') throw error;
          rawprogram = rawprogramState(true, 'unavailable', {code: error.code || 'ADB_RAWPROGRAM_GPT_UNAVAILABLE', reason: error.message});
        }
        await this.verify(plan, signal); abort(signal);
      }
      directory = await mkdtemp(path.join(root, 'ADB_Partitions_'));
      const directoryIdentity = await lstat(directory);
      assertOwnedDirectory = async () => {
        const current = await lstat(directory);
        if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== directoryIdentity.dev || current.ino !== directoryIdentity.ino || path.relative(directory, await realpath(directory)) !== '') throw new Error('备份目录发生变化，已停止输出');
      };
      manifest = {schemaVersion: 2, accessMode: plan.accessMode, backupId: randomUUID(), state: 'in-progress', complete: false, startedAt: new Date(this.now()).toISOString(),
        consistency: CONSISTENCY, sha256Meaning: 'local-output-integrity-only', notice: LIVE_NOTICE, plan: clone(plan), rawprogram,
        results: plan.partitions.map(partition => ({id: partition.id, name: partition.name, fileName: partition.fileName, expectedSize: partition.size, status: 'pending'}))};
      await writeNewJson(path.join(directory, 'manifest.started.json'), manifest);
      let completedBytes = 0;
      for (const [index, partition] of plan.partitions.entries()) {
        abort(signal); await assertOwnedDirectory(); await this.verify(plan, signal);
        const result = manifest.results[index], partialPath = path.join(directory, `${partition.fileName}.part`);
        result.status = 'reading'; result.partialFile = path.basename(partialPath);
        await this.transfer({adb: this.adb, serial: plan.serial, identity: plan.identity, partition, accessMode: plan.accessMode, destination: partialPath, signal, timeoutMs,
          onProgress: progress => { try { onProgress?.({phase: 'reading', partition: partition.name, index, count: plan.partitions.length, bytes: completedBytes + progress.bytes, totalBytes: plan.totalBytes}); } catch {} }});
        abort(signal); await assertOwnedDirectory();
        const file = await lstat(partialPath);
        if (!file.isFile() || file.isSymbolicLink() || file.size !== partition.size) throw new Error(`分区 ${partition.name} 的本地文件大小不符`);
        const verified = await hashFile(partialPath, signal);
        if (verified.size !== partition.size) throw new Error(`分区 ${partition.name} 读取校验不完整`);
        await this.verify(plan, signal); abort(signal); await assertOwnedDirectory();
        const afterHash = await lstat(partialPath);
        if (!afterHash.isFile() || afterHash.isSymbolicLink() || afterHash.dev !== file.dev || afterHash.ino !== file.ino ||
          afterHash.size !== file.size || afterHash.mtimeMs !== file.mtimeMs || afterHash.ctimeMs !== file.ctimeMs) throw new Error('本地分区文件在校验期间发生变化');
        const durable = await open(partialPath, 'r+'); try { await durable.sync(); } finally { await durable.close(); }
        await link(partialPath, path.join(directory, partition.fileName));
        Object.assign(result, {status: 'completed', published: true, size: verified.size, sha256: verified.sha256}); delete result.partialFile;
        try { await this.removePartial(partialPath); }
        catch (cleanupError) {
          result.retainedPartialFile = path.basename(partialPath);
          result.warnings = [{code: 'ADB_PARTITIONS_PARTIAL_CLEANUP_FAILED',
            message: `完整备份已发布，临时硬链接未能清理：${cleanupError.message}`, fileName: result.retainedPartialFile}];
        }
        completedBytes += verified.size;
        await writeNewJson(path.join(directory, `result-${String(index + 1).padStart(4, '0')}.json`), result);
      }
      abort(signal); await assertOwnedDirectory();
      if (plan.includeRawprogram) {
        await this.verify(plan, signal); abort(signal);
        manifest.rawprogram = await this.finishRawprogram(plan, manifest, directory, gptBefore, signal, assertOwnedDirectory);
      }
      manifest.state = 'complete'; manifest.complete = true; manifest.finishedAt = new Date(this.now()).toISOString();
      await writeNewJson(path.join(directory, 'manifest.json'), manifest);
      return {directory, accessMode: plan.accessMode, manifestPath: path.join(directory, 'manifest.json'), complete: true, results: clone(manifest.results), source: clone(plan.identity), rawprogram: clone(manifest.rawprogram), consistency: CONSISTENCY, notice: LIVE_NOTICE};
    } catch (caught) {
      const error = cancelled(caught, signal);
      if (directory && manifest) {
        manifest.state = error.code === 'ADB_PARTITIONS_CANCELLED' ? 'cancelled' : 'failed'; manifest.complete = false;
        manifest.finishedAt = new Date(this.now()).toISOString(); manifest.error = {code: error.code ?? 'ADB_PARTITIONS_FAILED', message: error.message};
        for (const result of manifest.results) if (result.status === 'reading') result.status = manifest.state === 'cancelled' ? 'cancelled' : 'incomplete';
        if (plan.includeRawprogram && manifest.rawprogram.status === 'pending') manifest.rawprogram = rawprogramState(true, 'unavailable', {code: 'ADB_RAWPROGRAM_BACKUP_INCOMPLETE', reason: '分区备份未全部完成，未发布 Rawprogram XML'});
        let manifestPath = null;
        try { await assertOwnedDirectory(); manifestPath = path.join(directory, 'manifest.json'); await writeNewJson(manifestPath, manifest); } catch { manifestPath = null; }
        error.backup = {directory, accessMode: plan.accessMode, manifestPath, complete: false, cancelled: manifest.state === 'cancelled', results: clone(manifest.results), rawprogram: clone(manifest.rawprogram), consistency: CONSISTENCY};
      }
      throw error;
    }
  }
  release({scanId, planId} = {}) {
    if (scanId) { this.scans.delete(scanId); for (const [id, plan] of this.plans) if (plan.scanId === scanId) this.plans.delete(id); }
    if (planId) this.plans.delete(planId);
  }
  async dispose() {
    this.disposed = true; this.scans.clear(); this.plans.clear();
    const jobs = [...this.running.values()]; for (const job of jobs) job.controller.abort();
    await Promise.allSettled(jobs.map(job => job.promise));
  }
}
