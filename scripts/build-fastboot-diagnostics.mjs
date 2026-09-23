import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = await readFile(path.join(root, "scripts/diagnose-windows-fastboot.ps1"), "utf8");
const payload = Buffer.from(script.replace(/^\uFEFF/, ""), "utf16le").toString("base64");
// Keep the Windows command line short. The complete script is embedded below
// exit /b, so the downloaded CMD does not need Node, a network or companion files.
const bootstrap = `$text = [IO.File]::ReadAllText($env:LSADH_DIAG_SELF); $encoded = ($text -split ':LSADH_PAYLOAD_BEGIN\\r?\\n', 2)[1].Trim(); & ([ScriptBlock]::Create([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($encoded))))`;
const command = [
  "@echo off",
  'set "LSADH_DIAG_SELF=%~f0"',
  "echo Reading Fastboot and USB driver status. Please wait...",
  `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${Buffer.from(bootstrap, "utf16le").toString("base64")}`,
  "if errorlevel 1 pause",
  "exit /b",
  ":LSADH_PAYLOAD_BEGIN",
  ...payload.match(/.{1,120}/g),
  "",
].join("\r\n");
const output = path.join(root, "release/Fastboot设备识别诊断.cmd");
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, command, "ascii");
console.log(output);
