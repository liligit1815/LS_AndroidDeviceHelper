import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resourceTest } from "../helpers/resource-test.mjs";
import {
  buildProgrammerCandidateMatrix,
  extractProgrammerMetadata,
  inspectProgrammerArtifact,
} from "../../desktop/core/programmer-metadata.mjs";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(testDirectory, "../..");
const programmersRoot = path.join(projectRoot, "tool/programmers");

test("Programmer metadata extraction preserves auditable platform evidence", () => {
  const buffer = Buffer.from([
    "IMAGE_VARIANT_STRING=SDM845LA",
    "QC_IMAGE_VERSION_STRING=BOOT.XF.2.0-00371-SDM845LZB-1",
    "/boot_images/QcomPkg/SDM845Pkg/Library/DevPrgDLib",
    "02 6000000000040000 HW_ID1",
  ].join("\0"), "ascii");
  const metadata = extractProgrammerMetadata(buffer, { filename: "devprg.elf" });
  assert.deepEqual(metadata.imageVariants, ["SDM845LA"]);
  assert.deepEqual(metadata.qcImageVersions, ["BOOT.XF.2.0-00371-SDM845LZB-1"]);
  assert.deepEqual(metadata.qcomPackages, ["SDM845Pkg"]);
  assert.deepEqual(metadata.certificateHwIds, ["6000000000040000"]);
});

resourceTest("Sahara XML inspection includes referenced Firehose files and chipset evidence", { resources: [programmersRoot] }, async () => {
  const artifact = await inspectProgrammerArtifact(path.join(programmersRoot, "NX809J/devprg/qsahara_device_programmer.xml"));
  assert.equal(artifact.entryType, "sahara-xml");
  assert.equal(artifact.files.length, 9);
  assert.deepEqual(artifact.evidence.chipsets, ["kaanapali"]);
  assert.ok(artifact.files.some((file) => file.filename === "prog_firehose_ddr.elf" && /^[a-f0-9]{64}$/.test(file.sha256)));
});

resourceTest("35-model candidate matrix distinguishes legacy Programmer evidence from runtime matching", { resources: [programmersRoot] }, async () => {
  const catalog = JSON.parse(await readFile(path.join(projectRoot, "desktop/config/supported-models.json"), "utf8"));
  const matrix = await buildProgrammerCandidateMatrix(catalog.models, programmersRoot);
  assert.equal(matrix.length, 35);
  assert.equal(matrix.find((row) => row.code === "NX809J")?.status, "runtime-hardware-rule-configured");
  assert.equal(matrix.find((row) => row.code === "NX737J")?.status, "legacy-programmer-verified-hardware-id-pending");
  assert.equal(matrix.find((row) => row.code === "NX619J")?.specialHeader, true);
  assert.equal(matrix.find((row) => row.code === "NX619J")?.status, "legacy-programmer-verified-hardware-id-pending");
  assert.deepEqual(matrix.find((row) => row.code === "NX606J")?.artifact.evidence.imageVariants.includes("SDM845LA"), true);

  const configuredModels = structuredClone(catalog.models);
  configuredModels.find((model) => model.code === "NX737J").firehoseMatch = { edlChipIds: ["0x1234"] };
  const configuredMatrix = await buildProgrammerCandidateMatrix(configuredModels, programmersRoot);
  assert.equal(configuredMatrix.find((row) => row.code === "NX737J")?.status, "runtime-hardware-rule-configured");
});
