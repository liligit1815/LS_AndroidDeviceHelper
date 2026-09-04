import test from "node:test";
import assert from "node:assert/strict";
import { formatStorageRegionLabel } from "../../src/lib/storage-labels.js";

test("9008 storage group labels accept backend display casing", () => {
  assert.equal(formatStorageRegionLabel("UFS", 3), "UFS LUN 3");
  assert.equal(formatStorageRegionLabel("eMMC", 0), "eMMC 物理区域 0");
  assert.equal(formatStorageRegionLabel("EMMC", 1), "eMMC 物理区域 1");
  assert.equal(formatStorageRegionLabel(null, 2), "存储区域 2");
});
