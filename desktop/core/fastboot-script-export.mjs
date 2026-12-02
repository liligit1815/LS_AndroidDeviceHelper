import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {lstat, mkdir, open, realpath, writeFile} from 'node:fs/promises';
import {verifyImageDirectorySource} from './fastboot-directory-source.mjs';

const fail = (code, message) => Object.assign(new Error(message), {code});
const abort = signal => { if (signal?.aborted) throw Object.assign(fail('FASTBOOT_EXPORT_CANCELLED', '已取消导出；已创建的输出目录保留供检查'), {name: 'AbortError'}); };
const digest = value => createHash('sha256').update(value).digest('hex');
const identity = s => ({dev: String(s.dev), ino: String(s.ino), size: String(s.size), mtimeNs: String(s.mtimeNs), ctimeNs: String(s.ctimeNs)});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const contained = (root, target) => { const relative = path.relative(root, target); return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative); };
const absolute = value => { if (typeof value !== 'string' || !path.isAbsolute(value) || /[\0\r\n"]/.test(value)) throw fail('FASTBOOT_EXPORT_PATH_INVALID', '导出需要有效的绝对路径'); return path.resolve(value); };

async function fileSnapshot(file, signal) {
  abort(signal);
  const before = await lstat(file, {bigint: true});
  if (!before.isFile() || before.isSymbolicLink() || await realpath(file) !== file || !Number.isSafeInteger(Number(before.size))) throw fail('FASTBOOT_EXPORT_SOURCE_UNSAFE', '来源或 Fastboot 必须为常规文件');
  const h = await open(file, 'r'), hash = createHash('sha256');
  try {
    if (!same(identity(before), identity(await h.stat({bigint: true})))) throw fail('FASTBOOT_EXPORT_SOURCE_CHANGED', '导出期间来源变化');
    const buffer = Buffer.alloc(1024 * 1024); let position = 0;
    while (position < Number(before.size)) { abort(signal); const {bytesRead} = await h.read(buffer, 0, Math.min(buffer.length, Number(before.size) - position), position); if (!bytesRead) throw fail('FASTBOOT_EXPORT_SOURCE_CHANGED', '来源被截断'); hash.update(buffer.subarray(0, bytesRead)); position += bytesRead; }
    if (!same(identity(before), identity(await h.stat({bigint: true}))) || !same(identity(before), identity(await lstat(file, {bigint: true})))) throw fail('FASTBOOT_EXPORT_SOURCE_CHANGED', '导出期间来源变化');
    return {path: file, fileSize: Number(before.size), sha256: hash.digest('hex'), identity: identity(before)};
  } finally { await h.close(); }
}

// This fixed PowerShell program only invokes the bound native executable with
// argv assembled from validated fields. No Invoke-Expression or cmd commands.
const RUNNER = String.raw`param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$held = New-Object System.Collections.Generic.List[System.IO.FileStream]
$results = New-Object System.Collections.Generic.List[object]
$phaseReports = New-Object System.Collections.Generic.List[object]
$script:transitionWatch = $null
$reportPath = Join-Path $PSScriptRoot ('run-' + [Guid]::NewGuid().ToString('N') + '.json')
$script:status = 'preflight'
function Save-Report {
  $groups = @()
  foreach ($group in $manifest.slotGroups) {
    $outcomes = @(); $completedSlots = @()
    for ($i = 0; $i -lt $group.stepIds.Count; $i++) {
      $stepId = $group.stepIds[$i]; $partition = $group.partitions[$i]; $slot = $partition.Substring($partition.Length - 1)
      $entry = @($results | Where-Object { $_.stepId -ceq $stepId })
      $state = if ($entry.Count -eq 1) { $entry[0].status } else { 'not-executed' }
      if ($state -ceq 'success') { $completedSlots += $slot }
      $outcomes += [pscustomobject]@{stepId=$stepId;slot=$slot;partition=$partition;status=$state}
    }
    $state = if ($group.selectionStatus -ceq 'omitted') { 'omitted' } elseif ($completedSlots.Count -eq 2) { 'completed' } elseif ($completedSlots.Count -gt 0) { 'partial' } elseif (@($outcomes | Where-Object { @('uncertain','failed') -ccontains $_.status }).Count -gt 0) { 'failed' } else { 'not-started' }
    $groups += [pscustomobject]@{groupId=$group.groupId;basePartition=$group.basePartition;status=$state;completedSlots=$completedSlots;outcomes=$outcomes}
  }
  $body = [ordered]@{schemaVersion=2;planId=$manifest.planId;planHash=$manifest.planHash;serial=$manifest.serial;status=$script:status;phases=@($phaseReports.ToArray());slotGroups=$groups;results=@($results.ToArray());updatedAt=[DateTime]::UtcNow.ToString('o')}
  [IO.File]::WriteAllText($reportPath, ($body | ConvertTo-Json -Depth 20), (New-Object Text.UTF8Encoding($false)))
}
function No-Links([string]$value) {
  $cursor = [IO.Path]::GetFullPath($value)
  while ($cursor) {
    $entry = Get-Item -LiteralPath $cursor -Force
    if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Reparse point is not permitted: $cursor" }
    $next = [IO.Path]::GetDirectoryName($cursor)
    if ($next -eq $cursor) { break }; $cursor = $next
  }
}
function File-Hash([string]$file) {
  No-Links $file
  $stream = [IO.File]::Open($file, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
  try { $sha = [Security.Cryptography.SHA256]::Create(); try { return ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() } } finally { $stream.Dispose() }
}
function Native-Argument([string]$value) {
  if ($value.Contains('"') -or $value.Contains([char]0) -or $value.Contains([char]10) -or $value.Contains([char]13)) { throw 'Invalid native argument' }
  return '"' + [regex]::Replace($value, '(\\+)$', '$1$1') + '"'
}
function Fastboot([string[]]$arguments, [bool]$mutation = $false) {
  if ((File-Hash $manifestPath) -cne '__MANIFEST_SHA256__') { throw 'Manifest changed' }
  if ((File-Hash $manifest.fastboot.path) -cne $manifest.fastboot.sha256) { throw 'Fastboot executable changed' }
  $timeout = 15000
  if (-not $mutation -and $null -ne $script:transitionWatch) {
    $remaining = $manifest.transitionTimeoutMs - $script:transitionWatch.ElapsedMilliseconds
    if ($remaining -le 0) { throw 'Mode transition timed out' }; $timeout = [int][Math]::Min($timeout, $remaining)
  }
  $start = New-Object Diagnostics.ProcessStartInfo
  $start.FileName = $manifest.fastboot.path
  $start.UseShellExecute = $false; $start.CreateNoWindow = $true
  $start.RedirectStandardOutput = $true; $start.RedirectStandardError = $true
  $start.Arguments = (($arguments | ForEach-Object { Native-Argument $_ }) -join ' ')
  $process = New-Object Diagnostics.Process; $process.StartInfo = $start
  try {
    if (-not $process.Start()) { throw 'Fastboot could not start' }
    $out = $process.StandardOutput.ReadToEndAsync(); $err = $process.StandardError.ReadToEndAsync()
    if ($mutation) { $process.WaitForExit() }
    elseif (-not $process.WaitForExit($timeout)) { $process.Kill(); $process.WaitForExit(); throw 'Fastboot read timed out' }
    $text = $out.GetAwaiter().GetResult() + [Environment]::NewLine + $err.GetAwaiter().GetResult()
    if ($process.ExitCode -ne 0 -or $text -match '(?i)\bFAILED\b|(?m)^\s*fastboot:\s*error:') { throw ('Fastboot failed: ' + $text.Trim()) }
    if ($mutation -and $text -notmatch '(?i)\bOKAY\b') { throw 'Fastboot did not explicitly confirm the write command' }
    return $text
  } finally { $process.Dispose() }
}
function Variable([string]$key) {
  $text = Fastboot @('-s', $manifest.serial, 'getvar', $key)
  $values = @()
  foreach ($line in ($text -split '\r?\n')) {
    $clean = ($line.Trim() -replace '^\((?:bootloader|fastboot)\)\s*', '')
    $match = [regex]::Match($clean, '^' + [regex]::Escape($key) + '\s*:\s*(.*?)\s*$')
    if ($match.Success) { $values += $match.Groups[1].Value }
  }
  $unique = @($values | Select-Object -Unique)
  if ($unique.Count -ne 1 -or -not $unique[0]) { throw "Missing or conflicting getvar: $key" }
  return [string]$unique[0]
}
function Device-Count {
  $list = Fastboot @('devices', '-l')
  $matches = @($list -split '\r?\n' | Where-Object { $_ -cmatch ('^' + [regex]::Escape($manifest.serial) + '\s+fastboot(?:\s|$)') })
  return $matches.Count
}
function Identity {
  if ((Device-Count) -ne 1) { throw 'Bound serial is missing or duplicated' }
  $serial = Variable 'serialno'; $product = Variable 'product'; $mode = Variable 'is-userspace'; $unlocked = Variable 'unlocked'
  if ($serial -cne $manifest.serial -or $product -cne $manifest.expectedProduct -or $unlocked -cne 'yes' -or @('yes','no') -cnotcontains $mode) { throw 'Device identity, product, mode or unlocked guard failed' }
  $count = Variable 'slot-count'; $bootSlot = Variable 'has-slot:boot'; $slot = ''
  if ($count -ceq '2' -and $bootSlot -ceq 'yes') { $slot = Variable 'current-slot'; if (@('a','b') -cnotcontains $slot) { throw 'Unknown current slot' } }
  elseif ($count -cne '0' -or $bootSlot -cne 'no') { throw 'Unknown slot layout' }
  $value = [ordered]@{serial=$serial;product=$product;mode=$mode;unlocked=$unlocked;slotCount=$count;bootSlot=$bootSlot;slot=$slot}
  foreach ($check in $manifest.checks) {
    if ($check.kind -ceq 'anti') { $anti = Variable 'anti'; if ($anti -cnotmatch '^(0|[1-9][0-9]*)$' -or $anti.Length -gt 16 -or [decimal]$anti -gt $check.maximum) { throw 'Anti rollback guard failed' }; $value.anti = $anti }
    elseif ($check.kind -ceq 'crc') { $crc = Variable 'crc'; if ($crc -cne '1') { throw 'CRC guard failed' }; $value.crc = $crc }
  }
  return [pscustomobject]$value
}
function Geometry($step, $device) {
  $base = $step.partition -creplace '_[ab]$', ''
  $hasSlot = Variable ('has-slot:' + $base)
  if (@('yes','no') -cnotcontains $hasSlot) { throw 'Unknown partition slot property' }
  if ($step.partition -cmatch '_[ab]$' -and $hasSlot -cne 'yes') { throw 'Explicit slot was not verified' }
  $partition = $step.partition
  if ($hasSlot -ceq 'yes') { if (-not $device.slot) { throw 'Partition needs verified slot' }; if ($partition -cnotmatch '_[ab]$') { $partition += '_' + $device.slot } }
  $logical = Variable ('is-logical:' + $partition)
  if (@('yes','no') -cnotcontains $logical) { throw 'Unknown logical partition property' }
  $requiredMode = if ($logical -ceq 'yes') { 'yes' } elseif ($step.requiredMode -ceq 'fastbootd') { 'yes' } else { 'no' }
  if ($requiredMode -cne $device.mode) { throw 'Partition needs a different mode' }
  if ($null -ne $step.slotConstraint -and ($device.slotCount -cne '2' -or $device.bootSlot -cne 'yes' -or $hasSlot -cne 'yes')) { throw 'Explicit both slots requires verified dual-slot device and partition' }
  $size = Variable ('partition-size:' + $partition)
  if ($size -cmatch '^0x[0-9a-fA-F]+$') { $capacity = [Convert]::ToUInt64($size.Substring(2), 16) }
  elseif ($size -cmatch '^[0-9]+$') { $capacity = [UInt64]::Parse($size) }
  else { throw 'Unknown partition capacity' }
  if ($capacity -eq 0 -or $capacity -gt 9007199254740991 -or $step.expandedSize -gt $capacity) { throw 'Image exceeds verified partition capacity' }
  return [pscustomobject][ordered]@{partition=$partition;capacity=$capacity;logical=$logical;hasSlot=$hasSlot;requiredMode=$requiredMode}
}
function Same($left, $right) { return (($left | ConvertTo-Json -Compress -Depth 20) -ceq ($right | ConvertTo-Json -Compress -Depth 20)) }
function Bound-Identity($expected, $actual, [string]$mode) {
  foreach ($property in $expected.PSObject.Properties) {
    if ($property.Name -cne 'mode' -and $property.Value -cne $actual.($property.Name)) { throw ('Bound identity changed: ' + $property.Name) }
  }
  if ($mode -and $actual.mode -cne $mode) { throw 'Device mode changed before step' }
}
function Wait-Mode($expected, [string]$target) {
  $mode = if ($target -ceq 'fastbootd') { 'yes' } else { 'no' }
  $script:transitionWatch = [Diagnostics.Stopwatch]::StartNew()
  try {
    while ($script:transitionWatch.ElapsedMilliseconds -lt $manifest.transitionTimeoutMs) {
      $count = Device-Count
      if ($count -gt 1) { throw 'Bound serial duplicated after reboot' }
      if ($count -eq 1) {
        $fresh = Identity
        Bound-Identity $expected $fresh ''
        if ($script:transitionWatch.ElapsedMilliseconds -ge $manifest.transitionTimeoutMs) { throw 'Mode transition timed out' }
        if ($fresh.mode -ceq $mode) { return $fresh }
      }
      $remaining = $manifest.transitionTimeoutMs - $script:transitionWatch.ElapsedMilliseconds
      if ($remaining -le 0) { break }
      Start-Sleep -Milliseconds ([int][Math]::Min($manifest.pollIntervalMs, $remaining))
    }
    throw 'Mode transition timed out; only the originally bound serial was eligible'
  } finally { $script:transitionWatch.Stop(); $script:transitionWatch = $null }
}
function Inspect-Phase($phase, $device, $baseline) {
  $report = $phaseReports[$phase.index]; $report.status = 'checking'; $report.mode = $device.mode
  Save-Report
  try {
    if ($phase.mode -cne 'current') {
      $required = if ($phase.mode -ceq 'fastbootd') { 'yes' } else { 'no' }
      Bound-Identity $baseline $device $required
    }
    $geometry = @{}; $targets = @{}
    foreach ($step in $manifest.steps | Where-Object { $_.phaseId -ceq $phase.phaseId }) {
      if ($step.action -ceq 'flash') {
        $value = Geometry $step $device
        if ($targets.ContainsKey($value.partition)) { throw 'Multiple steps resolve to the same actual partition in a phase' }
        $targets[$value.partition] = $true; $geometry[$step.id] = $value
        $report.targets += [pscustomobject]@{stepId=$step.id;partition=$value.partition;capacity=$value.capacity;logical=$value.logical;hasSlot=$value.hasSlot}
        Write-Host ($phase.phaseId + ': ' + $value.partition + ' <- ' + $step.relativePath + ' (' + $step.expandedSize + ' bytes)')
      }
    }
    Bound-Identity $baseline (Identity) $device.mode
    Sources
    $report.status = 'verified'; Save-Report
    return $geometry
  } catch { $report.status = 'blocked'; $report.error = $_.Exception.Message; Save-Report; throw }
}
function Sources {
  if ((File-Hash $manifestPath) -cne '__MANIFEST_SHA256__') { throw 'Manifest changed' }
  No-Links $script:sourceRoot
  if ($null -ne $manifest.directoryMembers) {
    $actual = @(Get-ChildItem -LiteralPath $script:sourceRoot -Force)
    if ($actual.Count -ne $manifest.directoryMembers.Count) { throw 'Source directory membership changed' }
    foreach ($member in $manifest.directoryMembers) {
      $entry = @($actual | Where-Object { $_.Name -ceq $member.name })
      if ($entry.Count -ne 1) { throw 'Source member missing or renamed' }
      $type = if (($entry[0].Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { 'link' } elseif ($entry[0].PSIsContainer) { 'directory' } else { 'file' }
      if ($type -cne $member.type -or $type -ceq 'link') { throw 'Source member type changed or linked' }
    }
  }
  foreach ($file in $manifest.sources) {
    $full = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot $file.relativePath))
    $rootPrefix = $script:sourceRoot.TrimEnd('\') + '\'
    if (-not $full.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase)) { throw 'Source path escapes root' }
    $info = Get-Item -LiteralPath $full -Force
    if ($info.PSIsContainer -or $info.Length -ne $file.fileSize -or (File-Hash $full) -cne $file.sha256) { throw 'Source hash or size changed' }
  }
}
try {
  $manifestPath = Join-Path $PSScriptRoot 'manifest.json'
  if ((File-Hash $manifestPath) -cne '__MANIFEST_SHA256__') { throw 'Manifest changed' }
  $manifest = [IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json
  $script:activePhaseIndex = 0
  foreach ($phase in $manifest.phases) { $phaseReports.Add([pscustomobject]@{phaseId=$phase.phaseId;status='pending';mode=$null;targets=@();error=$null}) }
  foreach ($step in $manifest.steps) { $results.Add([pscustomobject][ordered]@{stepId=$step.id;phaseId=$step.phaseId;action=$step.action;partition=$null;target=$step.target;status='not-executed';commandAccepted=$false;modeVerified=$false;error=$null}) }
  $script:sourceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot $manifest.relativeSourceRoot))
  Sources
  foreach ($file in $manifest.sources) {
    $full = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot $file.relativePath))
    $held.Add([IO.File]::Open($full, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read))
  }
  $held.Add([IO.File]::Open($manifest.fastboot.path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read))
  $held.Add([IO.File]::Open($manifestPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read))
  Sources
  $device = Identity; $baseline = $device
  if ($manifest.requiresDualSlot -and ($device.slotCount -cne '2' -or $device.bootSlot -cne 'yes')) { throw 'Plan requires a verified dual-slot device' }
  $geometry = Inspect-Phase $manifest.phases[0] $device $baseline
  Sources
  foreach ($phase in $manifest.phases | Select-Object -Skip 1) { Write-Host ($phase.phaseId + ' (' + $phase.mode + '): capacity and targets pending until original device enters this mode') }
  Write-Host ('Bound device: ' + $manifest.serial + '; product: ' + $manifest.expectedProduct)
  Write-Host 'Flashing can destroy data. Device write commands wait until completion; do not close this window.'
  $confirmation = Read-Host ('Type FLASH ' + $manifest.serial + ' to continue')
  if ($confirmation -cne ('FLASH ' + $manifest.serial)) { throw 'Confirmation did not match; no write sent' }
  $script:status = 'running'; Save-Report
  foreach ($phase in $manifest.phases) {
    $script:activePhaseIndex = $phase.index
    if ($phase.index -gt 0) { $geometry = Inspect-Phase $phase $device $baseline }
    foreach ($step in $manifest.steps | Where-Object { $_.phaseId -ceq $phase.phaseId }) {
      Bound-Identity $baseline (Identity) $device.mode
      if ($step.action -ceq 'flash') { if (-not (Same $geometry[$step.id] (Geometry $step $device))) { throw 'Partition geometry changed before step' } }
      Sources
      $entry = $results | Where-Object { $_.stepId -ceq $step.id }
      $entry.status = 'uncertain'; Save-Report
      try {
        if ($step.action -ceq 'flash') {
          $entry.partition = $geometry[$step.id].partition
          $image = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot $step.relativePath))
          $output = Fastboot @('-s', $manifest.serial, 'flash', $entry.partition, $image) $true
        } elseif ($step.target -ceq 'system') { $output = Fastboot @('-s', $manifest.serial, 'reboot') $true }
        elseif ($step.target -ceq 'bootloader') { $output = Fastboot @('-s', $manifest.serial, 'reboot-bootloader') $true }
        elseif ($step.target -ceq 'fastbootd') { $output = Fastboot @('-s', $manifest.serial, 'reboot', 'fastboot') $true }
        else { $output = Fastboot @('-s', $manifest.serial, 'reboot', 'recovery') $true }
        Write-Host $output.Trim(); $entry.commandAccepted = $true; Save-Report
        if (@('bootloader','fastbootd') -ccontains $step.target) {
          $entry.status = 'waiting-for-mode'; Save-Report
          $device = Wait-Mode $baseline $step.target
          $entry.modeVerified = $true
        }
        $entry.status = 'success'; Save-Report
      } catch { $entry.error = $_.Exception.Message; if ($entry.status -ceq 'waiting-for-mode') { $entry.status = 'transition-unverified' }; Save-Report; throw }
    }
    $phaseReports[$phase.index].status = 'complete'; Save-Report
  }
  $script:status = 'complete'; Save-Report; Write-Host ('Completed. Report: ' + $reportPath); exit 0
} catch {
  $script:status = 'failed'
  if ($phaseReports.Count -gt 0) {
    $active = $phaseReports[$script:activePhaseIndex]
    if (@('blocked','complete') -cnotcontains $active.status) { $active.status = 'failed'; $active.error = $_.Exception.Message }
  }
  if (Get-Variable manifest -ErrorAction SilentlyContinue) { try { Save-Report } catch {} }
  [Console]::Error.WriteLine($_.Exception.Message); [Console]::Error.WriteLine('Stopped. Remaining steps were not sent. Report: ' + $reportPath); exit 1
} finally { foreach ($stream in $held) { $stream.Dispose() } }
`;

/** Purely local export. The caller authenticates planId/hash and confirmation. */
export async function exportFastbootPlanScript({plan, serial, fastbootPath, outputDirectory, signal, onProgress, transitionTimeoutMs = 120000, pollIntervalMs = 500} = {}) {
  abort(signal);
  if (!plan?.canInspect || plan.diagnostics?.some(item => item.severity === 'error')) throw fail('FASTBOOT_EXPORT_PLAN_BLOCKED', '请先处理计划中的阻断项');
  if (typeof serial !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(serial)) throw fail('FASTBOOT_EXPORT_SERIAL_INVALID', '导出必须指定明确设备序列号');
  const selected = plan.steps?.filter(step => step.selected);
  if (!Number.isSafeInteger(transitionTimeoutMs) || transitionTimeoutMs < 1 || transitionTimeoutMs > 300000 || !Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 1 || pollIntervalMs > 5000) throw fail('FASTBOOT_EXPORT_OPTIONS_INVALID', '模式等待参数无效');
  if (!selected?.some(step => step.action === 'flash') || selected.some((step, i) => step.action !== 'flash' && !(step.action === 'reboot' && (['bootloader', 'fastbootd'].includes(step.target) || ['system', 'recovery'].includes(step.target) && i === selected.length - 1)))) throw fail('FASTBOOT_EXPORT_UNSUPPORTED', '导出支持镜像刷写、Bootloader/Fastbootd 切换与末尾重启；擦除、切槽、OEM 或动态分区创建删除尚不支持');
  const phases = [{phaseId: 'phase-1', index: 0, mode: 'current', stepIds: [], enteredByStepId: null, transitionStepId: null}], phaseByStep = new Map();
  for (const step of selected) {
    if (typeof step.id !== 'string' || !/^[A-Za-z0-9_.:-]{1,80}$/.test(step.id) || phaseByStep.has(step.id)) throw fail('FASTBOOT_EXPORT_PHASE_INVALID', '步骤 ID 无效或重复');
    const phase = phases.at(-1); phase.stepIds.push(step.id); phaseByStep.set(step.id, phase.phaseId);
    if (step.phaseId !== undefined && step.phaseId !== phase.phaseId || step.requiredMode !== undefined && (!['bootloader', 'fastbootd'].includes(step.requiredMode) || step.requiredMode !== phase.mode)) throw fail('FASTBOOT_EXPORT_PHASE_INVALID', '步骤来源要求的模式与计划阶段不一致');
    if (step.action === 'reboot' && ['bootloader', 'fastbootd'].includes(step.target)) {
      phase.transitionStepId = step.id;
      phases.push({phaseId: `phase-${phases.length + 1}`, index: phases.length, mode: step.target, stepIds: [], enteredByStepId: step.id, transitionStepId: null});
    }
  }
  if (plan.hasTransitions !== undefined && plan.hasTransitions !== (phases.length > 1) || plan.phases && !same(plan.phases.map(({phaseId, index, mode, stepIds, enteredByStepId, transitionStepId}) => ({phaseId, index, mode, stepIds, enteredByStepId, transitionStepId})), phases)) throw fail('FASTBOOT_EXPORT_PHASE_INVALID', '公开阶段快照与实际选择步骤不一致');
  const slotGroups = new Map();
  for (const step of selected.filter(item => item.slotConstraint !== undefined)) {
    const constraint = step.slotConstraint;
    if (!constraint || constraint.kind !== 'explicit-both' || !/^[A-Za-z0-9_.:-]{1,80}$/.test(constraint.groupId ?? '') || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(constraint.basePartition ?? '') || !['a', 'b'].includes(constraint.slot) || !same(constraint.requiredSlots, ['a', 'b']) || step.partition !== `${constraint.basePartition}_${constraint.slot}` || typeof constraint.sourcePartition !== 'string') throw fail('FASTBOOT_EXPORT_SLOT_INVALID', '双槽约束不完整或未知');
    if (!slotGroups.has(constraint.groupId)) slotGroups.set(constraint.groupId, []); slotGroups.get(constraint.groupId).push(step);
  }
  for (const group of slotGroups.values()) {
    const [first, second] = group;
    if (group.length !== 2 || !same(group.map(step => step.slotConstraint.slot).sort(), ['a', 'b']) || first.slotConstraint.basePartition !== second.slotConstraint.basePartition || first.slotConstraint.sourcePartition !== second.slotConstraint.sourcePartition || first.image?.path !== second.image?.path || first.image?.sha256 !== second.image?.sha256 || first.requiredMode !== second.requiredMode || phaseByStep.get(first.id) !== phaseByStep.get(second.id)) throw fail('FASTBOOT_EXPORT_SLOT_INVALID', '明确双槽组必须在同阶段以同一镜像完整选择 A/B 两项');
  }
  if (plan.requiresDualSlots !== undefined && plan.requiresDualSlots !== (slotGroups.size > 0)) throw fail('FASTBOOT_EXPORT_SLOT_INVALID', '计划双槽要求与所选步骤不一致');
  const exportedSlotGroups = [...slotGroups.entries()].map(([groupId, group]) => ({groupId, basePartition: group[0].slotConstraint.basePartition, stepIds: group.map(step => step.id), partitions: group.map(step => step.partition), selectionStatus: 'complete'}));
  const publicGroupIds = new Set();
  for (const group of plan.slotGroups ?? []) {
    if (!group || !['complete', 'partial', 'omitted'].includes(group.selectionStatus) || typeof group.groupId !== 'string' || !Array.isArray(group.stepIds) || !Array.isArray(group.partitions) || group.stepIds.length !== 2 || group.partitions.length !== 2 || !same([...group.partitions].sort(), [`${group.basePartition}_a`, `${group.basePartition}_b`])) throw fail('FASTBOOT_EXPORT_SLOT_INVALID', '公开双槽组结构无效');
    if (group.selectionStatus === 'partial') throw fail('FASTBOOT_EXPORT_SLOT_INVALID', '计划仍有未完整选择的双槽组');
    if (publicGroupIds.has(group.groupId)) throw fail('FASTBOOT_EXPORT_SLOT_INVALID', '公开双槽组 ID 重复');
    publicGroupIds.add(group.groupId);
    if (group.selectionStatus === 'complete' && !exportedSlotGroups.some(item => item.groupId === group.groupId && same([...item.stepIds].sort(), [...group.stepIds].sort()))) throw fail('FASTBOOT_EXPORT_SLOT_INVALID', '公开双槽组与选择步骤不一致');
    if (group.selectionStatus === 'omitted') {
      if (slotGroups.has(group.groupId) || group.stepIds.some(id => phaseByStep.has(id))) throw fail('FASTBOOT_EXPORT_SLOT_INVALID', '略过的双槽组仍有已选步骤');
      exportedSlotGroups.push({groupId: group.groupId, basePartition: group.basePartition, stepIds: group.stepIds, partitions: group.partitions, selectionStatus: 'omitted'});
    }
  }
  if (plan.checks?.some(check => !['product', 'anti', 'crc'].includes(check.kind) || check.kind === 'anti' && (!Number.isSafeInteger(check.maximum) || check.maximum < 0) || check.kind === 'crc' && check.value !== '1')) throw fail('FASTBOOT_EXPORT_CHECK_UNSUPPORTED', '设备检查条件无法安全导出');
  const products = [...new Set(plan.checks?.filter(check => check.kind === 'product').map(check => check.value))];
  if (products.length !== 1 || !/^[A-Za-z0-9_.-]+$/.test(products[0])) throw fail('FASTBOOT_EXPORT_PRODUCT_REQUIRED', '导出必须绑定固件明确要求的 product');
  const root = await realpath(absolute(plan.rootDirectory)), output = await realpath(absolute(outputDirectory));
  if (!(await lstat(output)).isDirectory() || contained(root, output)) throw fail('FASTBOOT_EXPORT_OUTPUT_INVALID', '输出目录须位于来源目录之外，避免改变目录快照');
  const tool = await fileSnapshot(absolute(fastbootPath), signal);
  if (path.extname(tool.path).toLowerCase() !== '.exe') throw fail('FASTBOOT_EXPORT_TOOL_INVALID', '请选择 Windows Fastboot 可执行文件');
  const sourceMap = new Map();
  for (const file of [plan.source, ...(plan.sourceFiles ?? []), ...(plan.checkFiles ?? []), ...selected.map(step => step.image)].filter(Boolean)) {
    const full = absolute(file.path);
    if (!contained(root, full)) throw fail('FASTBOOT_EXPORT_SOURCE_UNSAFE', '来源文件超出固件目录');
    const fresh = await fileSnapshot(full, signal);
    if (fresh.sha256 !== file.sha256 || fresh.fileSize !== file.fileSize || file.identity && !same(fresh.identity, file.identity)) throw fail('FASTBOOT_EXPORT_SOURCE_CHANGED', '计划来源已变化');
    sourceMap.set(full, fresh);
  }
  if (plan.directorySnapshot) {
    await verifyImageDirectorySource(plan.directorySnapshot, {signal});
    for (const member of plan.directorySnapshot.members) {
      if (!['file', 'directory'].includes(member.type)) throw fail('FASTBOOT_EXPORT_SOURCE_UNSAFE', '导出目录不能包含链接或特殊文件');
      if (member.type === 'file') { const full = path.join(root, member.name); if (!sourceMap.has(full)) sourceMap.set(full, await fileSnapshot(full, signal)); }
    }
  }
  const steps = selected.map(step => {
    if (step.action === 'reboot') return {id: step.id, phaseId: phaseByStep.get(step.id), action: step.action, target: step.target};
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(step.partition) || /_ab$/i.test(step.partition) || !step.image || !['raw', 'sparse'].includes(step.image.format) || !Number.isSafeInteger(step.image.expandedSize) || step.image.expandedSize <= 0 || step.protected || step.reasons?.length) throw fail('FASTBOOT_EXPORT_STEP_INVALID', '所选步骤没有完整的安全镜像与分区信息');
    if (step.image.format === 'sparse' && (!/^[a-f0-9]{64}$/.test(step.image.expandedSha256) || !step.image.checksums)) throw fail('FASTBOOT_EXPORT_SPARSE_UNVERIFIED', 'Sparse 缺少完整校验记录');
    return {id: step.id, phaseId: phaseByStep.get(step.id), action: 'flash', target: null, requiredMode: step.requiredMode ?? null, slotConstraint: step.slotConstraint ?? null, partition: step.partition, imagePath: step.image.path, expandedSize: step.image.expandedSize, format: step.image.format, sourceSha256: step.image.sha256, expandedSha256: step.image.expandedSha256 ?? null, protection: step.selectionRequired ?? {}, provenance: step.provenance ?? null};
  });
  let result = {directory: null, batPath: null, runnerPath: null, manifestPath: null, files: [], warnings: [], planId: plan.planId, planHash: plan.planHash, serial, status: 'failed', cancelled: false, cleanup: {status: 'not-created'}};
  try {
    const directory = path.join(output, `Fastboot_${new Date().toISOString().replace(/[:.]/g, '-')}_${randomUUID().slice(0, 8)}`);
    if (path.isAbsolute(path.relative(directory, root))) throw fail('FASTBOOT_EXPORT_DIFFERENT_VOLUME', '输出与来源须位于同一卷，以保留相对镜像路径');
    await mkdir(directory); result.directory = directory; result.cleanup = {status: 'retained', reason: '导出产物或部分产物保留供检查，不覆盖或删除已有文件'};
    const ownedStat = await lstat(directory, {bigint: true});
    const ownedIdentity = {dev: String(ownedStat.dev), ino: String(ownedStat.ino)};
    result.directoryIdentity = ownedIdentity;
    const requireOwnedDirectory = async () => {
      let current, canonical;
      try { current = await lstat(directory, {bigint: true}); canonical = await realpath(directory); } catch { /* Missing output is also a lost owned directory. */ }
      if (!current?.isDirectory() || current.isSymbolicLink() || canonical !== directory || !same(ownedIdentity, {dev: String(current.dev), ino: String(current.ino)})) {
        result.directoryChanged = true;
        result.files = result.files.map(file => ({...file, pathVerified: false}));
        result.cleanup = {status: 'retained', reason: '原输出目录已被移动或替换；未追踪、写入或清理替换目录，原路径不再证明文件位置'};
        throw fail('FASTBOOT_EXPORT_OUTPUT_CHANGED', '本次输出目录身份变化，已停止发布');
      }
    };
    const relative = target => path.relative(directory, target).split(path.sep).join('\\');
    const manifest = {schemaVersion: 2, kind: 'lsadh-guarded-fastboot-export', createdAt: new Date().toISOString(), planId: plan.planId, planHash: plan.planHash, serial, expectedProduct: products[0], checks: plan.checks, phases, slotGroups: exportedSlotGroups, requiresDualSlot: slotGroups.size > 0, transitionTimeoutMs, pollIntervalMs, fastboot: {path: tool.path, sha256: tool.sha256}, relativeSourceRoot: relative(root), sources: [...sourceMap.values()].map(file => ({relativePath: relative(file.path), fileSize: file.fileSize, sha256: file.sha256})), directoryMembers: plan.directorySnapshot?.members.map(({name, type}) => ({name, type})) ?? null, steps: steps.map(step => { if (!step.imagePath) return step; const {imagePath, ...rest} = step; return {...rest, relativePath: relative(imagePath)}; }), exclusions: plan.excluded ?? [], limitations: ['No device readback verification; success means Fastboot reported success.', 'Future phase geometry remains pending until the original device enters that mode.', 'Unsigned local reports are integrity evidence, not manufacturer authenticity.']};
    const manifestText = JSON.stringify(manifest, null, 2) + '\n';
    const runner = RUNNER.replaceAll('__MANIFEST_SHA256__', digest(manifestText)).replace(/\r?\n/g, '\r\n');
    // Bypass is limited to this one child process. No machine/user execution
    // policy, profile, registry or security setting is changed.
    const bat = '@echo off\r\nsetlocal DisableDelayedExpansion\r\n"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0runner.ps1"\r\nset "LSADH_RESULT=%ERRORLEVEL%"\r\necho.\r\npause\r\nexit /b %LSADH_RESULT%\r\n';
    for (const [name, content, field] of [['manifest.json', manifestText, 'manifestPath'], ['runner.ps1', runner, 'runnerPath']]) {
      abort(signal); await requireOwnedDirectory(); const destination = path.join(directory, name); await writeFile(destination, content, {encoding: 'utf8', flag: 'wx'}); result[field] = destination; result.files.push({name, path: destination, sha256: digest(content), bytes: Buffer.byteLength(content)}); await requireOwnedDirectory();
      try { onProgress?.({phase: 'exporting-script', completed: result.files.length, total: 3}); } catch {}
    }
    abort(signal);
    if (plan.directorySnapshot) await verifyImageDirectorySource(plan.directorySnapshot, {signal});
    for (const file of sourceMap.values()) if (!same(file.identity, identity(await lstat(file.path, {bigint: true})))) throw fail('FASTBOOT_EXPORT_SOURCE_CHANGED', '导出期间来源身份变化');
    abort(signal);
    // Publishing the BAT is the completion boundary. A late UI cancellation
    // cannot turn a fully published usable export into a cancelled result.
    const batPath = path.join(directory, 'flash.bat');
    await requireOwnedDirectory();
    await writeFile(batPath, bat, {encoding: 'utf8', flag: 'wx'});
    result.batPath = batPath; result.files.push({name: 'flash.bat', path: batPath, sha256: digest(bat), bytes: Buffer.byteLength(bat)});
    await requireOwnedDirectory();
    try { onProgress?.({phase: 'exporting-script', completed: 3, total: 3}); } catch {}
    await requireOwnedDirectory();
    for (const file of result.files) if ((await fileSnapshot(file.path)).sha256 !== file.sha256) throw fail('FASTBOOT_EXPORT_OUTPUT_CHANGED', '导出文件在发布期间被修改');
    result.status = 'complete';
    result.warnings = ['脚本运行时必须连接绑定设备并键入确认；每次进入目标模式后先完整检查该阶段，后续阶段容量不能提前视为已通过。', '镜像使用相对引用，不会复制；移动来源或修改清单会阻断。', '脚本仅确认 Fastboot 命令返回成功，不声称设备分区回读校验成功。'];
    return structuredClone(result);
  } catch (error) { result.cancelled = error.code === 'FASTBOOT_EXPORT_CANCELLED'; result.status = result.cancelled ? 'cancelled' : 'failed'; error.exportResult = structuredClone(result); throw error; }
}
