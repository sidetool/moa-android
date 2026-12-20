$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot
$work = Join-Path $root ".generated/native"
$llvm = "$env:ANDROID_HOME/ndk/28.2.13676358/toolchains/llvm/prebuilt/windows-x86_64"
New-Item -ItemType Directory -Force "$work/dpi","$work/licenses" | Out-Null
function Get-Verified([string]$name,[string]$url,[string]$sha) {
    if (!(Test-Path $name) -or (Get-FileHash $name).Hash -ne $sha) {
        curl.exe --fail --location --retry 3 --silent --show-error $url -o "$name.tmp"
        if ($LASTEXITCODE -or (Get-FileHash "$name.tmp").Hash -ne $sha) { throw "Download or checksum failure: $name" }
        Move-Item -Force "$name.tmp" $name
    }
}
Push-Location $work
try {
    Get-Verified node.zip https://github.com/digidem/nodejs-mobile/releases/download/v24.20.0-0/nodejs-mobile-android-24.20.0-0.zip f5ffbaf4f2679fa9180b0758c637c2f8fc8828300f95129badf213a028fb37bb
    Get-Verified licenses/Node.txt https://raw.githubusercontent.com/nodejs/node/v24.20.0/LICENSE 5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace
    Get-Verified dpi.tar.gz https://codeload.github.com/hufrea/byedpi/tar.gz/ba532298de7b28cfe854aea83d061369d13ca290 c7211cfc0729d213219be9b67d774e375d75ae53bbf18b6af1967f06919bbac4
    tar -xf node.zip bin/arm64-v8a/libnode.so bin/x86_64/libnode.so
    if ($LASTEXITCODE) { throw "libnode extraction failed" }
    tar -xf dpi.tar.gz -C dpi --strip-components=1
    if ($LASTEXITCODE) { throw "ByeDPI extraction failed" }
    Copy-Item dpi/LICENSE licenses/ByeDPI.txt
    foreach ($abi in @('arm64-v8a','x86_64')) {
        $triple = if ($abi -eq 'arm64-v8a') { 'aarch64-linux-android' } else { 'x86_64-linux-android' }
        $out = "$root/.generated/jniLibs/$abi"
        New-Item -ItemType Directory -Force $out | Out-Null
        Copy-Item "bin/$abi/libnode.so","$llvm/sysroot/usr/lib/$triple/libc++_shared.so" $out
        & "$llvm/bin/llvm-strip.exe" --strip-unneeded "$out/libc++_shared.so"
        if ($LASTEXITCODE) { throw "Unable to strip the Android runtime" }
        $flags = @("--target=${triple}29",'-O2','-Wl,-z,max-page-size=16384','-fPIE','-pie','-s')
        & "$llvm/bin/clang++.exe" @flags "$PSScriptRoot/launcher.cpp" "-L$out" '-Wl,-rpath,$ORIGIN' '-Wl,--no-as-needed' '-lc++_shared' '-lnode' -o "$out/libmoa.so"
        if ($LASTEXITCODE) { throw "Node launcher build failed" }
        & "$llvm/bin/clang.exe" @flags -Idpi -D_DEFAULT_SOURCE -std=c99 "$PSScriptRoot/byedpi.c" dpi/packets.c dpi/main.c dpi/conev.c dpi/proxy.c dpi/desync.c dpi/mpool.c dpi/extend.c -o "$out/libciadpi.so"
        if ($LASTEXITCODE) { throw "ByeDPI build failed" }
    }
} finally { Pop-Location }
