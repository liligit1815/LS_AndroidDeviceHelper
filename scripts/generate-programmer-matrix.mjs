import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildProgrammerCandidateMatrix } from "../desktop/core/programmer-metadata.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workspaceRoot = path.resolve(projectRoot, "..");
const catalogPath = path.join(projectRoot, "desktop/config/supported-models.json");
const programmersRoot = path.join(projectRoot, "tool/programmers");
const jsonPath = path.join(projectRoot, "desktop/config/programmer-candidates.json");
const markdownPath = path.join(workspaceRoot, "docs/programmer-candidate-matrix.md");

const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
if (!Array.isArray(catalog.models) || catalog.models.length !== 35) throw new Error("支持机型目录必须包含 35 项");
const models = await buildProgrammerCandidateMatrix(catalog.models, programmersRoot);

await writeFile(jsonPath, `${JSON.stringify({ version: 1, source: "tool/programmers + desktop/config/supported-models.json", models }, null, 2)}\n`, "utf8");

const escapeCell = (value) => String(value ?? "").replaceAll("|", "\\|").replaceAll("\n", " ");
const platformEvidence = (row) => [
  ...row.artifact.evidence.chipsets.map((value) => `chipset:${value}`),
  ...row.artifact.evidence.imageVariants.map((value) => `variant:${value}`),
  ...row.artifact.evidence.qcomPackages.map((value) => `pkg:${value}`),
].join("；") || "未从文件提取到可读平台字符串";
const runtimeRule = (row) => [
  ...row.runtimeRules.boardIds.map((value) => `Board ID=${value}`),
  ...row.runtimeRules.hwids.map((value) => `HWID=${value}`),
  ...row.runtimeRules.chipIds.map((value) => `Chip ID=${value}`),
  ...row.runtimeRules.edlChipIds.map((value) => `EDL Chip ID=${value}`),
].join("；") || "待实机采集";
const statusLabel = (row) => row.status === "runtime-hardware-rule-configured"
  ? "已配置运行时硬件匹配规则"
  : "Programmer 旧版实测可用；运行时硬件值待采集";

const markdown = [
  "# 9008 Programmer 候选矩阵",
  "",
  "本矩阵由应用内置 `tool/programmers` 文件及 35 机型目录自动生成。平台字符串与证书 HW_ID 仅作为审计候选证据，不会自动转化为 Firehose 放行规则。QIL 从 USB 硬件 ID 取得的 EDL Chip ID 必须配置为 `firehoseMatch.edlChipIds`；Sahara/Firehose 返回的 Chip/MSM ID 必须配置为 `firehoseMatch.chipIds`，两者禁止混用。运行时按 HWID/Board ID、Firehose Chip/MSM ID、EDL Chip ID加Firehose存储类型复核的顺序放行；更高优先级事实不匹配时不得回退。不得通过目录名或营销机型名称推断硬件身份。",
  "",
  "| 机型 | SoC（目录声明） | 存储 | Programmer | 文件内平台证据 | 证书 HW_ID 候选 | 运行时规则 | 验证状态 |",
  "|---|---|---|---|---|---|---|---|",
  ...models.map((row) => `| ${escapeCell(row.code)} | ${escapeCell(row.declaredSoc)} | ${escapeCell(row.storage)} | ${escapeCell(row.programmer)} | ${escapeCell(platformEvidence(row))} | ${escapeCell(row.artifact.evidence.certificateHwIds.join("；") || "无可读值")} | ${escapeCell(runtimeRule(row))} | ${escapeCell(statusLabel(row))}${row.specialHeader ? "；特殊文件头" : ""} |`),
  "",
  "## 状态口径",
  "",
  "- `已配置运行时硬件匹配规则`：配置中存在命名空间明确、可与QIL枚举或Sahara/Firehose返回值精确比较的硬件值；EDL Chip ID 单独匹配时还必须由同一次Firehose会话返回一致存储类型，且仍需按指定实机矩阵完成三次连续验收。",
  "- `Programmer 旧版实测可用；运行时硬件值待采集`：仅证明内置 Programmer 曾在旧版工具中实测可用，不等同于已取得当前 QIL 的硬件复核值。",
  "- 证书 HW_ID、`IMAGE_VARIANT_STRING`、QcomPkg 路径和 Sahara XML `chipset` 均保留来源证据，但不会单独授权任何 9008 读写。",
  "",
].join("\n");

await writeFile(markdownPath, markdown, "utf8");
process.stdout.write(`Generated ${models.length} Programmer candidate rows.\n${jsonPath}\n${markdownPath}\n`);
