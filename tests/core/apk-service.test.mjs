import assert from "node:assert/strict";
import { access, copyFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ApkService } from "../../desktop/core/apk-service.mjs";
import { resourceTest } from "../helpers/resource-test.mjs";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(testDirectory, "..", "..");
const magiskApk = path.resolve(process.env.LSADH_MAGISK_APK || path.join(projectDirectory, "external/reference/中兴家族工具箱1.2.8-beta2/Magisk29.0.apk"));

resourceTest("real modern APK exposes metadata, signature and a renderable adaptive/vector icon", { resources: [magiskApk] }, async () => {
  const result = await new ApkService().inspectLocal(magiskApk);
  assert.equal(result.appName, "Magisk");
  assert.equal(result.packageName, "com.topjohnwu.magisk");
  assert.equal(result.versionName, "29.0");
  assert.equal(result.versionCode, 29000);
  assert.equal(result.minSdkVersion, 23);
  assert.equal(result.targetSdkVersion, 36);
  assert.equal(result.launcherActivity, "com.topjohnwu.magisk.ui.MainActivity");
  assert.match(result.signature.sha256, /^[0-9a-f]{64}$/);
  assert.match(result.icon.dataUrl, /^data:image\/svg\+xml;base64,/);
  const svg = Buffer.from(result.icon.dataUrl.split(",")[1], "base64").toString("utf8");
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /<(?:path|image|rect|circle)\b/);
  assert.doesNotMatch(svg, /<(?:script|foreignObject)\b/i);
});

resourceTest("installed APK comparison is bound to the requested device and user", { resources: [magiskApk] }, async () => {
  const calls = [];
  let pulledPath = null;
  const adbService = {
    async execute(args) {
      calls.push(args);
      const command = args.join(" ");
      if (command.includes("cmd package list packages")) return { stdout: "package:com.topjohnwu.magisk\n", stderr: "" };
      if (command.includes("dumpsys package")) return { stdout: "versionCode=28000 minSdk=23 targetSdk=35\nversionName=28.0\n", stderr: "" };
      if (command.includes("pm path")) return { stdout: "package:/data/app/com.topjohnwu.magisk/base.apk\n", stderr: "" };
      if (args[2] === "pull") {
        pulledPath = args[4];
        await copyFile(magiskApk, pulledPath);
        return { stdout: "1 file pulled", stderr: "" };
      }
      throw new Error(`Unexpected ADB call: ${command}`);
    },
  };
  const result = await new ApkService({ adbService }).inspect({ apkPath: magiskApk, serial: "DEVICE_SERIAL", user: 10 });
  assert.equal(result.installed.found, true);
  assert.equal(result.installed.user, 10);
  assert.equal(result.installed.versionCode, 28000);
  assert.equal(result.versionRelation, "upgrade");
  assert.equal(result.signatureMatch, true);
  assert.ok(calls.every((args) => args[0] === "-s" && args[1] === "DEVICE_SERIAL"));
  assert.ok(calls.some((args) => args.includes("10")));
  await assert.rejects(access(pulledPath));
});
