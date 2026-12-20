"""Prepare the source ABI only. No APK, extension repository, or running server is used."""
from hashlib import sha256
from pathlib import Path, PurePosixPath
from urllib.request import urlopen
from zipfile import ZipFile
import os

BUILD = Path(__file__).resolve().parents[1] / "app/build/generated/apk"
SRC = BUILD / "src"
ANIYOMI = "97414446b8a95994c72dd33c41c971a89d4d25b8"


def download(name, url, digest):
    path = BUILD / name
    if not path.is_file() or sha256(path.read_bytes()).hexdigest() != digest:
        with urlopen(url, timeout=90) as response:
            data = response.read(64 * 1024 * 1024 + 1)
        if len(data) > 64 * 1024 * 1024 or sha256(data).hexdigest() != digest:
            raise ValueError(f"Unexpected archive content: {name}")
        temp = path.with_suffix(".part")
        temp.write_bytes(data)
        os.replace(temp, path)
    return path


def extract(path, marker, predicate):
    with ZipFile(path) as archive:
        license_file = next(name for name in archive.namelist() if name.endswith("/LICENSE"))
        (BUILD / f"{path.stem}-LICENSE").write_bytes(archive.read(license_file))
        for name in archive.namelist():
            if marker not in name or not name.endswith(".kt"):
                continue
            relative = name.split(marker, 1)[1]
            if not predicate(relative):
                continue
            target = SRC / relative
            assert target.resolve().is_relative_to(SRC.resolve())
            target.parent.mkdir(exist_ok=True, parents=True)
            text = archive.read(name).decode("utf-8")
            for old in ("tachiyomi.core.common.util.lang", "tachiyomi.core.util.lang", "eu.kanade.tachiyomi.util"):
                text = text.replace(f"{old}.awaitSingle", "suwayomi.tachidesk.manga.impl.util.lang.awaitSingle")
            text = text.replace("import androidx.compose.runtime.Stable", "").replace("@Stable", "")
            text = text.replace("expect class PreferenceScreen", "typealias PreferenceScreen = androidx.preference.PreferenceScreen")
            if target.name == "Requests.kt":
                text = '@file:JvmName("RequestsKt")\n@file:JvmMultifileClass\n' + text
            if not target.exists() or target.read_bytes() != text.encode("utf-8"):
                target.write_bytes(text.encode("utf-8"))


def helpers(path):
    return (path.startswith("eu/kanade/tachiyomi/network/") and PurePosixPath(path).name in {
        "HttpException.kt", "OkHttpExtensions.kt", "ProgressListener.kt", "ProgressResponseBody.kt", "Requests.kt"
    }) or path in {
        "eu/kanade/tachiyomi/util/JsoupExtensions.kt",
        "suwayomi/tachidesk/manga/impl/util/lang/RxCoroutineBridge.kt",
        "suwayomi/tachidesk/manga/impl/util/lang/JsonObject.kt",
    }


if __name__ == "__main__":
    BUILD.mkdir(parents=True, exist_ok=True)
    download("injekt.jar", "https://jitpack.io/com/github/null2264/injekt-koin/ee267b2e27/injekt-koin-ee267b2e27.jar",
             "7e901958f42bbf263502052129901d70637e0d8d2f24335c3ad31631ddeaa531")
    server = download("suwayomi.zip", "https://codeload.github.com/Suwayomi/Suwayomi-Server/zip/refs/tags/v2.3.2243",
                      "e70f664013e83d49fee66ab5f83b6f281d956560c5a8baeba1d00b417048efb2")
    anime = download("aniyomi.zip", f"https://codeload.github.com/aniyomiorg/aniyomi/zip/{ANIYOMI}",
                     "e9bae19c0387b0aa7f977e61ffc35712f0711c7ec877d606bd1bce2ff2193521")
    extract(server, "/server/src/main/kotlin/", helpers)
    extract(anime, "/source-api/src/commonMain/kotlin/",
            lambda path: path.startswith("eu/kanade/tachiyomi/animesource/") and not path.endswith("/HttpServer.kt"))
    print("Prepared pinned Aniyomi API and network helpers.")
