# Android 쇼츠와 예고편 검색

직접 재생은 앱에 포함된 yt-dlp를 한 프로세스에서 재사용한다. 별도 예고편 검색과 상세 조회는 단발 CLI를 사용한다. 영상 식별자, 검색 범위, 프록시, 시간 제한, 출력 크기 제한과 오류 처리는 원본 서버의 규칙을 사용한다. 공개 영상도 제공 지역, 기기 네트워크, 계정 요구 여부와 제공 서비스 변경에 따라 재생이 제한될 수 있다. 앱의 세션 키와 확장 인증 정보는 추출기 환경에 전달하지 않는다.

## 구성

- `tools/shorts.py`가 두 ABI의 CPython과 CLI 실행 파일, 표준 라이브러리, yt-dlp와 CA 인증서 묶음을 준비한다. Windows PowerShell에서 `python tools/shorts.py`로 실행한다. `tools/build.ps1`의 기본 네이티브 빌드에 포함된다. Windows Python, curl.exe와 Android NDK 28.2.13676358, WSL Ubuntu의 gpg와 gpgv를 사용한다.
- `.generated/jniLibs/<abi>/`에 `libmoaytdlp.so`, `libpython3.14.so`, 의존 라이브러리와 `libmoapy_*.so`를 넣는다. 앱의 `nativeLibraryDir`에서 직접 실행·로드하며 앱 데이터 폴더에 실행 파일을 만들지 않는다. PIE 런처는 Python의 진입점을 `shorts/start.py`로 고정한다.
- `tools/pack.py`가 `.generated/shorts/runtime/`을 앱 런타임의 `shorts/` 아래에 넣는다. ABI 공통 Python 소스는 압축하지 않은 `lib/python314.zip`으로 묶는다. CPython이 zlib를 불러오기 전부터 encodings 모듈을 읽을 수 있다. 앱 전체의 `runtime.zip`에서 한 번 압축한다. 네이티브 모듈은 `tools/shorts-start.py`가 모듈 이름을 APK 라이브러리 파일명에 대응시켜 로드한다.
- 런처는 `MOA_SHORTS_EXTRACTOR`에 실행 경로를, `MOA_SHORTS_EXTRACTOR_MODE`에 `auto`를 설정한다. 작업 디렉터리는 앱 런타임 루트다. Node 자식 프로세스가 `PYTHONHOME`, `TMPDIR`, `LD_LIBRARY_PATH`와 UTF-8 설정을 전달한다. yt-dlp의 자바스크립트 실행은 기존 `process.execPath`의 Node 24를 사용한다. 원격 구성 요소 설치와 외부 플러그인 검색은 끈다.

## 준비와 전환

- 직접 재생이나 홈의 첫 쇼츠 예약에서 예고편 후보를 조회하는 동안 내장 Python을 시작한다. `--moa-worker`는 APK에 고정한 `extractor-worker.py`만 실행하며, 표준 입력은 영상 ID만 받는다. 후보를 확인하기 전에는 영상을 요청하지 않는다.
- 동일 프록시에서만 재사용한다. 작업 사이에 쿠키와 HLS 목록을 지운다. 45초간 유휴 상태이거나 64건 처리 또는 최대 상주 메모리 192MiB에 도달하면 종료한다. 워커가 바쁘거나 시작·통신에 실패하면 기존 단발 실행을 쓸 수 있다. 정상적으로 받은 로그인 요구나 영상 거절은 같은 요청을 CLI로 반복하지 않는다.
- 다음 영상은 WebView의 무음 대기 재생기가 첫 프레임을 준비한다. 디코더를 쓸 수 없는 경우에만 서버가 앞부분을 받는다. 두 번째 영상은 후보와 주소를 미리 준비한다. 데이터 절약·저속 연결에서는 다음 한 건의 주소까지만 준비한다. 영상 연결은 세션 단위로 재사용하고 세션을 반납하면 해제한다.
- 대기 영상은 메타데이터를 읽을 때 현재 위치를 다시 지정해 WebView의 기본 포스터를 해제한다. 실제 프레임을 받으면 표시하고 손을 뗀 뒤 정착한 영상만 재생한다. 이전 버전과의 비교는 디자인 시스템의 ‘Android 쇼츠 미리보기’에서 볼 수 있다.

## 출처와 검증

| 구성 요소 | 버전과 확인 방법 |
| --- | --- |
| [CPython Android](https://www.python.org/downloads/release/python-31411/) | 3.14.11의 aarch64, x86_64 패키지에 대해 Python.org 공개 SHA-256을 확인한다. PSF 라이선스와 함께 배포된 고지를 사용한다. |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12) | 2026.12.12의 Python zipapp과 [EJS](https://github.com/yt-dlp/yt-dlp/wiki/EJS)를 사용한다. Unlicense 및 번들 라이선스 고지를 함께 넣는다. |
| [certifi](https://pypi.org/project/certifi/2026.11.20/) | 2026.11.20 wheel의 SHA-256을 확인한 뒤 CA 묶음과 MPL-2.0 고지를 사용한다. |

yt-dlp는 고정된 릴리스의 SHA-256과 서명된 `SHA2-256SUMS` 양쪽에 일치해야 한다. 서명은 임시 키링과 공개 키 지문 `AC0CBBE6848D6A873464AF4E57CF65933B5A7581`으로 검증한다. 개발자의 개인 키링은 사용하지 않는다. 고지는 APK의 `web/licenses/shorts/`에 포함한다. CPython의 서명을 별도로 확인할 때는 [Python Sigstore 안내](https://www.python.org/downloads/metadata/sigstore/)의 3.14 릴리스 담당자와 발급자를 사용한다.

## 기기 확인

디버그 앱 UID와 런타임 루트에서 앱과 같은 환경 변수로 `libmoaytdlp.so --ignore-config --no-plugin-dirs --version`을 실행한다. 예상 출력은 `2026.12.12`다. `--list-extractors`로 외부 요청 없이 추출기 등록도 점검할 수 있다. 직접 재생과 예고편 검색은 연결된 기기에서 별도로 확인한다.
