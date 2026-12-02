import path from 'node:path';
import {createHash} from 'node:crypto';
import {open, lstat, realpath} from 'node:fs/promises';
import {XMLValidator} from 'fast-xml-parser';

const MAX_XML_BYTES = 4 * 1024 * 1024, MAX_TOTAL_BYTES = 16 * 1024 * 1024, MAX_FILES = 128, MAX_ROWS = 2000;
const fail = (code, message) => Object.assign(new Error(message), {code});
const abort = signal => { if (signal?.aborted) throw Object.assign(fail('FASTBOOT_PLAN_CANCELLED', '已取消 Rawprogram 导入'), {name: 'AbortError'}); };
const identity = stat => Object.fromEntries(['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].map(key => [key, String(stat[key])]));
const same = (left, right) => JSON.stringify(identity(left)) === JSON.stringify(identity(right));
const inside = (root, item) => { const relative = path.relative(root, item); return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative); };
const notify = (callback, value) => { try { callback?.(structuredClone(value)); } catch { /* Progress cannot change import decisions. */ } };
const absolute = value => {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\0\r\n]/.test(value)) throw fail('RAWPROGRAM_PATH_INVALID', '请选择绝对路径');
  return path.resolve(value);
};
const validXmlCharacter = code => code === 9 || code === 10 || code === 13 || code >= 0x20 && code <= 0xd7ff || code >= 0xe000 && code <= 0xfffd || code >= 0x10000 && code <= 0x10ffff;

async function canonicalFile(filePath, root) {
  const lexical = absolute(filePath);
  if (!inside(root, lexical)) throw fail('RAWPROGRAM_PATH_OUTSIDE', '来源文件超出所选固件目录');
  const before = await lstat(lexical, {bigint: true});
  if (!before.isFile() || before.isSymbolicLink()) throw fail('RAWPROGRAM_UNSAFE_FILE', '来源必须是常规文件，不能是符号链接');
  const canonical = await realpath(lexical);
  if (!inside(root, canonical)) throw fail('RAWPROGRAM_PATH_OUTSIDE', '来源文件通过链接跳出了所选固件目录');
  const current = await lstat(canonical, {bigint: true});
  if (!same(before, current)) throw fail('RAWPROGRAM_SOURCE_CHANGED', '来源文件解析路径时发生变化');
  return {lexical, canonical, stat: current};
}

async function readSource(filePath, root, signal, onProgress) {
  abort(signal);
  const file = await canonicalFile(filePath, root), handle = await open(file.canonical, 'r');
  try {
    const before = await handle.stat({bigint: true}), size = Number(before.size);
    if (!same(file.stat, before) || !Number.isSafeInteger(size) || size < 1 || size > MAX_XML_BYTES) throw fail('RAWPROGRAM_SOURCE_INVALID', 'XML 文件为空、超过 4 MiB 或读取前发生变化');
    const bytes = Buffer.alloc(size), hash = createHash('sha256');
    for (let offset = 0; offset < size;) {
      abort(signal);
      const {bytesRead} = await handle.read(bytes, offset, Math.min(size - offset, 64 * 1024), offset);
      if (!bytesRead) throw fail('RAWPROGRAM_SOURCE_CHANGED', 'XML 读取期间被截断');
      hash.update(bytes.subarray(offset, offset + bytesRead)); offset += bytesRead;
      notify(onProgress, {phase: 'rawprogram-source', path: file.canonical, processed: offset, total: size});
    }
    abort(signal);
    const after = await handle.stat({bigint: true}), afterPath = await lstat(file.lexical, {bigint: true});
    if (!same(before, after) || !same(before, afterPath) || await realpath(file.lexical) !== file.canonical) throw fail('RAWPROGRAM_SOURCE_CHANGED', 'XML 读取期间发生变化');
    let text;
    try { text = new TextDecoder('utf-8', {fatal: true}).decode(bytes); }
    catch { throw fail('RAWPROGRAM_ENCODING_UNSUPPORTED', 'Rawprogram 必须使用有效 UTF-8 编码'); }
    return {file: {kind: 'rawprogram', path: file.canonical, fileSize: size, size, sha256: hash.digest('hex'), identity: identity(after)}, text};
  } finally { await handle.close(); }
}

function decodeAttribute(value) {
  if (value.includes('<')) throw fail('RAWPROGRAM_XML_INVALID', 'XML 属性不能包含未转义的小于号');
  // Decode only XML's five predefined escapes and literal character references;
  // DTD/entity declarations and all other entity names are never interpreted.
  return value.replace(/&([^;]*);|&/g, (whole, token) => {
    const predefined = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"};
    if (Object.hasOwn(predefined, token)) return predefined[token];
    const numeric = /^#(?:[0-9]+|x[0-9a-fA-F]+)$/.test(token || '');
    if (!numeric) throw fail('RAWPROGRAM_XML_ENTITY', '不支持自定义或未完整转义的 XML 实体');
    const code = token.startsWith('#x') ? Number.parseInt(token.slice(2), 16) : Number(token.slice(1));
    if (!Number.isSafeInteger(code) || !validXmlCharacter(code)) throw fail('RAWPROGRAM_XML_ENTITY', 'XML 字符引用无效');
    return String.fromCodePoint(code);
  });
}

function attributes(source) {
  const result = Object.create(null), seen = new Set();
  let rest = source;
  while (rest.length) {
    if (/^\s*$/.test(rest)) break;
    const match = /^\s+([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(rest);
    if (!match) throw fail('RAWPROGRAM_XML_INVALID', 'XML 属性必须使用引号且相互分隔');
    const name = match[1], key = name.toLowerCase();
    if (seen.size >= 64 || (match[2] ?? match[3]).length > 8192) throw fail('RAWPROGRAM_LIMIT', 'XML 属性数量或长度超限');
    if (name.includes(':') || key === 'xmlns') throw fail('RAWPROGRAM_XML_NAMESPACE', '不接受命名空间或带前缀的 XML 属性');
    if (seen.has(key)) throw fail('RAWPROGRAM_XML_DUPLICATE_ATTRIBUTE', 'XML 属性重复或仅大小写不同');
    seen.add(key); result[name] = decodeAttribute(match[2] ?? match[3]); rest = rest.slice(match[0].length);
  }
  return result;
}

function parseDocument(text, sourcePath) {
  for (const character of text) if (!validXmlCharacter(character.codePointAt(0))) throw fail('RAWPROGRAM_XML_INVALID', 'XML 含无效控制字符');
  if (/<!\s*(?:DOCTYPE|ENTITY)/i.test(text)) throw fail('RAWPROGRAM_XML_ENTITY', '不接受 DTD 或实体声明');
  const validation = XMLValidator.validate(text);
  if (validation !== true) throw fail('RAWPROGRAM_XML_INVALID', `XML 格式无效：${validation.err?.msg || '解析失败'}`);
  const rows = [], stack = [];
  let offset = 0, line = 1, roots = 0, product = null;
  const consume = length => { line += (text.slice(offset, offset + length).match(/\r\n|\r|\n/g) || []).length; offset += length; };
  while (offset < text.length) {
    const rest = text.slice(offset);
    if (/^\s/.test(rest)) { consume(/^\s+/.exec(rest)[0].length); continue; }
    if (rest.startsWith('<!--')) {
      const end = rest.indexOf('-->', 4);
      if (end < 0 || rest.slice(4, end).includes('--') || rest[end - 1] === '-') throw fail('RAWPROGRAM_XML_INVALID', 'XML 注释格式无效');
      consume(end + 3); continue;
    }
    if (rest.startsWith('<?')) {
      const declaration = /^<\?xml\s+([\s\S]*?)\?>/.exec(rest);
      if (offset !== 0 || !declaration) throw fail('RAWPROGRAM_XML_PROCESSING', '只允许文件开头的 XML 声明');
      const meta = attributes(` ${declaration[1]}`);
      if (meta.version !== '1.0' || !['version', 'version,encoding', 'version,standalone', 'version,encoding,standalone'].includes(Object.keys(meta).join(',')) || meta.encoding && !/^utf-8$/i.test(meta.encoding) || meta.standalone && !['yes', 'no'].includes(meta.standalone)) throw fail('RAWPROGRAM_ENCODING_UNSUPPORTED', '仅支持 XML 1.0 / UTF-8 声明');
      consume(declaration[0].length); continue;
    }
    if (rest.startsWith('<!')) throw fail('RAWPROGRAM_XML_INVALID', '不接受 CDATA 或其他 XML 声明');
    if (rest.startsWith('</')) {
      const match = /^<\/([A-Za-z_][A-Za-z0-9_.:-]*)\s*>/.exec(rest);
      if (!match || stack.pop() !== match[1]) throw fail('RAWPROGRAM_XML_INVALID', 'XML 结束标签不匹配');
      consume(match[0].length); continue;
    }
    const match = /^<([A-Za-z_][A-Za-z0-9_.:-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/.exec(rest);
    if (!match) throw fail('RAWPROGRAM_XML_INVALID', 'XML 包含文本、嵌套内容或无法解释的标签');
    const name = match[1], selfClosing = /\/\s*$/.test(match[2]), rawAttributes = selfClosing ? match[2].replace(/\/\s*$/, '') : match[2];
    if (name.includes(':')) throw fail('RAWPROGRAM_XML_NAMESPACE', '不接受带命名空间前缀的标签');
    const attrs = attributes(rawAttributes);
    if (!stack.length) {
      if (++roots !== 1 || name !== 'data') throw fail('RAWPROGRAM_XML_ROOT', 'Rawprogram 只能有一个无命名空间的 data 根元素');
      if (Object.keys(attrs).some(key => key !== 'product')) throw fail('RAWPROGRAM_XML_ROOT', 'data 根元素包含未知属性');
      product = attrs.product?.trim() || null;
      if (product && !/^[A-Za-z0-9_.-]+$/.test(product)) throw fail('RAWPROGRAM_PRODUCT_INVALID', 'XML 产品约束必须是明确的 product 字面值');
    } else {
      if (stack.length !== 1 || stack[0] !== 'data') throw fail('RAWPROGRAM_XML_NESTED', '不支持嵌套的 Rawprogram 操作');
      if (rows.length >= MAX_ROWS) throw fail('RAWPROGRAM_LIMIT', 'Rawprogram 操作超过 2000 条');
      rows.push({name, attributes: attrs, sourcePath, sourceLine: line, row: rows.length + 1});
    }
    if (!selfClosing) stack.push(name);
    consume(match[0].length);
  }
  if (stack.length || roots !== 1) throw fail('RAWPROGRAM_XML_INVALID', 'XML 根元素不完整');
  return {rows, product};
}

function integer(value, label, {minimum = 0, maximum = Number.MAX_SAFE_INTEGER} = {}) {
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value.trim())) throw fail('RAWPROGRAM_RANGE_INVALID', `${label}必须是明确的十进制整数，不计算表达式`);
  const number = Number(value.trim());
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum) throw fail('RAWPROGRAM_RANGE_INVALID', `${label}超出安全整数范围`);
  return number;
}

const allowedAttributes = new Set(['SECTOR_SIZE_IN_BYTES', 'file_sector_offset', 'filename', 'label', 'num_partition_sectors', 'physical_partition_number', 'size_in_KB', 'sparse', 'start_byte_hex', 'start_sector', 'readbackverify', 'sha256', 'sha256sum', 'md5', 'md5sum']);
function constraints(attrs) {
  if (Object.keys(attrs).some(name => !allowedAttributes.has(name))) throw fail('RAWPROGRAM_ATTRIBUTE_UNSUPPORTED', '存在不支持的 program 属性；不能忽略未知操作语义');
  const fileSectorOffset = integer(attrs.file_sector_offset ?? '0', '文件扇区偏移');
  if (fileSectorOffset !== 0) throw fail('RAWPROGRAM_SEGMENT_UNSUPPORTED', '非零文件偏移表示镜像片段，不能映射为完整 Fastboot 镜像');
  const sectorSize = integer(attrs.SECTOR_SIZE_IN_BYTES, '扇区大小', {minimum: 512, maximum: 65536});
  if ((sectorSize & (sectorSize - 1)) !== 0) throw fail('RAWPROGRAM_RANGE_INVALID', '扇区大小必须是 512 至 65536 字节之间的 2 的幂');
  const startSector = integer(attrs.start_sector, '起始扇区'), numPartitionSectors = integer(attrs.num_partition_sectors, '扇区数', {minimum: 1});
  const lun = integer(attrs.physical_partition_number, 'LUN', {maximum: 65535}), declaredBytes = numPartitionSectors * sectorSize;
  if (!Number.isSafeInteger(declaredBytes) || !Number.isSafeInteger((startSector + numPartitionSectors) * sectorSize)) throw fail('RAWPROGRAM_RANGE_INVALID', '物理范围或镜像长度超过可安全表示的整数');
  if (attrs.start_byte_hex !== undefined && (!/^0x[0-9a-f]+$/i.test(attrs.start_byte_hex.trim()) || BigInt(attrs.start_byte_hex.trim()) !== BigInt(startSector) * BigInt(sectorSize))) throw fail('RAWPROGRAM_RANGE_CONFLICT', 'start_byte_hex 与起始扇区不一致');
  if (attrs.size_in_KB !== undefined) {
    const value = attrs.size_in_KB.trim(), decimal = /^(\d+)(?:\.(\d{1,12}))?$/.exec(value);
    if (!decimal) throw fail('RAWPROGRAM_RANGE_CONFLICT', 'size_in_KB 必须是固定十进制容量');
    const scale = 10n ** BigInt(decimal[2]?.length ?? 0), numerator = BigInt(decimal[1]) * scale + BigInt(decimal[2] || '0');
    if (numerator * 1024n !== BigInt(declaredBytes) * scale) throw fail('RAWPROGRAM_RANGE_CONFLICT', 'size_in_KB 与扇区范围不一致');
  }
  let sparse = null;
  if (attrs.sparse !== undefined) {
    const value = attrs.sparse.trim().toLowerCase();
    if (!['true', 'false'].includes(value)) throw fail('RAWPROGRAM_SPARSE_INVALID', 'sparse 必须明确为 true 或 false');
    sparse = value === 'true';
  }
  if (attrs.readbackverify !== undefined && attrs.readbackverify.trim().toLowerCase() !== 'false') throw fail('RAWPROGRAM_OPERATION_UNSUPPORTED', 'Rawprogram 要求设备回读校验，Fastboot 导入不承诺此操作');
  const declaredHashes = [];
  for (const algorithm of ['sha256', 'md5']) {
    const values = [algorithm, `${algorithm}sum`].filter(key => attrs[key] !== undefined).map(key => attrs[key].trim().toLowerCase());
    if (values.some(value => !(new RegExp(`^[a-f0-9]{${algorithm === 'sha256' ? 64 : 32}}$`)).test(value)) || new Set(values).size > 1) throw fail('RAWPROGRAM_HASH_INVALID', '声明摘要无效或互相矛盾');
    if (values.length) declaredHashes.push({algorithm, value: values[0]});
  }
  return {lun, startSector, numPartitionSectors, sectorSize, fileSectorOffset, declaredBytes, sparse, declaredHashes};
}

function imageLocation(root, sourcePath, filename) {
  if (filename !== filename.trim()) throw fail('RAWPROGRAM_PATH_INVALID', '镜像路径首尾空白有歧义，不能静默改写文件名');
  if (path.isAbsolute(filename) || /^[A-Za-z]:/.test(filename) || /^[\\/]/.test(filename)) throw fail('RAWPROGRAM_PATH_OUTSIDE', '镜像只能使用固件根目录内、相对 XML 的路径，不接受绝对或驱动器路径');
  if (/[\x00-\x1f<>:"|?*%!]/.test(filename)) throw fail('RAWPROGRAM_PATH_INVALID', '镜像只能使用无变量的相对文件路径');
  const parts = filename.split(/[\\/]/);
  if (parts.some(part => !part || part !== '..' && part !== '.' && (/[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))) throw fail('RAWPROGRAM_PATH_INVALID', '镜像路径包含空片段或不安全的 Windows 文件名');
  const candidate = path.resolve(path.dirname(sourcePath), ...parts);
  if (!inside(root, candidate)) throw fail('RAWPROGRAM_PATH_OUTSIDE', '相对 XML 的镜像路径越出固件目录');
  return candidate;
}

/** Offline source conversion only. Expanded image bytes/hash checks belong to
 * FastbootPlanService; physical LUN/LBA are never emitted as Fastboot arguments. */
export async function importRawprogramSource({rawprogramPaths, rootDirectory, signal, onProgress} = {}) {
  abort(signal);
  if (!Array.isArray(rawprogramPaths) || rawprogramPaths.length < 1 || rawprogramPaths.length > MAX_FILES) throw fail('RAWPROGRAM_SOURCE_INVALID', '请选择 1 至 128 个 Rawprogram XML');
  const root = await realpath(absolute(rootDirectory));
  if (!(await lstat(root)).isDirectory()) throw fail('RAWPROGRAM_PATH_INVALID', '固件根目录不是目录');
  const sources = [], rows = [], checks = [], seen = new Set();
  let totalBytes = 0;
  for (const input of rawprogramPaths) {
    abort(signal);
    if (path.extname(absolute(input)).toLowerCase() !== '.xml') throw fail('RAWPROGRAM_SOURCE_INVALID', 'Rawprogram 来源必须是 XML 文件');
    const {file, text} = await readSource(input, root, signal, onProgress), key = file.path.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key); totalBytes += file.fileSize;
    if (totalBytes > MAX_TOTAL_BYTES) throw fail('RAWPROGRAM_LIMIT', '全部 Rawprogram XML 超过 16 MiB');
    const parsed = parseDocument(text, file.path);
    sources.push(file);
    if (parsed.product) checks.push({kind: 'product', value: parsed.product});
    for (const row of parsed.rows) rows.push({...row, id: `rawprogram-${sources.length}-${row.row}`});
    if (rows.length > MAX_ROWS) throw fail('RAWPROGRAM_LIMIT', '全部 Rawprogram 操作超过 2000 条');
  }
  // First collect every label, including missing/unsupported/segmented entries.
  // No earlier valid row can survive a later conflicting entry for its label.
  const groups = new Map(), diagnostics = [], excluded = [], steps = [];
  for (const row of rows) {
    row.label = row.attributes.label?.trim() || ''; row.filename = row.attributes.filename || '';
    if (row.label) { const key = row.label.toLowerCase(); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(row); }
  }
  const exclude = (row, code, reason, severity = 'error') => {
    const acknowledgeable = severity === 'error' && !['RAWPROGRAM_PATH_OUTSIDE', 'RAWPROGRAM_UNSAFE_FILE', 'RAWPROGRAM_SOURCE_CHANGED'].includes(code);
    const item = {id: row.id, label: row.label, partition: row.label, filename: row.filename, sourcePath: row.sourcePath, line: row.sourceLine, row: row.row, reason, message: reason, code, severity, acknowledgeable};
    excluded.push(item); diagnostics.push({...item, excludedId: row.id});
  };
  for (const row of rows) {
    abort(signal);
    const basename = row.filename.split(/[\\/]/).at(-1);
    if (row.name === 'program' && (/^(?:primarygpt|backupgpt|gpt)$/i.test(row.label) || /^gpt_(?:main|backup)/i.test(basename))) { exclude(row, 'RAWPROGRAM_GPT_EXCLUDED', 'GPT 物理条目不导入 Fastboot 分区步骤', 'info'); continue; }
    if (row.name !== 'program') { exclude(row, 'RAWPROGRAM_OPERATION_UNSUPPORTED', `不支持 ${row.name} 操作；不会转换成 Fastboot 写入或擦除`); continue; }
    let image = null, pathFailure = null;
    if (row.filename) {
      try { image = await canonicalFile(imageLocation(root, row.sourcePath, row.filename), root); }
      catch (error) { pathFailure = error; }
      // A grouped or malformed row must not conceal a known boundary failure
      // behind an acknowledgeable duplicate/range exclusion.
      if (pathFailure && ['RAWPROGRAM_PATH_OUTSIDE', 'RAWPROGRAM_UNSAFE_FILE', 'RAWPROGRAM_SOURCE_CHANGED'].includes(pathFailure.code)) { exclude(row, pathFailure.code, pathFailure.message); continue; }
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(row.label)) { exclude(row, 'RAWPROGRAM_LABEL_INVALID', '分区 label 为空或不是明确的 Fastboot 分区名'); continue; }
    if (groups.get(row.label.toLowerCase()).length !== 1) { exclude(row, 'RAWPROGRAM_LABEL_AMBIGUOUS', '所选 XML 对同一 label 存在多条记录，可能是片段或冲突，整组不导入'); continue; }
    if (!row.filename) { exclude(row, 'RAWPROGRAM_FILENAME_EMPTY', 'filename 为空，不视作完整镜像或擦除指令'); continue; }
    try {
      const range = constraints(row.attributes);
      row.range = range;
      if (pathFailure) throw pathFailure;
      if (image.stat.size <= 0n || image.stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw fail('RAWPROGRAM_IMAGE_INVALID', '镜像为空或大小超过安全整数范围');
      steps.push({id: row.id, line: row.sourceLine, action: 'flash', partition: row.label, imagePath: image.canonical,
        provenance: {sourcePath: row.sourcePath, sourceLine: row.sourceLine, row: row.row, ...range, originalAttributes: {...row.attributes}}});
    } catch (error) {
      if (error.code === 'FASTBOOT_PLAN_CANCELLED') throw error;
      exclude(row, error.code?.startsWith('RAWPROGRAM_') ? error.code : error.code === 'ENOENT' ? 'RAWPROGRAM_IMAGE_MISSING' : 'RAWPROGRAM_IMAGE_UNREADABLE', error.message);
    }
    notify(onProgress, {phase: 'rawprogram-import', processed: steps.length + excluded.length, total: rows.length});
  }
  // This is a consistency check of source declarations only, never a claim
  // that an attached Fastboot device has this LUN or GPT layout.
  const ranges = rows.filter(row => row.range).sort((a, b) => a.range.lun - b.range.lun || a.range.startSector - b.range.startSector), overlaps = new Set();
  for (let i = 0; i < ranges.length; i++) {
    for (let j = i + 1; j < ranges.length; j++) {
      const a = ranges[i], b = ranges[j];
      if (a.range.lun !== b.range.lun) break;
      const aStart = a.range.startSector * a.range.sectorSize, aEnd = aStart + a.range.declaredBytes;
      const bStart = b.range.startSector * b.range.sectorSize, bEnd = bStart + b.range.declaredBytes;
      if (aStart < bEnd && bStart < aEnd) { overlaps.add(a.id); overlaps.add(b.id); }
    }
  }
  for (let i = steps.length - 1; i >= 0; i--) {
    if (!overlaps.has(steps[i].id)) continue;
    const row = rows.find(row => row.id === steps[i].id);
    steps.splice(i, 1); exclude(row, 'RAWPROGRAM_RANGE_OVERLAP', '同一 LUN 的不同 label 声明了重叠物理字节范围，不能视为无歧义的完整映射');
  }
  abort(signal);
  // Recheck every source after all asynchronous path work, not just after its read.
  for (const file of sources) {
    abort(signal);
    const current = await canonicalFile(file.path, root);
    if (JSON.stringify(identity(current.stat)) !== JSON.stringify(file.identity) || current.canonical !== file.path) throw fail('RAWPROGRAM_SOURCE_CHANGED', '导入期间 XML 来源发生变化');
  }
  abort(signal);
  if (new Set(checks.map(check => check.value)).size > 1) diagnostics.push({severity: 'error', code: 'RAWPROGRAM_PRODUCT_CONFLICT', message: '多个 XML 声明了互相冲突的 product'});
  if (!steps.length) diagnostics.push({severity: 'error', code: 'RAWPROGRAM_NO_FLASH', message: '所选 XML 没有可导入的完整镜像条目'});
  return {kind: 'rawprogram', sourceKind: 'rawprogram', rootDirectory: root, sourceFiles: sources, steps, checks, diagnostics, excluded,
    complete: !diagnostics.some(item => item.severity === 'error'), imageChecksPending: steps.length > 0};
}
