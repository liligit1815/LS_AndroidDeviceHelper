import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { buildUbuntuReleaseSmokePlan, parseMissingLibraries } from "../../scripts/smoke-ubuntu-release.mjs";

test("Ubuntu release smoke plan checks only actual host executables and supplies QIL libraries", () => {
  const applicationRoot = path.join(path.sep, "opt", "AndroidDrviceHelper");
  const plan = buildUbuntuReleaseSmokePlan(applicationRoot, { baseEnv: { LD_LIBRARY_PATH: "/existing" } });
  assert.deepEqual(plan.linkage.map((item) => item.name), ["desktop", "adb", "fastboot", "scrcpy", "scrcpy-adb", "qil"]);
  assert.deepEqual(plan.tools.map((item) => item.name), ["ADB", "Fastboot", "scrcpy", "QIL"]);
  assert.equal(plan.linkage.at(-1).env.LD_LIBRARY_PATH, `${applicationRoot}/tool/linux-x64/qil/lib${path.delimiter}/existing`);
  assert.ok(plan.linkage.every((item) => !item.executable.includes("programmers")));
});

test("Ubuntu release smoke linkage parser reports only genuine ldd misses", () => {
  const output = "libc.so.6 => /lib/x86_64-linux-gnu/libc.so.6\nlibxml2.so.2 => not found\nlibicuuc.so.70 => not found\n";
  assert.deepEqual(parseMissingLibraries(output), ["libxml2.so.2 => not found", "libicuuc.so.70 => not found"]);
});
