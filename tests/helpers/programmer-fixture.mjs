import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runCommand } from "../../desktop/core/command-runner.mjs";

// Temporary, non-executable inputs for protocol tests with mocked commands.
// The real integrity gate still runs; vendor binaries have separate tests.
export async function useSyntheticProgrammers(context, service) {
  if (service.runner === runCommand) throw new Error("Synthetic Programmer inputs require a mocked command runner");
  const root = await mkdtemp(path.join(os.tmpdir(), "lsadh-programmer-fixture-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const models = await service.getModels();
  const candidates = [];
  for (const model of models) {
    const filename = path.resolve(root, "programmers", model.programmer);
    if (!filename.startsWith(path.join(root, "programmers") + path.sep)) throw new Error("Fixture path escapes temporary directory");
    const bytes = Buffer.from(`Non-executable unit-test Programmer fixture: ${model.code}\n`);
    await mkdir(path.dirname(filename), { recursive: true });
    await writeFile(filename, bytes);
    candidates.push({
      code: model.code, programmer: model.programmer, legacyVerified: true,
      artifact: {
        primaryFilename: path.basename(filename),
        files: [{ filename: path.basename(filename), size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }],
      },
    });
  }
  const manifest = path.join(root, "programmer-candidates.json");
  await writeFile(manifest, JSON.stringify({ version: 1, models: candidates }));
  service.toolRoot = root;
  service.programmerCandidatesPath = manifest;
  service.programmerCandidates = null;
}
