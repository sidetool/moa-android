param([switch]$SkipInstall,[switch]$SkipNative,[switch]$SkipWeb,[switch]$RuntimeOnly,
      [switch]$DebugApk,[switch]$CreateSigningKey,[ValidateSet('arm64-v8a','x86_64','both')]$Abi='arm64-v8a')
$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot)
function Invoke-Step([string]$program,[string[]]$arguments) {
    & $program @arguments
    if ($LASTEXITCODE) { throw "Failed: $program $arguments" }
}
if (!$SkipInstall) { Invoke-Step corepack.cmd @('pnpm','install','--frozen-lockfile','--ignore-scripts') }
if (!$SkipNative) {
    & "$PSScriptRoot/native.ps1"
    & "$PSScriptRoot/media.ps1"
    & "$PSScriptRoot/archives.ps1"
    Invoke-Step python @('tools/shorts.py')
}
Invoke-Step python @('tools/apk-prepare.py')
Invoke-Step corepack.cmd @('pnpm','--filter','@moa/shared','exec','tsc','-p','.','--noEmit','false','--outDir','../../.generated/shared')
Invoke-Step corepack.cmd @('pnpm','--filter','@moa/server','build')
if (!$SkipWeb) { Invoke-Step corepack.cmd @('pnpm','--filter','@moa/web','build') }
Invoke-Step python @('tools/pack.py')
if ($RuntimeOnly) { return }
$targets = if ($Abi -eq 'both') { @('arm64-v8a', 'x86_64') } else { @($Abi) }
foreach ($target in $targets) {
    foreach ($binary in @('moa', 'node', 'c++_shared', 'moaarchive', 'ffprobe', 'ffmpeg', 'ciadpi', 'moaytdlp', 'python3.14', 'moapy__ssl')) {
        if (!(Test-Path ".generated/jniLibs/$target/lib$binary.so")) { throw "Missing $target/$binary. Rebuild without -SkipNative." }
    }
}
$task = if ($DebugApk) { ':app:assembleDebug' } else { ':app:assemblePersonal' }
$arguments = @($task,'--console=plain')
if ($Abi -ne 'both') { $arguments += "-PmoaAbi=$Abi" }
Invoke-Step .\gradlew.bat $arguments
if (!$DebugApk) { & "$PSScriptRoot/sign.ps1" -CreateSigningKey:$CreateSigningKey }
