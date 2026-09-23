import test from "node:test";
import assert from "node:assert/strict";
import { extractFirehoseFacts } from "../../desktop/core/qil-service.mjs";

// Format from QIL 1.2.4 CliCommands::getFlashInfo at upstream commit
// 319ded696d0fc934a5eebfcbf40659e4b5ed062d. Values are synthetic: this is not
// hardware evidence for any supported model. printDownloadOptions precedes
// the device reply and deliberately requests a different memory type here.
const successfulFlashInfo = `[ 2026-09-22 18:00:00 INFO ] === Qualcomm Image Loader - Get Flash Info ===
[ 2026-09-22 18:00:00 INFO ] Target Device: test-device
[ 2026-09-22 18:00:00 INFO ] Memory Type: EMMC
[ 2026-09-22 18:00:00 INFO ] Reset After Download: No
[ 2026-09-22 18:00:00 INFO ] Device programmer: test.elf
[ 2026-09-22 18:00:00 INFO ] Starting device discovery...
[ 2026-09-22 18:00:05 INFO ] Retrieving flash information from device...
[ 2026-09-22 18:00:06 INFO ] Flash information retrieved successfully!

[ 2026-09-22 18:00:06 INFO ] ----------------------------------------------------
  PROPERTY                 | VALUE
----------------------------------------------------
  Product Name             | SYNTHETIC_UFS
  Manufacturer ID          | 0x123
  Memory Type              | UFS
  Firmware Version         | 0x1
  No. Physical Partitions  | 6
  Serial Number            | 0x123456
  Device Serial Number     | 0xABCDEF
[ 2026-09-22 18:00:06 INFO ]   Protocol Description     | Sahara
[ 2026-09-22 18:00:06 INFO ]   UFS spec version         | 0x400
[ 2026-09-22 18:00:06 INFO ] ----------------------------------------------------

[ 2026-09-22 18:00:06 INFO ] --------------------------------------------------------
  INDEX      | TOTAL BLOCKS | BLOCK SIZE   | PAGE SIZE
--------------------------------------------------------
  0          | 0x100000     | 0x1000       | 0x1000
  1          | 0x100        | 0x1000       | 0x1000
  2          | 0x100        | 0x1000       | 0x1000
  3          | 0x1000       | 0x1000       | 0x1000
  4          | 0x10000      | 0x1000       | 0x1000
  5          | 0x10000      | 0x1000       | 0x1000
--------------------------------------------------------
[ 2026-09-22 18:00:06 INFO ] Device remains in download mode (reset disabled).
[ 2026-09-22 18:00:06 INFO ] Cleaning up...
`;

const lunRow = /^  5\s*\|[^\n]+$/m;

test("QIL facts use the device FlashInfo table, ignore option echoes, and parse complete hexadecimal LUN geometry", () => {
  const facts = extractFirehoseFacts(successfulFlashInfo);
  assert.deepEqual(facts, {
    hwid: null, chipId: null, boardId: null,
    storageType: "UFS", sectorSize: 4096, numLuns: 6,
    raw: successfulFlashInfo,
  });
});

test("QIL table facts support eMMC and 512-byte blocks without guessing hardware identifiers", () => {
  const output = successfulFlashInfo.replace("Memory Type              | UFS", "Memory Type              | EMMC")
    .replace(/^(\s+\d+\s*\|[^|\n]*\|)\s*0x1000\s*\|/gm, "$1 0x200 | ");
  const facts = extractFirehoseFacts(output);
  assert.equal(facts.storageType, "eMMC");
  assert.equal(facts.sectorSize, 512);
  assert.equal(facts.numLuns, 6);
  assert.equal(facts.hwid, null);
  assert.equal(facts.chipId, null);
  assert.equal(facts.boardId, null);
});

test("QIL fact parsing tolerates ANSI color, CRLF, and console log prefixes", () => {
  const output = successfulFlashInfo.replaceAll("Memory Type              | UFS", "\u001b[32mMemory Type              | UFS\u001b[0m")
    .replaceAll("\n", "\r\n");
  const facts = extractFirehoseFacts(output);
  assert.equal(facts.storageType, "UFS");
  assert.equal(facts.sectorSize, 4096);
  assert.equal(facts.numLuns, 6);
  assert.equal(facts.raw, output);
});

test("missing device memory type never falls back to the command's requested memory type", () => {
  for (const output of [
    successfulFlashInfo.replace(/^  Memory Type\s*\|[^\n]+\n/m, ""),
    successfulFlashInfo.replace("Memory Type              | UFS", "Memory Type              | N/A"),
    successfulFlashInfo.replace("Memory Type              | UFS", "Memory Type              | UFS-extra"),
    "Memory Type: UFS",
    "Target Device: test-device\nMemory Type: UFS\nSector Size In Bytes: 4096\nPhysical Partitions: 6",
    "=== Qualcomm Image Loader - Get Flash Info ===\nMemory Type: UFS\nStarting device discovery...\nError: device missing",
  ]) assert.equal(extractFirehoseFacts(output).storageType, null);
});

test("invalid, missing, unsupported, and mixed LUN block sizes never create a trusted uniform sector size", () => {
  for (const block of ["N/A", "", "0x0", "0x10000", "0x1000trailing", "4096trailing", "-4096", "0x200"]) {
    const output = successfulFlashInfo.replace(lunRow, `  5          | 0x10000      | ${block} | 0x1000`);
    const facts = extractFirehoseFacts(output);
    assert.equal(facts.sectorSize, null, block);
    assert.equal(facts.numLuns, 6);
  }
});

test("incomplete, duplicate, malformed, and noncontiguous LUN rows cannot supply a uniform sector size", () => {
  for (const replacement of [
    "",
    "  4          | 0x10000      | 0x1000       | 0x1000",
    "  6          | 0x10000      | 0x1000       | 0x1000",
    "  invalid    | 0x10000      | 0x1000       | 0x1000",
    "  5          | 0x10000      | 0x1000",
  ]) assert.equal(extractFirehoseFacts(successfulFlashInfo.replace(lunRow, replacement)).sectorSize, null, replacement);
});

test("missing or invalid physical-partition count and skipped LUN tables do not imply geometry", () => {
  for (const replacement of ["", "0", "N/A", "6extra", "7", "9007199254740992"]) {
    const output = successfulFlashInfo.replace("No. Physical Partitions  | 6", `No. Physical Partitions  | ${replacement}`);
    assert.equal(extractFirehoseFacts(output).sectorSize, null, replacement);
  }
  const output = successfulFlashInfo.slice(0, successfulFlashInfo.indexOf("  INDEX"))
    + "LUN Information: Skipped (--skip-lun-info flag used)";
  assert.equal(extractFirehoseFacts(output).sectorSize, null);
});

test("conflicting returned table values do not become a verified fact", () => {
  const output = successfulFlashInfo.replace("  Firmware Version", "  Memory Type              | EMMC\n  Firmware Version")
    .replace("  Serial Number", "  No. Physical Partitions  | 8\n  Serial Number");
  const facts = extractFirehoseFacts(output);
  assert.equal(facts.storageType, null);
  assert.equal(facts.numLuns, null);
  assert.equal(facts.sectorSize, null);
});

test("complete legacy device replies still provide explicitly printed identifiers and geometry", () => {
  const output = "HWID: 0x1234\nBoard ID: BOARD-TEST\nChip serial num (0xABC) Chip ID (0x294)\nMemory Type: UFS\nSector Size In Bytes: 4096\nPhysical Partitions: 6";
  const facts = extractFirehoseFacts(output);
  assert.equal(facts.hwid, "0x1234");
  assert.equal(facts.boardId, "BOARD-TEST");
  assert.equal(facts.chipId, "0x294");
  assert.equal(facts.storageType, "UFS");
  assert.equal(facts.sectorSize, 4096);
  assert.equal(facts.numLuns, 6);
});

test("an invalid LUN table cannot be hidden by a legacy sector-size line", () => {
  const output = successfulFlashInfo.replace(lunRow, "  5          | 0x10000      | N/A          | 0x1000")
    + "\nSector Size In Bytes: 4096\nPhysical Partitions: 6";
  assert.equal(extractFirehoseFacts(output).sectorSize, null);
});
