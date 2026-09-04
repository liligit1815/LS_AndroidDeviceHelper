import test from "node:test";
import assert from "node:assert/strict";
import { detectHostSupport, evaluateHostSupport, parseOsRelease, PLATFORM_LIMITS } from "../../desktop/core/platform-support.mjs";

test("Windows support starts at Windows 11 build 22000 on x64", () => {
  assert.equal(PLATFORM_LIMITS.windowsMinBuild, 22000);
  assert.equal(evaluateHostSupport({ platform: "win32", arch: "x64", release: "10.0.22000" }).supported, true);
  assert.equal(evaluateHostSupport({ platform: "win32", arch: "x64", release: "10.0.26100" }).supported, true);
  assert.deepEqual(evaluateHostSupport({ platform: "win32", arch: "x64", release: "10.0.19045" }).code, "WINDOWS_VERSION");
  assert.deepEqual(evaluateHostSupport({ platform: "win32", arch: "arm64", release: "10.0.26100" }).code, "UNSUPPORTED_ARCH");
});

test("Linux support is limited to Ubuntu 22.04 or newer on x64", () => {
  const ubuntu = (version) => `ID=ubuntu\nVERSION_ID="${version}"\n`;
  assert.equal(evaluateHostSupport({ platform: "linux", arch: "x64", osRelease: ubuntu("22.04") }).supported, true);
  assert.equal(evaluateHostSupport({ platform: "linux", arch: "x64", osRelease: ubuntu("26.04") }).supported, true);
  assert.equal(evaluateHostSupport({ platform: "linux", arch: "x64", osRelease: ubuntu("20.04") }).code, "UBUNTU_VERSION");
  assert.equal(evaluateHostSupport({ platform: "linux", arch: "x64", osRelease: "ID=debian\nVERSION_ID=12\n" }).code, "LINUX_DISTRIBUTION");
  assert.equal(evaluateHostSupport({ platform: "linux", arch: "arm64", osRelease: ubuntu("24.04") }).code, "UNSUPPORTED_ARCH");
});

test("OS release parsing and missing Linux metadata fail closed", () => {
  assert.deepEqual(parseOsRelease("ID='ubuntu'\nVERSION_ID=\"22.04\"\n# comment\n"), { ID: "ubuntu", VERSION_ID: "22.04" });
  const result = detectHostSupport({ platform: "linux", arch: "x64", readLinuxRelease: () => { throw new Error("missing"); } });
  assert.equal(result.supported, false);
  assert.equal(result.code, "LINUX_RELEASE_UNKNOWN");
  assert.equal(evaluateHostSupport({ platform: "darwin", arch: "x64" }).code, "UNSUPPORTED_PLATFORM");
});
