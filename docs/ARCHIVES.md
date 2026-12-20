# Android 압축 자막

플레이어에서 ZIP·7z·RAR 파일을 선택하면 지원하는 자막을 한 번에 가져온다. 온라인 검색은 같은 압축 형식과 TAR에서 요청한 회차의 자막을 고른다. 원래 온라인 ZIP의 `yauzl` 처리와 제목·시즌·회차 선택 규칙을 유지한다. 암호화된 자료, 분할 압축, 별도 코덱이 필요한 압축 방식은 지원을 보장하지 않는다.

## 처리 방식과 한도

- 파일 업로드와 온라인 7z·RAR·TAR는 앱에 들어 있는 `libmoaarchive.so`를 호출한다. Android의 `nativeLibraryDir`에 설치된 Node 실행 파일 옆에 둔다. 외부 압축 앱을 설치할 필요는 없다.
- Node가 표준 입력으로 원본을 넘긴다. 도구가 각 항목의 크기와 이름을 돌려주면 Node가 선택한 순번만 다시 요청한다. 항목의 경로를 디스크에 만들지 않는다. 일반 파일만 허용하고 절대 경로·상위 경로·제어 문자·링크·macOS 메타데이터는 제외한다. UTF-8로 해석할 수 없는 파일명에는 CP949를 적용한다.
- 업로드는 입력 10 MiB, 항목 300개, 자막 32개, 자막 하나당 4 MiB, 선택한 자막 합계 16 MiB까지 허용한다. 전체 항목의 압축 해제 크기는 40 MiB까지다. 온라인 검색은 기본 300개·40 MiB이며 호출자가 설정한 한도도 적용한다.
- 압축 도구는 동시에 최대 두 요청을 처리한다. 목록과 본문을 합해 15초까지 기다리고 개별 프로세스의 CPU 시간은 8초로 제한한다. 목록 길이와 실제 출력 크기를 확인한다.

## 빌드

프로젝트 루트에서 `tools/build.ps1`을 실행하면 `tools/media.ps1` 다음에 `tools/archives.ps1`이 실행된다. 미디어 빌드가 내려받은 NDK r28c와 unzip을 읽어 해시를 검사한다. Ubuntu WSL에서 임시 메모리 파일 시스템을 사용해 Android API 29의 arm64-v8a와 x86_64용 PIE를 만든다. 16 KiB 정렬, 인터프리터와 공유 라이브러리 의존성을 검사한 뒤 `.generated/jniLibs/<abi>/libmoaarchive.so`에 복사한다. 압축 도구만 다시 빌드할 때는 다음 명령을 쓴다.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/archives.ps1 -Rebuild
```

소스 버전과 SHA-256은 빌드 스크립트에 고정했다. [libarchive 3.8.11](https://github.com/libarchive/libarchive/releases/tag/v3.8.11), [XZ Utils 5.8.5의 liblzma](https://github.com/tukaani-project/xz/releases/tag/v5.8.5), [bzip2 1.0.8](https://sourceware.org/bzip2/downloads.html)을 정적으로 연결한다. zlib는 Android에 포함된 공유 라이브러리를 쓴다. 원본 고지는 `.generated/archives/licenses/`에서 앱의 `web/licenses/archives/`로 패키징한다.

## 확인

`tools/archives-smoke.mjs`는 디버그 에뮬레이터의 앱 런타임 루트에서 내장 Node로 실행한다. 실제 사용자 파일과 네트워크를 쓰지 않는다. 합성한 ZIP, 두 회차가 든 LZMA2 7z, 저장 방식 RAR4의 업로드·변환·회차 선택을 검사한다. ZIP의 상위 경로와 심볼릭 링크 제외, 한글 이름과 대괄호, 잘못된 회차, 크기·항목 한도와 깨진 입력도 점검한다. 이 샘플은 RAR5나 모든 압축 방식의 호환성을 검증하지 않는다.
