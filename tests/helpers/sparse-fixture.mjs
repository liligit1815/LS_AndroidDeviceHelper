// Independent bit-at-a-time IEEE CRC fixture implementation. Production uses
// Node's native zlib CRC32; test data never obtains expected CRC from production.
export function fixtureCrc32(bytes, previous = 0) {
  let crc = (previous ^ 0xffffffff) >>> 0;
  for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); }
  return (crc ^ 0xffffffff) >>> 0;
}
export function sparseFixture({blockSize = 4, chunks = [{type: 'raw', bytes: Buffer.from('0123456789ABCDEF')}, {type: 'crc32'}, {type: 'fill', blocks: 2, pattern: Buffer.from('12345678', 'hex')}, {type: 'dontCare', blocks: 2}, {type: 'crc32'}], checksum = true, fileHeaderSize = 28, chunkHeaderSize = 12, minorVersion = 0} = {}) {
  const types = {raw: 0xcac1, fill: 0xcac2, dontCare: 0xcac3, crc32: 0xcac4}, output = [], records = []; let crc = 0, blocks = 0;
  for (const item of chunks) {
    const count = item.type === 'raw' ? item.bytes.length / blockSize : item.type === 'crc32' ? 0 : item.blocks;
    let expanded, data;
    if (item.type === 'raw') data = expanded = item.bytes;
    if (item.type === 'fill') { data = item.pattern; expanded = Buffer.alloc(count * blockSize); expanded.fill(data); }
    if (item.type === 'dontCare') { data = Buffer.alloc(0); expanded = Buffer.alloc(count * blockSize); }
    if (item.type === 'crc32') { data = Buffer.alloc(4); data.writeUInt32LE(crc); }
    if (expanded) { output.push(expanded); crc = fixtureCrc32(expanded, crc); }
    const header = Buffer.alloc(chunkHeaderSize); header.writeUInt16LE(types[item.type]); header.writeUInt32LE(count, 4); header.writeUInt32LE(chunkHeaderSize + data.length, 8);
    records.push(Buffer.concat([header, data])); blocks += count;
  }
  const header = Buffer.alloc(fileHeaderSize); header.writeUInt32LE(0xed26ff3a); header.writeUInt16LE(1, 4); header.writeUInt16LE(minorVersion, 6); header.writeUInt16LE(fileHeaderSize, 8); header.writeUInt16LE(chunkHeaderSize, 10); header.writeUInt32LE(blockSize, 12); header.writeUInt32LE(blocks, 16); header.writeUInt32LE(records.length, 20); header.writeUInt32LE(checksum ? crc : 0, 24);
  return {sparse: Buffer.concat([header, ...records]), raw: Buffer.concat(output), crc32: crc};
}
