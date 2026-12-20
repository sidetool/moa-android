# Android subtitle decoder. Reuse the verified WSL build tools from media.ps1.
[CmdletBinding()]
param(
    [string]$Distribution = 'Ubuntu',
    [ValidateRange(1,64)][int]$Jobs = 8,
    [switch]$Rebuild,
    [string]$CacheOnly
)
$ErrorActionPreference = 'Stop'
$generated = Join-Path (Split-Path $PSScriptRoot) '.generated'
$cache = Join-Path $generated 'archives'
if ($CacheOnly) { $cache = [IO.Path]::GetFullPath($CacheOnly) }
New-Item -ItemType Directory -Force $cache | Out-Null
$stamp = (Get-FileHash $PSCommandPath).Hash + (Get-FileHash "$PSScriptRoot/archives.c").Hash
$abis = 'arm64-v8a','x86_64'
$binary = 'libmoaarchive.so'
$files = @('licenses/libarchive.txt','licenses/liblzma.txt','licenses/bzip2.txt')
foreach ($abi in $abis) { $files += "bin/$abi/$binary" }

function Test-ArchiveCache {
    if ($Rebuild -or !(Test-Path archives.json)) { return $false }
    try {
        $manifest = Get-Content archives.json -Raw | ConvertFrom-Json
        if ($manifest.stamp -ne $stamp) { return $false }
        foreach ($file in $files) {
            if (!(Test-Path $file) -or (Get-FileHash $file).Hash -ne $manifest.files.$file) { return $false }
        }
        return $true
    } catch { return $false }
}

function Build-Archives {
    $sources = [ordered]@{
        'https://github.com/libarchive/libarchive/releases/download/v3.8.11/libarchive-3.8.11.tar.xz' = 'a3dc0872b1b39da34dc18ef1b944f0f11ffd37425d70ae04be679279f1cf43d2'
        'https://github.com/tukaani-project/xz/releases/download/v5.8.5/xz-5.8.5.tar.xz' = '753b33d20371fc0765e202763ef7771000b255fcb0b73951cf8c2baa86be47d2'
        'https://sourceware.org/pub/bzip2/bzip2-1.0.8.tar.gz' = 'ab5a03176ee106d3f0fa90e381da478ddae405918153cca248e682cd0c4a2269'
    }
    foreach ($url in $sources.Keys) {
        $name = $url.Split('/')[-1]
        if ((Test-Path $name) -and (Get-FileHash $name).Hash -eq $sources[$url]) { continue }
        curl.exe --fail --location --proto '=https' --retry 3 --silent --show-error $url -o "$name.part"
        if ($LASTEXITCODE -or (Get-FileHash "$name.part").Hash -ne $sources[$url]) { throw "Failed to verify $name" }
        Move-Item -Force "$name.part" $name
    }
    if ((Get-FileHash ../media/android-ndk-r28c-linux.zip).Hash -ne 'dfb20d396df28ca02a8c708314b814a4d961dc9074f9a161932746f815aa552f' -or
        (Get-FileHash ../media/unzip_6.0-29ubuntu1_amd64.deb).Hash -ne '1f6f2bdcde84641e89c9367a7a99d90e990efa3e487a8d625241c2f9c55db5f4') {
        throw 'Run media.ps1 first to prepare verified build tools'
    }
    $build = @'
set -euo pipefail
export LC_ALL=C PATH=/usr/bin:/bin
cache="$PWD"
jobs="$1"
mkdir -p build licenses
mount -t tmpfs -o size=4g tmpfs build
cd build
top="$PWD"
mkdir tmp
export TMPDIR="$top/tmp" HOME="$top/tmp"
dpkg-deb -x "$cache/../media/unzip_6.0-29ubuntu1_amd64.deb" host
cp "$cache/../media/android-ndk-r28c-linux.zip" ndk.zip
host/usr/bin/unzip -q ndk.zip 'android-ndk-r28c/toolchains/llvm/prebuilt/linux-x86_64/*'
rm ndk.zip
export PATH="$top/android-ndk-r28c/toolchains/llvm/prebuilt/linux-x86_64/bin:$PATH"
export AR=llvm-ar RANLIB=llvm-ranlib STRIP=llvm-strip NM=llvm-nm
export CFLAGS="-Os -fPIC -ffile-prefix-map=$top=/moa -ffunction-sections -fdata-sections"
export SOURCE_DATE_EPOCH=1767225600
for abi in x86_64 arm64-v8a; do
    mkdir "$top/$abi"
    cd "$top/$abi"
    arch=x86_64
    if [[ $abi == arm64-v8a ]]; then arch=aarch64; fi
    triple="$arch-linux-android"
    export CC="$triple"29-clang
    prefix="$PWD/deps"
    mkdir -p "$prefix/lib" "$prefix/include"
    export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
    common=(--prefix="$prefix" --host="$triple" --enable-static --disable-shared --disable-dependency-tracking)

    tar --no-same-owner -xf "$cache/bzip2-1.0.8.tar.gz"
    (cd bzip2-1.0.8
     "$CC" $CFLAGS -c blocksort.c huffman.c crctable.c randtable.c compress.c decompress.c bzlib.c
     "$AR" rcs "$prefix/lib/libbz2.a" *.o
     cp bzlib.h "$prefix/include"
     cp LICENSE "$cache/licenses/bzip2.txt")

    tar --no-same-owner -xf "$cache/xz-5.8.5.tar.xz"
    (cd xz-5.8.5
     ./configure "${common[@]}" --disable-xz --disable-xzdec --disable-lzmadec --disable-lzmainfo \
         --disable-scripts --disable-doc --disable-nls --disable-threads
     make -j "$jobs" -C src/liblzma install
     cp COPYING.0BSD "$cache/licenses/liblzma.txt")

    tar --no-same-owner -xf "$cache/libarchive-3.8.11.tar.xz"
    (cd libarchive-3.8.11
     # Use only the large-file header, not the Windows stubs in this directory.
     cp contrib/android/include/android_lf.h libarchive/
     CPPFLAGS="-I$prefix/include" LDFLAGS="-L$prefix/lib" ./configure "${common[@]}" \
         --disable-bsdtar --disable-bsdcat --disable-bsdcpio --disable-bsdunzip --disable-acl --disable-xattr \
         --without-iconv --without-xml2 --without-expat --without-openssl --without-libb2 --without-lz4 --without-zstd
     for feature in LIBLZMA LZMA_H LIBBZ2 BZLIB_H LIBZ ZLIB_H; do
         grep -qx "#define HAVE_$feature 1" config.h || { echo "Missing $feature"; exit 1; }
     done
     make -j "$jobs" libarchive.la
     cp .libs/libarchive.a "$prefix/lib"
     cp libarchive/archive{,_entry}.h "$prefix/include"
     cp COPYING "$cache/licenses/libarchive.txt"
     grep -hEi '^ ?\*? +copyright (\(c\)|[0-9])' libarchive/*.[ch] | sort -u >>"$cache/licenses/libarchive.txt")
    "$CC" $CFLAGS -Wall -Wextra -Werror -fPIE -pie -s -Wl,-z,max-page-size=16384 -Wl,--gc-sections \
        -I"$prefix/include" "$cache/archives.c" -L"$prefix/lib" -larchive -llzma -lbz2 -lz -o decoder
    llvm-readelf -hld decoder >elf.txt
    grep -q 'FLAGS_1.*PIE' elf.txt
    grep -q 'Requesting program interpreter: /system/bin/linker64' elf.txt
    awk '$1=="LOAD" {n++;if ($NF!="0x4000") exit 1} END {if (!n) exit 1}' elf.txt
    if grep 'NEEDED' elf.txt | grep -Ev '\[lib(c|dl|m|z)\.so\]'; then exit 1; fi
    grep -E 'NEEDED|LOAD|Machine|interpreter|FLAGS_1' elf.txt
    mkdir -p "$cache/bin/$abi"
    cp decoder "$cache/bin/$abi/libmoaarchive.so"
done
'@
    if ((Resolve-Path "$PSScriptRoot/archives.c").Path -ne (Join-Path $cache 'archives.c')) {
        Copy-Item "$PSScriptRoot/archives.c" $cache -Force
    }
    [IO.File]::WriteAllText("$cache/build.sh", $build.Replace("`r",""), [Text.UTF8Encoding]::new($false))
    wsl.exe -d $Distribution --exec unshare -Ur -m bash -c 'bash build.sh $1 > build.log 2>&1' -- "$Jobs"
    if ($LASTEXITCODE) {
        if (Test-Path build.log) { Get-Content build.log -Tail 25 }
        throw 'Archive decoder build failed'
    }
    $hashes = [ordered]@{}
    foreach ($file in $files) { $hashes[$file] = (Get-FileHash $file).Hash }
    @{stamp=$stamp;files=$hashes} | ConvertTo-Json | Set-Content archives.json -Encoding ASCII
}

Push-Location $cache
try {
    if (!(Test-ArchiveCache)) { Build-Archives }
    if (!$CacheOnly) {
        foreach ($abi in $abis) {
            $out = Join-Path $generated "jniLibs/$abi"
            New-Item -ItemType Directory -Force $out | Out-Null
            Copy-Item "bin/$abi/$binary" $out -Force
        }
    }
    Write-Host 'Verified Android subtitle decoder for arm64-v8a and x86_64'
} finally { Pop-Location }
