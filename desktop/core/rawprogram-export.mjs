import {createHash} from 'node:crypto';
import {requireWindowsFilename} from './adb-files-service.mjs';
import {parseGptHeader, validateGpt} from './gpt-format.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => Object.assign(new Error(message), {code: 'ADB_RAWPROGRAM_EVIDENCE_INVALID'});
function integer(value, label, {minimum = 0} = {}) {
  if (!Number.isSafeInteger(value) || value < minimum) throw fail(`${label}必须为可安全表示的整数`);
  return value;
}
function xml(value) {
  const text = String(value);
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(text)) throw fail('XML 字段包含无效字符');
  return text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll("'", '&apos;');
}
function artifact(disk, kind) {
  const matches = disk.artifacts?.filter(item => item.kind === kind);
  if (matches?.length !== 1) throw fail('GPT 主备原始产物缺失或重复');
  const item = matches[0];
  if (!(item.bytes instanceof Uint8Array)) throw fail('GPT 产物必须来自进程内验证快照');
  const bytes = Buffer.from(item.bytes);
  if (bytes.length > 32 * 1024 ** 2 || bytes.length !== integer(item.byteLength, 'GPT 产物长度', {minimum: 1}) ||
    bytes.length !== integer(item.sectorCount, 'GPT 产物扇区数', {minimum: 1}) * disk.sectorSize ||
    !/^[a-f0-9]{64}$/.test(item.sha256) || hash(bytes) !== item.sha256) throw fail('GPT 产物长度或 SHA-256 与证据不符');
  integer(item.startLba, 'GPT 产物起始 LBA');
  return {...item, bytes};
}

function verifiedDisk(disk) {
  if (disk.status !== 'verified' || disk.gpt?.crcVerified !== true) throw fail('磁盘 GPT 未通过校验');
  if (![512, 4096].includes(disk.sectorSize) || integer(disk.totalSectors, '磁盘扇区数', {minimum: 6}) * disk.sectorSize !== integer(disk.size, '磁盘容量', {minimum: 1})) throw fail('磁盘逻辑扇区与容量不符');
  const primary = artifact(disk, 'primary'), backup = artifact(disk, 'backup');
  if (primary.startLba !== 0 || primary.bytes.length < 2 * disk.sectorSize || backup.startLba + backup.sectorCount !== disk.totalSectors) throw fail('GPT 原始产物未覆盖已确认的主备位置');
  const primaryHeader = primary.bytes.subarray(disk.sectorSize, 2 * disk.sectorSize), backupHeader = backup.bytes.subarray(-disk.sectorSize);
  const p = parseGptHeader(primaryHeader, {...disk, role: 'primary'}), b = parseGptHeader(backupHeader, {...disk, role: 'backup'});
  if (primary.sectorCount !== p.entryArrayLba + p.entryArraySectors || backup.startLba !== b.entryArrayLba) throw fail('GPT 原始产物范围与 Header 不符');
  const gpt = validateGpt({sectorSize: disk.sectorSize, totalSectors: disk.totalSectors, mbr: primary.bytes.subarray(0, disk.sectorSize), primaryHeader, backupHeader,
    primaryEntries: primary.bytes.subarray(p.entryArrayLba * disk.sectorSize, p.entryArrayLba * disk.sectorSize + p.entryArrayBytes),
    backupEntries: backup.bytes.subarray(0, b.entryArrayBytes)});
  if (JSON.stringify(gpt) !== JSON.stringify(disk.gpt)) throw fail('解析出的 GPT 与快照元数据不一致');
  return {gpt, primary, backup};
}

function lunIsProven(disk) {
  if (disk.canGenerateRawprogram !== true || !Number.isSafeInteger(disk.lun) || disk.lun < 0 || disk.lun > 65535 || disk.lunEvidence?.kind !== 'scsi-address') return false;
  const match = /^(\d+):(\d+):(\d+):(\d+)$/.exec(disk.lunEvidence.address || '');
  return Boolean(match && Number(match[4]) === disk.lun && /^\/sys\/devices\//.test(disk.lunEvidence.devicePath || '') && !disk.lunEvidence.devicePath.split('/').includes('..'));
}

// Pure export builder. All locations come from verified dev_t + parent + GPT geometry,
// and every filename comes from a completed backup row. Names never infer a LUN/LBA.
export function buildRawprogramBundle({snapshot, partitions, results}) {
  if (!snapshot || !/^[a-f0-9]{64}$/.test(snapshot.snapshotHash || '') || !Array.isArray(snapshot.disks) || !Array.isArray(partitions) || !Array.isArray(results) || !partitions.length || partitions.length !== results.length) throw fail('Rawprogram 来源快照或备份结果无效');
  if (snapshot.disks.some(disk => typeof disk.id !== 'string' || !disk.id) || new Set(snapshot.disks.map(disk => disk.id)).size !== snapshot.disks.length || new Set(snapshot.disks.map(disk => `${disk.major}:${disk.minor}`)).size !== snapshot.disks.length) throw fail('GPT 父盘身份重复或不完整');
  if (results.some(row => row.status !== 'completed' || row.published !== true) || new Set(results.map(row => row.id)).size !== results.length) throw fail('只有全部选定镜像完整发布后才可生成 Rawprogram');
  const files = [], mappings = [], excluded = [], usedDisks = new Map(), seenNames = new Set();
  const reserve = name => { requireWindowsFilename(name); const key = name.toLowerCase(); if (seenNames.has(key)) throw fail(`Rawprogram 产物文件名冲突：${name}`); seenNames.add(key); return name; };
  for (const partition of partitions) {
    const rows = results.filter(row => row.id === partition.id);
    if (rows.length !== 1) throw fail('备份分区与成功产物不能唯一对应');
    const row = rows[0]; reserve(row.fileName);
    if (row.size !== partition.size || !/^[a-f0-9]{64}$/.test(row.sha256 || '')) throw fail('备份产物缺少精确尺寸或 SHA-256');
    const matches = snapshot.disks.flatMap(disk => (disk.partitionNodes || []).filter(node => node.major === partition.major && node.minor === partition.minor).map(node => ({disk, node})));
    const exclude = (code, reason) => excluded.push({partitionId: partition.id, name: partition.name, fileName: row.fileName, code, reason});
    if (matches.length !== 1) { exclude('NO_UNIQUE_PHYSICAL_NODE', '未在物理 GPT 父盘中唯一关联此块设备；不按名称推断位置'); continue; }
    const {disk, node} = matches[0];
    if (disk.status === 'not-gpt') { exclude('NO_PHYSICAL_GPT', '此父盘没有物理 GPT'); continue; }
    if (disk.status !== 'verified' || disk.gpt?.crcVerified !== true) { exclude('GPT_UNVERIFIED', '此父盘的主备 GPT 校验未通过'); continue; }
    if (!lunIsProven(disk) || snapshot.disks.filter(other => other.lun === disk.lun && lunIsProven(other)).length !== 1) { exclude('LUN_UNVERIFIED', '没有唯一的实际 SCSI LUN 证据，不能生成 physical_partition_number'); continue; }
    if (!Number.isSafeInteger(node.gptIndex) || node.gptIndex < 1 || node.partitionNumber !== node.gptIndex || node.parentMajor !== disk.major || node.parentMinor !== disk.minor ||
      node.blockPath !== partition.blockPath || node.kernelName !== partition.kernelName || node.sysfsPath !== partition.sysfsPath || node.sysfsPath !== `${disk.sysfsPath}/${node.kernelName}` ||
      node.size !== partition.size || partition.logicalBlockSize !== disk.sectorSize) { exclude('NODE_GEOMETRY_UNVERIFIED', '块节点、父盘、GPT 序号或容量不能唯一核对'); continue; }
    let validated = usedDisks.get(disk.id);
    if (!validated) { validated = {disk, ...verifiedDisk(disk)}; usedDisks.set(disk.id, validated); }
    const entries = validated.gpt.partitions.filter(entry => entry.index === node.gptIndex);
    if (entries.length !== 1 || entries[0].firstLba * disk.sectorSize !== node.startBytes || entries[0].sectorCount * disk.sectorSize !== partition.size || entries[0].lastLba - entries[0].firstLba + 1 !== entries[0].sectorCount) {
      exclude('GPT_GEOMETRY_UNVERIFIED', '分区的真实起始字节、结束 LBA 与容量不符合 GPT'); continue;
    }
    const entry = entries[0];
    mappings.push({partitionId: partition.id, name: partition.name, fileName: row.fileName, size: row.size, sha256: row.sha256, label: entry.name,
      major: partition.major, minor: partition.minor, blockPath: partition.blockPath, parentBlockPath: disk.blockPath, parentMajor: disk.major, parentMinor: disk.minor,
      lun: disk.lun, sectorSize: disk.sectorSize, startLba: entry.firstLba, lastLba: entry.lastLba, sectorCount: entry.sectorCount, gptIndex: entry.index, uniqueGuid: entry.uniqueGuid, diskId: disk.id});
  }
  const activeDisks = [...usedDisks.values()].filter(({disk}) => mappings.some(item => item.diskId === disk.id));
  for (const {disk, primary, backup} of activeDisks) {
    for (const item of [primary, backup]) files.push({fileName: reserve(`gpt_${item.kind === 'primary' ? 'main' : 'backup'}${disk.lun}.bin`), kind: `gpt-${item.kind}`, bytes: item.bytes, sha256: item.sha256, size: item.byteLength,
      lun: disk.lun, sectorSize: disk.sectorSize, startLba: item.startLba, sectorCount: item.sectorCount, label: item.kind === 'primary' ? 'PrimaryGPT' : 'BackupGPT'});
  }
  const documents = [];
  for (const lun of [...new Set(mappings.map(item => item.lun))].sort((a, b) => a - b)) {
    const entries = [...mappings.filter(item => item.lun === lun), ...files.filter(item => item.lun === lun)].sort((a, b) => a.startLba - b.startLba);
    for (let index = 1; index < entries.length; index++) if (entries[index].startLba < entries[index - 1].startLba + entries[index - 1].sectorCount) throw fail('Rawprogram 中的实际写入范围重叠');
    const body = entries.map(item => {
      const attributes = {SECTOR_SIZE_IN_BYTES: item.sectorSize, file_sector_offset: 0, filename: item.fileName, label: item.label, num_partition_sectors: item.sectorCount,
        physical_partition_number: item.lun, size_in_KB: item.size / 1024, sparse: 'false', start_byte_hex: `0x${(BigInt(item.startLba) * BigInt(item.sectorSize)).toString(16).toUpperCase()}`, start_sector: item.startLba};
      return `  <program ${Object.entries(attributes).map(([key, value]) => `${key}="${xml(value)}"`).join(' ')} />`;
    }).join('\n');
    const bytes = Buffer.from(`<?xml version="1.0" encoding="utf-8"?>\n<data>\n${body}\n</data>\n`, 'utf8');
    documents.push({fileName: reserve(`rawprogram${lun}.xml`), kind: 'rawprogram', bytes, size: bytes.length, sha256: hash(bytes), lun});
  }
  files.push(...documents);
  const status = mappings.length ? excluded.length ? 'partial' : 'generated' : excluded.some(item => item.code === 'GPT_UNVERIFIED') ? 'unavailable' : 'not-applicable';
  const provenance = {schemaVersion: 1, source: 'verified-adb-gpt-and-completed-raw-backup', serial: snapshot.serial, accessMode: snapshot.accessMode, identity: snapshot.identity,
    gptScanId: snapshot.scanId, gptSnapshotHash: snapshot.snapshotHash, status, mappings, excluded,
    disks: activeDisks.map(({disk, gpt}) => ({id: disk.id, blockPath: disk.blockPath, major: disk.major, minor: disk.minor, size: disk.size, sectorSize: disk.sectorSize, totalSectors: disk.totalSectors, lun: disk.lun, lunEvidence: disk.lunEvidence, gpt})),
    files: [...mappings.map(item => ({fileName: item.fileName, kind: 'partition-image', size: item.size, sha256: item.sha256})), ...files.map(({bytes, ...item}) => item)],
    notice: '原始分区是活动读取；本地产物校验与 GPT 地址映射不证明时间点一致性，也不构成向任何设备写入的授权。'};
  if (documents.length) {
    const bytes = Buffer.from(JSON.stringify(provenance, null, 2) + '\n');
    files.push({fileName: reserve('rawprogram-provenance.json'), kind: 'provenance', bytes, size: bytes.length, sha256: hash(bytes)});
    const allHashes = [...mappings, ...files].map(item => `${item.sha256}  ${item.fileName}`).sort().join('\n') + '\n';
    const checksums = Buffer.from(allHashes);
    files.push({fileName: reserve('SHA256SUMS.rawprogram.txt'), kind: 'checksums', bytes: checksums, size: checksums.length, sha256: hash(checksums)});
  }
  return {requested: true, status, mappings, excluded, provenance, files, ...(status === 'unavailable' ? {code: 'ADB_RAWPROGRAM_GPT_UNVERIFIED', reason: '所选分区的物理 GPT 校验未通过，未生成 XML'} : {})};
}
