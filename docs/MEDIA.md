# Android용 FFmpeg와 ffprobe

MOA의 Node 서버는 영상 분석에 `MOA_FFPROBE`, 변환에 `MOA_FFMPEG`를 사용한다. Android 런처는 각각 `applicationInfo.nativeLibraryDir` 아래 `libffprobe.so`와 `libffmpeg.so`의 절대 경로를 전달한다. 두 파일은 패키지 관리자가 추출할 수 있도록 이름을 붙인 PIE 실행 파일이다. `child_process.spawn`에 경로와 인수 배열을 전달하며 JNI로 로드하지 않는다.

[Android 10부터 앱 데이터 폴더의 실행 권한이 제한된다](https://developer.android.com/about/versions/10/behavior-changes-10#execute-permission). APK의 네이티브 라이브러리 추출 설정을 유지한다. 실행 파일을 앱의 쓰기 가능한 데이터 폴더로 복사하거나 실행 시 내려받지 않는다. 입력 파일, 변환 결과, 임시 HLS 조각은 앱이 접근 가능한 데이터 경로를 사용한다.

## 빌드

Windows PowerShell에서 프로젝트 루트를 기준으로 실행한다.

```powershell
.\tools\media.ps1
```

- WSL2 Ubuntu 26.04 x86_64, Bash, GNU make, GCC, Python 3, Perl, dpkg-deb, tar, xz, util-linux와 Windows의 curl.exe, tar.exe를 사용한다. 프로젝트 경로에는 공백을 넣지 않는다. WSL에서 사용자 네임스페이스와 마운트 네임스페이스를 사용할 수 있어야 한다.
- 다운로드 파일의 SHA-256을 검사하고 WSL에서 Linux용 [NDK r28c](https://github.com/android/ndk/wiki/Unsupported-Downloads#r28c)와 보조 도구를 임시로 푼다. 컴파일은 `.generated/media/build`에 해당 프로세스만 볼 수 있는 6GiB 한도 tmpfs를 마운트해 진행한다. 시스템 패키지 설치나 전역 설정 변경은 없다.
- `-Distribution`으로 WSL 배포판 이름, `-Jobs`로 병렬 작업 수를 지정한다. 기본값은 Ubuntu와 10이다. `-Rebuild`는 기존 결과를 다시 컴파일한다. `-CacheOnly <절대경로>`로 별도 디렉터리를 주면 그곳에서 빌드·검사하고 JNI 파일 설치는 생략한다.
- `.generated/media/build.log`에서 빌드 진행을 확인한다. `media.json`의 스크립트 및 결과물 해시가 모두 일치하면 캐시를 재사용한다. 완성된 파일은 기본 실행 시 `.generated/jniLibs/{arm64-v8a,x86_64}/`에 들어간다. 앱의 Gradle 빌드는 이 디렉터리를 패키징한다.

## 지원 범위

두 ABI 모두 Android API 29를 대상으로 한다. 빌드 시 ELF의 아키텍처, PIE 플래그, `/system/bin/linker64`, [16KB LOAD 정렬](https://developer.android.com/guide/practices/page-sizes), 동적 의존성, 필수 FFmpeg 구성 요소를 검사한다. 코덱과 필터의 외부 라이브러리는 정적으로 연결한다.

| 기능 | 처리 방식 |
| --- | --- |
| 파일 검사 | ffprobe의 JSON 스트림·포맷 정보와 CSV 패킷 타임스탬프 |
| 재생 | HLS/fMP4 리먹스, 8비트 H.264 소프트웨어 인코딩, AAC, AV1 디코딩, zscale과 tonemap을 사용한 HDR 변환 |
| 썸네일·미리보기 | JPEG, PNG, WebP, RGB 원시 프레임, cropdetect, metadata |
| 자막과 음성 분석 | ASS, WebVTT, GNU libiconv의 CP949, 16비트 PCM |
| 다운로드 | 앱이 로컬에 저장한 HLS 조각을 읽고 MP4로 리먹스 |

네트워크 프로토콜은 꺼 둔다. 기존 앱의 다운로드 경로가 URL을 검증하고 파일을 먼저 저장한다. FFmpeg는 file, pipe, fd, crypto 프로토콜을 사용한다. VAAPI 하드웨어 변환은 지원하지 않는다. 고해상도 영상의 실시간 소프트웨어 변환 성능은 기기에 따라 달라진다.

## 소스와 고지

[FFmpeg 8.1.4](https://ffmpeg.org/download.html)는 공식 릴리스 서명 키 `FCF986EA15E6E293A5644F10B4322F04D67658D8`로 원본 압축 파일의 서명을 확인한 후 SHA-256을 고정했다. [FFmpeg 라이선스 안내](https://ffmpeg.org/legal.html)에 따라 x264를 사용하는 두 도구를 `--enable-gpl --enable-version3`로 빌드한다. `--enable-nonfree`는 사용하지 않는다.

| 입력 | 출처와 라이선스 |
| --- | --- |
| FFmpeg 8.1.4 | [FFmpeg](https://ffmpeg.org/releases/), 이 구성의 실행 파일은 GPL-3.0-or-later |
| x264 0.165.3223 (0480cb0) | [Debian 원본 소스](https://deb.debian.org/debian/pool/main/x/x264/), GPL-2.0-or-later |
| zimg 3.0.6+ds1 | [Debian 원본 소스](https://deb.debian.org/debian/pool/main/z/zimg/), WTFPL-2.0 |
| dav1d 1.5.5 | [VideoLAN](https://downloads.videolan.org/pub/videolan/dav1d/1.5.5/), BSD-2-Clause |
| GNU libiconv 1.18 라이브러리 | [GNU](https://ftp.gnu.org/gnu/libiconv/), LGPL-2.1-or-later |
| libwebp 1.6.0 | [WebP](https://developers.google.com/speed/webp/download), BSD-3-Clause 및 PATENTS 참조 |

`tools/media.ps1`이 모든 URL과 SHA-256을 고정한다. `.generated/media/licenses/`의 고지에는 정적으로 연결한 NDK 런타임의 고지도 들어 있다. APK를 외부에 제공할 때는 고지를 포함하고, 해당 빌드와 함께 생성된 `.generated/media/moa-media-source.zip`을 같은 배포 위치에서 제공한다. 이 파일에는 여섯 원본 압축 파일, SHA256SUMS, 고지와 빌드 스크립트가 들어 있다. 호스트 도구는 스크립트로 다시 받는다. MOA 본체와 다른 구성 요소에 대한 소스·고지는 별도로 제공한다.

## 통합 확인

APK 설치 후 앱 UID에서 다음을 확인한다. 빌드 시의 ELF 검사만으로는 기기에서 실제로 프로세스가 시작되는지 알 수 없다.

1. 앱의 Node 런타임에서 두 실행 파일에 `-version`을 전달하고 종료 코드와 표준 출력을 확인한다.
2. 앱 임시 디렉터리에서 테스트 패턴으로 짧은 H.264/AAC MP4를 만든다. FFmpeg 인수 예시는 아래와 같다.
3. ffprobe에 `-v error -show_format -show_streams -of json sample.mp4`를 전달해 영상과 음성 스트림을 확인한다. 앱에서 이 파일의 미리보기와 재생을 확인하고 테스트 파일을 지운다.

```text
-f lavfi -i testsrc2=size=320x180:rate=24 -f lavfi -i sine=frequency=440 -t 3 -c:v libx264 -pix_fmt yuv420p -c:a aac -movflags +faststart sample.mp4
```

## 작업 기록

2026-12-19 `.generated/media/` 전용 경로에서 두 ABI를 컴파일하고 실행 파일 네 개의 ELF와 캐시 해시를 검사했다. 네 파일 모두 `libc.so`, `libdl.so`, `libm.so`, `libz.so`만 동적으로 요구했다. Android 15 x86_64 에뮬레이터의 앱 UID로 FFmpeg가 H.264/AAC 영상을 생성하고 ffprobe가 두 스트림을 읽는 것을 확인했다. 플레이어에서도 직접 재생과 호환 HLS 재생을 확인했다.

릴리스에는 해당 빌드의 미디어 도구 소스와 고지를 `MOA-Android-<버전>-media-source.zip`으로 첨부한다. 앱 전체 구성은 [고지 문서](THIRD-PARTY-SOURCES.md)를 참고한다.
