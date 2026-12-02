import path from 'node:path';
import os from 'node:os';
import {createHash, randomUUID} from 'node:crypto';
import {open, lstat, realpath, mkdtemp, writeFile, readFile, rm} from 'node:fs/promises';
import {startCommand} from './command-runner.mjs';
import {shellQuote} from './adb-files-service.mjs';
import {requireAdbPushSuccess} from './adb-service.mjs';
import {SparseImageService, inspectSparseImage} from './sparse-image-service.mjs';

const IDENTITY = ['deviceSerial', 'bootSerial', 'bootId', 'productDevice', 'fingerprint', 'slotSuffix', 'accessMode', 'rootUid'];
const PROTECTED = /^(?:persist(?:bak)?|ocdt|fsc|fsg|modemst[12]|frp|devinfo|xbl(?:_config)?|abl|bootloader|ptable|gpt|misc|keystore|sec|seccfg|nvram|nvdata|proinfo|protect[12]|efs|sbl[123]?|rpm|tz|hyp|keymaster|devcfg)(?:_[ab])?$/i;
const MAX_BYTES = 16 * 1024 ** 4;
const clone = value => structuredClone(value);
const digest = value => createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');
const fail = (suffix, message, cause) => Object.assign(new Error(message, cause ? {cause} : undefined), {code: `ADB_PARTITION_WRITE_${suffix}`});
const abort = signal => { if (signal?.aborted) throw Object.assign(fail('CANCELLED', '已取消后续分区操作；已经发送的操作会等待完成并校验'), {name: 'AbortError'}); };
const progress = (callback, value) => { try { callback?.(clone(value)); } catch { /* Rendering cannot interrupt a device write. */ } };
const key = (value, fields) => JSON.stringify(fields.map(field => value[field]));
const sameIdentity = (a, b) => key(a, IDENTITY) === key(b, IDENTITY);
const validKernel = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
function serialValue(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.:[\]-]{1,128}$/.test(value) || value.startsWith('-')) throw fail('INPUT', '必须明确指定有效的 ADB 目标序列号');
  return value;
}
function accessValue(value) {
  if (!['su', 'recovery'].includes(value)) throw fail('INPUT', '必须明确选择 Root 或 Recovery 分区访问方式');
  return value;
}
function identityValue(identity, accessMode) {
  if (!identity || identity.accessMode !== accessMode || String(identity.rootUid) !== '0' ||
    IDENTITY.slice(0, 6).some(field => typeof identity[field] !== 'string' || /[\x00-\x1f\x7f]/.test(identity[field])) ||
    !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(identity.bootId) ||
    ![identity.deviceSerial, identity.bootSerial].some(value => value && !/^(unknown|null)$/i.test(value)) ||
    !identity.productDevice || !identity.fingerprint || !['', 'a', 'b', '_a', '_b'].includes(identity.slotSuffix)) throw fail('IDENTITY', '设备未提供完整且可重验的 Root、产品和启动身份');
}
function partitionValue(partition) {
  if (!partition || typeof partition.id !== 'string' || !/^[a-f\d]{24}$/.test(partition.id) || !validKernel(partition.kernelName) ||
    partition.blockPath !== `/dev/block/${partition.kernelName}` || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(partition.name) ||
    !/^[a-f\d]{1,8}:[a-f\d]{1,8}$/i.test(partition.deviceNumberHex) ||
    !Number.isSafeInteger(partition.major) || !Number.isSafeInteger(partition.minor) || partition.major < 0 || partition.minor < 0 ||
    partition.deviceNumberHex.split(':').some((n, i) => parseInt(n, 16) !== [partition.major, partition.minor][i]) ||
    !/^\/sys\/devices\/[A-Za-z0-9_./:@+-]+\/block\/[A-Za-z0-9_./:@+-]+$/.test(partition.sysfsPath) ||
    partition.sysfsPath.split('/').some(n => ['.', '..'].includes(n)) || !partition.sysfsPath.endsWith(`/${partition.kernelName}`) ||
    !Number.isSafeInteger(partition.size) || partition.size <= 0 || partition.size > MAX_BYTES || partition.sectors * 512 !== partition.size ||
    !Number.isSafeInteger(partition.logicalBlockSize) || partition.logicalBlockSize < 512 || partition.logicalBlockSize > 65536 ||
    (partition.logicalBlockSize & (partition.logicalBlockSize - 1)) || partition.size % partition.logicalBlockSize ||
    !Array.isArray(partition.aliases) || !partition.aliases.length || partition.aliases.some(alias => typeof alias !== 'string' || !/^\/dev\/block\/[A-Za-z0-9_./:@+-]+\/by-name\/[A-Za-z0-9_.-]+$/.test(alias) && !/^\/dev\/block\/by-name\/[A-Za-z0-9_.-]+$/.test(alias))) {
    throw fail('GEOMETRY', '目标分区的块节点身份、容量或别名无效');
  }
}

// This closure permits an unmounted dm target whose backing nodes are only used
// by that target. A mounted/shared backing node or another holder is not idle.
function safeTopology(snapshot, partition) {
  if (snapshot.protocolVersion !== 2 || snapshot.topology?.complete !== true || partition.topologyComplete !== true ||
    !['root-shell-namespace', 'init-namespace'].every(scope => snapshot.topology.mountScopes?.includes(scope)) ||
    !Array.isArray(snapshot.topology.nodes) || !snapshot.topology.nodes.length || !/^[a-f\d]{64}$/.test(partition.topologyHash) ||
    !['root-shell-namespace', 'init-namespace'].every(scope => /^mnt:\[\d+\]$/.test(snapshot.topology.namespaces?.[scope]))) throw fail('TOPOLOGY_UNKNOWN', '没有完整的块设备及 Root/init 挂载拓扑证据');
  const nodes = new Map(snapshot.topology.nodes.map(node => [node.kernelName, node]));
  if (nodes.size !== snapshot.topology.nodes.length) throw fail('TOPOLOGY_UNKNOWN', '块设备拓扑重复');
  const closure = new Set(), visiting = new Set();
  function visit(name) {
    if (visiting.has(name)) throw fail('TOPOLOGY_UNKNOWN', '块设备依赖存在循环');
    if (closure.has(name)) return;
    const node = nodes.get(name);
    if (!node || !validKernel(name) || !Array.isArray(node.holders) || !Array.isArray(node.slaves) ||
      !Array.isArray(node.mountPoints) || !Array.isArray(node.initMountPoints) ||
      [...node.holders, ...node.slaves].some(related => !validKernel(related) || !nodes.has(related))) throw fail('TOPOLOGY_UNKNOWN', '块设备依赖或挂载证据不完整');
    visiting.add(name); for (const slave of node.slaves) visit(slave); visiting.delete(name); closure.add(name);
  }
  visit(partition.kernelName);
  const selected = nodes.get(partition.kernelName);
  if (selected.holders.length || partition.mounted || !Array.isArray(partition.mountPoints) || partition.mountPoints.length ||
    !Array.isArray(partition.relatedMounts) || partition.relatedMounts.length) throw fail('ACTIVE_TARGET', '目标或其关联设备正在挂载或被其它块设备使用');
  for (const name of closure) {
    const node = nodes.get(name);
    if (node.mountPoints.length || node.initMountPoints.length || node.holders.some(holder => !closure.has(holder)) ||
      [...nodes.values()].some(child => child.parent === name)) throw fail('ACTIVE_TARGET', '目标的底层设备正在挂载、共享或包含子分区');
    if (!Number.isSafeInteger(node.major) || !Number.isSafeInteger(node.minor) || node.major < 0 || node.minor < 0 ||
      typeof node.sysfsPath !== 'string' || !/^\/sys\/devices\/[A-Za-z0-9_./:@+-]+\/block\/[A-Za-z0-9_./:@+-]+$/.test(node.sysfsPath) ||
      node.sysfsPath.split('/').some(p => ['.', '..'].includes(p)) || !node.sysfsPath.endsWith(`/${name}`)) throw fail('TOPOLOGY_UNKNOWN', '底层节点的 sysfs 身份不完整');
    for (const slave of node.slaves) if (!nodes.get(slave).holders.includes(name)) throw fail('TOPOLOGY_UNKNOWN', '块设备 holder/slave 关系不一致');
    for (const holder of node.holders) if (!nodes.get(holder).slaves.includes(name)) throw fail('TOPOLOGY_UNKNOWN', '块设备 holder/slave 关系不一致');
  }
  if (selected.major !== partition.major || selected.minor !== partition.minor || selected.sysfsPath !== partition.sysfsPath ||
    JSON.stringify([...selected.holders].sort()) !== JSON.stringify([...partition.holders ?? []].sort()) ||
    JSON.stringify([...selected.slaves].sort()) !== JSON.stringify([...partition.slaves ?? []].sort())) throw fail('TOPOLOGY_UNKNOWN', '分区与块拓扑记录不一致');
  const ancestors = new Set();
  for (const name of closure) {
    let parent = nodes.get(name).parent;
    while (parent) {
      if (ancestors.has(parent)) break;
      const node = nodes.get(parent);
      if (!node || !validKernel(parent) || !Array.isArray(node.holders) || !Array.isArray(node.slaves) || !Array.isArray(node.mountPoints) || !Array.isArray(node.initMountPoints) ||
        !Number.isSafeInteger(node.major) || !Number.isSafeInteger(node.minor) || !/^\/sys\/devices\/[A-Za-z0-9_./:@+-]+\/block\/[A-Za-z0-9_./:@+-]+$/.test(node.sysfsPath) ||
        node.sysfsPath.split('/').some(p => ['.', '..'].includes(p)) || !node.sysfsPath.endsWith(`/${parent}`)) throw fail('TOPOLOGY_UNKNOWN', '无法确认目标的父磁盘状态');
      if (node.holders.length || node.slaves.length || node.mountPoints.length || node.initMountPoints.length) throw fail('ACTIVE_TARGET', '目标的父磁盘正在挂载或被其它块设备使用');
      ancestors.add(parent); parent = node.parent;
    }
  }
  return [...new Set([...closure, ...ancestors])].sort().map(name => ({...clone(nodes.get(name)), guardOnly: !closure.has(name)}));
}
const targetKey = item => key(item.partition, ['id', 'name', 'aliases', 'blockPath', 'deviceNumberHex', 'major', 'minor', 'sysfsPath', 'sectors', 'size', 'logicalBlockSize', 'topologyHash']) + JSON.stringify(item.topology);

async function imageInfo(filename, signal, {rawBytes = false, maxSize = MAX_BYTES} = {}) {
  abort(signal);
  if (typeof filename !== 'string' || !path.isAbsolute(filename) || /[\0\r\n]/.test(filename)) throw fail('IMAGE', '请选择 raw 镜像的绝对文件路径');
  const source = await lstat(filename);
  if (!source.isFile() || source.isSymbolicLink()) throw fail('IMAGE', '镜像必须是普通文件');
  const actualPath = await realpath(filename), handle = await open(actualPath, 'r');
  try {
    const before = await handle.stat({bigint: true});
    if (!before.isFile() || before.size < 1n || before.size > BigInt(MAX_BYTES)) throw fail('IMAGE', '镜像大小无效');
    const buffer = Buffer.alloc(1024 * 1024), hash = createHash('sha256'); let offset = 0;
    while (offset < Number(before.size)) {
      abort(signal); const {bytesRead} = await handle.read(buffer, 0, Math.min(buffer.length, Number(before.size) - offset), offset);
      if (!bytesRead) throw fail('IMAGE_CHANGED', '读取镜像时文件被截断');
      if (!offset && !rawBytes) {
        if (bytesRead >= 4 && buffer.readUInt32LE(0) === 0xed26ff3a) {
          let sparse;
          try { sparse = await inspectSparseImage({imagePath: actualPath, signal, maxExpandedSize: maxSize}); }
          catch (error) { if (error.code === 'SPARSE_IMAGE_LIMIT') throw fail('CAPACITY', 'Sparse 展开容量超出真实分区容量', error); throw error; }
          return {path: sparse.source.path, fileSize: sparse.source.fileSize, sha256: sparse.source.sha256, sourceIdentity: sparse.source.identity,
            format: sparse.format, expandedSize: sparse.expandedSize, expandedSha256: sparse.expandedSha256, chunkCounts: sparse.chunkCounts, checksums: sparse.checksums, dontCare: sparse.dontCare};
        }
        if (before.size > BigInt(maxSize)) throw fail('CAPACITY', 'raw 镜像超出真实分区容量');
        if (['1f8b', '504b0304', 'fd377a585a00', '28b52ffd', '425a68', '377abcaf271c'].some(magic => buffer.subarray(0, magic.length / 2).toString('hex') === magic)) throw fail('COMPRESSED_UNSUPPORTED', '请先解压镜像，不能直接写入压缩文件');
      }
      hash.update(buffer.subarray(0, bytesRead)); offset += bytesRead;
    }
    const after = await handle.stat({bigint: true}), current = await lstat(actualPath, {bigint: true});
    const identity = s => ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].map(k => String(s[k])).join(':');
    if (identity(before) !== identity(after) || identity(after) !== identity(current)) throw fail('IMAGE_CHANGED', '计算摘要期间镜像发生变化');
    return {path: actualPath, fileSize: Number(before.size), sha256: hash.digest('hex')};
  } finally { await handle.close(); }
}

function identityLines(identity, root = true) {
  return [root ? '[ "$(id -u)" = 0 ] || exit 71' : ':',
    `[ "$(cat /proc/sys/kernel/random/boot_id)" = ${shellQuote(identity.bootId)} ] || exit 72`,
    ...[['ro.serialno', 'deviceSerial'], ['ro.boot.serialno', 'bootSerial'], ['ro.product.device', 'productDevice'], ['ro.build.fingerprint', 'fingerprint'], ['ro.boot.slot_suffix', 'slotSuffix']].map(([property, field]) => `[ "$(getprop ${property})" = ${shellQuote(identity[field])} ] || exit 72`)];
}
const accessCommand = (script, mode) => `${mode === 'su' ? 'su' : 'sh'} -c ${shellQuote(script)}`;
function swapLines({emit = false, nodes = []} = {}) {
  const forbidden = [...new Set(nodes.map(node => `${node.major}:${node.minor}`))];
  return [
    '[ -r /proc/swaps ] || exit 76', 'swaps=$(cat /proc/swaps)', '[ -n "$swaps" ] || exit 76',
    ...(emit ? ["printf 'LSADH_SWAPS_V1\\000'"] : []),
    'printf \'%s\\n\' "$swaps" | (',
    '  read -r label type size used priority extra',
    '  [ "$label" = Filename ] && [ "$type" = Type ] && [ "$size" = Size ] && [ "$used" = Used ] && [ "$priority" = Priority ] && [ -z "$extra" ] || exit 76',
    ...(emit ? ["  printf 'H\\000'"] : []),
    '  while read -r name type size used priority extra; do',
    '    [ -n "$name" ] && [ -z "$extra" ] || exit 76',
    '    case "$name" in /dev/*) ;; *) exit 76;; esac',
    '    case "$size:$used" in *[!0-9:]*) exit 76;; esac',
    '    [ -n "$size" ] && [ -n "$used" ] && [ "$size" -gt 0 ] && [ "$used" -ge 0 ] && [ "$used" -le "$size" ] || exit 76',
    '    pri=${priority#-}; case "$pri" in ""|*[!0-9]*) exit 76;; esac',
    // Swapfiles need backing-filesystem/namespace resolution. Until that is
    // implemented they block writes; they are never silently called inactive.
    '    [ "$type" = partition ] && [ -b "$name" ] || exit 76',
    '    node=$(readlink -f "$name"); [ -b "$node" ] || exit 76',
    '    devhex=$(stat -c \'%t:%T\' "$node"); majorhex=${devhex%:*}; minorhex=${devhex#*:}',
    '    case "$majorhex:$minorhex" in *[!0-9a-fA-F:]*) exit 76;; esac',
    '    [ -n "$majorhex" ] && [ -n "$minorhex" ] || exit 76',
    '    number="$((0x$majorhex)):$((0x$minorhex))"',
    ...(forbidden.length ? [`    case "$number" in ${forbidden.join('|')}) exit 76;; esac`] : []),
    ...(emit ? ["    printf 'P\\000%s\\000%s\\000%s\\000%s\\000%s\\000%s\\000' \"$name\" \"$node\" \"$devhex\" \"$size\" \"$used\" \"$priority\""] : []),
    '  done', ...(emit ? ["  printf 'E\\000'"] : []), ')',
  ];
}

export function buildAdbPartitionSwapScript({identity}) {
  identityValue(identity, identity.accessMode);
  return ['set -e', 'set -o pipefail', 'export LC_ALL=C', ...identityLines(identity), ...swapLines({emit: true})].join('\n');
}

export function parseAdbPartitionSwaps(output, snapshot, forbiddenNodes) {
  if (typeof output !== 'string' || output.length > 1024 * 1024) throw fail('SWAP_UNKNOWN', '没有完整的活动 swap 证据');
  const values = output.split('\0');
  if (values.pop() !== '' || values.shift() !== 'LSADH_SWAPS_V1' || values.shift() !== 'H') throw fail('SWAP_UNKNOWN', '没有完整的活动 swap 证据；读取失败或 swapfile 均不能视为空闲');
  const seen = new Set(), entries = []; let ended = false;
  while (values.length) {
    const type = values.shift();
    if (type === 'E') { if (values.length) throw fail('SWAP_UNKNOWN', 'swap 结束记录后出现额外内容'); ended = true; break; }
    if (type !== 'P' || values.length < 6 || entries.length >= 4096) throw fail('SWAP_UNKNOWN', 'swap 记录不完整或含不支持的类型');
    const [source, blockPath, devhex, sizeKiB, usedKiB, priority] = values.splice(0, 6);
    if (!/^\/dev\/[A-Za-z0-9_/.-]+$/.test(source) || !/^\/dev\/(?:block\/)?[A-Za-z0-9_-]+$/.test(blockPath) ||
      source.split('/').some(part => ['.', '..'].includes(part)) || !/^[a-f\d]{1,8}:[a-f\d]{1,8}$/i.test(devhex) ||
      !/^[1-9]\d*$/.test(sizeKiB) || !/^(?:0|[1-9]\d*)$/.test(usedKiB) || !/^-?(?:0|[1-9]\d*)$/.test(priority) ||
      !Number.isSafeInteger(Number(sizeKiB)) || Number(sizeKiB) > MAX_BYTES / 1024 || Number(usedKiB) > Number(sizeKiB) || !Number.isSafeInteger(Number(priority))) throw fail('SWAP_UNKNOWN', '活动 swap 节点或数值无法验证');
    const [major, minor] = devhex.split(':').map(value => parseInt(value, 16));
    const node = snapshot.topology.nodes.find(node => node.major === major && node.minor === minor);
    if (!node || node.kernelName !== blockPath.split('/').at(-1) || seen.has(`${major}:${minor}`)) throw fail('SWAP_UNKNOWN', '活动 swap 无法关联完整块设备拓扑');
    if (forbiddenNodes.some(node => node.major === major && node.minor === minor)) throw fail('ACTIVE_SWAP', '目标、底层设备或父磁盘正在作为 swap 使用，不能写入或擦除');
    seen.add(`${major}:${minor}`); entries.push({path: source, blockPath, major, minor, sizeKiB: Number(sizeKiB), usedKiB: Number(usedKiB), priority: Number(priority)});
  }
  if (!ended) throw fail('SWAP_UNKNOWN', '活动 swap 协议未完整结束');
  return {complete: true, entries};
}
function stageLines(stage) {
  return [`[ ! -L ${shellQuote(stage.path)} ] && [ -d ${shellQuote(stage.path)} ] || exit 80`,
    `[ "$(readlink -f ${shellQuote(stage.path)})" = ${shellQuote(stage.path)} ] || exit 80`,
    `[ "$(stat -c '%d:%i' ${shellQuote(stage.path)})" = ${shellQuote(stage.inode)} ] || exit 80`,
    `[ ! -L ${shellQuote(`${stage.path}/.owner`)} ] && [ -f ${shellQuote(`${stage.path}/.owner`)} ] || exit 80`,
    `[ "$(cat ${shellQuote(`${stage.path}/.owner`)})" = ${shellQuote(stage.nonce)} ] || exit 80`];
}
function topologyLines(nodes) {
  return [
    '[ -r /proc/self/mountinfo ] && [ -r /proc/1/mountinfo ] || exit 73',
    'selfmount=$(cat /proc/self/mountinfo); initmount=$(cat /proc/1/mountinfo)',
    '[ -n "$selfmount" ] && [ -n "$initmount" ] || exit 73',
    ...nodes.flatMap(node => {
      const sys = shellQuote(node.sysfsPath), number = shellQuote(`${node.major}:${node.minor}`);
      return [`[ "$(readlink -f /sys/class/block/${node.kernelName})" = ${sys} ] || exit 73`,
        `[ "$(readlink -f /sys/dev/block/${node.major}:${node.minor})" = ${sys} ] || exit 73`,
        `[ "$(cat ${sys}/dev)" = ${number} ] || exit 73`,
        ...['holders', 'slaves'].flatMap(relation => [
          relation === 'slaves' && node.parent ? `[ -f ${sys}/partition ] || exit 73; if [ -e ${sys}/slaves ]; then [ -d ${sys}/slaves ] && [ -r ${sys}/slaves ] && [ -x ${sys}/slaves ] || exit 73; fi` : `[ -d ${sys}/${relation} ] && [ -r ${sys}/${relation} ] && [ -x ${sys}/${relation} ] || exit 73`,
          `actual=$(for n in ${sys}/${relation}/*; do [ -e "$n" ] || { [ ! -L "$n" ] || exit 73; continue; }; k=\${n##*/}; [ "$(readlink -f "$n")" = "$(readlink -f "/sys/class/block/$k")" ] || exit 73; printf '%s\\n' "$k"; done | sort)`,
          `[ "$actual" = ${shellQuote([...node[relation]].sort().join('\n'))} ] || exit 73`,
        ]),
        ...(node.guardOnly ? [] : [`for n in ${sys}/*/partition; do [ ! -e "$n" ] || exit 73; done`]),
        `busy=$(printf '%s\\n%s\\n' "$selfmount" "$initmount" | awk -v number=${number} '$3 == number {print $3}')`,
        '[ -z "$busy" ] || exit 73'];
    }),
  ];
}

/** Fixed remote program. No caller-provided shell text is accepted. */
export function buildAdbPartitionWriteScript({identity, item, stage, operationId}) {
  identityValue(identity, identity.accessMode); partitionValue(item.partition);
  if (!/^[a-f\d-]{36}$/.test(operationId) || !/^\/(?:data\/local\/tmp|tmp)\/lsadh-partition-write-[a-f\d-]{36}$/.test(stage.path) ||
    !/^[a-f\d-]{36}$/.test(stage.nonce) || !/^\d+:\d+$/.test(stage.inode) || !Number.isSafeInteger(item.bytes) || item.bytes < 1 || item.bytes > item.partition.size || !['write', 'erase'].includes(item.action)) throw fail('INPUT', '内部固定写入计划无效');
  const p = item.partition, source = `${stage.path}/${item.id}.img`, marker = `LSADH_WRITE_V1 ${operationId}`;
  if (!['root-shell-namespace', 'init-namespace'].every(scope => /^mnt:\[\d+\]$/.test(item.mountNamespaces?.[scope]))) throw fail('INPUT', '挂载命名空间确认无效');
  const namespaceLines = [`[ "$(readlink /proc/self/ns/mnt)" = ${shellQuote(item.mountNamespaces['root-shell-namespace'])} ] || exit 73`, `[ "$(readlink /proc/1/ns/mnt)" = ${shellQuote(item.mountNamespaces['init-namespace'])} ] || exit 73`];
  const lines = ['set -e', 'set -o pipefail', 'export LC_ALL=C', `printf '${marker} PRECHECK\\n'`, ...identityLines(identity), ...stageLines(stage),
    // Probe exact byte counts, non-truncation, SHA-256 and fsync on an owned file.
    `printf abcdefgh > ${shellQuote(`${stage.path}/.probe`)}`,
    `dd if=${shellQuote(`${stage.path}/.probe`)} of=${shellQuote(`${stage.path}/.probe-out`)} bs=4 count=3 iflag=count_bytes conv=notrunc,fsync`,
    `probe=$(sha256sum ${shellQuote(`${stage.path}/.probe-out`)}); [ "\${probe%% *}" = ${shellQuote(digest('abc'))} ] || exit 81`,
  ];
  if (item.action === 'write') {
    if (!item.image || item.image.fileSize !== item.bytes || !/^[a-f\d]{64}$/.test(item.image.sha256)) throw fail('INPUT', '镜像确认摘要无效');
    lines.push(`[ ! -L ${shellQuote(source)} ] && [ -f ${shellQuote(source)} ] || exit 82`, `exec 4<${shellQuote(source)}`,
      `[ -f /proc/self/fd/4 ] && [ "$(stat -Lc '%s' /proc/self/fd/4)" = '${item.bytes}' ] || exit 82`,
      `sourcehash=$(sha256sum /proc/self/fd/4); [ "\${sourcehash%% *}" = '${item.image.sha256}' ] || exit 82`,
      `expected='${item.image.sha256}'`);
  } else {
    lines.push(`zero=$(dd if=/dev/zero bs=1048576 count=${item.bytes} iflag=count_bytes | sha256sum); expected=\${zero%% *}`,
      '[ "${#expected}" = 64 ] || exit 82');
  }
  lines.push(...identityLines(identity), ...namespaceLines, ...topologyLines(item.topology), ...swapLines({nodes: item.topology}),
    `[ "$(readlink -f ${shellQuote(p.blockPath)})" = ${shellQuote(p.blockPath)} ] && [ -b ${shellQuote(p.blockPath)} ] || exit 74`,
    `exec 3<>${shellQuote(p.blockPath)}`,
    '[ -b /proc/self/fd/3 ] || exit 74',
    `[ "$(stat -Lc '%t:%T' /proc/self/fd/3)" = '${p.deviceNumberHex}' ] || exit 74`,
    `[ "$(blockdev --getsize64 /proc/self/fd/3)" = '${p.size}' ] || exit 75`,
    `[ "$(blockdev --getss /proc/self/fd/3)" = '${p.logicalBlockSize}' ] || exit 75`,
    `[ "$(cat ${shellQuote(p.sysfsPath)}/size)" = '${p.sectors}' ] || exit 75`,
    `[ "$(blockdev --getro /proc/self/fd/3)" = 0 ] || exit 75`,
    // Recheck topology after opening the pinned target fd, before the first byte.
    ...namespaceLines, ...topologyLines(item.topology), ...swapLines({nodes: item.topology}), ...identityLines(identity),
    `printf '${marker} STARTED ${item.bytes}\\n'`,
    `dd if=${item.action === 'write' ? '/proc/self/fd/4' : '/dev/zero'} of=/proc/self/fd/3 bs=1048576 count=${item.bytes} iflag=count_bytes conv=notrunc,fsync`,
    `actual=$(dd if=/proc/self/fd/3 bs=1048576 count=${item.bytes} iflag=count_bytes | sha256sum); actual=\${actual%% *}`,
    '[ "$actual" = "$expected" ] || exit 83',
    ...identityLines(identity), ...namespaceLines, ...topologyLines(item.topology), ...swapLines({nodes: item.topology}),
    `[ "$(blockdev --getsize64 /proc/self/fd/3)" = '${p.size}' ] || exit 75`,
    `printf '${marker} VERIFIED ${item.bytes} %s\\n' "$actual"`);
  return lines.join('\n');
}

/** Tracked child with no abort handler and no kill timeout for target mutations. */
export async function runAdbPartitionMutation(executable, args, {env} = {}) {
  return new Promise((resolve, reject) => {
    let stdout = '', stderr = '', truncated = false;
    const child = startCommand(executable, args, {env}).process;
    const collect = (current, chunk) => { const text = chunk.toString('utf8'); if (current.length + text.length > 1024 * 1024) truncated = true; return (current + text).slice(0, 1024 * 1024); };
    child.stdout.on('data', chunk => { stdout = collect(stdout, chunk); });
    child.stderr.on('data', chunk => { stderr = collect(stderr, chunk); });
    child.once('error', error => reject(Object.assign(error, {stdout, stderr})));
    child.once('close', (exitCode, terminationSignal) => resolve({exitCode, terminationSignal, stdout, stderr, truncated}));
  });
}

export class AdbPartitionWriteService {
  constructor({adb, partitions, runner = runAdbPartitionMutation, now = Date.now, ttlMs = 5 * 60_000, temporaryRoot = os.tmpdir()} = {}) {
    if (!adb?.execute || !partitions?.readSnapshot || typeof runner !== 'function' || !Number.isSafeInteger(ttlMs) || ttlMs < 1) throw fail('INPUT', '写入服务需要真实 ADB、分区扫描服务与有效期限');
    this.adb = adb; this.partitions = partitions; this.runner = runner; this.now = now; this.ttlMs = ttlMs; this.temporaryRoot = temporaryRoot;
    this.inspections = new Map(); this.running = new Map(); this.disposed = false;
  }
  async inspect({serial, accessMode, items, partitionId, imagePath, action = 'write', unprotectedPartitionIds = [], signal, onProgress} = {}) {
    serialValue(serial); accessValue(accessMode); abort(signal);
    if (this.disposed) throw fail('STOPPED', '分区写入服务已停止');
    const selected = items ?? [{partitionId, imagePath, action}];
    if (!Array.isArray(selected) || !selected.length || selected.length > 128 || selected.some(item => !item || !/^[a-f\d]{24}$/.test(item.partitionId) || !['write', 'erase'].includes(item.action) || item.action === 'erase' && item.imagePath !== undefined) ||
      new Set(selected.map(item => item.partitionId)).size !== selected.length || !Array.isArray(unprotectedPartitionIds) || new Set(unprotectedPartitionIds).size !== unprotectedPartitionIds.length || unprotectedPartitionIds.some(id => !selected.some(item => item.partitionId === id))) throw fail('INPUT', '分区计划必须逐项明确操作，同一分区不能重复，解除保护必须指向所选分区');
    progress(onProgress, {phase: 'inspecting', serial, accessMode});
    const snapshot = await this.partitions.readSnapshot(serial, signal, {accessMode}); abort(signal);
    identityValue(snapshot.identity, accessMode);
    const diagnostics = [], prepared = [];
    for (const request of selected) {
      const partition = snapshot.partitions.find(partition => partition.id === request.partitionId);
      partitionValue(partition);
      const topology = safeTopology(snapshot, partition);
      const names = [partition.name, ...partition.aliases.map(alias => alias.split('/').at(-1))];
      const protectionReasons = [...new Set(names.filter(name => PROTECTED.test(name)))].map(name => `重要设备数据或启动链分区：${name}`);
      const protectedItem = protectionReasons.length > 0;
      if (protectedItem && !unprotectedPartitionIds.includes(partition.id)) diagnostics.push({severity: 'error', code: 'ADB_PARTITION_WRITE_PROTECTED', partitionId: partition.id, message: `${partition.name} 默认受保护，请明确解除该分区的保护后重新预检`});
      const image = request.action === 'write' ? await imageInfo(request.imagePath, signal, {maxSize: partition.size}) : undefined;
      const bytes = image?.expandedSize ?? image?.fileSize ?? partition.size;
      if (bytes > partition.size) throw fail('CAPACITY', `${partition.name} 镜像超出真实分区容量`);
      prepared.push({id: partition.id, action: request.action, partition: clone(partition), ...(image ? {image} : {}), bytes, protected: protectedItem, protectionReasons, topology, mountNamespaces: clone(snapshot.topology.namespaces)});
    }
    // Two selected dm layers/backing nodes must never overlap in a single plan.
    const used = new Set();
    for (const item of prepared) for (const node of item.topology.filter(node => !node.guardOnly)) { if (used.has(node.kernelName)) throw fail('OVERLAPPING_TARGETS', '计划中的目标共享底层块设备，不能在同一计划中写入'); used.add(node.kernelName); }
    const swapEvidence = await this.readSwaps({serial, accessMode, identity: snapshot.identity}, snapshot, prepared.flatMap(item => item.topology), signal);
    const inspectionId = randomUUID(), createdAt = this.now();
    const result = {inspectionId, serial, accessMode, identity: clone(snapshot.identity), items: prepared, swapEvidence, diagnostics, canExecute: !diagnostics.length, createdAt, expiresAt: createdAt + this.ttlMs,
      verification: 'fsync-and-sha256-readback', eraseMeaning: 'zero-fill-entire-partition-not-format-or-secure-erase'};
    result.inspectionHash = digest(result);
    for (const [id, record] of this.inspections) if (record.expiresAt <= createdAt) this.inspections.delete(id);
    if (this.inspections.size >= 64) this.inspections.delete(this.inspections.keys().next().value);
    this.inspections.set(inspectionId, clone(result));
    return clone(result);
  }
  release({inspectionId} = {}) { return this.inspections.delete(inspectionId); }
  async fresh(plan, signal) {
    const snapshot = await this.partitions.readSnapshot(plan.serial, signal, {accessMode: plan.accessMode});
    identityValue(snapshot.identity, plan.accessMode);
    if (!sameIdentity(plan.identity, snapshot.identity)) throw fail('IDENTITY_CHANGED', '设备身份、启动或访问方式已变化，已停止分区写入');
    for (const item of plan.items) {
      const partition = snapshot.partitions.find(partition => partition.id === item.id); partitionValue(partition);
      const topology = safeTopology(snapshot, partition);
      if (targetKey(item) !== targetKey({partition, topology})) throw fail('TARGET_CHANGED', `${item.partition.name} 的真实节点、容量或拓扑已变化`);
    }
    await this.readSwaps(plan, snapshot, plan.items.flatMap(item => item.topology), signal);
    return snapshot;
  }
  async readSwaps(plan, snapshot, nodes, signal) {
    try { return parseAdbPartitionSwaps(await this.shell(plan, buildAdbPartitionSwapScript({identity: plan.identity}), {signal}), snapshot, nodes); }
    catch (error) { abort(signal); if (error.code?.startsWith('ADB_PARTITION_WRITE_')) throw error; throw fail('SWAP_UNKNOWN', '无法完整确认活动 swap；设备含 swapfile、读取失败或格式未知时不能写入', error); }
  }
  async checkImage(item, signal) {
    if (!item.image) return;
    const current = await imageInfo(item.image.path, signal, {maxSize: item.partition.size});
    if (JSON.stringify(current) !== JSON.stringify(item.image)) throw fail('IMAGE_CHANGED', `${item.partition.name} 的源镜像与确认时不同`);
  }
  async shell(plan, script, {signal, root = true} = {}) {
    const result = await this.adb.execute(['-s', plan.serial, 'exec-out', accessCommand(script, root ? plan.accessMode : 'recovery')], {signal, timeoutMs: 120_000});
    if (result?.exitCode !== 0 || result.terminationSignal) throw fail('REMOTE_CHECK', '设备未完成固定预检查');
    return result.stdout;
  }
  async createStage(plan, signal) {
    const nonce = randomUUID(), directory = `${plan.accessMode === 'su' ? '/data/local/tmp' : '/tmp'}/lsadh-partition-write-${nonce}`;
    const script = ['set -e', 'umask 077', ...identityLines(plan.identity, plan.accessMode === 'recovery'),
      `[ "$(readlink -f ${shellQuote(path.posix.dirname(directory))})" = ${shellQuote(path.posix.dirname(directory))} ] || exit 80`,
      `mkdir ${shellQuote(directory)}`, `printf '%s' '${nonce}' > '${directory}/.owner'`,
      `printf 'LSADH_STAGE_V1 ${nonce} %s\\n' "$(stat -c '%d:%i' '${directory}')"`].join('\n');
    try {
      const output = await this.shell(plan, script, {signal, root: false});
      const match = new RegExp(`^LSADH_STAGE_V1 ${nonce} (\\d+:\\d+)\\r?\\n$`).exec(output);
      if (!match) throw fail('STAGING', '暂存目录没有返回完整的本次所有权证据');
      return {path: directory, nonce, inode: match[1]};
    } catch (error) { error.stagingDirectory = directory; throw error; }
  }
  async cleanStage(plan, stage) {
    if (!stage) return {status: 'not-created'};
    try {
      // Do not revalidate target topology here: it may legitimately have become
      // active. Cleanup only needs the ORIGINAL device and owned directory.
      const current = await this.partitions.readSnapshot(plan.serial, undefined, {accessMode: plan.accessMode});
      identityValue(current.identity, plan.accessMode);
      if (!sameIdentity(plan.identity, current.identity)) throw fail('IDENTITY_CHANGED', '原设备身份变化');
      const files = [...plan.items.filter(item => item.image).map(item => `${stage.path}/${item.id}.img`), `${stage.path}/.probe`, `${stage.path}/.probe-out`];
      const script = ['set -e', ...identityLines(plan.identity), ...stageLines(stage),
        `rm -f ${files.map(shellQuote).join(' ')}`, `rm -f ${shellQuote(`${stage.path}/.owner`)}`, `rmdir ${shellQuote(stage.path)}`, "printf 'LSADH_CLEANED_V1\\n'"].join('\n');
      const output = await this.shell(plan, script);
      if (output.trim() !== 'LSADH_CLEANED_V1') throw fail('CLEANUP', '未收到清理完成证据');
      return {status: 'cleaned'};
    } catch (error) { return {status: 'deferred', directory: stage.path, reason: error.message}; }
  }
  async createHostStage() {
    const parent = await realpath(this.temporaryRoot), directory = await mkdtemp(path.join(parent, 'lsadh-partition-raw-'));
    const info = await lstat(directory), nonce = randomUUID();
    const owned = {directory, parent, dev: info.dev, ino: info.ino, nonce};
    try { await writeFile(path.join(directory, '.owner'), nonce, {flag: 'wx'}); }
    catch (error) { error.hostStage = owned; throw error; }
    return owned;
  }
  async cleanHostStage(owned) {
    if (!owned) return {status: 'not-created'};
    try {
      const relative = path.relative(owned.parent, owned.directory), info = await lstat(owned.directory);
      if (!relative.startsWith('lsadh-partition-raw-') || relative.includes(path.sep) || path.isAbsolute(relative) || !info.isDirectory() || info.isSymbolicLink() ||
        info.dev !== owned.dev || info.ino !== owned.ino || await realpath(owned.directory) !== owned.directory || await readFile(path.join(owned.directory, '.owner'), 'utf8') !== owned.nonce) throw new Error('本次主机临时目录所有权已变化');
      await rm(owned.directory, {recursive: true, force: true}); return {status: 'cleaned'};
    } catch (error) { return {status: 'deferred', directory: owned.directory, reason: error.message}; }
  }
  async execute({serial, accessMode, inspectionId, inspectionHash, confirmed, signal, onProgress} = {}) {
    serialValue(serial); accessValue(accessMode);
    const plan = this.inspections.get(inspectionId);
    if (this.disposed || !plan || plan.expiresAt <= this.now()) throw fail('TOKEN', '预检不存在、已消费或已过期，请重新预检');
    if (confirmed !== true || serial !== plan.serial || accessMode !== plan.accessMode || inspectionHash !== plan.inspectionHash || !plan.canExecute) throw fail('CONFIRMATION', '执行必须匹配预检的设备、访问方式、摘要和明确确认');
    if (this.running.has(serial)) throw fail('BUSY', '该设备已有分区操作正在进行');
    this.inspections.delete(inspectionId);
    const result = {inspectionId, inspectionHash, serial, accessMode, status: 'running', cancelled: false, completed: 0, total: plan.items.length, results: plan.items.map(item => ({id: item.id, partitionId: item.id, partition: clone(item.partition), action: item.action, bytes: item.bytes, status: 'skipped', commandSent: false, writeStarted: false, verified: false})), cleanup: {status: 'not-created'}, hostCleanup: {status: 'not-created'}};
    let stage, hostStage, caught, currentIndex = 0, inMutation = false; const expandedImages = new Map();
    const abortListener = () => { if (inMutation) progress(onProgress, {phase: 'waiting-for-current-step', serial, inspectionId, index: currentIndex}); };
    signal?.addEventListener('abort', abortListener);
    const running = (async () => {
      try {
        abort(signal); await this.fresh(plan, signal);
        for (const item of plan.items) await this.checkImage(item, signal);
        // Complete every sparse expansion before creating device staging or
        // sending any target mutation. Never give dd an Android sparse file.
        for (const item of plan.items.filter(item => item.image?.format === 'android-sparse')) {
          abort(signal); hostStage ??= await this.createHostStage();
          const sparseService = new SparseImageService();
          try {
            const sparse = await sparseService.inspect({imagePath: item.image.path, signal, onProgress: data => progress(onProgress, {...data, phase: 'expanding-sparse', serial, inspectionId, partitionId: item.id})});
            if (sparse.source.sha256 !== item.image.sha256 || sparse.source.fileSize !== item.image.fileSize || JSON.stringify(sparse.source.identity) !== JSON.stringify(item.image.sourceIdentity) || sparse.expandedSha256 !== item.image.expandedSha256 || sparse.expandedSize !== item.bytes) throw fail('IMAGE_CHANGED', '源 Sparse 镜像与已确认的展开摘要不同');
            const expanded = await sparseService.expand({inspectionId: sparse.inspectionId, inspectionHash: sparse.inspectionHash, outputDirectory: hostStage.directory, signal, onProgress: data => progress(onProgress, {...data, phase: 'expanding-sparse', serial, inspectionId, partitionId: item.id})});
            const raw = await imageInfo(expanded.imagePath, signal, {rawBytes: true});
            if (raw.fileSize !== item.bytes || raw.sha256 !== item.image.expandedSha256) throw fail('IMAGE_CHANGED', '展开 raw 文件与确认摘要不同');
            expandedImages.set(item.id, raw);
          } finally { await sparseService.dispose(); }
        }
        abort(signal); stage = await this.createStage(plan, signal);
        for (let index = 0; index < plan.items.length; index++) {
          currentIndex = index; const item = plan.items[index], row = result.results[index];
          abort(signal); await this.fresh(plan, signal); await this.checkImage(item, signal); abort(signal);
          const rawImage = expandedImages.get(item.id) ?? item.image;
          const checkRaw = async () => {
            if (!expandedImages.has(item.id)) return;
            if (JSON.stringify(await imageInfo(rawImage.path, signal, {rawBytes: true})) !== JSON.stringify(rawImage)) throw fail('IMAGE_CHANGED', '本机展开后的 raw 镜像发生变化');
          };
          await checkRaw();
          if (item.image) {
            progress(onProgress, {phase: 'staging', serial, inspectionId, index, partitionId: item.id});
            const pushed = await this.adb.execute(['-s', serial, 'push', rawImage.path, `${stage.path}/${item.id}.img`], {signal, timeoutMs: 60 * 60_000});
            if (pushed?.exitCode !== 0 || pushed.terminationSignal || pushed.commandFailureDetected) throw fail('STAGING', 'ADB 未完整推送源镜像');
            requireAdbPushSuccess(pushed);
            await this.checkImage(item, signal); await checkRaw();
          }
          await this.fresh(plan, signal); await this.checkImage(item, signal); await checkRaw(); abort(signal);
          const operationId = randomUUID(), script = buildAdbPartitionWriteScript({identity: plan.identity, item: {...item, image: rawImage}, stage, operationId});
          const runtime = await this.adb.getRuntimeDirectory?.(); abort(signal);
          progress(onProgress, {phase: item.action === 'write' ? 'writing' : 'zeroing', serial, inspectionId, index, partitionId: item.id, plannedBytes: item.bytes});
          abort(signal); row.commandSent = true; row.status = 'uncertain'; inMutation = true;
          let response;
          try { response = await this.runner(this.adb.executable, ['-s', serial, 'exec-out', accessCommand(script, accessMode)], {mutation: true, ...(runtime ? {env: {TMPDIR: runtime, TMP: runtime, TEMP: runtime}} : {})}); }
          catch (error) { response = {exitCode: null, stdout: error.stdout ?? '', stderr: error.stderr ?? '', transportError: error}; }
          finally { inMutation = false; }
          const marker = `LSADH_WRITE_V1 ${operationId}`, lines = String(response.stdout ?? '').trim().split(/\r?\n/);
          row.writeStarted = lines.includes(`${marker} STARTED ${item.bytes}`);
          const verified = lines.at(-1)?.match(new RegExp(`^${marker} VERIFIED ${item.bytes} ([a-f0-9]{64})$`));
          if (response.exitCode !== 0 || response.terminationSignal || response.commandFailureDetected || response.truncated || !row.writeStarted || !verified || rawImage && verified[1] !== rawImage.sha256 ||
            lines.length !== 3 || lines[0] !== `${marker} PRECHECK`) {
            if (!row.writeStarted && Number.isInteger(response.exitCode) && response.exitCode >= 71 && response.exitCode <= 82 && lines.length === 1 && lines[0] === `${marker} PRECHECK`) row.status = 'failed';
            else if (!row.writeStarted) row.writeStarted = null;
            throw fail('VERIFY_FAILED', `分区 ${item.partition.name} 未返回完整写入和读回校验证据；${row.status === 'uncertain' ? '写入状态不确定' : '设备在写入前拒绝操作'}`, response.transportError);
          }
          row.status = 'success'; row.verified = true; row.sha256 = verified[1]; result.completed++;
          progress(onProgress, {phase: 'step-complete', serial, inspectionId, index, completed: result.completed, total: result.total, result: row});
        }
        result.status = 'success';
      } catch (error) {
        hostStage ??= error.hostStage;
        caught = error.code?.startsWith('ADB_PARTITION_WRITE_') ? error : Object.assign(fail(signal?.aborted && !inMutation ? 'CANCELLED' : 'FAILED', error.message, error), {stagingDirectory: error.stagingDirectory});
        result.status = caught.code === 'ADB_PARTITION_WRITE_CANCELLED' ? 'cancelled' : 'failed';
        result.cancelled = result.status === 'cancelled';
        const row = result.results[currentIndex]; if (row && row.status !== 'success') row.error = {code: caught.code, message: caught.message};
      } finally {
        signal?.removeEventListener('abort', abortListener);
        result.cleanup = !stage && caught?.stagingDirectory ? {status: 'deferred', directory: caught.stagingDirectory, reason: '暂存创建未返回完整所有权证据，不能安全自动清理'} : await this.cleanStage(plan, stage);
        result.hostCleanup = await this.cleanHostStage(hostStage);
      }
      if (caught) { caught.writeResult = clone(result); throw caught; }
      return clone(result);
    })();
    this.running.set(serial, running);
    try { return await running; } finally { this.running.delete(serial); }
  }
  async dispose() { this.disposed = true; this.inspections.clear(); await Promise.allSettled(this.running.values()); }
}
