import path from 'node:path';
import {createHash} from 'node:crypto';
import {lstat, open, realpath} from 'node:fs/promises';

const MAX_BYTES = 16 * 1024 ** 4, MAX_DEFINITION = 4 * 1024 ** 2;
const fail = (suffix, message) => Object.assign(new Error(message), {code: `SUPER_DEFINITION_${suffix}`});
const abort = signal => { if (signal?.aborted) throw Object.assign(fail('CANCELLED', '已取消 Super 定义读取'), {name: 'AbortError'}); };
const identity = info => Object.fromEntries(['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].map(key => [key, String(info[key])]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const inside = (root, file) => { const relative = path.relative(root, file); return relative === '' || !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`); };
const absolute = value => { if (typeof value !== 'string' || !path.isAbsolute(value) || /[\0\r\n]/.test(value)) throw fail('PATH_INVALID', '请选择明确的定义文件和固件根目录绝对路径'); return path.resolve(value); };
const progress = (callback, value) => { try { callback?.(structuredClone(value)); } catch {} };

// JSON.parse alone silently accepts duplicate keys. This bounded syntax pass
// keeps object keys unique before any definition can influence layout.
function parseJson(text) {
  let cursor = 0;
  const bad = () => { throw fail('JSON_INVALID', `JSON 结构、重复字段或数值无效（位置 ${cursor}）`); };
  const space = () => { while (/\s/.test(text[cursor] ?? '') && cursor < text.length) { if (!/[ \t\r\n]/.test(text[cursor])) bad(); cursor++; } };
  const string = () => {
    const start = cursor++;
    while (cursor < text.length) {
      const char = text[cursor++];
      if (char === '\\') { cursor++; continue; }
      if (char === '"') { try { return JSON.parse(text.slice(start, cursor)); } catch { bad(); } }
    }
    bad();
  };
  const value = depth => {
    if (depth > 32) bad(); space();
    if (text[cursor] === '"') return string();
    if (text[cursor] === '{') {
      cursor++; space(); const result = Object.create(null), keys = new Set();
      if (text[cursor] === '}') { cursor++; return result; }
      while (cursor < text.length) {
        space(); if (text[cursor] !== '"') bad(); const key = string();
        if (keys.has(key)) bad(); keys.add(key); space(); if (text[cursor++] !== ':') bad();
        result[key] = value(depth + 1); space(); const separator = text[cursor++];
        if (separator === '}') return result; if (separator !== ',') bad();
      }
      bad();
    }
    if (text[cursor] === '[') {
      cursor++; space(); const result = [];
      if (text[cursor] === ']') { cursor++; return result; }
      while (cursor < text.length) {
        if (result.length >= 4096) bad(); result.push(value(depth + 1)); space(); const separator = text[cursor++];
        if (separator === ']') return result; if (separator !== ',') bad();
      }
      bad();
    }
    for (const [literal, parsed] of [['true', true], ['false', false], ['null', null]]) if (text.startsWith(literal, cursor)) { cursor += literal.length; return parsed; }
    const token = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(cursor));
    if (!token || !/^(?:0|[1-9]\d*)$/.test(token[0])) bad(); cursor += token[0].length; const result = Number(token[0]); if (!Number.isSafeInteger(result)) bad(); return result;
  };
  const result = value(0); space(); if (cursor !== text.length) bad(); return result;
}

function object(value, fields, location) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('SCHEMA_INVALID', `${location} 必须为对象`);
  const unknown = Object.keys(value).filter(key => !fields.includes(key));
  if (unknown.length) throw fail('FIELD_UNSUPPORTED', `${location} 含不支持的字段：${unknown.join('、')}`);
  return value;
}
function list(value, location, {optional = false} = {}) {
  if (value === undefined && optional) return [];
  if (!Array.isArray(value) || value.length > 2048) throw fail('SCHEMA_INVALID', `${location} 必须为最多 2048 项的数组`);
  return value;
}
function numeric(value, location, {fallback, maximum = MAX_BYTES, positive = false} = {}) {
  if (value === undefined && fallback !== undefined) return fallback;
  let parsed;
  if (typeof value === 'number') { if (!Number.isSafeInteger(value)) throw fail('NUMBER_INVALID', `${location} 必须为精确整数`); parsed = BigInt(value); }
  else if (typeof value === 'string') {
    const text = value.trim();
    // Decimal commas use groups of three; underscores separate nonempty digit
    // groups. Mixing conventions, signs and unit suffixes are not accepted.
    if (!/^(?:\d+|[1-9]\d{0,2}(?:,\d{3})+|\d+(?:_\d+)+|0[xX][0-9a-fA-F]+(?:_[0-9a-fA-F]+)*)$/.test(text)) throw fail('NUMBER_INVALID', `${location} 数字格式无效`);
    parsed = BigInt(text.replace(/[,_]/g, ''));
  } else throw fail('NUMBER_INVALID', `${location} 缺失或不是数字`);
  if (parsed < (positive ? 1n : 0n) || parsed > BigInt(maximum)) throw fail('NUMBER_INVALID', `${location} 超出支持范围`);
  return Number(parsed);
}
function name(value, location, fallback) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,35}$/.test(value)) throw fail('NAME_INVALID', `${location} 必须为 1–36 字节的明确 ASCII 名称`);
  return value;
}
function unique(records, location) {
  const seen = new Set();
  for (const item of records) { const key = item.name.toLowerCase(); if (seen.has(key)) throw fail('DUPLICATE_NAME', `${location} 名称重复或仅大小写不同：${item.name}`); seen.add(key); }
}
function declaredPath(value, location) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.trim() !== value || /[\0-\x1f<>:"|?*]/.test(value)) throw fail('PATH_INVALID', `${location} 路径格式无效`);
  const normalized = value.replace(/\\/g, '/');
  if (normalized.startsWith('/') || path.win32.isAbsolute(value) || normalized.split('/').some(part => !part || part === '.' || part === '..' || /[ .]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw fail('PATH_INVALID', `${location} 必须是根目录内无跳级的相对路径`);
  return normalized;
}
async function safePath(root, file, kind, {missing = false} = {}) {
  if (!inside(root, file)) throw fail('PATH_OUTSIDE', '定义或镜像路径超出明确选择的固件根目录');
  const parts = path.relative(root, file).split(path.sep).filter(Boolean); let cursor = root;
  for (let index = 0; index < parts.length; index++) {
    cursor = path.join(cursor, parts[index]); let info;
    try { info = await lstat(cursor, {bigint: true}); } catch (error) { if (missing && error.code === 'ENOENT') return null; throw error; }
    if (info.isSymbolicLink() || index < parts.length - 1 && !info.isDirectory()) throw fail('UNSAFE_PATH', `路径含链接或非目录组件：${cursor}`);
    if (index === parts.length - 1 && !(kind === 'file' ? info.isFile() : info.isDirectory())) throw fail('UNSAFE_PATH', `路径不是普通${kind === 'file' ? '文件' : '目录'}：${cursor}`);
  }
  if (!samePath(await realpath(file), file)) throw fail('UNSAFE_PATH', `路径包含重解析或名称不一致：${file}`);
  return lstat(file, {bigint: true});
}
async function sourceSnapshot(file, root, signal) {
  const before = await safePath(root, file, 'file');
  file = await realpath(file);
  if (before.size < 1n || before.size > BigInt(MAX_DEFINITION)) throw fail('SIZE_INVALID', '定义文件必须非空且不超过 4 MiB');
  const handle = await open(file, 'r');
  try {
    if (!same(identity(before), identity(await handle.stat({bigint: true})))) throw fail('SOURCE_CHANGED', '定义文件在打开前变化');
    abort(signal); const bytes = await handle.readFile(); abort(signal);
    if (bytes.length !== Number(before.size) || !same(identity(before), identity(await handle.stat({bigint: true}))) || !same(identity(before), identity(await safePath(root, file, 'file')))) throw fail('SOURCE_CHANGED', '定义文件读取期间变化');
    let text; try { text = new TextDecoder('utf-8', {fatal: true}).decode(bytes); } catch { throw fail('JSON_INVALID', '定义文件必须为有效 UTF-8 JSON'); }
    return {source: {path: file, fileSize: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), identity: identity(before)}, text};
  } finally { await handle.close(); }
}
async function resolveImage({root, definitionPath, partition, row, signal}) {
  const requested = partition.path, directory = path.dirname(definitionPath), packageRoot = path.basename(directory).toLowerCase() === 'meta' ? path.dirname(directory) : directory;
  const filename = requested ? path.posix.basename(requested) : `${partition.name}.img`, candidates = new Map();
  const add = (base, relative, rule) => {
    const file = path.resolve(base, ...relative.split('/'));
    if (!inside(root, file)) throw fail('PATH_OUTSIDE', `分区 ${partition.name} 的搜索候选超出根目录`);
    if (!candidates.has(file.toLowerCase())) candidates.set(file.toLowerCase(), {path: file, rules: []});
    candidates.get(file.toLowerCase()).rules.push(rule);
  };
  if (requested) {
    add(directory, requested, 'definition-relative'); add(packageRoot, requested, 'package-relative'); add(root, requested, 'root-relative');
    if (/^images\//i.test(requested)) add(root, requested.slice(7), 'images-prefix-stripped');
  }
  add(root, filename, 'root-basename'); add(packageRoot, `IMAGES/${filename}`, 'package-images-basename'); add(packageRoot, filename, 'package-basename'); add(directory, filename, 'definition-basename');
  const matches = [];
  for (const candidate of candidates.values()) {
    abort(signal); const info = await safePath(root, candidate.path, 'file', {missing: true});
    if (info) { if (info.size < 1n || info.size > BigInt(MAX_BYTES)) throw fail('IMAGE_INVALID', `非零分区 ${partition.name} 的镜像为空或过大`); matches.push({...candidate, path: await realpath(candidate.path), info}); }
  }
  if (matches.length > 1) throw Object.assign(fail('IMAGE_AMBIGUOUS', `分区 ${partition.name} 匹配到多个镜像，不能按搜索顺序任选`), {partition: partition.name, candidates: matches.map(item => item.path)});
  if (!matches.length) throw Object.assign(fail('IMAGE_MISSING', `非零动态分区 ${partition.name} 未找到实际镜像；不会创建空文件代替`), {partition: partition.name, candidates: [...candidates.values()].map(item => item.path)});
  const found = matches[0];
  return {imagePath: found.path, imageSource: {path: found.path, fileSize: Number(found.info.size), identity: identity(found.info)}, provenance: {definitionPath, row, declaredPath: requested, resolution: found.rules, searchedPaths: [...candidates.values()].map(item => item.path)}};
}

/** OPLUS super_def input adapter. Does not create images or execute any tool. */
export async function importSuperDefinition({definitionPath, rootDirectory, signal, onProgress} = {}) {
  abort(signal); const requestedRoot = absolute(rootDirectory), requestedDefinition = absolute(definitionPath), rootInfo = await lstat(requestedRoot, {bigint: true}), root = await realpath(requestedRoot);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || !samePath(root, requestedRoot)) throw fail('UNSAFE_PATH', '固件根目录必须为原路径的普通目录');
  const {source, text} = await sourceSnapshot(requestedDefinition, root, signal);
  const document = object(parseJson(text), ['super_meta', 'nv_id', 'nv_text', 'block_devices', 'groups', 'partitions'], 'super_def');
  const diagnostics = [], excluded = [], defaults = [];
  for (const field of ['nv_id', 'nv_text']) if (document[field] !== undefined && typeof document[field] !== 'string') throw fail('SCHEMA_INVALID', `${field} 必须是字符串，不能推断机型`);
  if (document.super_meta !== undefined) {
    const meta = object(document.super_meta, ['path', 'size'], 'super_meta');
    declaredPath(meta.path, 'super_meta'); numeric(meta.size, 'super_meta.size');
    diagnostics.push({severity: 'warning', code: 'SUPER_DEFINITION_VENDOR_METADATA_NOT_REUSED', message: 'super_meta 描述的厂商原布局未复用；本流程按明确的标准兼容参数重建，不能声称字节或 extent 布局与厂商原镜像相同'});
  }
  const rawDevices = list(document.block_devices, 'block_devices');
  if (rawDevices.length !== 1) throw fail('MULTI_DEVICE_UNSUPPORTED', '当前完整构造仅支持一个块设备，不能静默采用多设备定义的第一项');
  const device = object(rawDevices[0], ['name', 'size', 'alignment', 'alignment_offset', 'block_size', 'flags'], 'block_devices[0]');
  for (const field of ['name', 'alignment', 'alignment_offset', 'block_size']) if (device[field] === undefined) defaults.push(`block_devices[0].${field}`);
  const blockDevice = {name: name(device.name, '块设备名', 'super'), sizeBytes: numeric(device.size, '块设备 size', {positive: true}), alignment: numeric(device.alignment, 'alignment', {fallback: 1048576, maximum: 0xffffffff}), alignmentOffset: numeric(device.alignment_offset, 'alignment_offset', {fallback: 0, maximum: 0xffffffff}), blockSize: numeric(device.block_size, 'block_size', {fallback: 4096, maximum: 0xffffffff})};
  if (numeric(device.flags, 'block device flags', {fallback: 0, maximum: 0xffffffff}) !== 0) throw fail('FLAGS_UNSUPPORTED', '当前不支持块设备槽位标志');
  if (blockDevice.blockSize !== 4096) throw fail('BLOCK_SIZE_UNSUPPORTED', '当前构造的逻辑块大小仅支持 4096，不自动改写定义');
  if (blockDevice.sizeBytes % 4096 || blockDevice.alignment && (blockDevice.alignment % 4096 || blockDevice.alignment > blockDevice.sizeBytes) || blockDevice.alignmentOffset % 4096 || (!blockDevice.alignment ? blockDevice.alignmentOffset !== 0 : blockDevice.alignmentOffset >= blockDevice.alignment)) throw fail('GEOMETRY_INVALID', '块设备容量、对齐或偏移不满足明确的 4096 字节几何');
  const groups = list(document.groups, 'groups', {optional: true}).map((raw, index) => {
    const group = object(raw, ['name', 'maximum_size', 'flags'], `groups[${index}]`), groupName = name(group.name, 'group.name');
    const maximumSize = numeric(group.maximum_size, 'group.maximum_size', {fallback: groupName === 'default' ? 0 : undefined});
    const flags = numeric(group.flags, 'group.flags', {fallback: 0, maximum: 0xffffffff});
    if (flags) throw fail('FLAGS_UNSUPPORTED', '当前不支持 group 槽位标志');
    if (maximumSize % 4096 || maximumSize > blockDevice.sizeBytes || groupName === 'default' && maximumSize !== 0) throw fail('GROUP_INVALID', '分组最大容量必须对齐且不超过块设备；default 组使用无限额 0');
    return {name: groupName, maximumSize, flags};
  });
  unique(groups, 'groups');
  if (!groups.some(group => group.name === 'default')) { if (groups.some(group => group.name.toLowerCase() === 'default')) throw fail('GROUP_INVALID', '内置 default 组名称必须精确小写'); groups.unshift({name: 'default', maximumSize: 0, flags: 0}); defaults.push('groups.default'); }
  const rawPartitions = list(document.partitions, 'partitions'), normalized = rawPartitions.map((raw, index) => {
    const part = object(raw, ['name', 'size', 'group_name', 'group', 'path', 'is_dynamic', 'attributes'], `partitions[${index}]`);
    const partitionName = name(part.name, 'partition.name'), sizeBytes = numeric(part.size, `${partitionName}.size`);
    if (part.is_dynamic !== undefined && typeof part.is_dynamic !== 'boolean') throw fail('SCHEMA_INVALID', 'is_dynamic 必须为布尔值，不能把无效内容默认当作 true');
    if (part.is_dynamic !== false && sizeBytes % 4096) throw fail('PARTITION_INVALID', `分区 ${partitionName} 声明容量必须 4096 对齐，不自动修改源镜像或声明`);
    const groupName = part.group_name === undefined || part.group_name === '' ? part.group === undefined || part.group === '' ? 'default' : name(part.group, 'partition.group') : name(part.group_name, 'partition.group_name');
    if (part.group_name && part.group !== undefined && part.group !== '' && part.group !== part.group_name) throw fail('GROUP_INVALID', `分区 ${partitionName} 的 group_name 与 group 冲突`);
    if (part.group_name === null || part.group === null) throw fail('GROUP_INVALID', '分组字段不可为 null');
    const attributes = numeric(part.attributes, `${partitionName}.attributes`, {fallback: 1, maximum: 0xffffffff});
    if (![0, 1].includes(attributes)) throw fail('ATTRIBUTES_UNSUPPORTED', '当前只支持普通或 readonly 动态分区属性 0/1');
    if (part.attributes === undefined) defaults.push(`partitions[${index}].attributes=readonly`);
    return {name: partitionName, sizeBytes, groupName, attributes, path: declaredPath(part.path, `${partitionName}.path`), dynamic: part.is_dynamic ?? true, row: index + 1};
  });
  unique(normalized, 'partitions');
  const partitions = [];
  for (const partition of normalized) {
    abort(signal);
    if (!partition.dynamic) { excluded.push({id: `super-definition-excluded-${partition.row}`, code: 'SUPER_DEFINITION_NON_DYNAMIC', severity: 'info', acknowledgeable: false, name: partition.name, partition: partition.name, row: partition.row, sourcePath: source.path, declaredPath: partition.path, sizeBytes: partition.sizeBytes, message: '定义明确声明 is_dynamic:false，此分区不属于本次 Super 动态分区构造范围'}); continue; }
    if (!groups.some(group => group.name === partition.groupName)) throw fail('GROUP_MISSING', `分区 ${partition.name} 引用未定义的组 ${partition.groupName}`);
    const base = {name: partition.name, sizeBytes: partition.sizeBytes, groupName: partition.groupName, attributes: partition.attributes};
    if (partition.sizeBytes === 0) {
      if (partition.path) throw fail('EMPTY_PARTITION_CONFLICT', `零长分区 ${partition.name} 仍指定镜像路径，请明确修正定义，不能忽略镜像`);
      partitions.push({...base, imagePath: null, imageSource: null, provenance: {definitionPath: source.path, row: partition.row, declaredPath: '', resolution: ['explicit-empty-partition']}});
    } else partitions.push({...base, ...await resolveImage({root, definitionPath: source.path, partition, row: partition.row, signal})});
    progress(onProgress, {phase: 'super-definition-partition', partition: partition.name, completed: partitions.length, total: normalized.filter(item => item.dynamic).length});
  }
  if (!partitions.length) throw fail('NO_DYNAMIC_PARTITIONS', '定义中没有动态分区');
  for (const group of groups) {
    const total = partitions.filter(part => part.groupName === group.name).reduce((sum, part) => sum + BigInt(part.sizeBytes), 0n);
    if (group.maximumSize && total > BigInt(group.maximumSize)) throw fail('GROUP_CAPACITY', `分组 ${group.name} 的分区声明总量超过 maximum_size`);
  }
  if (partitions.reduce((sum, part) => sum + BigInt(part.sizeBytes), 0n) > BigInt(blockDevice.sizeBytes)) throw fail('DEVICE_CAPACITY', '分区声明总量超过块设备容量；布局还需另计 metadata 和对齐保留空间');
  // Re-read the small definition, then recheck every chosen image's identity.
  // The image service is responsible for hashing and verifying full raw/sparse
  // contents against these identities before it builds an output.
  const finalSource = (await sourceSnapshot(source.path, root, signal)).source;
  if (!same(finalSource, source)) throw fail('SOURCE_CHANGED', '解析期间定义内容或身份变化');
  for (const partition of partitions.filter(item => item.imageSource)) {
    const input = normalized.find(item => item.name === partition.name);
    const resolved = await resolveImage({root, definitionPath: source.path, partition: input, row: input.row, signal});
    if (resolved.imagePath !== partition.imagePath || !same(resolved.imageSource.identity, partition.imageSource.identity)) throw fail('SOURCE_CHANGED', `解析期间镜像变化：${partition.name}`);
  }
  const finalRoot = await lstat(root, {bigint: true});
  if (!finalRoot.isDirectory() || finalRoot.isSymbolicLink() || await realpath(root) !== root || finalRoot.dev !== rootInfo.dev || finalRoot.ino !== rootInfo.ino) throw fail('SOURCE_CHANGED', '解析期间固件根目录变化');
  abort(signal);
  diagnostics.push({severity: 'info', code: 'SUPER_DEFINITION_COMPATIBILITY_DEFAULTS', message: '按 SuperMaker 兼容布局重建：metadata 最大 65536、2 槽、逻辑块 4096；分区缺省 readonly。不是复用厂商 extent 或设备兼容性证明', defaults});
  const definition = {deviceSize: blockDevice.sizeBytes, blockDevices: [blockDevice], metadataMaxSize: 65536, metadataSlotCount: 2, logicalBlockSize: 4096, alignment: blockDevice.alignment, groups, partitions};
  return {source, sourceFiles: [source], rootDirectory: root, definition, diagnostics, excluded};
}
