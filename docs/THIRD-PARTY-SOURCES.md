# Android 빌드의 구성 요소와 고지

이 저장소의 출발점은 [MOA v0.1.4의 소스](https://github.com/sidetool/moa/tree/47caa58e8a91cb8f8294f5308e69fe10cdd6a27f)입니다. 앱 소스의 라이선스는 GPL-3.0-or-later입니다. 원본의 [NOTICE](../NOTICE), [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md), [LICENSES](../LICENSES)를 보존합니다. 원본 고지 중 Docker, 브라우저 서비스와 JVM 컨테이너에 관한 내용은 웹 배포본의 이력입니다. Android에 포함되는 구성은 아래와 같습니다.

| 구성 | 출처 및 빌드 기록 |
| --- | --- |
| React, HLS, JASSUB, Pretendard, QuickJS, sharp 등 | 원본 고지와 [잠금 파일](../pnpm-lock.yaml). sharp의 Android 실행에는 WASM 패키지를 사용합니다. |
| Node.js | [nodejs-mobile 24.20.0-0](https://github.com/digidem/nodejs-mobile/releases/tag/v24.20.0-0), [Node.js 24.20.0 라이선스](https://github.com/nodejs/node/blob/v24.20.0/LICENSE). [native.ps1](../tools/native.ps1)이 SHA-256과 ABI를 지정합니다. |
| AndroidX, Kotlin 및 네트워크 구성 | [Gradle 앱 의존성](../app/build.gradle.kts), [빌드 플러그인](../build.gradle.kts), 컴파일 SDK 37, 대상 SDK 36, NDK r28c |
| Chromecast | [Google Cast Android Sender SDK](https://developers.google.com/cast/docs/android_sender/integrate) `play-services-cast-framework:23.0.0`, [AndroidX MediaRouter](https://developer.android.com/reference/androidx/mediarouter/app/MediaRouteChooserDialog) 1.9.1. [Google Cast SDK 추가 개발자 약관](https://developers.google.com/cast/docs/terms/)과 [수신기 지원 형식](https://developers.google.com/cast/docs/media)을 참고하세요. |
| Aniyomi·Suwayomi API와 Injekt | [호환 범위와 소스](APK-SOURCES.md). [apk-prepare.py](../tools/apk-prepare.py)가 파일을 검증하고 필요한 API와 호스트용 수정을 준비합니다. |
| 영상 처리와 자막 압축 해제 | [FFmpeg·ffprobe 및 정적 라이브러리](MEDIA.md), [libarchive·XZ·bzip2](ARCHIVES.md) |
| 쇼츠와 예고편 | [CPython 3.14.11·yt-dlp 2026.12.12·certifi](SHORTS.md) |
| 선택형 네트워크 도구 | [ByeDPI](https://github.com/hufrea/byedpi/tree/ba532298de7b28cfe854aea83d061369d13ca290), MIT. Android NDK로 실행 파일을 빌드합니다. 기본값은 꺼짐입니다. |

[pack.py](../tools/pack.py)가 원본 고지 및 빌드에서 수집한 네이티브 구성 요소의 고지를 APK의 `assets/runtime.zip` 안 `web/licenses/`에 저장합니다. 원본의 개별 라이선스가 적용되는 파일은 그 조건을 유지합니다. [릴리스 절차](RELEASING.md)에는 태그의 앱 소스, 생성한 API 소스, 미디어 도구의 대응 소스와 고지를 함께 준비하는 방법이 있습니다.

## WebAssembly 구성 요소와 교체 방법

- 자막 렌더러는 `jassub@2.5.16`입니다. [JASSUB 빌드 소스와 하위 모듈](https://github.com/ThaUnknown/jassub/tree/656371af1c904be59a1008dcdb93f18dfe5e23d0)의 `src/wasm`과 npm 패키지에서 두 WASM 파일의 Git 객체 ID를 대조했습니다. 일반판은 `843ad3e9377627c0867683722439db740ccd3167`, modern판은 `6c75087fd908354cac91ee56a0907f7bb64dffa4`입니다. 해당 커밋에서 하위 모듈을 재귀적으로 가져오면 libass, FreeType, FriBidi, HarfBuzz와 Brotli의 버전이 고정됩니다. [각 구성 요소의 고지](../LICENSES/npm/jassub_2.5.16)와 [빌드 스크립트](https://github.com/ThaUnknown/jassub/blob/656371af1c904be59a1008dcdb93f18dfe5e23d0/run-docker-build.sh)를 참고하세요.
- 이미지 처리는 [sharp 0.34.5](https://github.com/lovell/sharp/tree/e0624568686516209c434de2d3c0ef6688f0811d)의 `@img/sharp-wasm32`와 [sharp-libvips의 WASM 빌드](https://github.com/lovell/sharp-libvips/tree/20b5e899954907a3039d6e3d4c200aaa0ec52c4c)로 구성됩니다. `@img/sharp-libvips-dev-wasm32@1.2.4`의 libvips는 8.17.3입니다. APK의 `assets/runtime.zip`에서 `web/licenses/sharp-wasm32/`를 열면 실제 패키지의 버전 목록과 고지를 볼 수 있습니다. [LGPL 3.0](../LICENSES/LGPL-3.0.txt)도 함께 제공합니다.

수정한 라이브러리를 사용하려면 위 소스에서 호환되는 패키지를 빌드한 뒤 프로젝트 루트의 `pnpm.overrides`에 해당 패키지를 `file:` 경로로 지정하세요. `corepack pnpm install --no-frozen-lockfile --ignore-scripts`로 본인 작업본의 잠금 파일을 갱신하고 [앱을 다시 빌드](../README.md#직접-빌드하기)합니다. 웹 번들과 서버 런타임을 새로 만들 수 있도록 `-SkipWeb`을 사용하지 마세요. 직접 서명한 APK는 별도 테스트 기기에서 설치할 수 있습니다.

## 출처와 배포 시 참고 사항

- Android는 [원본 MOA의 호환 코드](https://github.com/sidetool/moa/tree/47caa58e8a91cb8f8294f5308e69fe10cdd6a27f/services/aniyomi-worker/kotlin)에서 `Json.kt`와 `HttpServer.kt`를 그대로 사용합니다. `RequestsCompat.kt`는 네트워크 관련 주석만 바꿨습니다. 이 세 파일의 원본 MOA 이전 출처와 저작권자는 [원본 고지](https://github.com/sidetool/moa/blob/47caa58e8a91cb8f8294f5308e69fe10cdd6a27f/services/aniyomi-worker/NOTICE.md)에도 미확정으로 기록돼 있습니다.
- Android는 운영체제의 URI, 캐시와 설정 클래스를 사용합니다. 실제로 가져온 Suwayomi 네트워크 도우미의 파일별 고지와 수정 내역은 [준비 코드](../tools/apk-prepare.py), 생성된 API 소스 묶음과 `LICENSES`를 함께 확인하세요.
- 미디어 ZIP은 FFmpeg와 해당 빌드 입력을 담습니다. WASM의 소스와 교체 절차는 위에 별도로 안내합니다. 다른 버전으로 재배포할 때는 해당 구성 요소의 원문 고지와 외부 SDK의 배포 조건도 확인하세요.
