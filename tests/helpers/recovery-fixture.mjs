// Byte-for-byte fixture captured from the previously pinned 8192-byte BCB.
// Used only with temporary files and mocked QIL runners; never sent to a device.
export function recoveryFixture() {
  const buffer = Buffer.alloc(8192);
  buffer.write("boot-recovery", 0, "ascii");
  buffer.write("recovery\n--wipe_data\n--reason=CryptKeeper.showFactoryReset() corrupt=true\n--locale=zh-CN\n\n", 64, "ascii");
  return buffer;
}
