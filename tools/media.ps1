# Build the FFmpeg command-line tools for Android. Run from Windows PowerShell.
[CmdletBinding()]
param(
    [string]$Distribution = 'Ubuntu',
    [ValidateRange(1,64)][int]$Jobs = 10,
    [switch]$Rebuild,
    [string]$CacheOnly
)
$ErrorActionPreference = 'Stop'
$generated = Join-Path (Split-Path $PSScriptRoot) '.generated'
$cache = Join-Path $generated 'media'
if ($CacheOnly) { $cache = [IO.Path]::GetFullPath($CacheOnly) }
New-Item -ItemType Directory -Force $cache | Out-Null
$scriptSha = (Get-FileHash -LiteralPath $PSCommandPath).Hash
$inputs = [ordered]@{
    'https://ffmpeg.org/releases/ffmpeg-8.1.4.tar.xz' = '8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac'
    'https://deb.debian.org/debian/pool/main/z/zimg/zimg_3.0.6+ds1.orig.tar.xz' = 'd8f8c4903c72f2b87a3a9e4a1a14070a047afb6d82c60ffc20ad215f859cd5a0'
    'https://deb.debian.org/debian/pool/main/x/x264/x264_0.165.3223+git20250910.0480cb0.orig.tar.xz' = 'de68ca43d0c6e09baeb86a38ed5cde86b0a84a21d6babcc569804201dc9df133'
    'https://ftp.gnu.org/gnu/libiconv/libiconv-1.18.tar.gz' = '3b08f5f4f9b4eb82f151a7040bfd6fe6c6fb922efe4b1659c66ea933276965e8'
    'https://downloads.videolan.org/pub/videolan/dav1d/1.5.5/dav1d-1.5.5.tar.xz' = 'ca96b1d0ba3f01f55de7231d775892b64994ba061aaeeaaa4f662a390b3abf9e'
    'https://storage.googleapis.com/downloads.webmproject.org/releases/webp/libwebp-1.6.0.tar.gz' = 'e4ab7009bf0629fd11982d4c2aa83964cf244cffba7347ecd39019a9e38c4564'
    # Host tools, unpacked in WSL only
    'https://archive.ubuntu.com/ubuntu/pool/main/p/pkgconf/pkgconf-bin_2.5.1-4_amd64.deb' = '9690471f395b6652f2cd8962334b9400e26a10daf4af7bf2f2c1a0325c193f0b'
    'https://archive.ubuntu.com/ubuntu/pool/main/p/pkgconf/libpkgconf7_2.5.1-4_amd64.deb' = '353f622f6432a3d65bedd3c23e0af98c2c438650b497b355772a56a05ebf7dd0'
    'https://archive.ubuntu.com/ubuntu/pool/universe/n/nasm/nasm_3.01-1_amd64.deb' = 'a611d0d8f35d49e8c9f4b76ff6ef77fba2183ef1b46d0699431a848ba8d2cb46'
    'https://archive.ubuntu.com/ubuntu/pool/main/u/unzip/unzip_6.0-29ubuntu1_amd64.deb' = '1f6f2bdcde84641e89c9367a7a99d90e990efa3e487a8d625241c2f9c55db5f4'
    'https://archive.ubuntu.com/ubuntu/pool/universe/n/ninja-build/ninja-build_1.13.2-1_amd64.deb' = '533239a464183f041f7c979f899fd8419e31ac82366540e57902a255de78f156'
    'https://archive.ubuntu.com/ubuntu/pool/universe/m/meson/meson_1.10.1-1ubuntu2_all.deb' = '854f70286df0fa259e9e6c2c18cdfeb41276dc3afa4356f2a2605439baf31d5f'
    'https://dl.google.com/android/repository/android-ndk-r28c-linux.zip' = 'dfb20d396df28ca02a8c708314b814a4d961dc9074f9a161932746f815aa552f'
}
$abis = @('arm64-v8a','x86_64')
$binaries = @('libffmpeg.so','libffprobe.so')
$licenses = @('dav1d','FFmpeg','FFmpeg-GPLv3','libiconv','libwebp','NDK','x264','zimg')
$files = @('moa-media-source.zip')
foreach ($abi in $abis) {
    foreach ($binary in $binaries) { $files += "bin/$abi/$binary" }
}
foreach ($name in $licenses) { $files += "licenses/$name.txt" }

function Test-MediaCache {
    if ($Rebuild -or !(Test-Path media.json)) { return $false }
    try {
        $manifest = Get-Content media.json -Raw | ConvertFrom-Json
        if ($scriptSha -ne $manifest.script) { return $false }
        foreach ($file in $files) {
            if (!(Test-Path $file) -or (Get-FileHash $file).Hash -ne $manifest.files.$file) { return $false }
        }
        return $true
    } catch { return $false }
}

function Build-Media {
    foreach ($url in $inputs.Keys) {
        $name = $url.Split('/')[-1]
        if ((Test-Path $name) -and (Get-FileHash $name).Hash -eq $inputs[$url]) { continue }
        Write-Host "Downloading $name"
        curl.exe --fail --location --proto '=https' --silent --show-error --retry 3 $url -o "$name.part"
        if ($LASTEXITCODE -or (Get-FileHash "$name.part").Hash -ne $inputs[$url]) {
            throw "Failed to verify $name"
        }
        Move-Item -Force "$name.part" $name
    }
    $build = @'
set -euo pipefail
export LC_ALL=C PATH=/usr/bin:/bin
cache="$PWD"
jobs="$1"
mkdir -p build licenses
# This mount lives only until the private user/mount namespace exits.
mount -t tmpfs -o size=6g tmpfs build
cd build
top="$PWD"
mkdir host tmp
export TMPDIR="$top/tmp" HOME="$top/tmp"
for package in pkgconf-bin_2.5.1-4_amd64.deb \
    libpkgconf7_2.5.1-4_amd64.deb \
    nasm_3.01-1_amd64.deb \
    unzip_6.0-29ubuntu1_amd64.deb \
    ninja-build_1.13.2-1_amd64.deb \
    meson_1.10.1-1ubuntu2_all.deb; do
    dpkg-deb -x "$cache/$package" host
done
export PATH="$top/host/usr/bin:$PATH"
export LD_LIBRARY_PATH="$top/host/usr/lib/x86_64-linux-gnu"
export PYTHONPATH="$top/host/usr/lib/python3/dist-packages"
ln -s pkgconf host/usr/bin/pkg-config
echo "Preparing NDK r28c"
cp "$cache/android-ndk-r28c-linux.zip" ndk.zip
unzip -q ndk.zip 'android-ndk-r28c/toolchains/llvm/prebuilt/linux-x86_64/*' 'android-ndk-r28c/NOTICE*'
rm ndk.zip
ndk="$top/android-ndk-r28c/toolchains/llvm/prebuilt/linux-x86_64"
export PATH="$ndk/bin:$PATH"
export AR=llvm-ar RANLIB=llvm-ranlib STRIP=llvm-strip NM=llvm-nm
export CFLAGS="-O2 -fPIC -ffile-prefix-map=$top=/moa" CXXFLAGS="-O2 -fPIC -ffile-prefix-map=$top=/moa"
export LDFLAGS="-Wl,-z,max-page-size=16384"
export SOURCE_DATE_EPOCH=1767225600
cp android-ndk-r28c/NOTICE "$cache/licenses/NDK.txt"
unpack() {
    mkdir "$1"
    tar --no-same-owner -xf "$cache/$2" -C "$1" --strip-components=1
}
for abi in x86_64 arm64-v8a; do
    echo "Building FFmpeg for $abi"
    cd "$top"
    mkdir "$abi"
    cd "$abi"
    arch=x86_64
    if [[ $abi == arm64-v8a ]]; then arch=aarch64; fi
    triple="$arch-linux-android"
    export CC="$triple"29-clang CXX="$triple"29-clang++
    prefix="$PWD/deps"
    mkdir -p "$prefix/include" "$prefix/lib/pkgconfig"
    export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
    common=(--prefix="$prefix" --host="$triple" --enable-static --disable-shared)

    echo "Compiling dav1d"
    unpack dav1d dav1d-1.5.5.tar.xz
    cp dav1d/COPYING "$cache/licenses/dav1d.txt"
    cat >android.ini <<EOF
[binaries]
c = '$CC'
ar = '$AR'
strip = '$STRIP'
[host_machine]
system = 'android'
cpu_family = '$arch'
cpu = '$arch'
endian = 'little'
EOF
    meson setup dav1d-build dav1d --cross-file android.ini --prefix "$prefix" --libdir lib \
        --buildtype=release --default-library=static -Denable_tests=false -Denable_tools=false
    ninja -j "$jobs" -C dav1d-build install

    echo "Compiling x264"
    unpack x264 x264_0.165.3223+git20250910.0480cb0.orig.tar.xz
    cp x264/COPYING "$cache/licenses/x264.txt"
    (cd x264
     ./configure --prefix="$prefix" --host="$triple" --enable-static --enable-pic --disable-cli --disable-opencl --bit-depth=8
     make -j "$jobs"
     make install)

    echo "Compiling libwebp"
    unpack webp libwebp-1.6.0.tar.gz
    cat webp/COPYING webp/PATENTS >"$cache/licenses/libwebp.txt"
    (cd webp
     ./configure "${common[@]}" --disable-libwebpmux --disable-libwebpdemux --disable-gl --disable-sdl \
         --disable-png --disable-jpeg --disable-tiff --disable-gif
     make -C sharpyuv -j "$jobs" install
     make -C src -j "$jobs" install)

    echo "Compiling GNU libiconv"
    unpack iconv libiconv-1.18.tar.gz
    cp iconv/COPYING.LIB "$cache/licenses/libiconv.txt"
    (cd iconv
     ./configure "${common[@]}" --disable-nls --disable-rpath
     make lib/localcharset.h
     make -C lib -j "$jobs"
     cp include/iconv.h.inst "$prefix/include/iconv.h"
     cp lib/.libs/libiconv.a "$prefix/lib")

    echo "Compiling zimg"
    unpack zimg zimg_3.0.6+ds1.orig.tar.xz
    cp zimg/COPYING "$cache/licenses/zimg.txt"
    (cd zimg
     files=(src/zimg/*/*.cpp)
     if [[ $arch == aarch64 ]]; then files+=(src/zimg/*/arm/*.cpp); fi
     # Every source needs the same SIMD defines. Use portable C++ on x86_64.
     simd=
     if [[ $arch == aarch64 ]]; then simd=-DZIMG_ARM; fi
     printf '%s\n' "${files[@]}" | xargs -P "$jobs" -n 1 "$CXX" $CXXFLAGS -std=c++17 -Isrc/zimg $simd -c
     "$AR" rcs "$prefix/lib/libzimg.a" *.o
     cp src/zimg/api/zimg.h "$prefix/include")
    cat >"$PKG_CONFIG_LIBDIR/zimg.pc" <<EOF
Name: zimg
Description: zimg
Version: 3.0.6
Libs: -L$prefix/lib -lzimg -lc++_static -lc++abi -lunwind -lm
Cflags: -I$prefix/include
EOF

    echo "Configuring FFmpeg"
    unpack ffmpeg ffmpeg-8.1.4.tar.xz
    cd ffmpeg
    cp COPYING.GPLv3 "$cache/licenses/FFmpeg-GPLv3.txt"
    cp LICENSE.md "$cache/licenses/FFmpeg.txt"
    if ! ./configure --arch="$arch" --target-os=android --enable-cross-compile \
        --cc="$CC" --cxx="$CXX" --nm="$NM" --strip="$STRIP" --ar="$AR" --ranlib="$RANLIB" \
        --pkg-config=pkg-config --pkg-config-flags=--static --enable-pic --disable-shared --enable-static \
        --disable-doc --disable-debug --disable-autodetect --disable-ffplay --disable-network \
        --disable-protocols --enable-protocol=file,pipe,crypto,fd --disable-indevs --enable-indev=lavfi --disable-outdevs \
        --enable-gpl --enable-version3 --enable-zlib --enable-iconv --enable-libdav1d --enable-libwebp \
        --enable-libx264 --enable-libzimg --disable-encoders \
        --enable-encoder=libx264,aac,mjpeg,png,rawvideo,wrapped_avframe,libwebp,webvtt,ass,srt,subrip,text,pcm_s16le \
        --extra-libs=-liconv --extra-cflags="-I../deps/include" --extra-ldflags="-L../deps/lib -Wl,-z,max-page-size=16384"; then
        tail -n 80 ffbuild/config.log
        exit 1
    fi
    for feature in ICONV LIBX264_ENCODER AAC_ENCODER LIBWEBP_ENCODER LIBDAV1D_DECODER HLS_DEMUXER HLS_MUXER \
        MOV_DEMUXER MP4_MUXER CRYPTO_PROTOCOL FILE_PROTOCOL PIPE_PROTOCOL ZSCALE_FILTER TONEMAP_FILTER \
        CROPDETECT_FILTER METADATA_FILTER WEBVTT_ENCODER WRAPPED_AVFRAME_ENCODER \
        RAWVIDEO_ENCODER MJPEG_ENCODER PCM_S16LE_ENCODER LAVFI_INDEV; do
        grep -qx "#define CONFIG_$feature 1" config.h config_components.h || { echo "Missing $feature"; exit 1; }
    done
    echo "Compiling FFmpeg"
    make -j "$jobs" ffmpeg ffprobe
    mkdir -p "$cache/bin/$abi"
    for name in ffmpeg ffprobe; do
        llvm-strip --strip-all "$name"
        llvm-readelf -hld "$name" >elf.txt
        grep -q 'Type:.*DYN' elf.txt
        if [[ $arch == aarch64 ]]; then
            grep -q 'Machine:.*AArch64' elf.txt
        else
            grep -q 'Machine:.*X86-64' elf.txt
        fi
        grep -q 'FLAGS_1.*PIE' elf.txt
        grep -q 'Requesting program interpreter: /system/bin/linker64' elf.txt
        awk '$1=="LOAD" {n++;if ($NF!="0x4000") exit 1} END {if (!n) exit 1}' elf.txt
        if grep 'NEEDED' elf.txt | grep -Ev '\[lib(c|dl|m|z|log|android)\.so\]'; then
            echo "Unexpected dependency for $abi/$name"
            exit 1
        fi
        grep -E 'NEEDED|LOAD|Machine|interpreter|FLAGS_1' elf.txt
        if grep -aFq "$top" "$name"; then echo "Absolute build path in $name"; exit 1; fi
        cp "$name" "$cache/bin/$abi/lib$name.so"
    done
    echo "Finished $abi"
done
'@
    $utf8 = [Text.UTF8Encoding]::new($false)
    [IO.File]::WriteAllText("$cache/build.sh", $build.Replace("`r",""), $utf8)
    Write-Host "Cross-compiling with $Distribution. See $cache/build.log"
    wsl.exe -d $Distribution --exec unshare -Ur -m bash -c 'bash build.sh $1 > build.log 2>&1' -- "$Jobs"
    if ($LASTEXITCODE) {
        if (Test-Path build.log) { Get-Content build.log -Tail 40 }
        throw 'Media build failed'
    }

    $archives = @($inputs.Keys | Where-Object { $_ -match '\.tar\.(xz|gz)$' } | ForEach-Object { $_.Split('/')[-1] })
    $sums = @($archives | ForEach-Object { "$((Get-FileHash $_).Hash)  $_" })
    [IO.File]::WriteAllLines("$cache/SHA256SUMS", $sums, $utf8)
    $notices = @($licenses | ForEach-Object { "licenses/$_.txt" })
    tar.exe -a -cf moa-media-source.zip @archives SHA256SUMS @notices -C "$PSScriptRoot" media.ps1
    if ($LASTEXITCODE) { throw 'Could not assemble corresponding media source' }
    $hashes = [ordered]@{}
    foreach ($file in $files) { $hashes[$file] = (Get-FileHash $file).Hash }
    @{script=$scriptSha; files=$hashes} | ConvertTo-Json | Set-Content media.json -Encoding ASCII
}

Push-Location $cache
try {
    if (!(Test-MediaCache)) { Build-Media }
    if (!$CacheOnly) {
        foreach ($abi in $abis) {
            $out = Join-Path $generated "jniLibs/$abi"
            New-Item -ItemType Directory -Force $out | Out-Null
            foreach ($binary in $binaries) { Copy-Item "bin/$abi/$binary" $out -Force }
        }
    }
    Write-Host 'Verified FFmpeg and ffprobe for Android arm64-v8a and x86_64'
} finally { Pop-Location }
