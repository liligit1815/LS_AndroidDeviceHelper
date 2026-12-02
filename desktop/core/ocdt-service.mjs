import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {open, realpath, lstat, mkdtemp, link, rm} from 'node:fs/promises';
import {requireWindowsFilename} from './adb-files-service.mjs';
import {requireWritableDirectory} from './validators.mjs';

// Observed TDCO v1 wire format, independently implemented. No device catalogue:
// a project number and an image size do not establish hardware compatibility.
export const OCDT_LAYOUTS = Object.freeze({'qcom-128k': 128 * 1024, 'mtk-8m': 8 * 1024 * 1024});
export const OCDT_VARIANTS = Object.freeze(['standard', 'fill02', 'geyixue_fill', 'preserve-config']);
const HEADER_SIZE = 16, CONFIG_SIZE = 52, OSIG_SIZE = 512;
const OSIG_OFFSETS = [0x1000, 0x2000];
const MASK = Buffer.from('geyixue', 'ascii');
const FORMAT_NOTICE = '仅确认已知 OCDT 文件结构；项目号不证明机型匹配，OSIG 签名未验签。';

function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function allByte(bytes, value) { return bytes.every(byte => byte === value); }
function swapNibbles(value) { return (value & 15) * 16 + (value >>> 4); }
function decodeConfig(bytes) { return Buffer.from(bytes).map((value, index) => swapNibbles(value) ^ MASK[index % MASK.length]); }
function encodeConfig(bytes) { return Buffer.from(bytes).map((value, index) => swapNibbles(value ^ MASK[index % MASK.length])); }
function requireBytes(value) {
  if (!Buffer.isBuffer(value)) throw new Error('OCDT 输入必须为二进制 Buffer');
  return value;
}
function abortIfRequested(signal) { signal?.throwIfAborted(); }
function cancellationError(error, signal) {
  if (error?.name !== 'AbortError' && error?.code !== 'ABORT_ERR' && !(signal?.aborted && error === signal.reason)) return error;
  const cancelled = new Error('OCDT 操作已取消', {cause: error});
  cancelled.name = 'AbortError';
  cancelled.code = 'OCDT_CANCELLED';
  return cancelled;
}

function projectNumber(value) {
  if (typeof value === 'string' && /^(?:0|[1-9]\d{0,4})$/.test(value)) value = Number(value);
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error('Project ID 必须为 1–65535 的十进制整数');
  return value;
}

function makeConfig(projectId, variant) {
  const plain = Buffer.alloc(CONFIG_SIZE);
  for (const offset of [0, 4, 8]) plain.writeUInt16LE(projectId, offset);
  if (variant === 'fill02') for (const offset of [2, 6, 10]) plain[offset] = 2;
  if (variant === 'geyixue_fill') {
    for (let index = 22; index < CONFIG_SIZE; index++) plain[index] = MASK[index % MASK.length];
  }
  return plain;
}

function configurationVariant(plain, ids, blank) {
  if (blank) return 'empty';
  if (!ids.every(id => id === ids[0])) return 'mixed_projid';
  for (const variant of ['standard', 'fill02', 'geyixue_fill']) {
    if (plain.equals(makeConfig(ids[0], variant))) return variant;
  }
  return 'custom';
}

function readOsig(image, offset, mainTdco) {
  const bytes = image.subarray(offset, offset + OSIG_SIZE);
  if (bytes.length !== OSIG_SIZE) return {offset, present: false, complete: false};
  if (allByte(bytes, 0) || allByte(bytes, 255)) return {offset, present: false, complete: true};
  if (bytes.toString('latin1', 0, 4) !== 'OSIG') {
    return {offset, present: false, complete: true, unrecognizedData: true};
  }
  const signature = bytes.subarray(0x100, 0x200);
  const hasSignature = !allByte(signature, 0) && !allByte(signature, 255);
  const md5Bytes = bytes.subarray(0x20, 0x40);
  const md5Text = md5Bytes.toString('latin1').replace(/\0+$/, '');
  // Both positions occur in reference inputs/scaffolds; inspect the marker,
  // rather than treating arbitrary nonzero bytes as a TDCO copy.
  const copyOffset = [0x40, 0x50].find(position => bytes.toString('latin1', position, position + 4) === 'TDCO');
  let copy = {present: false};
  if (copyOffset !== undefined) {
    const candidate = bytes.subarray(copyOffset, copyOffset + HEADER_SIZE + CONFIG_SIZE);
    const headerValid = candidate.readUInt16LE(4) === 1 && candidate.readUInt16LE(6) === 0 &&
      candidate.readUInt32LE(8) === HEADER_SIZE && candidate.readUInt32LE(12) === CONFIG_SIZE;
    const hasConfiguration = !allByte(candidate.subarray(HEADER_SIZE), 0) && !allByte(candidate.subarray(HEADER_SIZE), 255);
    copy = {present: true, offset: copyOffset, headerValid, hasConfiguration, matchesMain: candidate.equals(mainTdco)};
  }
  return {
    offset, present: true, complete: true, version: bytes.readUInt32LE(4),
    deviceIdHex: bytes.subarray(0x10, 0x20).toString('hex'),
    md5: /^[a-f\d]{32}$/i.test(md5Text) ? md5Text.toLowerCase() : null,
    md5RawHex: md5Bytes.toString('hex'), tdcoCopy: copy,
    signaturePresent: hasSignature, signatureStatus: hasSignature ? 'present-unverified' : 'absent',
    sha256: sha256(bytes),
  };
}

/** Read-only analysis. Malformed supported-size images return issues, never a flash authorization. */
export function analyzeOcdtBuffer(input) {
  const bytes = requireBytes(input), errors = [], warnings = [];
  const layout = Object.keys(OCDT_LAYOUTS).find(key => OCDT_LAYOUTS[key] === bytes.length) ?? null;
  const result = {
    format: 'oplus-ocdt', schemaVersion: 1, size: bytes.length, sha256: sha256(bytes), layout,
    structurallyValid: false, projectIdsNonEmpty: false, projectIdsConsistent: false,
    hardwareCompatibility: 'not-verified', notice: FORMAT_NOTICE, errors, warnings, tdco: null, osig: [],
  };
  if (!layout) errors.push({code: 'size', message: '当前只解析严格的 128 KiB 或 8 MiB OCDT 布局'});
  if (bytes.length < HEADER_SIZE) {
    errors.push({code: 'truncated-header', message: 'TDCO 文件头已截断'});
    return result;
  }
  if (bytes.toString('latin1', 0, 4) !== 'TDCO') {
    errors.push({code: 'magic', message: '文件没有 TDCO 标记，不能作为已知 OCDT 解析'});
    return result;
  }
  const version = bytes.readUInt16LE(4), flags = bytes.readUInt16LE(6);
  const configOffset = bytes.readUInt32LE(8), configLength = bytes.readUInt32LE(12);
  result.tdco = {version, flags, configOffset, configLength};
  if (version !== 1 || flags !== 0) errors.push({code: 'header-version', message: '不支持的 TDCO 版本或保留字段'});
  if (configOffset < HEADER_SIZE || configLength !== CONFIG_SIZE || configOffset > bytes.length || configLength > bytes.length - configOffset) {
    errors.push({code: 'config-range', message: 'TDCO 配置长度无效、与文件头重叠或超出文件范围'});
    return result;
  }
  if (configOffset !== HEADER_SIZE) errors.push({code: 'config-offset', message: '当前支持的 TDCO v1 配置偏移必须为 0x10'});
  const encrypted = bytes.subarray(configOffset, configOffset + configLength), plain = decodeConfig(encrypted);
  const projectIds = [0, 4, 8].map(offset => plain.readUInt16LE(offset));
  const blank = allByte(encrypted, 0) || allByte(encrypted, 255) || allByte(plain, 0);
  result.projectIdsNonEmpty = !blank && projectIds.every(id => id !== 0);
  result.projectIdsConsistent = !blank && projectIds.every(id => id === projectIds[0]);
  Object.assign(result.tdco, {
    projectIds: blank ? [0, 0, 0] : projectIds,
    configBlank: blank, variant: configurationVariant(plain, projectIds, blank),
    configurationSha256: sha256(encrypted), encryptedConfigHex: encrypted.toString('hex'),
  });
  if (!result.projectIdsNonEmpty) errors.push({code: 'empty-project', message: '配置为空或至少一个 Project ID 为零'});
  if (!blank && !result.projectIdsConsistent) warnings.push({code: 'mixed-projects', message: '三个项目号不同；只能保留已验证来源配置，不能推断所属机型'});
  if (result.tdco.variant === 'custom') warnings.push({code: 'custom-config', message: '配置不是三种标准变体；生成时需保留用户指定的原始配置'});
  result.osig = OSIG_OFFSETS.map(offset => readOsig(bytes, offset, bytes.subarray(0, HEADER_SIZE + CONFIG_SIZE)));
  for (const block of result.osig) {
    if (block.unrecognizedData) warnings.push({code: 'unknown-osig-region', message: `0x${block.offset.toString(16)} 区域有未知数据，不能作为 OSIG 保留`});
    if (block.present && ![0, 1].includes(block.version)) warnings.push({code: 'unknown-osig-version', message: `0x${block.offset.toString(16)} OSIG 版本 ${block.version} 未验证，仅报告原始字段`});
    if (block.present && !block.signaturePresent) warnings.push({code: 'unsigned-osig', message: `0x${block.offset.toString(16)} OSIG 没有 RSA 签名，不能证明可用于设备`});
    if (block.tdcoCopy?.hasConfiguration && !block.tdcoCopy.matchesMain) warnings.push({code: 'osig-config-mismatch', message: `0x${block.offset.toString(16)} OSIG 内配置副本与主 TDCO 不同，签名有效性未知`});
  }
  if (layout === 'qcom-128k' && result.osig.some(block => !block.present)) warnings.push({code: 'osig-missing', message: '128 KiB 布局缺少主或备 OSIG；不能据此确定设备兼容性'});
  if (result.osig[0]?.present && result.osig[1]?.present && result.osig[0].sha256 !== result.osig[1].sha256) {
    warnings.push({code: 'osig-backup-differs', message: '主、备 OSIG 字节不同；保留模式不会擅自替换任何一份'});
  }
  result.structurallyValid = errors.length === 0;
  return result;
}

function requireSource(options) {
  const source = requireBytes(options.sourceBuffer);
  if (typeof options.expectedSourceSha256 !== 'string' || !/^[a-f\d]{64}$/i.test(options.expectedSourceSha256)) {
    throw new Error('使用备份需要提供分析时记录的 SHA-256');
  }
  const analysis = analyzeOcdtBuffer(source);
  if (analysis.sha256 !== options.expectedSourceSha256.toLowerCase()) throw new Error('备份文件已变化，SHA-256 与分析结果不符');
  if (!analysis.structurallyValid) throw new Error(`备份 OCDT 结构不受支持：${analysis.errors.map(item => item.message).join('；')}`);
  if (analysis.layout !== options.layout) throw new Error('备份布局与输出布局不同，不能跨平台复制配置/OSIG');
  return {source, analysis};
}

function writeTdcoHeader(bytes, offset = 0) {
  bytes.write('TDCO', offset, 4, 'ascii');
  bytes.writeUInt16LE(1, offset + 4);
  bytes.writeUInt16LE(0, offset + 6);
  bytes.writeUInt32LE(HEADER_SIZE, offset + 8);
  bytes.writeUInt32LE(CONFIG_SIZE, offset + 12);
}

/** Build a new local image. Explicit OSIG policy avoids guessing OEM requirements. */
export function buildOcdtImage(options = {}) {
  const {layout, variant = 'standard', osigMode} = options;
  if (!Object.hasOwn(OCDT_LAYOUTS, layout)) throw new Error('请选择 qcom-128k 或 mtk-8m 输出布局');
  if (!OCDT_VARIANTS.includes(variant)) throw new Error('不支持的 OCDT 配置变体');
  if (!['none', 'unsigned', 'preserve'].includes(osigMode)) throw new Error('必须明确选择 OSIG 策略：none、unsigned 或 preserve');
  if (layout === 'qcom-128k' && osigMode === 'none') throw new Error('128 KiB 布局需要明确生成无签名 OSIG 或保留备份 OSIG');
  const needsSource = variant === 'preserve-config' || osigMode === 'preserve';
  if (!needsSource && (options.sourceBuffer !== undefined || options.expectedSourceSha256 !== undefined)) throw new Error('当前模式不使用备份，请移除备份参数');
  const backup = needsSource ? requireSource(options) : null;
  let configuration;
  if (variant === 'preserve-config') {
    if (options.projectId !== undefined) throw new Error('保留配置模式不能同时修改 Project ID');
    if (!Array.isArray(options.expectedProjectIds) || options.expectedProjectIds.length !== 3 ||
      !options.expectedProjectIds.every((id, index) => projectNumber(id) === backup.analysis.tdco.projectIds[index])) {
      throw new Error('请明确确认备份中的三个 Project ID');
    }
    configuration = Buffer.from(backup.source.subarray(HEADER_SIZE, HEADER_SIZE + CONFIG_SIZE));
  } else {
    if (options.expectedProjectIds !== undefined) throw new Error('标准生成模式仅接受一个 Project ID');
    configuration = encodeConfig(makeConfig(projectNumber(options.projectId), variant));
  }
  const image = Buffer.alloc(OCDT_LAYOUTS[layout]);
  writeTdcoHeader(image);
  configuration.copy(image, HEADER_SIZE);
  if (osigMode === 'preserve') {
    // Keeping a signature while changing the signed configuration is misleading.
    if (!image.subarray(0, HEADER_SIZE + CONFIG_SIZE).equals(backup.source.subarray(0, HEADER_SIZE + CONFIG_SIZE))) {
      throw new Error('保留 OSIG 时不能修改原 TDCO 配置；请选择原配置或明确生成无签名布局');
    }
    if (!backup.analysis.osig[0].present || (layout === 'qcom-128k' && !backup.analysis.osig[1].present)) {
      throw new Error('备份缺少输出布局要求的完整主/备 OSIG');
    }
    for (const block of backup.analysis.osig) {
      if (block.unrecognizedData) throw new Error('备份 OSIG 区域包含未知数据，已拒绝选择性保留');
      if (block.present) backup.source.copy(image, block.offset, block.offset, block.offset + OSIG_SIZE);
    }
  } else if (osigMode === 'unsigned') {
    const offsets = layout === 'qcom-128k' ? OSIG_OFFSETS : [OSIG_OFFSETS[0]];
    for (const offset of offsets) {
      image.write('OSIG', offset, 4, 'ascii');
      image[offset + 0x10] = 0x30;
      if (layout === 'qcom-128k') writeTdcoHeader(image, offset + 0x50);
    }
  }
  const analysis = analyzeOcdtBuffer(image);
  if (!analysis.structurallyValid) throw new Error('生成的 OCDT 未通过结构回读校验');
  return {image, analysis, osigMode, sourceSha256: backup?.analysis.sha256 ?? null};
}

function absolutePath(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\0\r\n]/.test(value)) throw new Error(`${label}必须为绝对路径`);
  return value;
}

async function readImage(filePath, signal) {
  abortIfRequested(signal);
  absolutePath(filePath, 'OCDT 文件');
  const fileInfo = await lstat(filePath);
  if (!fileInfo.isFile() || fileInfo.isSymbolicLink()) throw new Error('请选择常规 OCDT 文件，不接受目录或符号链接');
  const canonical = await realpath(filePath), handle = await open(canonical, 'r');
  try {
    abortIfRequested(signal);
    const before = await handle.stat();
    if (!before.isFile() || before.size < HEADER_SIZE || before.size > OCDT_LAYOUTS['mtk-8m']) throw new Error('OCDT 文件长度超出 16 字节至 8 MiB 的分析范围');
    const image = await handle.readFile({signal});
    const after = await handle.stat();
    if (image.length !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      throw new Error('读取期间文件发生变化，请重新分析');
    }
    abortIfRequested(signal);
    return {image, path: canonical, analysis: analyzeOcdtBuffer(image)};
  } finally { await handle.close(); }
}

async function publishImage({image, outputDirectory, fileName, signal}) {
  absolutePath(outputDirectory, '输出目录');
  requireWindowsFilename(fileName);
  if (!fileName.toLowerCase().endsWith('.img') || fileName.length > 180) throw new Error('输出文件名须为不超过 180 字符的 .img 文件名');
  const directory = await realpath(await requireWritableDirectory(outputDirectory));
  const directoryIdentity = await lstat(directory);
  if (!directoryIdentity.isDirectory() || directoryIdentity.isSymbolicLink()) throw new Error('输出目录不是常规目录');
  const destination = path.join(directory, fileName), temporary = await mkdtemp(path.join(directory, '.lsadh-ocdt-'));
  const temporaryIdentity = await lstat(temporary);
  const staging = path.join(temporary, 'image.img');
  let published = null;
  try {
    abortIfRequested(signal);
    const handle = await open(staging, 'wx');
    try { await handle.writeFile(image, {signal}); await handle.sync(); } finally { await handle.close(); }
    const verified = await readImage(staging, signal);
    if (!verified.analysis.structurallyValid || verified.analysis.sha256 !== sha256(image)) throw new Error('输出 OCDT 回读校验失败，未发布产物');
    const currentDirectory = await lstat(directory);
    if (!currentDirectory.isDirectory() || currentDirectory.isSymbolicLink() ||
      currentDirectory.dev !== directoryIdentity.dev || currentDirectory.ino !== directoryIdentity.ino) throw new Error('输出目录在生成期间发生变化');
    abortIfRequested(signal);
    // Atomic no-replace publication. Never use rename, which replaces a file on
    // some platforms; the hard link either publishes the verified bytes or fails.
    try { await link(staging, destination); }
    catch (error) {
      if (error.code === 'EEXIST') throw new Error('输出文件已存在，已保留原文件；请选择新名称', {cause: error});
      throw new Error('无法以不覆盖方式发布 OCDT，请选择支持硬链接的本地目录', {cause: error});
    }
    published = {path: destination, size: image.length, sha256: verified.analysis.sha256, analysis: verified.analysis};
    return published;
  } finally {
    // Only this operation's freshly-created directory is removed, never the
    // caller's directory or an existing output file.
    try {
      const relative = path.relative(directory, temporary);
      if (relative.startsWith('.lsadh-ocdt-') && !relative.includes(path.sep) && !path.isAbsolute(relative)) {
        const current = await lstat(temporary).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
        if (current?.isDirectory() && !current.isSymbolicLink() && current.dev === temporaryIdentity.dev &&
          current.ino === temporaryIdentity.ino && path.relative(temporary, await realpath(temporary)) === '') {
          await rm(temporary, {recursive: true, force: true});
        }
      }
    } catch (error) {
      // Cleanup is secondary: it must never turn an already published image
      // into a failure, nor replace the original publication/cancellation error.
      if (published) published.analysis.warnings.push({code: 'staging-cleanup-failed',
        message: `镜像已生成并校验，但暂存目录清理失败：${temporary}（${error.code ?? '未知错误'}）`});
    }
  }
}

export class OcdtService {
  async analyze({inputPath, signal} = {}) {
    try {
      const source = await readImage(inputPath, signal);
      return {...source.analysis, path: source.path};
    } catch (error) { throw cancellationError(error, signal); }
  }

  async generate({sourcePath, outputDirectory, fileName, signal, ...options} = {}) {
    try {
      abortIfRequested(signal);
      if (Object.hasOwn(options, 'sourceBuffer')) throw new Error('文件服务仅接受用户选择的 sourcePath，不接受嵌入二进制');
      const source = sourcePath === undefined ? null : await readImage(sourcePath, signal);
      const built = buildOcdtImage({...options, ...(source ? {sourceBuffer: source.image} : {})});
      abortIfRequested(signal);
      const ids = built.analysis.tdco.projectIds;
      const name = fileName ?? `OCDT_${ids.join('-')}_${options.layout}_${randomUUID().slice(0, 8)}.img`;
      const published = await publishImage({image: built.image, outputDirectory, fileName: name, signal});
      return {...published, operation: 'generate', osigMode: built.osigMode,
        source: source ? {path: source.path, sha256: source.analysis.sha256} : null,
        sourcePreserved: true, notice: FORMAT_NOTICE};
    } catch (error) { throw cancellationError(error, signal); }
  }

  async clone({inputPath, expectedSourceSha256, outputDirectory, fileName, signal} = {}) {
    try {
      const source = await readImage(inputPath, signal);
      requireSource({sourceBuffer: source.image, expectedSourceSha256, layout: source.analysis.layout});
      const name = fileName ?? `OCDT_backup_${source.analysis.sha256.slice(0, 12)}_${randomUUID().slice(0, 8)}.img`;
      const published = await publishImage({image: source.image, outputDirectory, fileName: name, signal});
      return {...published, operation: 'clone', source: {path: source.path, sha256: source.analysis.sha256}, sourcePreserved: true};
    } catch (error) { throw cancellationError(error, signal); }
  }
}
