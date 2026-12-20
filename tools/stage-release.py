"""Prepare MOA Android GitHub assets locally. No network use, signing or publishing."""
from hashlib import file_digest
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo
import os
import re
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "app"
SIGNER = "110987f400eb12ea11942891548ae4fbadbead056b50a9beb7367b93078320b7"
APK = APP / "build/outputs/apk/personal/app-personal.apk"
MEDIA = ROOT / ".generated/media/moa-media-source.zip"
API = APP / "build/generated/apk"
NUMBER = r"(?:0|[1-9][0-9]{0,7})"
VERSION = rf"{NUMBER}\.{NUMBER}\.{NUMBER}(?:-beta\.[1-9][0-9]{{0,7}})?"

def require(ok, message):
    if not ok:
        raise SystemExit(message)

def sha(path):
    with path.open("rb") as f:
        return file_digest(f, "sha256").hexdigest()

def run(*args):
    return subprocess.check_output(args, encoding="utf-8", errors="replace")

def validate(version, code):
    tools = Path(os.environ["ANDROID_HOME"]) / "build-tools/36.0.0"
    java = Path(os.environ["JAVA_HOME"]) / "bin/java.exe"
    require(APK.is_file() and 0 < APK.stat().st_size <= 512 * 1024 * 1024, "Missing or oversized APK")
    result = run(java, "-jar", tools / "lib/apksigner.jar", "verify", "--verbose", "--print-certs", APK)
    certs = re.findall(r"^Signer #\d+ certificate SHA-256 digest: ([a-fA-F0-9]+)\s*$", result, re.M)
    require([c.lower() for c in certs] == [SIGNER], "Unexpected APK signing certificate")
    info = run(tools / "aapt2.exe", "dump", "badging", APK)
    package = f"package: name='com.sidetool.moa.android' versionCode='{code}' versionName='{version}'"
    require(info.startswith(package) and "application-debuggable" not in info, "Incorrect app, version or build type")
    require(re.search(r"^native-code: 'arm64-v8a'\s*$", info, re.M), "Expected only arm64-v8a")
    require("android.permission.REQUEST_INSTALL_PACKAGES" in info, "Missing update permission")
    with ZipFile(APK) as apk:
        require("lib/arm64-v8a/libmoa.so" in apk.namelist(), "Missing runtime")
        with apk.open("assets/runtime.zip") as f:
            actual = file_digest(f, "sha256").hexdigest()
        require(actual == apk.read("assets/revision.txt").decode().strip(), "Wrong runtime revision")
        require(actual == sha(ROOT / ".generated/assets/runtime.zip"), "Runtime was changed after packaging")
    with ZipFile(MEDIA) as media:
        require({"SHA256SUMS", "media.ps1"} <= set(media.namelist()), "Missing media sources")
        require(media.read("media.ps1") == (ROOT / "tools/media.ps1").read_bytes(), "Stale media build script")
        for line in media.read("SHA256SUMS").decode("utf-8-sig").splitlines():
            digest, name = line.strip().split(maxsplit=1)
            with media.open(name.lstrip("*")) as f:
                require(file_digest(f, "sha256").hexdigest() == digest.lower(), f"Incorrect media source {name}")

def api_zip(path):
    sources = sorted((API / "src").rglob("*.kt"))
    require(len(sources) > 0, "Missing generated API sources")
    files = sources + [API / "aniyomi-LICENSE", API / "suwayomi-LICENSE",
                       ROOT / "tools/apk-prepare.py", ROOT / "docs/APK-SOURCES.md",
                       ROOT / "LICENSES/Tachiyomi-Apache-2.0.txt"]
    with ZipFile(path, "w") as archive:
        for f in files:
            require(f.resolve().is_relative_to(ROOT) and not f.is_symlink(), "Invalid source file")
            name = f.relative_to(API if f.is_relative_to(API) else ROOT).as_posix()
            archive.writestr(ZipInfo(name), f.read_bytes(), compress_type=ZIP_DEFLATED)

def main():
    gradle = (APP / "build.gradle.kts").read_text(encoding="utf-8")
    version = re.search(r'^\s*versionName = "([^"]+)"', gradle, re.M).group(1)
    code = int(re.search(r"^\s*versionCode = ([1-9][0-9]*)\s*$", gradle, re.M).group(1))
    require(re.fullmatch(VERSION, version), "Expected X.Y.Z or X.Y.Z-beta.N")
    tag = "v" + version
    notes = ROOT / f"docs/releases/{tag}.md"
    require(notes.is_file() and 0 < len(notes.read_text(encoding="utf-8").strip()) <= 60_000, "Check release notes")
    validate(version, code)
    out = ROOT / ".generated/release" / tag
    out.parent.mkdir(parents=True, exist_ok=True)
    stem = "MOA-Android-" + version
    with TemporaryDirectory(prefix=".prepare-", dir=out.parent) as tmp:
        folder = Path(tmp)
        apk = folder / f"{stem}-arm64.apk"
        shutil.copyfile(APK, apk)
        apk.with_suffix(".apk.sha256").write_bytes(f"{sha(apk)}  {apk.name}\n".encode("ascii"))
        shutil.copyfile(MEDIA, folder / f"{stem}-media-source.zip")
        api_zip(folder / f"{stem}-android-api-source.zip")
        if out.exists():
            require({p.name: sha(p) for p in out.iterdir()} == {p.name: sha(p) for p in folder.iterdir()},
                    f"Different assets already exist in {out}. Review before restaging.")
        else:
            folder.rename(out)
    print(tag, "beta" if "-beta." in tag else "stable", "versionCode", code)
    for file in sorted(out.iterdir()):
        print(sha(file), file.name)
    print("Release notes:", notes.relative_to(ROOT))
    print("Assets:", out.relative_to(ROOT))

if __name__ == "__main__":
    main()
