import {open} from 'node:fs/promises';
import {requireWindowsFilename} from './adb-files-service.mjs';

function integer(value,label){if(typeof value!=='bigint'||value<0n||value>BigInt(Number.MAX_SAFE_INTEGER))throw new Error(`${label} 超出可处理范围`);return Number(value);}
export function protobufFields(buffer){
  const fields=new Map();let offset=0;
  function variable(){let value=0n;for(let i=0;i<10;i++){if(offset>=buffer.length)throw new Error('Payload 描述已截断');const byte=buffer[offset++];if(i===9&&byte>1)throw new Error('Payload 整数溢出');value|=BigInt(byte&127)<<BigInt(i*7);if(!(byte&128))return value;}throw new Error('Payload 整数无效');}
  while(offset<buffer.length){const tag=integer(variable(),'字段编号'),id=tag>>>3,type=tag&7;if(!id)throw new Error('Payload 字段编号无效');let value;
    if(type===0)value=variable();else if(type===2){const length=integer(variable(),'字段长度');if(length>buffer.length-offset)throw new Error('Payload 描述长度越界');value=buffer.subarray(offset,offset+length);offset+=length;}else if(type===1||type===5){const size=type===1?8:4;if(size>buffer.length-offset)throw new Error('Payload 描述已截断');value=buffer.subarray(offset,offset+size);offset+=size;}else throw new Error('不支持的 Payload 字段格式');
    if(!fields.has(id))fields.set(id,[]);fields.get(id).push(value);
  }return fields;
}
function one(fields,id,fallback){const values=fields.get(id);if(!values)return fallback;if(values.length!==1)throw new Error('Payload 单值字段重复');return values[0];}
export function parsePayloadManifest(buffer){
  const manifest=protobufFields(buffer),minor=integer(one(manifest,12,0n),'次版本');
  if(minor!==0)throw new Error('此 Payload 是增量或部分更新，当前仅支持完整 OTA');
  const partitions=[],names=new Set();
  for(const raw of manifest.get(13)||[]){if(!Buffer.isBuffer(raw))throw new Error('分区描述无效');const fields=protobufFields(raw),nameBytes=one(fields,1);if(!Buffer.isBuffer(nameBytes))throw new Error('分区名称缺失');const name=nameBytes.toString('utf8');
    if(!/^[A-Za-z][A-Za-z0-9_-]{0,127}$/.test(name))throw new Error('分区名称无效');requireWindowsFilename(name+'.img');if(names.has(name.toLowerCase()))throw new Error('分区名称重复');names.add(name.toLowerCase());
    if(fields.has(6))throw new Error('分区依赖旧版本镜像，当前仅支持完整 OTA');
    const infoBytes=one(fields,7);if(!Buffer.isBuffer(infoBytes))throw new Error('分区容量信息缺失');const info=protobufFields(infoBytes),size=integer(one(info,1),'分区容量');if(size<=0)throw new Error('分区容量无效');
    const hash=one(info,2);if(hash!==undefined&&(!Buffer.isBuffer(hash)||hash.length!==32))throw new Error('分区 SHA-256 无效');
    const operations=fields.get(8)||[];if(!operations.length)throw new Error('分区没有提取操作');
    for(const operation of operations){if(!Buffer.isBuffer(operation))throw new Error('分区操作格式无效');const type=integer(one(protobufFields(operation),1),'操作类型');if(![0,1,6,7,8,14].includes(type))throw new Error('Payload 包含依赖源镜像或未支持的操作');}
    partitions.push({name,size,sha256:hash?.toString('hex')||null,operations:operations.length});
  }
  if(!partitions.length||partitions.length>1024)throw new Error('Payload 分区数量无效');
  return {minorVersion:minor,blockSize:integer(one(manifest,3,4096n),'块大小'),partitions};
}
export async function readPayloadMetadata(filePath){
  const handle=await open(filePath,'r');try{const info=await handle.stat(),header=Buffer.alloc(24);if((await handle.read(header,0,24,0)).bytesRead!==24||header.toString('ascii',0,4)!=='CrAU')throw new Error('不是有效的 Payload 文件');
    const version=header.readBigUInt64BE(4);if(version!==2n)throw new Error('仅支持版本 2 的完整 OTA Payload');
    const manifestSize=integer(header.readBigUInt64BE(12),'描述长度'),signatureSize=header.readUInt32BE(20);
    if(manifestSize<=0||manifestSize>64*1024**2||24+manifestSize+signatureSize>info.size)throw new Error('Payload 描述长度无效或文件不完整');
    const manifest=Buffer.alloc(manifestSize);if((await handle.read(manifest,0,manifest.length,24)).bytesRead!==manifest.length)throw new Error('Payload 描述读取不完整');
    return {version:2,...parsePayloadManifest(manifest),sourceSize:info.size,modifiedAt:info.mtimeMs,dataOffset:24+manifestSize+signatureSize};
  }finally{await handle.close();}
}
