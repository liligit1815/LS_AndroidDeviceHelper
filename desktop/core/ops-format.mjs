import path from 'node:path';
import { open, lstat, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { setImmediate as yieldLoop } from 'node:timers/promises';
import { XMLParser, XMLValidator } from 'fast-xml-parser';

// Format/crypto interoperability reference: opscrypto.py, B.Kerler 2019–2022,
// "Licensed under MIT License", revision 3456e850fb408f4dfab43e9788970c9be2caa743.
// https://github.com/bkerler/oppo_decrypt . The upstream README additionally says:
// "Share, modify and use as you like, but refer the original author !"
// Independently structured round implementation; no GPL C# source is included.
const SECTOR = 512, BLOCK = 16, BUFFER = 64 * 1024, MAX_XML = 4 * 1024 * 1024, MAX_FILE = 16 * 1024 ** 4, MAX_ENTRIES = 16384;
const INITIAL = [0x9ee3b5d1, 0x9d04ea5e, 0xabd51d67, 0xafcbafd2];
const MBOX = new Map([[4, 'c45d057199ddbbee29a16dc7adbfa43f'], [5, '608a3f2d686bd423510cd095bb40e976'], [6, 'aa69829e5ddeb13d30bb81a34665a3e1']].map(([version, hex]) => {
  const constants = Buffer.alloc(64); Buffer.from(hex, 'hex').copy(constants); constants[60] = 10; return [version, constants];
}));
const states = new WeakMap();
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const identity = stat => Object.fromEntries(['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].map(key => [key, String(stat[key])]));
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function fail(code, message) { return Object.assign(new Error(message), { code: `OPS_${code}` }); }
function requireValue(value, code, message) { if (!value) throw fail(code, message); }
function abort(signal) { if (signal?.aborted) throw Object.assign(fail('CANCELLED', 'OPS 本地读取已取消'), { name: 'AbortError' }); }
function progress(callback, event) { try { callback?.(structuredClone(event)); } catch {} }
function number(value, label) {
  requireValue(typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/.test(value.trim()), 'INTEGER', `${label} 必须是非负十进制整数`);
  const result = Number(value.trim()); requireValue(Number.isSafeInteger(result) && result <= MAX_FILE, 'INTEGER', `${label} 超出安全范围`); return result;
}

// AES substitution table derived from GF(2^8), not copied from a vendor blob.
function gfMultiply(a, b) { let result = 0; for (let bit = 0; bit < 8; bit++) { if (b & 1) result ^= a; a = ((a << 1) ^ ((a & 128) ? 0x11b : 0)) & 255; b >>>= 1; } return result; }
function inverse(value) { if (!value) return 0; let result = 1, base = value, power = 254; while (power) { if (power & 1) result = gfMultiply(result, base); base = gfMultiply(base, base); power >>>= 1; } return result; }
const rotate = (value, count) => ((value << count) | (value >>> (8 - count))) & 255;
const SBOX = Uint8Array.from({ length: 256 }, (_, value) => { const a = inverse(value); return a ^ rotate(a, 1) ^ rotate(a, 2) ^ rotate(a, 3) ^ rotate(a, 4) ^ 0x63; });
const TABLE = Buffer.alloc(2048);
for (let index = 0; index < 256; index++) { const s = SBOX[index], twice = gfMultiply(s, 2); TABLE.set([twice, s, s, twice ^ s, twice, s, s, twice ^ s], index * 8); }
const MIX = Array.from({ length: 4 }, (_, offset) => Uint32Array.from({ length: 256 }, (_, index) => TABLE.readUInt32LE(index * 8 + offset)));
function updateKey(previous, constants) {
  let words = previous.map((value, index) => (value ^ constants[index]) >>> 0), keyIndex = 4;
  for (let round = 0; round < constants[60] - 1; round++) {
    const next = [];
    for (let column = 0; column < 4; column++) next.push((MIX[0][words[column] & 255] ^ MIX[3][(words[(column + 1) % 4] >>> 8) & 255] ^ MIX[2][(words[(column + 2) % 4] >>> 16) & 255] ^ MIX[1][words[(column + 3) % 4] >>> 24] ^ constants[keyIndex + column]) >>> 0);
    words = next; keyIndex += 4;
  }
  return words.map((_, column) => (SBOX[words[column] & 255] ^ (SBOX[(words[(column + 1) % 4] >>> 8) & 255] << 8) ^ (SBOX[(words[(column + 2) % 4] >>> 16) & 255] << 16) ^ (SBOX[words[(column + 3) % 4] >>> 24] << 24) ^ constants[keyIndex + [0, 3, 2, 1][column]]) >>> 0);
}
function decryptor(version, totalBytes) {
  // Upstream decryptfile pads its input to a uint32 before selecting its mode.
  // In particular 13–15 byte files use MBox, unlike the reference C# shortcut.
  const constants = Math.ceil(totalBytes / 4) * 4 >= BLOCK ? MBOX.get(version) : TABLE;
  let feedback = [...INITIAL];
  return bytes => {
    const result = Buffer.alloc(bytes.length);
    for (let offset = 0; offset < bytes.length; offset += BLOCK) {
      const length = Math.min(BLOCK, bytes.length - offset), input = Buffer.alloc(BLOCK);
      bytes.copy(input, 0, offset, offset + length);
      const mask = updateKey(feedback, constants), clear = Buffer.alloc(BLOCK);
      feedback = Array.from({ length: 4 }, (_, index) => input.readUInt32LE(index * 4));
      for (let index = 0; index < 4; index++) clear.writeUInt32LE((feedback[index] ^ mask[index]) >>> 0, index * 4);
      clear.copy(result, offset, 0, length);
    }
    return result;
  };
}
async function readExact(handle, offset, length, signal) {
  abort(signal); requireValue(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(length) && length >= 0 && length <= MAX_XML + SECTOR, 'RANGE', 'OPS 读取范围无效');
  const buffer = Buffer.alloc(length); let done = 0;
  while (done < length) { abort(signal); const { bytesRead } = await handle.read(buffer, done, length - done, offset + done); requireValue(bytesRead > 0, 'TRUNCATED', 'OPS 数据在读取期间被截断'); done += bytesRead; }
  return buffer;
}
async function openSource(imagePath) {
  requireValue(typeof imagePath === 'string' && path.isAbsolute(imagePath) && !/[\0\r\n]/.test(imagePath), 'PATH', 'OPS 来源必须是绝对路径');
  const requestedPath = path.resolve(imagePath), before = await lstat(requestedPath, { bigint: true }), canonical = await realpath(requestedPath);
  requireValue(before.isFile() && !before.isSymbolicLink() && Number.isSafeInteger(Number(before.size)) && before.size <= BigInt(MAX_FILE), 'SOURCE', 'OPS 来源必须是大小受限的普通文件');
  const handle = await open(canonical, 'r');
  try { requireValue(equal(identity(await handle.stat({ bigint: true })), identity(before)), 'SOURCE_CHANGED', 'OPS 来源在打开时变化'); }
  catch (error) { await handle.close(); throw error; }
  return { handle, requestedPath, path: canonical, fileSize: Number(before.size), identity: identity(before) };
}
async function assertSource(source, handle) {
  const current = await lstat(source.requestedPath, { bigint: true });
  requireValue(current.isFile() && !current.isSymbolicLink() && equal(identity(current), source.identity) && equal(identity(await handle.stat({ bigint: true })), source.identity) && await realpath(source.requestedPath) === source.path, 'SOURCE_CHANGED', 'OPS 来源身份或内容发生变化');
}
async function sourceHash(source, handle, signal, onProgress) {
  const hash = createHash('sha256');
  for (let offset = 0; offset < source.fileSize; offset += 1024 * 1024) {
    hash.update(await readExact(handle, offset, Math.min(1024 * 1024, source.fileSize - offset), signal));
    progress(onProgress, { phase: 'ops-source-hash', bytes: Math.min(offset + 1024 * 1024, source.fileSize), totalBytes: source.fileSize }); await yieldLoop();
  }
  abort(signal); await assertSource(source, handle); return hash.digest('hex');
}

function safeName(value) {
  requireValue(typeof value === 'string' && value.length > 0 && value.length <= 1024 && !/[\x00-\x1f\x7f<>:"|?*]/.test(value), 'ENTRY_PATH', 'OPS 条目路径含非法字符');
  const normalized = value.replaceAll('\\', '/');
  requireValue(!normalized.startsWith('/') && !path.win32.isAbsolute(value), 'ENTRY_PATH', 'OPS 不允许绝对路径');
  const components = normalized.split('/');
  requireValue(components.every(part => part && part !== '.' && part !== '..' && !/[. ]$/.test(part) && part.length <= 255 && !/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(part)), 'ENTRY_PATH', 'OPS 条目路径包含父路径、空段或 Windows 保留名');
  return components.join('/').normalize('NFC');
}
function xmlEntity(value) {
  return value.replace(/&([^;]*);|&/g, (_, entity) => {
    const simple = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (Object.hasOwn(simple, entity)) return simple[entity];
    requireValue(/^#(?:[0-9]+|x[0-9a-fA-F]+)$/.test(entity ?? ''), 'XML_ENTITY', 'OPS XML 不支持自定义或不完整实体');
    const code = entity.startsWith('#x') ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    requireValue(Number.isSafeInteger(code) && (code === 9 || code === 10 || code === 13 || code >= 32 && code <= 0xd7ff || code >= 0xe000 && code <= 0xfffd || code >= 0x10000 && code <= 0x10ffff), 'XML_ENTITY', 'OPS XML 字符引用无效');
    return String.fromCodePoint(code);
  });
}
function parseSettings(bytes, dataLimit) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '').replace(/\0+$/, ''); }
  catch { throw fail('XML_ENCODING', 'OPS settings.xml 不是有效 UTF-8'); }
  requireValue(!/<!\s*(?:DOCTYPE|ENTITY)/i.test(text), 'XML_ENTITY', 'OPS settings.xml 禁止 DTD 和实体声明');
  requireValue(!/<!\[CDATA\[/.test(text), 'XML_UNSUPPORTED', 'OPS settings.xml 的 CDATA 结构尚未支持');
  requireValue(!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text), 'XML_INVALID', 'OPS XML 包含非法控制字符');
  const declaration = /^\s*<\?xml\s+[^?]*\?>/.exec(text);
  if (declaration) requireValue(!/encoding\s*=\s*['"](?!utf-8['"])[^'"]+['"]/i.test(declaration[0]), 'XML_ENCODING', 'OPS XML 仅支持 UTF-8 声明');
  const rest = declaration ? text.slice(declaration[0].length) : text;
  requireValue(!/<\?/.test(rest), 'XML_UNSUPPORTED', 'OPS XML 不执行或接受处理指令');
  const valid = XMLValidator.validate(text, { allowBooleanAttributes: false });
  requireValue(valid === true, 'XML_INVALID', `OPS XML 结构无效：${valid.err?.msg ?? 'invalid'}`);
  const document = new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', parseTagValue: false, parseAttributeValue: false, processEntities: false, trimValues: false }).parse(text);
  const entries = [], diagnostics = [], names = new Set(['settings.xml']); let count = 0;
  function walk(nodes, section = null, depth = 0) {
    requireValue(depth <= 32, 'XML_LIMIT', 'OPS XML 嵌套超过 32 层');
    for (const node of nodes) {
      const tag = Object.keys(node).find(key => key !== ':@');
      if (!tag || tag === '#text' || tag === '#comment' || tag === '?xml') continue;
      requireValue(++count <= 65536 && !tag.includes(':'), 'XML_UNSUPPORTED', 'OPS XML 节点过多或使用未支持命名空间');
      const attrs = Object.create(null);
      for (const [key, value] of Object.entries(node[':@'] ?? {})) {
        const lower = key.toLowerCase();
        requireValue(!key.includes(':') && lower !== 'xmlns' && !Object.hasOwn(attrs, lower), 'XML_ATTRIBUTE', 'OPS XML 属性具有命名空间或重复名称');
        requireValue(typeof value === 'string' && value.length <= 8192 && Object.keys(attrs).length < 128, 'XML_LIMIT', 'OPS XML 属性超限');
        attrs[lower] = xmlEntity(value);
      }
      const currentSection = depth === 1 ? tag : section;
      const sahara = currentSection?.toLowerCase() === 'sahara', ufs = currentSection?.toLowerCase() === 'ufs_provision', program = /program/i.test(currentSection ?? '');
      const fileNode = (sahara || ufs) && tag.toLowerCase() === 'file';
      const fileAttributes = Object.hasOwn(attrs, 'path') || Object.hasOwn(attrs, 'filename');
      if (fileNode || fileAttributes) {
        requireValue(sahara || ufs || program, 'SECTION_UNSUPPORTED', `OPS 文件位于未知节 ${currentSection ?? tag}`);
        if (!fileNode && !program) throw fail('SECTION_UNSUPPORTED', 'SAHARA/UFS_PROVISION 中仅支持明确 File 节点');
        requireValue(!(attrs.path && attrs.filename && attrs.path !== attrs.filename), 'ENTRY_PATH', 'OPS Path 与 filename 冲突');
        const rawName = attrs.path ?? attrs.filename ?? '';
        if (!rawName.trim() && program) diagnostics.push({ severity: 'info', code: 'OPS_EMPTY_PROGRAM', message: '跳过没有文件名的 Program 项；不会执行其中命令' });
        else {
          const name = safeName(rawName), folded = name.toLowerCase();
          requireValue(!names.has(folded) && ![...names].some(other => folded.startsWith(`${other}/`) || other.startsWith(`${folded}/`)), 'DUPLICATE_PATH', 'OPS 条目路径重复、大小写冲突或文件/目录冲突'); names.add(folded);
          const startSector = number(attrs.fileoffsetinsrc, 'FileOffsetInSrc'), sizeBytes = number(attrs.sizeinbyteinsrc, 'SizeInByteInSrc'), start = startSector * SECTOR;
          requireValue(Number.isSafeInteger(start) && start <= dataLimit && sizeBytes <= dataLimit - start, 'ENTRY_RANGE', 'OPS 条目跨越数据区边界或指向 settings/footer');
          const allocatedBytes = attrs.sizeinsectorinsrc === undefined ? Math.ceil(sizeBytes / SECTOR) * SECTOR : number(attrs.sizeinsectorinsrc, 'SizeInSectorInSrc') * SECTOR;
          requireValue(Number.isSafeInteger(allocatedBytes) && allocatedBytes >= sizeBytes && allocatedBytes <= dataLimit - start, 'ENTRY_RANGE', 'OPS 条目声明扇区范围无效');
          const expected = attrs.sha256;
          requireValue(expected === undefined || /^[a-fA-F0-9]{64}$/.test(expected), 'CHECKSUM_FIELD', 'OPS Sha256 必须为完整十六进制摘要');
          requireValue(attrs.sparse === undefined || /^(true|false)$/i.test(attrs.sparse), 'SPARSE_FLAG', 'OPS sparse 标记必须为 true/false');
          const sparse = attrs.sparse?.toLowerCase() === 'true';
          if (sparse && expected) diagnostics.push({ severity: 'warning', code: 'OPS_SPARSE_DECLARED_HASH_UNVERIFIED', entry: name, message: 'Sparse 条目的厂商 Sha256 覆盖语义未确认；保留其原始容器字节，只计算实际提取摘要' });
          entries.push({ id: `entry-${entries.length + 1}`, name, sizeBytes, storedSize: sizeBytes, start, allocatedBytes, section: currentSection, encrypted: sahara, sparse, kind: 'file', checksums: { sha256: expected?.toLowerCase() ?? null, scope: expected ? sparse ? 'sparse-declared-unverified' : 'bytes-zero-padded-to-4096' : 'not-present' } });
          requireValue(entries.length <= MAX_ENTRIES, 'ENTRY_LIMIT', 'OPS 条目数量超限');
        }
      }
      const children = node[tag]; if (Array.isArray(children)) walk(children, currentSection, depth + 1);
    }
  }
  walk(document);
  requireValue(entries.length > 0, 'NO_ENTRIES', 'OPS settings.xml 没有支持的文件条目');
  const spans = entries.filter(entry => entry.allocatedBytes).toSorted((a, b) => a.start - b.start);
  for (let index = 1; index < spans.length; index++) requireValue(spans[index].start >= spans[index - 1].start + spans[index - 1].allocatedBytes, 'ENTRY_OVERLAP', 'OPS 文件范围互相重叠，不能猜测共享或分段语义');
  return { entries, diagnostics };
}

/** Inspect and bind an OPS source. No output files are created. */
export async function inspectOps({ imagePath, signal, onProgress } = {}) {
  abort(signal); const source = await openSource(imagePath), handle = source.handle;
  try {
    requireValue(source.fileSize >= SECTOR * 2, 'UNSUPPORTED', 'OPS 文件太短，缺少 settings 和 footer');
    const footer = await readExact(handle, source.fileSize - SECTOR, SECTOR, signal);
    requireValue(footer.readUInt32LE(16) === 0x7cef, 'UNSUPPORTED', '未支持的 OPS footer 标记');
    const xmlLength = footer.readUInt32LE(24);
    requireValue(xmlLength > 0 && xmlLength <= MAX_XML, 'METADATA_LIMIT', 'OPS settings.xml 长度为空或超过 4 MiB');
    const storedLength = xmlLength + SECTOR - xmlLength % SECTOR, start = source.fileSize - SECTOR - storedLength;
    requireValue(start >= 0 && start % SECTOR === 0 && footer.readUInt32LE(20) * SECTOR === start, 'METADATA_RANGE', 'OPS settings.xml 的计算范围与 footer 声明位置不符');
    const ciphertext = await readExact(handle, start, storedLength, signal), candidates = [];
    for (const version of [5, 6, 4]) {
      const decrypt = decryptor(version, storedLength), clear = Buffer.alloc(storedLength);
      for (let offset = 0; offset < storedLength; offset += BUFFER) { abort(signal); decrypt(ciphertext.subarray(offset, offset + BUFFER)).copy(clear, offset); await yieldLoop(); }
      const xml = clear.subarray(0, xmlLength);
      // Detect the variant by strict UTF-8/XML syntax, then propagate semantic
      // errors for the detected variant instead of disguising them as a bad key.
      try { const text = new TextDecoder('utf-8', { fatal: true }).decode(xml).replace(/^\uFEFF/, '').replace(/\0+$/, ''); if (text.trimStart().startsWith('<') && XMLValidator.validate(text) === true) candidates.push({ version, xml: Buffer.from(xml) }); } catch {}
      clear.fill(0);
    }
    requireValue(candidates.length === 1, 'UNSUPPORTED', candidates.length ? 'OPS 多个 MBox 检测结果歧义' : 'OPS 不属于已验证的旧 MBox4/5/6 格式');
    const { version, xml } = candidates[0];
    const parsed = parseSettings(xml, start), entries = parsed.entries.map(({ encrypted, ...entry }) => ({ ...entry, encryption: { type: encrypted ? 'ops-custom-feedback' : 'none', encryptedBytes: encrypted ? entry.sizeBytes : 0, ...(encrypted ? { keyId: `mbox${version}` } : {}) } }));
    entries.unshift({ id: 'settings', name: 'settings.xml', sizeBytes: xmlLength, storedSize: storedLength, start, kind: 'metadata', encryption: { type: 'ops-custom-feedback', encryptedBytes: storedLength, keyId: `mbox${version}` }, checksums: { sha256: digest(xml), scope: 'inspection-decrypted-bytes' } });
    progress(onProgress, { phase: 'ops-metadata', variant: `mbox${version}`, entries: entries.length, metadataBytes: xmlLength });
    const sha256 = await sourceHash(source, handle, signal, onProgress);
    const result = { format: 'ops', variant: `mbox${version}`, source: { path: source.path, fileSize: source.fileSize, sha256, identity: source.identity }, entries, metadata: { settingsOffset: start, settingsSize: xmlLength, settingsStoredSize: storedLength, footerOffset: source.fileSize - SECTOR, footerMagic: '0x7cef', schema: 'legacy-settings-xml' }, diagnostics: [{ severity: 'warning', code: 'OPS_UNAUTHENTICATED_CONTAINER', message: '旧版 OPS 没有已验证的签名或 MAC；解密和文件摘要不证明来源真实性' }, ...parsed.diagnostics], canExtract: true };
    states.set(result, { source: { ...source, handle: undefined, sha256 }, version, entries: structuredClone(entries), xml });
    return result;
  } finally { await handle.close(); }
}

function stateFor(inspection) { const state = states.get(inspection); requireValue(state, 'INSPECTION', 'OPS inspection 必须是本模块返回的原始对象'); return state; }
export async function verifyOps({ inspection, signal, onProgress } = {}) {
  abort(signal); const state = stateFor(inspection), opened = await openSource(state.source.requestedPath);
  try { requireValue(opened.path === state.source.path && equal(opened.identity, state.source.identity), 'SOURCE_CHANGED', 'OPS 来源与 inspection 身份不符'); requireValue(await sourceHash(state.source, opened.handle, signal, onProgress) === state.source.sha256, 'SOURCE_CHANGED', 'OPS 完整来源摘要变化'); return { verified: true, sha256: state.source.sha256 }; }
  finally { await opened.handle.close(); }
}

/** Await the returned promise before publishing sink bytes. A rejection means incomplete output. */
export async function streamOpsEntry({ inspection, entryId, signal, onProgress, onChunk } = {}) {
  abort(signal); const state = stateFor(inspection), entry = state.entries.find(item => item.id === entryId);
  requireValue(entry && typeof onChunk === 'function', 'ENTRY', '请选择该 inspection 内的条目并提供输出接收函数');
  const source = state.source, handle = await open(source.path, 'r'); let primaryError;
  try {
    await assertSource(source, handle);
    const hash = createHash('sha256'), paddedHash = createHash('sha256'), decrypt = entry.kind === 'file' && entry.encryption.type === 'ops-custom-feedback' ? decryptor(state.version, entry.sizeBytes) : null;
    let bytesWritten = 0;
    for (let offset = 0; offset < entry.sizeBytes; offset += BUFFER) {
      abort(signal); const length = Math.min(BUFFER, entry.sizeBytes - offset);
      const input = entry.kind === 'metadata' ? state.xml.subarray(offset, offset + length) : await readExact(handle, entry.start + offset, length, signal);
      const output = decrypt ? decrypt(input) : Buffer.from(input);
      hash.update(output); paddedHash.update(output); await onChunk(output); bytesWritten += output.length;
      progress(onProgress, { phase: 'ops-entry', entryId, name: entry.name, bytes: bytesWritten, totalBytes: entry.sizeBytes }); await yieldLoop();
    }
    abort(signal); await assertSource(source, handle);
    const sha256 = hash.digest('hex'), checksum = entry.checksums;
    const integrity = { sourceIdentityVerified: true, authenticated: false, declaredSha256: { status: 'not-present' } };
    if (checksum.scope === 'bytes-zero-padded-to-4096') {
      if (entry.sizeBytes % 4096) paddedHash.update(Buffer.alloc(4096 - entry.sizeBytes % 4096));
      const actual = paddedHash.digest('hex'); requireValue(actual === checksum.sha256, 'CHECKSUM', `OPS ${entry.name} 的声明 Sha256 不匹配`);
      integrity.declaredSha256 = { status: 'verified', scope: checksum.scope, expected: checksum.sha256, actual };
    } else if (checksum.scope === 'sparse-declared-unverified') integrity.declaredSha256 = { status: 'unverified', scope: checksum.scope, expected: checksum.sha256 };
    else if (checksum.scope === 'inspection-decrypted-bytes') { requireValue(sha256 === checksum.sha256, 'CHECKSUM', 'settings.xml 与 inspection 摘要不符'); integrity.metadataSnapshotVerified = true; }
    return { bytesWritten, sha256, integrity };
  } catch (error) { primaryError = error; throw error; }
  finally { try { await handle.close(); } catch (error) { if (!primaryError) throw error; } }
}
