import test from "node:test";
import assert from "node:assert/strict";
import { statSync } from "node:fs";

// Source checkouts do not include vendor binaries or built installers.
// Strict resource runs fail on missing inputs rather than silently skipping them.
export function resourceTest(name, { resources, ...options }, run) {
  const missing = resources.filter(filename => {
    try {
      statSync(filename);
      return false;
    } catch (error) {
      if (error.code === "ENOENT") return true;
      throw error;
    }
  });
  const message = `缺少外部测试资源：${missing.join(", ")}；准备步骤见 docs/building.md`;
  const strict = process.env.LSADH_REQUIRE_RESOURCES === "1";
  return test(name, {
    ...options,
    skip: options.skip || (!strict && missing.length > 0 ? message : false),
  }, async context => {
    assert.equal(missing.length, 0, message);
    return run(context);
  });
}
