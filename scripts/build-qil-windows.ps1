[CmdletBinding()]
param(
    [string]$UpstreamArchive = '',
    [string]$BuildRoot = '',
    [string]$VisualStudioPath = '',
    [string]$Generator = 'Visual Studio 18 2026',
    [string]$Toolset = 'v142'
)
$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$patchRoot = Join-Path $repoRoot 'patches\qil'
$provenance = Get-Content -LiteralPath (Join-Path $patchRoot 'provenance.json') -Raw | ConvertFrom-Json
if (!$BuildRoot) { $BuildRoot = Join-Path $repoRoot 'release\qil-oem-build' }
$BuildRoot = [IO.Path]::GetFullPath($BuildRoot)
New-Item -ItemType Directory -Path $BuildRoot -Force | Out-Null
if (!$UpstreamArchive) {
    $cached = Join-Path $repoRoot 'release\qil-protocol-review\source.zip'
    if (Test-Path -LiteralPath $cached) { $UpstreamArchive = $cached }
    else { $UpstreamArchive = Join-Path $BuildRoot 'upstream.zip' }
}
$UpstreamArchive = [IO.Path]::GetFullPath($UpstreamArchive)
if (!(Test-Path -LiteralPath $UpstreamArchive)) {
    Invoke-WebRequest -Uri $provenance.upstream.archiveUrl -OutFile $UpstreamArchive
}
if ((Get-FileHash -LiteralPath $UpstreamArchive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $provenance.upstream.archiveSha256) {
    throw 'Upstream source archive checksum differs from the reviewed commit.'
}
$source = Join-Path $BuildRoot 'source'
if (!(Test-Path -LiteralPath $source)) {
    $extract = Join-Path $BuildRoot ('extract-' + [Guid]::NewGuid().ToString('N'))
    Expand-Archive -LiteralPath $UpstreamArchive -DestinationPath $extract
    Copy-Item -LiteralPath (Join-Path $extract ('qcom-image-loader-' + $provenance.upstream.commit)) -Destination $source -Recurse
}
# Never silently overwrite an existing checkout. Every touched file must match
# either the reviewed upstream version or the reviewed patched version.
$allOriginal = $true
$allPatched = $true
foreach ($file in $provenance.files) {
    $sourceFile = Join-Path $source $file.path
    $actual = if (Test-Path -LiteralPath $sourceFile) { (Get-FileHash -LiteralPath $sourceFile -Algorithm SHA256).Hash.ToLowerInvariant() } else { $null }
    if ($actual -ne $file.upstreamSha256 -and $actual -ne $file.patchedSha256) { throw "Unexpected source changes: $($file.path)" }
    if ($actual -ne $file.upstreamSha256) { $allOriginal = $false }
    if ($actual -ne $file.patchedSha256) { $allPatched = $false }
}
if (!$allOriginal -and !$allPatched) { throw 'Source is only partially patched. Use a new isolated -BuildRoot.' }
& git -C $source init -q
if ($LASTEXITCODE) { throw 'Could not initialize isolated patch checkout.' }
& git -C $source config core.autocrlf false
foreach ($patch in $provenance.patches) {
    $patchPath = Join-Path $patchRoot $patch.path
    if ((Get-FileHash -LiteralPath $patchPath -Algorithm SHA256).Hash.ToLowerInvariant() -ne $patch.sha256) { throw "Patch checksum mismatch: $($patch.path)" }
    if ($allOriginal) {
        & git -C $source apply --check $patchPath
        if ($LASTEXITCODE) { throw "Patch cannot apply cleanly: $($patch.path)" }
        & git -C $source apply $patchPath
        if ($LASTEXITCODE) { throw "Patch failed: $($patch.path)" }
    }
}
foreach ($file in $provenance.files) {
    if ((Get-FileHash -LiteralPath (Join-Path $source $file.path) -Algorithm SHA256).Hash.ToLowerInvariant() -ne $file.patchedSha256) { throw "Patched source checksum mismatch: $($file.path)" }
}
if (!$VisualStudioPath) {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    $VisualStudioPath = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
}
$cmake = Join-Path $VisualStudioPath 'Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe'
if (!(Test-Path -LiteralPath $cmake)) { throw 'Visual Studio CMake is missing; provide -VisualStudioPath.' }
$build = Join-Path $BuildRoot 'build'
& $cmake -S $source -B $build -G $Generator -A x64 -T $Toolset '-DCMAKE_POLICY_VERSION_MINIMUM=3.5' "-DQIL_OEM_TESTS_DIR=$patchRoot/tests" *> (Join-Path $BuildRoot 'configure.log')
if ($LASTEXITCODE) { throw "QIL configure failed. See $BuildRoot\configure.log" }
& $cmake --build $build --config Release --target qil qil-oem-test --parallel 8 *> (Join-Path $BuildRoot 'build.log')
if ($LASTEXITCODE) { throw "QIL build failed. See $BuildRoot\build.log" }
$bin = Join-Path $source 'Build\Windows\x64\bin\Release'
& (Join-Path $bin 'qil-oem-test.exe') (Join-Path $BuildRoot 'simulation') *> (Join-Path $BuildRoot 'simulation.log')
if ($LASTEXITCODE) { throw "Offline configure test failed. See $BuildRoot\simulation.log" }
& (Join-Path $bin 'qil.exe') --help *> (Join-Path $BuildRoot 'help.txt')
if ($LASTEXITCODE) { throw 'QIL --help failed.' }
if (!(Select-String -LiteralPath (Join-Path $BuildRoot 'help.txt') -Pattern 'firehose-oem' -Quiet)) { throw 'OEM help entry is missing.' }
$artifacts = Join-Path $BuildRoot 'artifacts'
New-Item -ItemType Directory -Path $artifacts -Force | Out-Null
$builtExe = Join-Path $bin 'qil.exe'
$artifactExe = Join-Path $artifacts 'qil.exe'
if (!(Test-Path -LiteralPath $artifactExe) -or
    (Get-FileHash -LiteralPath $builtExe -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $artifactExe -Algorithm SHA256).Hash) {
    Copy-Item -LiteralPath $builtExe -Destination $artifactExe
}
Copy-Item -LiteralPath (Join-Path $source 'LICENSE.txt'), (Join-Path $source 'THIRD_PARTY_NOTICES.md') -Destination $artifacts
if (!(Test-Path -LiteralPath (Join-Path $artifacts 'LICENSES'))) { Copy-Item -LiteralPath (Join-Path $source 'LICENSES') -Destination $artifacts -Recurse }
$hash = (Get-FileHash -LiteralPath (Join-Path $artifacts 'qil.exe') -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -LiteralPath (Join-Path $artifacts 'qil.exe.sha256') -Value "$hash  qil.exe" -Encoding ascii
$buildRecord = [ordered]@{
    localVersion = $provenance.localVersion
    upstreamCommit = $provenance.upstream.commit
    builtAt = (Get-Date).ToUniversalTime().ToString('o')
    generator = $Generator
    toolset = $Toolset
    visualStudioPath = $VisualStudioPath
    sha256 = $hash
    offlineConfigureTest = 'passed'
    deviceCommandsExecuted = $false
}
$buildRecord | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $artifacts 'build-record.json') -Encoding utf8
Write-Output "QIL build and offline validation passed: $artifacts\qil.exe"
Write-Output "SHA256: $hash"
