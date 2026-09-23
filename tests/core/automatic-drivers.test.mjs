import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { OPLUS_INSTALLER, OPLUS_SHA256 } from "../../scripts/prepare-windows-drivers.mjs";
import { resourceTest } from "../helpers/resource-test.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const run = promisify(execFile);
const quote = value => "'" + value.replaceAll("'", "''") + "'";
async function clean(directory) {
  assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
  assert.ok(path.basename(directory).startsWith("lsadh-oplus-test-"));
  await rm(directory, { recursive: true, force: true });
}
test("OPLUS installer is awaited with no restart, quoted logging, and success/failure/reboot handling", { skip: process.platform !== "win32" }, async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "lsadh-oplus-test-"));
  const script = await readFile(path.join(root, "build/driver-install-functions.ps1"), "utf8");
  try {
    for (const [code, expected] of [[0,0],[3010,3010],[2,1],[5,1]]) {
      const ps = `
        $ErrorActionPreference = 'Stop'
        [Console]::OutputEncoding = [Text.Encoding]::UTF8
        . ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(script).toString("base64")}'))))
        $script:seen = $null
        $result = Install-OplusDriver 'C:\\含空格 driver\\OPLUS.exe' ${quote(path.join(temp, "test.log"))} {
          param($Executable, $Arguments)
          $script:seen = @{ executable=$Executable; arguments=$Arguments }
          return ${code}
        }
        @{ result=$result; seen=$script:seen } | ConvertTo-Json -Compress -Depth 4
      `;
      const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(ps,"utf16le").toString("base64")], { windowsHide:true });
      const actual = JSON.parse(stdout.trim());
      assert.equal(actual.result,expected);
      assert.match(actual.seen.executable,/含空格 driver/);
      assert.ok(actual.seen.arguments.includes("/NORESTART"));
      assert.ok(actual.seen.arguments.includes("/VERYSILENT"));
      assert.ok(actual.seen.arguments.includes("/RESTARTEXITCODE=3010"));
      assert.ok(actual.seen.arguments.some(arg=>/^\/LOG=".*"$/.test(arg)));
    }
  } finally { await clean(temp); }
});
resourceTest("original signed OPLUS validates without driver changes and rejects tampering", { resources: [path.join(root, "tool/drivers/windows")], skip: process.platform !== "win32" }, async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(),"lsadh-oplus-test-"));
  try {
    const drivers = path.join(temp,"含空格 drivers");
    await cp(path.join(root,"tool/drivers/windows"),drivers,{recursive:true});
    const args = ["-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",path.join(drivers,"automatic/install-drivers.ps1"),"-ValidateOnly","-LogPath",path.join(temp,"verify.log")];
    const result = await run("powershell.exe",args,{windowsHide:true});
    assert.match(result.stdout,/no drivers installed/);
    await writeFile(path.join(drivers,OPLUS_INSTALLER),"tampered");
    await assert.rejects(()=>run("powershell.exe",args,{windowsHide:true}),error=>error.code===1);
    assert.match(await readFile(path.join(temp,"verify.log"),"utf8"),/驱动文件校验失败/);
  } finally { await clean(temp); }
});
resourceTest("generated Windows drivers contain only OPLUS and its installation wrapper", { resources: [path.join(root, "tool/drivers/windows")] }, async () => {
  const driverRoot = path.join(root,"tool/drivers/windows");
  assert.deepEqual((await readdir(driverRoot)).sort(),[OPLUS_INSTALLER,"automatic"].sort());
  assert.deepEqual((await readdir(path.join(driverRoot,"automatic"))).sort(),["driver-install-functions.ps1","install-drivers.ps1","manifest.json"].sort());
  const manifest = JSON.parse(await readFile(path.join(driverRoot,"automatic/manifest.json"),"utf8"));
  assert.equal(manifest.sha256,OPLUS_SHA256);
  const installer = await readFile(path.join(root,"build/installer.nsh"),"utf8");
  assert.match(installer,/!macro customInstall[\s\S]*nsExec::ExecToLog/);
  assert.match(installer,/\$0 == 3010/);
});
