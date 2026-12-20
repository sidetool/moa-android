"""After assembleDebug, run: python tools/apk-smoke.py emulator-5554. No network or Gradle required."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import secrets
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "tools/apk-smoke"
BUILD = ROOT / "app/build"
APK = BUILD / "outputs/apk/debug/app-debug.apk"
SDK = Path(os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT") or "")
TOOLS = SDK / "build-tools/36.0.0"
ANDROID = SDK / "platforms/android-36/android.jar"
JAVA = Path(os.environ.get("JAVA_HOME", "")) / "bin"
GRADLE = Path(os.environ.get("GRADLE_USER_HOME", Path.home() / ".gradle"))
SUFFIX = ".exe" if os.name == "nt" else ""


def run(*args, capture=False, env=None):
    return subprocess.run([str(a) for a in args], check=True, timeout=120, env=env,
                          stdout=subprocess.PIPE if capture else None, text=True, encoding="utf-8", errors="replace").stdout


def classpath(work):
    # Use the compiled host's actual API. No test copies or stubs of the Aniyomi classes.
    roots = [p.parents[5] for p in BUILD.rglob("ApkHost.class") if "debug" in p.as_posix().lower()
             and p.as_posix().endswith("/com/sidetool/moa/android/apk/ApkHost.class")]
    api = next((p for p in roots if (p / "eu/kanade/tachiyomi/animesource/online/AnimeHttpSource.class").is_file()), None)
    cache = GRADLE / "caches/modules-2/files-2.1"
    if not (APK.is_file() and api and ANDROID.is_file()):
        raise SystemExit(f"Need assembleDebug and Android 36: apk={APK.is_file()}, api={api}, android={ANDROID}")
    cp = [api]
    for group, artifact in (("io.reactivex", "rxjava"), ("org.jetbrains.kotlin", "kotlin-stdlib"),
                            ("org.jetbrains.kotlinx", "kotlinx-serialization-json-jvm"),
                            ("org.jetbrains.kotlinx", "kotlinx-serialization-core-jvm")):
        jars = [p for p in (cache / group / artifact).glob("*/*/*.jar") if p.name == f"{artifact}-{p.parents[1].name}.jar"]
        if jars:
            cp.append(max(jars, key=lambda p: p.stat().st_mtime))
        elif artifact in ("rxjava", "kotlin-stdlib"):
            raise SystemExit(f"Missing cached {group}:{artifact}")
    # javac also resolves inherited methods whose arguments are Android OkHttp classes.
    okhttp = next((cache / "com.squareup.okhttp3/okhttp-android/5.3.2").glob("*/*.aar"), None)
    if okhttp:
        with ZipFile(okhttp) as archive:
            (work / "okhttp.jar").write_bytes(archive.read("classes.jar"))
        cp.append(work / "okhttp.jar")
    return cp


def build(work, name, package, manifest, cp, env, fixture=None):
    path = work / name
    path.mkdir()
    xml = path / "AndroidManifest.xml"
    xml.write_text(f"""<manifest xmlns:android="http://schemas.android.com/apk/res/android"
        package="{package}" android:versionCode="1" android:versionName="16.1">
        <uses-sdk android:minSdkVersion="29" android:targetSdkVersion="36"/>
        {manifest}
    </manifest>""", encoding="utf-8")
    unsigned = path / "unsigned.apk"
    run(TOOLS / ("aapt2" + SUFFIX), "link", "-I", ANDROID, "--manifest", xml, "-o", unsigned)
    run(JAVA / ("javac" + SUFFIX), "--release", "8", "-proc:none", "-classpath",
        os.pathsep.join(map(str, [ANDROID, *cp])), "-d", path, FIXTURE / (name + ".java"))
    run(JAVA / ("java" + SUFFIX), "-cp", TOOLS / "lib/d8.jar", "com.android.tools.r8.D8",
        "--min-api", "29", "--lib", ANDROID, *(arg for entry in cp for arg in ("--classpath", entry)),
        "--output", path, *path.rglob("*.class"))
    with ZipFile(unsigned, "a", compression=ZIP_DEFLATED) as out:
        out.write(path / "classes.dex", "classes.dex")
        if fixture:
            out.write(fixture, "assets/fixture.apk")
            with ZipFile(APK) as app:
                # Only compiled code and OkHttp's public suffix list. No runtime.zip, resources or native code.
                dex = [n for n in app.namelist() if re.fullmatch(r"classes[0-9]*\.dex", n)]
                if not dex:
                    raise RuntimeError("Missing debug DEX")
                for i, filename in enumerate(sorted(dex, key=lambda n: (len(n), n)), 2):
                    out.writestr(f"classes{i}.dex", app.read(filename))
                suffixes = "assets/PublicSuffixDatabase.list"
                if suffixes in app.namelist():
                    out.writestr(suffixes, app.read(suffixes))
    aligned = path / "aligned.apk"
    signed = path / "signed.apk"
    run(TOOLS / ("zipalign" + SUFFIX), "4", unsigned, aligned)
    run(JAVA / ("java" + SUFFIX), "-jar", TOOLS / "lib/apksigner.jar", "sign", "--ks", work / "key.p12",
        "--ks-pass", "env:MOA_SMOKE_PASSWORD", "--out", signed, aligned, env=env)
    return signed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("serial", help="Disposable emulator serial, e.g. emulator-5554")
    serial = parser.parse_args().serial
    if not re.fullmatch("emulator-[0-9]+", serial):
        parser.error("Select a disposable Android emulator")
    adb = [SDK / "platform-tools" / ("adb" + SUFFIX), "-s", serial]
    package = "test.moa.smoke.p" + secrets.token_hex(8)
    temp = Path.home() / ".cache/agent-work/moa-android"
    temp.mkdir(mode=0o700, parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="apk-smoke-", dir=temp) as folder:
        work = Path(folder)
        cp = classpath(work)
        env = dict(os.environ, MOA_SMOKE_PASSWORD=secrets.token_hex(24))
        keytool = [JAVA / ("keytool" + SUFFIX), "-keystore", work / "key.p12", "-storetype", "PKCS12",
                   "-storepass:env", "MOA_SMOKE_PASSWORD", "-alias", "smoke"]
        run(*keytool, "-genkeypair", "-keyalg", "RSA", "-keysize", "2048", "-validity", "2",
            "-dname", "CN=Temporary MOA offline smoke", "-noprompt", env=env)
        run(*keytool, "-exportcert", "-file", work / "signer.der", env=env)
        signer = hashlib.sha256((work / "signer.der").read_bytes()).hexdigest()
        fixture = build(work, "OfflineSource", "test.moa.fixture", """
            <uses-feature android:name="tachiyomi.animeextension" android:required="false"/>
            <application><meta-data android:name="tachiyomi.animeextension.class" android:value=".OfflineSource"/></application>
        """, cp, env)
        host = build(work, "Smoke", package, f"""
            <uses-permission android:name="android.permission.INTERNET"/>
            <application android:testOnly="true">
                <service android:name="com.sidetool.moa.android.apk.ApkService" android:isolatedProcess="true"
                    android:process=":apk" android:exported="false"/>
            </application>
            <instrumentation android:name="test.moa.smoke.Smoke" android:targetPackage="{package}"/>
        """, cp, env, fixture)
        print(f"Temporary host: {package}", flush=True)
        run(*adb, "install", "-t", host)
        try:
            result = run(*adb, "shell", "am", "instrument", "-w", "-r", package + "/test.moa.smoke.Smoke", capture=True)
            if "moa_smoke=PASS" not in result or "signer=" + signer not in result:
                raise RuntimeError("Signature or isolated source invocation failed:\n" + result)
        finally:
            run(*adb, "uninstall", package)
    print("PASS: expected signer, manifest, isolated DEX, describe, popular list (Offline 7)")


if __name__ == "__main__":
    main()
