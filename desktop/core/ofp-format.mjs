import path from 'node:path';
import {open, lstat, realpath} from 'node:fs/promises';
import {createHash, createDecipheriv, createCipheriv, createHmac, pbkdf2Sync, timingSafeEqual} from 'node:crypto';
import {createInflateRaw, crc32} from 'node:zlib';
import {Readable} from 'node:stream';
import {setImmediate as yieldLoop} from 'node:timers/promises';
import {XMLValidator} from 'fast-xml-parser';

// Independent, bounded format implementation. Published OFP constants and
// format evidence: B. Kerler, oppo_decrypt (MIT headers); see docs/ofp-format.md.
// This module never creates output files or invokes an executable.
const CHUNK = 1024 * 1024, META_LIMIT = 8 * CHUNK, MAX_ENTRIES = 8192, MAX_BYTES = 16 * 1024 ** 4;
const PRIVATE = new WeakMap(), utf8 = new TextDecoder('utf-8', {fatal: true});
const PASSWORD = Buffer.from('flash@realme$50E7F7D847732396F1582CD62DD385ED7ABB0897');
const Q = [
  ['27827963787265EF89D126B69A495A21','82C50203285A2CE7D8C3E198383CE94C','422DD5399181E223813CD8ECDF2E4D72'],
  ['E11AA7BB558A436A8375FD15DDD4651F','77DDF6A0696841F6B74782C097835169','A739742384A44E8BA45207AD5C3700EA'],
  ['67657963787565E837D226B69A495D21','F6C50203515A2CE7D8C3E1F938B7E94C','42F2D5399137E2B2813CD8ECDF2F4D72'],
  ['3C2D518D9BF2E4279DC758CD535147C3','87C74A29709AC1BF2382276C4E8DF232','598D92E967265E9BCABE2469FE4A915E'],
  ['8FB8FB261930260BE945B841AEFA9FD4','E529E82B28F5A2F8831D860AE39E425D','8A09DA60ED36F125D64709973372C1CF'],
  ['E8AE288C0192C54BF10C5707E9C4705B','D64FC385DCD52A3C9B5FBA8650F92EDA','79051FD8D8B6297E2E4559E997F63B7F'],
];
const M = [Q[2],
  ['9E4F32639D21357D37D226B69A495D21','A3D8D358E42F5A9E931DD3917D9A3218','386935399137416B67416BECF22F519A'],
  ['892D57E92A4D8A975E3C216B7C9DE189','D26DF2D9913785B145D18C7219B89F26','516989E4A1BFC78B365C6BC57D944391'], Q[0],
  ['3C4A618D9BF2E4279DC758CD535147C3','87B13D29709AC1BF2382276C4E8DF232','59B7A8E967265E9BCABE2469FE4A915E'],
  ['1C3288822BF824259DC852C1733127D3','E7918D22799181CF2312176C9E2DF298','3247F889A7B6DECBCA3E28693E4AAAFE'],
  ['1E4F32239D65A57D37D2266D9A775D43','A332D3C3E42F5A3E931DD991729A321D','3F2A35399A373377674155ECF28FD19A'],
  ['122D57E92A518AFF5E3C786B7C34E189','DD6DF2D9543785674522717219989FB0','12698965A132C76136CC88C5DD94EE91'],
  ['ab3f76d7989207f2','2bf515b3a9737835'],
];
const fail = (code, message, details) => Object.assign(new Error(message), {code: `OFP_${code}`, ...(details ? {details} : {})});
const abort = signal => { if (signal?.aborted) throw Object.assign(fail('CANCELLED', 'OFP 处理已取消'), {name: 'AbortError'}); };
const notify = (cb, value) => { try { cb?.(value); } catch {} };
const hash = (bytes, algorithm = 'sha256') => createHash(algorithm).update(bytes).digest('hex');
const identity = stat => Object.fromEntries(['dev','ino','size','mtimeNs','ctimeNs'].map(key => [key, String(stat[key])]));
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const integer = (value, label, max = MAX_BYTES) => { if (!Number.isSafeInteger(value) || value < 0 || value > max) throw fail('RANGE', `${label} 超出支持的整数范围`); return value; };
const range = (start, size, limit) => { integer(start, '偏移'); integer(size, '长度'); if (start > limit || size > limit - start) throw fail('RANGE', 'OFP 条目范围越界'); };
const u64 = (bytes, at) => integer(Number(bytes.readBigUInt64LE(at)), '64 位字段');
function text(bytes) { try { return utf8.decode(bytes); } catch { throw fail('ENCODING', 'OFP 名称或元数据不是有效 UTF-8'); } }
function cstring(bytes) { const end = bytes.indexOf(0); if (end >= 0 && bytes.subarray(end).some(value => value !== 0)) throw fail('METADATA', 'OFP 字符串终止符后存在歧义字节'); return text(end < 0 ? bytes : bytes.subarray(0, end)); }
function name(value) {
  if (typeof value !== 'string' || !value || value.length > 1024 || /[\x00-\x1f\x7f<>:"|?*]/.test(value)) throw fail('PATH', 'OFP 包含不安全文件名');
  const normalized = value.replaceAll('\\', '/');
  if (normalized.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) throw fail('PATH', 'OFP 包含越界、保留或歧义路径');
  return normalized;
}
function validateEntries(entries) {
  if (!entries.length || entries.length > MAX_ENTRIES) throw fail('LIMIT', 'OFP 文件条目为空或超过 8192 项');
  const paths = new Map(); let total = 0;
  for (const row of entries) {
    row.name = name(row.name); const key = row.name.normalize('NFC').toLowerCase();
    if (paths.has(key)) throw fail('PATH_CONFLICT', 'OFP 有重复或仅大小写不同的路径');
    paths.set(key, row); total += integer(row.sizeBytes, '展开容量'); if (!Number.isSafeInteger(total) || total > MAX_BYTES) throw fail('LIMIT', 'OFP 合计展开容量超过 16 TiB');
  }
  for (const key of paths.keys()) { const parts = key.split('/'); while (parts.length > 1) { parts.pop(); if (paths.has(parts.join('/'))) throw fail('PATH_CONFLICT', 'OFP 文件与父目录名称冲突'); } }
  return total;
}
function noOverlaps(regions) {
  const sorted = regions.filter(row => row.size > 0).sort((a,b) => a.start-b.start);
  for (let i=1;i<sorted.length;i++) if (sorted[i].start < sorted[i-1].start + sorted[i-1].size) throw fail('RANGE', 'OFP 条目或目录范围重叠');
}
const swap = byte => ((byte & 15) << 4) | (byte >>> 4);
function derive(table) {
  if (table.length === 2) return {key: Buffer.from(table[0]), iv: Buffer.from(table[1])};
  const mask = Buffer.from(table[0], 'hex');
  const decode = value => Buffer.from(hash(Buffer.from(value, 'hex').map((byte,i) => swap(byte ^ mask[i])), 'md5').slice(0,16));
  return {key: decode(table[1]), iv: decode(table[2])};
}
const decrypt = (bytes, keys) => { const cipher = createDecipheriv('aes-128-cfb', keys.key, keys.iv); return Buffer.concat([cipher.update(bytes), cipher.final()]); };
const unshuffle = bytes => { const key = Buffer.from('geyixue'); return bytes.map((byte,i) => swap(byte) ^ key[i % key.length]); };
async function read(handle, start, length, signal) {
  abort(signal); integer(length, '读取长度', META_LIMIT); const bytes = Buffer.alloc(length); let offset = 0;
  while (offset < length) { abort(signal); const {bytesRead} = await handle.read(bytes, offset, length-offset, start+offset); if (!bytesRead) throw fail('SOURCE_CHANGED', 'OFP 读取提前结束'); offset += bytesRead; }
  return bytes;
}
async function sourceFile(imagePath) {
  if (typeof imagePath !== 'string' || !path.isAbsolute(imagePath) || /[\0\r\n]/.test(imagePath)) throw fail('INPUT', '请选择 OFP 文件绝对路径');
  const requestedPath = path.resolve(imagePath), stat = await lstat(requestedPath, {bigint: true}), canonical = await realpath(requestedPath);
  if (!stat.isFile() || stat.isSymbolicLink() || (process.platform === 'win32' ? canonical.toLowerCase() !== requestedPath.toLowerCase() : canonical !== requestedPath)) throw fail('PATH', 'OFP 来源不能是链接或经目录链接重定向');
  const fileSize = integer(Number(stat.size), 'OFP 文件大小'); if (fileSize < 16) throw fail('FORMAT', 'OFP 文件过短');
  return {path: canonical, requestedPath, fileSize, identity: identity(stat)};
}
async function unchanged(source, handle) {
  const stat = await lstat(source.requestedPath, {bigint: true});
  if (!stat.isFile() || stat.isSymbolicLink() || !equal(identity(stat), source.identity) || !equal(identity(await handle.stat({bigint: true})), source.identity) || await realpath(source.requestedPath) !== source.path) throw fail('SOURCE_CHANGED', 'OFP 来源身份或内容长度/时间已变化');
}
async function digestFile(handle, source, signal, onProgress) {
  const sha = createHash('sha256');
  for (let offset=0;offset<source.fileSize;offset+=CHUNK) { const data = await read(handle, offset, Math.min(CHUNK,source.fileSize-offset),signal); sha.update(data); notify(onProgress,{phase:'hashing-source',bytes:offset+data.length,totalBytes:source.fileSize}); await yieldLoop(); }
  await unchanged(source, handle); abort(signal); return sha.digest('hex');
}

function xmlAttributes(value) {
  const result = {}; let rest = value;
  while (rest.trim()) {
    const m = /^\s+([A-Za-z_][\w.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(rest);
    if (!m || Object.keys(result).length >= 64) throw fail('XML', 'OFP XML 属性不受支持或数量超限');
    const key=m[1].toLowerCase(); if (Object.hasOwn(result,key) || key==='xmlns') throw fail('XML', 'OFP XML 属性重复或含命名空间');
    result[key]=(m[2]??m[3]).replace(/&([^;]*);|&/g,(_all,entity)=>{
      const predefined={amp:'&',lt:'<',gt:'>',apos:"'",quot:'"'}; if (Object.hasOwn(predefined,entity)) return predefined[entity];
      if (!/^#(?:[0-9]+|x[0-9a-f]+)$/i.test(entity??'')) throw fail('XML','不接受自定义 XML 实体');
      const code=entity[1]==='x'?parseInt(entity.slice(2),16):Number(entity.slice(1));
      if (!Number.isSafeInteger(code)||code<32||code>0x10ffff||code>=0xd800&&code<=0xdfff) throw fail('XML','XML 字符引用无效'); return String.fromCodePoint(code);
    }); rest=rest.slice(m[0].length);
  }
  return result;
}
function xmlEntries(xml,pageSize,dataEnd) {
  if (/<!\s*(?:DOCTYPE|ENTITY)|xmlns\s*=|<[\w.-]+:/i.test(xml) || XMLValidator.validate(xml)!==true) throw fail('XML','OFP XML 结构无效或包含 DTD/实体/命名空间');
  const rows=[],stack=[]; let offset=0, tokens=0;
  while(offset<xml.length){
    const next=xml.indexOf('<',offset); if(next<0)break; offset=next;
    if(xml.startsWith('<!--',offset)){offset=xml.indexOf('-->',offset)+3;continue;}
    if(xml.startsWith('<?',offset)){if(offset!==0||!xml.startsWith('<?xml ',offset))throw fail('XML','不接受 XML 处理指令');const end=xml.indexOf('?>',offset),decl=xmlAttributes(xml.slice(offset+5,end));if(decl.version!=='1.0'||decl.encoding&&!/^utf-8$/i.test(decl.encoding))throw fail('ENCODING','仅支持 XML 1.0 UTF-8');offset=end+2;continue;}
    const m=/^<(\/?)([A-Za-z_][\w.-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/.exec(xml.slice(offset));
    if(!m||++tokens>MAX_ENTRIES*16||stack.length>32)throw fail('XML','OFP XML 深度、长度或标签不受支持');offset+=m[0].length;
    if(m[1]){if(stack.pop()!==m[2])throw fail('XML','XML 关闭标签不匹配');continue;}
    const self=/\/\s*$/.test(m[3]), attrs=xmlAttributes(self?m[3].replace(/\/\s*$/,''):m[3]), category=stack.at(-1)??'';
    if(attrs.path!==undefined||attrs.filename!==undefined){
      if(attrs.path!==undefined&&attrs.filename!==undefined&&attrs.path!==attrs.filename)throw fail('XML','同一条目有冲突文件名');
      const number=(key,required=false)=>{const value=attrs[key];if(value===undefined&&!required)return 0;if(!/^[0-9]+$/.test(value??''))throw fail('XML',`${key} 必须为十进制整数`);return integer(Number(value),key);};
      const sectors=number('sizeinsectorinsrc'), raw=number('sizeinbyteinsrc'), start=integer(number(attrs.fileoffsetinsrc!==undefined?'fileoffsetinsrc':'sizeinsectorinsrc',true)*pageSize,'条目偏移');
      const rawCategory=['Config','Provision','ChainedTableOfDigests','DigestsToSign','Firmware'].includes(category), plain=['ChainedTableOfDigests','DigestsToSign','Firmware'].includes(category);
      const sizeBytes=rawCategory&&raw>0?raw:sectors>0?integer(sectors*pageSize,'条目长度'):raw;
      if(!plain&&raw>sizeBytes)throw fail('RANGE','加密声明长度超过条目范围'); range(start,sizeBytes,dataEnd);
      const encryptedBytes=plain?0:Math.min(sizeBytes,category==='Sahara'?raw:Math.min(0x40000,raw));
      const checksums={};for(const [key,length] of [['sha256',64],['md5',32]])if(attrs[key]){if(!new RegExp(`^[0-9a-f]{${length}}$`,'i').test(attrs[key]))throw fail('CHECKSUM','OFP XML 摘要格式无效');checksums[key]=attrs[key].toLowerCase();}
      rows.push({id:`qc-${rows.length+1}`,name:attrs.path??attrs.filename,kind:'file',sizeBytes,storedSize:sizeBytes,start,encryption:{type:encryptedBytes?'aes-128-cfb':'none',encryptedBytes},checksums,category});
    }
    if(!self)stack.push(m[2]);
  }
  return rows;
}

async function parseMtk(handle,source,signal,keys,keyId){
  const footerAt=source.fileSize-108;if(footerAt<16)throw fail('FORMAT','MTK footer 缺失');
  const footer=unshuffle(await read(handle,footerAt,108,signal)),count=footer.readUInt16LE(72),tableSize=count*96,tableAt=footerAt-tableSize;
  if(!count||count>MAX_ENTRIES||tableAt<16)throw fail('LIMIT','MTK 条目表数量或边界无效');
  const table=unshuffle(await read(handle,tableAt,tableSize,signal)),entries=[];
  const checksumEvidence={header:footer.readUInt16LE(106),entries:[]};
  for(let i=0;i<count;i++){
    const row=table.subarray(i*96,(i+1)*96),start=u64(row,32),sizeBytes=u64(row,40),encryptedBytes=u64(row,48);range(start,sizeBytes,tableAt);
    if(encryptedBytes>sizeBytes)throw fail('RANGE','MTK 加密长度超过条目长度');
    const crc=row.readBigUInt64LE(88).toString(); checksumEvidence.entries.push(crc);
    entries.push({id:`mtk-${i+1}`,name:cstring(row.subarray(56,88)),label:cstring(row.subarray(0,32)),kind:'file',sizeBytes,storedSize:sizeBytes,start,encryption:{type:encryptedBytes?'aes-128-cfb':'none',encryptedBytes,keyId},checksums:{}});
  }
  // No published checksum algorithm exists in the inspected reference/upstream.
  if(checksumEvidence.header!==0||checksumEvidence.entries.some(value=>value!=='0'))throw fail('CHECKSUM_UNSUPPORTED','MTK 含非零、算法未确认的厂商校验字段，未将其当作已验证',{checksumEvidence});
  noOverlaps(entries.map(row=>({start:row.start,size:row.storedSize})));
  return {variant:'mtk',entries,keys,metadata:{project:cstring(footer.subarray(0,46)),cpu:cstring(footer.subarray(60,67)),flashType:cstring(footer.subarray(67,72)),tableStart:tableAt,keyId,checksumEvidence},diagnostics:[{severity:'warning',code:'OFP_NO_VENDOR_CHECKSUM',message:'MTK 校验字段为零；仅校验读取完整性与本地产物 SHA-256，不证明厂商真实性。'}]};
}
async function parseQc(handle,source,signal){
  const pages=[];for(const page of [512,4096])if(source.fileSize>=page&& (await read(handle,source.fileSize-page+16,4,signal)).readUInt32LE(0)===0x7cef)pages.push(page);
  if(pages.length!==1)throw fail('FORMAT','OFP 页大小无法唯一识别（512/4096）');
  const pageSize=pages[0],footerAt=source.fileSize-pageSize,fields=await read(handle,footerAt+20,8,signal),xmlAt=fields.readUInt32LE(0)*pageSize;
  const declared=fields.readUInt32LE(4),length=declared<200?footerAt-xmlAt-0x57:declared;
  integer(length,'XML 长度',META_LIMIT);if(!length)throw fail('XML','OFP XML 为空');range(xmlAt,length,footerAt);
  const encrypted=await read(handle,xmlAt,length,signal);let selected;
  for(let i=0;i<Q.length;i++){
    abort(signal);const keys=derive(Q[i]),bytes=decrypt(encrypted,keys),start=bytes.indexOf('<?xml'),end=bytes.lastIndexOf('>');
    if(start<0||end<start)continue;
    if(selected)throw fail('KEY','多个 QC 密钥匹配，无法唯一识别');selected={keys,keyId:`qc-${i+1}`,xml:text(bytes.subarray(start,end+1))};
  }
  if(!selected)throw fail('KEY','没有匹配的已知 QC 密钥');
  const entries=xmlEntries(selected.xml,pageSize,xmlAt);noOverlaps(entries.map(row=>({start:row.start,size:row.storedSize})));
  entries.forEach(row=>{if(row.encryption.type!=='none')row.encryption.keyId=selected.keyId;});
  const xml=Buffer.from(selected.xml);entries.unshift({id:'qc-profile',name:'ProFile.xml',kind:'metadata',sizeBytes:xml.length,storedSize:length,start:xmlAt,encryption:{type:'aes-128-cfb',encryptedBytes:length,keyId:selected.keyId},checksums:{},inline:xml});
  return {variant:'qc',entries,keys:selected.keys,metadata:{pageSize,xmlStart:xmlAt,xmlLength:length,keyId:selected.keyId},diagnostics:[{severity:'warning',code:'OFP_UNSIGNED_METADATA',message:'共享密钥与 XML 摘要不是厂商签名；不存在摘要的条目仅记录本地 SHA-256。'}]};
}

function extraFields(bytes){const result=new Map();for(let at=0;at<bytes.length;){if(at+4>bytes.length)throw fail('ZIP','ZIP extra field 截断');const id=bytes.readUInt16LE(at),len=bytes.readUInt16LE(at+2);at+=4;if(at+len>bytes.length||result.has(id))throw fail('ZIP','ZIP extra field 重复或截断');result.set(id,bytes.subarray(at,at+len));at+=len;}return result;}
function zipName(bytes,flags){if(!(flags&0x800)&&bytes.some(byte=>byte>127))throw fail('ENCODING','无 UTF-8 标志的非 ASCII ZIP 路径需明确编码，未猜测');return text(bytes);}
function aesInfo(fields){const data=fields.get(0x9901);if(!data)return null;if(data.length!==7||data.toString('ascii',2,4)!=='AE'||![1,2].includes(data.readUInt16LE(0))||![1,2,3].includes(data[4]))throw fail('ZIP','不支持的 ZIP AES 扩展');return {version:data.readUInt16LE(0),strength:data[4],method:data.readUInt16LE(5)};}
async function parseZip(handle,source,signal){
  const tailAt=Math.max(0,source.fileSize-65557),tail=await read(handle,tailAt,source.fileSize-tailAt,signal);let end=-1;
  for(let at=tail.length-22;at>=0;at--)if(tail.readUInt32LE(at)===0x06054b50&&at+22+tail.readUInt16LE(at+20)===tail.length){if(end!==-1)throw fail('ZIP','ZIP 结束记录不唯一');end=at;}
  if(end<0)throw fail('ZIP','ZIP 结束记录缺失或含尾随数据');let count=tail.readUInt16LE(end+10),centralSize=tail.readUInt32LE(end+12),centralAt=tail.readUInt32LE(end+16),endAt=tailAt+end;
  if(tail.readUInt16LE(end+4)||tail.readUInt16LE(end+6)||tail.readUInt16LE(end+8)!==count)throw fail('ZIP','不支持分卷 ZIP');
  if(count===0xffff||centralSize===0xffffffff||centralAt===0xffffffff){
    if(endAt<20)throw fail('ZIP','ZIP64 locator 缺失');const locator=await read(handle,endAt-20,20,signal);if(locator.readUInt32LE(0)!==0x07064b50||locator.readUInt32LE(4)!==0||locator.readUInt32LE(16)!==1)throw fail('ZIP','ZIP64 locator 无效');
    const at=u64(locator,8),record=await read(handle,at,56,signal);if(record.readUInt32LE(0)!==0x06064b50||u64(record,4)!==44||at+56!==endAt-20||record.readUInt32LE(16)||record.readUInt32LE(20)||u64(record,24)!==u64(record,32))throw fail('ZIP','ZIP64 记录无效或不支持扩展');
    count=u64(record,32);centralSize=u64(record,40);centralAt=u64(record,48);endAt=at;
  }
  if(!count||count>MAX_ENTRIES||centralSize>META_LIMIT)throw fail('LIMIT','ZIP 中央目录过大或条目数超限');range(centralAt,centralSize,endAt);if(centralAt+centralSize!==endAt)throw fail('ZIP','ZIP 中央目录边界有歧义');
  const directory=await read(handle,centralAt,centralSize,signal),entries=[],regions=[],directories=[];let at=0;
  for(let i=0;i<count;i++){
    abort(signal);if(at+46>directory.length||directory.readUInt32LE(at)!==0x02014b50)throw fail('ZIP','ZIP 中央目录条目截断');
    const flags=directory.readUInt16LE(at+8),method=directory.readUInt16LE(at+10),crc=directory.readUInt32LE(at+16),nameLength=directory.readUInt16LE(at+28),extraLength=directory.readUInt16LE(at+30),commentLength=directory.readUInt16LE(at+32),disk=directory.readUInt16LE(at+34),external=directory.readUInt32LE(at+38);
    let storedSize=directory.readUInt32LE(at+20),sizeBytes=directory.readUInt32LE(at+24),localAt=directory.readUInt32LE(at+42);const wide=storedSize===0xffffffff||sizeBytes===0xffffffff,end=at+46+nameLength+extraLength+commentLength;
    if(end>directory.length||!nameLength||nameLength>1024||disk||flags&~0x80f)throw fail('ZIP','ZIP 标志、名称或目录边界不支持');
    const filename=directory.subarray(at+46,at+46+nameLength),fields=extraFields(directory.subarray(at+46+nameLength,at+46+nameLength+extraLength));
    const z64=fields.get(1);let zAt=0;const zValue=()=>{if(!z64||zAt+8>z64.length)throw fail('ZIP','ZIP64 扩展缺失');const value=u64(z64,zAt);zAt+=8;return value;};
    if(sizeBytes===0xffffffff)sizeBytes=zValue();if(storedSize===0xffffffff)storedSize=zValue();if(localAt===0xffffffff)localAt=zValue();integer(sizeBytes,'ZIP 展开长度');integer(storedSize,'ZIP 存储长度');
    const unixType=(external>>>16)&0xf000;if(unixType&&![0x8000,0x4000].includes(unixType)||external&0x400)throw fail('ZIP_LINK','ZIP 链接或特殊节点不允许');
    const aes=aesInfo(fields);if((method===99)!==Boolean(aes)||aes&&!(flags&1)||aes?.version===2&&crc!==0)throw fail('ZIP','ZIP AES 标志/CRC 冲突');
    const compression=aes?.method??method;if(![0,8].includes(compression))throw fail('ZIP_METHOD','ZIP 压缩方法仅支持 stored/deflate');
    const rawName=zipName(filename,flags),isDirectory=rawName.endsWith('/');const normalized=name(isDirectory?rawName.slice(0,-1):rawName);
    if(unixType===0x4000&&!isDirectory||unixType===0x8000&&isDirectory)throw fail('ZIP','ZIP 目录类型与路径冲突');
    if(fields.has(0x7075))throw fail('ZIP','ZIP Unicode 路径别名未启用，避免与本地头名称歧义');
    const local=await read(handle,localAt,30,signal);if(local.readUInt32LE(0)!==0x04034b50||local.readUInt16LE(6)!==flags||local.readUInt16LE(8)!==method)throw fail('ZIP','ZIP 本地头与中央目录不符');
    const localNameLength=local.readUInt16LE(26),localExtraLength=local.readUInt16LE(28),details=await read(handle,localAt+30,localNameLength+localExtraLength,signal),localFields=extraFields(details.subarray(localNameLength));
    if(!details.subarray(0,localNameLength).equals(filename)||!equal(aesInfo(localFields),aes))throw fail('ZIP','ZIP 本地名称/AES 字段与中央目录不符');
    if(!(flags&8)&&(local.readUInt32LE(14)!==crc||local.readUInt32LE(18)!==0xffffffff&&local.readUInt32LE(18)!==storedSize||local.readUInt32LE(22)!==0xffffffff&&local.readUInt32LE(22)!==sizeBytes))throw fail('ZIP','ZIP 本地大小/CRC 与中央目录不符');
    const start=localAt+30+details.length;range(start,storedSize,centralAt);let descriptorSize=0;
    if(flags&8){
      const descriptorAt=start+storedSize,head=await read(handle,descriptorAt,4,signal),signed=head.readUInt32LE(0)===0x08074b50,base=signed?4:0;descriptorSize=base+(wide?20:12);range(descriptorAt,descriptorSize,centralAt);
      const descriptor=await read(handle,descriptorAt,descriptorSize,signal),stored=wide?u64(descriptor,base+4):descriptor.readUInt32LE(base+4),expanded=wide?u64(descriptor,base+12):descriptor.readUInt32LE(base+8);
      if(descriptor.readUInt32LE(base)!==crc||stored!==storedSize||expanded!==sizeBytes)throw fail('ZIP','ZIP data descriptor 与中央目录不符');
    }
    regions.push({start:localAt,size:start+storedSize+descriptorSize-localAt});
    const overhead=aes?[8,12,16][aes.strength-1]+12:flags&1?12:0;
    if(storedSize<overhead||compression===0&&storedSize-overhead!==sizeBytes||sizeBytes>Math.max(CHUNK,storedSize*2000))throw fail('LIMIT','ZIP 大小或展开比率不安全');
    if(isDirectory){if(sizeBytes!==0)throw fail('ZIP','ZIP 目录包含数据');directories.push(normalized);}else entries.push({id:`zip-${i+1}`,name:normalized,kind:'file',sizeBytes,storedSize,start,encryption:{type:aes?`winzip-aes-${[128,192,256][aes.strength-1]}`:flags&1?'zipcrypto':'none',encryptedBytes:flags&1?storedSize:0},checksums:{crc32:crc.toString(16).padStart(8,'0')},zip:{flags,crc,compression,aes,checkByte:flags&8?local.readUInt16LE(10)>>>8:crc>>>24}});
    at=end;
  }
  if(at!==directory.length)throw fail('ZIP','ZIP 条目数与中央目录长度不符');noOverlaps(regions);
  if(new Set(directories.map(value=>value.normalize('NFC').toLowerCase())).size!==directories.length)throw fail('PATH_CONFLICT','ZIP 目录路径重复');
  for(const dir of directories)if(entries.some(row=>row.name.toLowerCase()===dir.toLowerCase()||dir.toLowerCase().startsWith(`${row.name.toLowerCase()}/`)))throw fail('PATH_CONFLICT','ZIP 文件与目录路径冲突');
  return {variant:'zip',entries,metadata:{centralDirectoryStart:centralAt,directories},diagnostics:[{severity:'info',code:'OFP_ZIP_INTEGRITY',message:'ZIP 条目完成时验证 CRC 或 AES HMAC；固定共享密码不证明发布者身份。'}]};
}

export async function inspectOfp({imagePath,signal,onProgress}={}){
  abort(signal);const source=await sourceFile(imagePath),handle=await open(source.path,'r');
  try{
    await unchanged(source,handle);const header=await read(handle,0,16,signal);let parsed;
    if(header[0]===0x50&&header[1]===0x4b)parsed=await parseZip(handle,source,signal);
    else {let mtk;for(let i=0;i<M.length;i++){const keys=derive(M[i]);if(decrypt(header,keys).subarray(0,3).equals(Buffer.from('MMM'))){if(mtk)throw fail('KEY','MTK 密钥匹配不唯一');mtk={keys,keyId:`mtk-${i+1}`};}}parsed=mtk?await parseMtk(handle,source,signal,mtk.keys,mtk.keyId):await parseQc(handle,source,signal);}
    const totalBytes=validateEntries(parsed.entries);source.sha256=await digestFile(handle,source,signal,onProgress);abort(signal);
    const entries=parsed.entries.map(({inline,zip,...entry})=>structuredClone(entry)),result={format:'ofp',variant:parsed.variant,source:structuredClone(source),entries,metadata:structuredClone(parsed.metadata),diagnostics:structuredClone(parsed.diagnostics),canExtract:true,totalBytes};
    PRIVATE.set(result,{source:structuredClone(source),...parsed});return result;
  }finally{await handle.close();}
}
export async function verifyOfp({inspection,signal,onProgress}={}){
  const state=PRIVATE.get(inspection);if(!state)throw fail('INSPECTION','需要当前进程内未伪造的 OFP 检查对象');const handle=await open(state.source.path,'r');
  try{await unchanged(state.source,handle);if(await digestFile(handle,state.source,signal,onProgress)!==state.source.sha256)throw fail('SOURCE_CHANGED','OFP 整体摘要已变化');return {verified:true,sha256:state.source.sha256};}finally{await handle.close();}
}

const CRC_TABLE=Uint32Array.from({length:256},(_,index)=>{let value=index;for(let n=0;n<8;n++)value=value&1?0xedb88320^(value>>>1):value>>>1;return value>>>0;});
const crcByte=(crc,byte)=>(CRC_TABLE[(crc^byte)&255]^(crc>>>8))>>>0;
function zipCrypto(){let a=0x12345678,b=0x23456789,c=0x34567890;const update=byte=>{a=crcByte(a,byte);b=(Math.imul((b+(a&255))>>>0,134775813)+1)>>>0;c=crcByte(c,b>>>24);};for(const byte of PASSWORD)update(byte);return bytes=>{const result=Buffer.alloc(bytes.length);for(let i=0;i<bytes.length;i++){const t=(c|2)&65535,plain=bytes[i]^((Math.imul(t,t^1)>>>8)&255);update(plain);result[i]=plain;}return result;};}
function zipAes(keys){let counter=1n;return bytes=>{const blocks=Math.ceil(bytes.length/16),iv=Buffer.alloc(blocks*16);for(let i=0;i<blocks;i++){iv.writeBigUInt64LE(counter++,i*16);}const cipher=createCipheriv(`aes-${keys.length*8}-ecb`,keys,null);cipher.setAutoPadding(false);const mask=Buffer.concat([cipher.update(iv),cipher.final()]),out=Buffer.alloc(bytes.length);for(let i=0;i<bytes.length;i++)out[i]=bytes[i]^mask[i];return out;};}
async function* chunks(handle,start,length,signal){for(let offset=0;offset<length;offset+=CHUNK){yield await read(handle,start+offset,Math.min(CHUNK,length-offset),signal);await yieldLoop();}}
async function* plainChunks(handle,row,state,signal,integrity){
  if(row.inline){for(let at=0;at<row.inline.length;at+=CHUNK)yield Buffer.from(row.inline.subarray(at,at+CHUNK));return;}
  if(state.variant!=='zip'){
    const length=row.encryption.encryptedBytes,cipher=length?createDecipheriv('aes-128-cfb',state.keys.key,state.keys.iv):null;
    for await(const bytes of chunks(handle,row.start,length,signal))yield cipher.update(bytes);if(cipher){const end=cipher.final();if(end.length)yield end;}
    yield* chunks(handle,row.start+length,row.sizeBytes-length,signal);return;
  }
  const {aes,checkByte}=row.zip;let start=row.start,length=row.storedSize,decode=value=>value,mac=null,expectedMac;
  if(aes){
    const saltLength=[8,12,16][aes.strength-1],keyLength=[16,24,32][aes.strength-1],prefix=await read(handle,start,saltLength+2,signal),material=pbkdf2Sync(PASSWORD,prefix.subarray(0,saltLength),1000,2*keyLength+2,'sha1');
    if(!timingSafeEqual(prefix.subarray(saltLength),material.subarray(2*keyLength)))throw fail('KEY','ZIP 密码验证失败');
    decode=zipAes(material.subarray(0,keyLength));mac=createHmac('sha1',material.subarray(keyLength,2*keyLength));start+=saltLength+2;length-=saltLength+12;expectedMac=await read(handle,start+length,10,signal);
  }else if(row.zip.flags&1){decode=zipCrypto();const prefix=decode(await read(handle,start,12,signal));if(prefix[11]!==checkByte)throw fail('KEY','ZIP 密码校验字节不符');start+=12;length-=12;}
  const compressed=async function*(){for await(const bytes of chunks(handle,start,length,signal)){mac?.update(bytes);yield decode(bytes);}if(mac&&!timingSafeEqual(mac.digest().subarray(0,10),expectedMac))throw fail('CHECKSUM','ZIP AES HMAC 校验失败');};
  if(row.zip.compression===0){yield* compressed();}
  else{
    const input=Readable.from(compressed()),inflate=createInflateRaw({chunkSize:64*1024});input.on('error',error=>inflate.destroy(error));input.pipe(inflate);
    const cancel=()=>{input.destroy();inflate.destroy(Object.assign(fail('CANCELLED','OFP ZIP 解压已取消'),{name:'AbortError'}));};signal?.addEventListener('abort',cancel,{once:true});
    try{for await(const bytes of inflate){abort(signal);yield bytes;}if(inflate.bytesWritten!==length)throw fail('ZIP','Deflate 数据含尾随字节或提前结束');}finally{signal?.removeEventListener('abort',cancel);input.destroy();inflate.destroy();}
  }
  integrity.zipAuthentication=aes?'hmac-sha1-80':'not-present';
}
export async function streamOfpEntry({inspection,entryId,signal,onProgress,onChunk}={}){
  abort(signal);const state=PRIVATE.get(inspection);if(!state||typeof onChunk!=='function')throw fail('INSPECTION','需要原始 OFP 检查对象与输出回调');
  const row=state.entries.find(entry=>entry.id===entryId);if(!row)throw fail('ENTRY','条目不在已验证 OFP 检查中');
  const handle=await open(state.source.path,'r'),sha=createHash('sha256'),prefixSha=createHash('sha256'),md5=createHash('md5'),integrity={authenticity:'not-verified',declared:structuredClone(row.checksums),verified:[]};let written=0,crc=0;
  try{
    await unchanged(state.source,handle);
    for await(const bytes of plainChunks(handle,row,state,signal,integrity)){
      abort(signal);if(bytes.length>CHUNK||bytes.length>row.sizeBytes-written)throw fail('LIMIT','OFP 实际展开超过已声明容量');
      sha.update(bytes);crc=crc32(bytes,crc);const remaining=Math.max(0,0x40000-written);if(remaining){const prefix=bytes.subarray(0,remaining);prefixSha.update(prefix);md5.update(prefix);}written+=bytes.length;
      await onChunk(bytes);notify(onProgress,{phase:'extracting-ofp',entryId:row.id,name:row.name,bytes:written,totalBytes:row.sizeBytes});await yieldLoop();
    }
    abort(signal);if(written!==row.sizeBytes)throw fail('SIZE','OFP 实际输出长度与声明不符');
    const sha256=sha.digest('hex'),shortSha=prefixSha.digest('hex'),shortMd5=md5.digest('hex');
    if(state.variant==='zip'&&row.zip.aes?.version!==2){if(crc!==row.zip.crc)throw fail('CHECKSUM','ZIP CRC-32 校验失败');integrity.verified.push({algorithm:'crc32',scope:'full',value:crc.toString(16).padStart(8,'0')});}
    for(const [algorithm,actual] of [['md5',shortMd5],['sha256',sha256]])if(row.checksums[algorithm]){
      const declared=row.checksums[algorithm],prefix=algorithm==='sha256'&&declared===shortSha;
      if(declared!==actual&&!prefix)throw fail('CHECKSUM',`OFP ${algorithm} 摘要不匹配`);integrity.verified.push({algorithm,scope:algorithm==='md5'||prefix&&declared!==sha256?'first-262144-bytes':'full',value:declared});
    }
    await unchanged(state.source,handle);abort(signal);return {bytesWritten:written,sha256,integrity};
  }finally{await handle.close();}
}
