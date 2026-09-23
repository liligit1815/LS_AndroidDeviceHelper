import test from "node:test";
import assert from "node:assert/strict";
import { detectHostSupport, evaluateHostSupport, PLATFORM_LIMITS } from "../../desktop/core/platform-support.mjs";

test("Windows support starts at Windows 11 build 22000 on x64", () => {
  assert.equal(PLATFORM_LIMITS.windowsMinBuild, 22000);
  assert.equal(evaluateHostSupport({ platform: "win32", arch: "x64", release: "10.0.22000" }).supported, true);
  assert.equal(evaluateHostSupport({ platform: "win32", arch: "x64", release: "10.0.26100" }).supported, true);
  assert.deepEqual(evaluateHostSupport({ platform: "win32", arch: "x64", release: "10.0.19045" }).code, "WINDOWS_VERSION");
  assert.deepEqual(evaluateHostSupport({ platform: "win32", arch: "arm64", release: "10.0.26100" }).code, "UNSUPPORTED_ARCH");
});

test("Ubuntu, other Linux distributions and macOS are unsupported", () => {
  for (const platform of ["linux", "darwin", "freebsd"]) {
    const result = detectHostSupport({ platform, arch: "x64", release: "6.18.0" });
    assert.equal(result.supported, false);
    assert.equal(result.code, "UNSUPPORTED_PLATFORM");
    assert.match(result.message, /仅支持 Windows 11 x64/);
  }
  for (const version of ["22.04", "24.04", "26.04"]) {
    assert.equal(evaluateHostSupport({ platform: "linux", arch: "x64", osRelease: 'ID=ubuntu\nVERSION_ID=' + version }).supported, false);
  }
});
