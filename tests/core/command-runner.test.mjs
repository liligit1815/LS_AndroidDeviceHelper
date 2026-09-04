import test from "node:test";
import assert from "node:assert/strict";
import { runCommand } from "../../desktop/core/command-runner.mjs";

test("command runner exposes the spawned process ID to scoped cleanup handlers", async () => {
  let spawnedPid = null;
  const result = await runCommand(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], {
    timeoutMs: 10_000,
    onSpawn: (pid) => { spawnedPid = pid; },
  });
  assert.equal(Number(result.stdout), spawnedPid);
  assert.ok(Number.isSafeInteger(spawnedPid) && spawnedPid > 0);
});
