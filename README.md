# <img src="apps/web/public/icon.svg" width="44" height="44" align="absmiddle" alt=""> MOA Android

기기에 있는 영상과 직접 연결한 영상 소스를 한곳에서 재생하세요. [MOA의 모바일 화면](https://github.com/sidetool/moa/tree/47caa58e8a91cb8f8294f5308e69fe10cdd6a27f)과 플레이어를 한 APK에 담았습니다. 별도 서버나 MOA 계정이 필요하지 않습니다.

**[v0.1.7 ARM64 APK 바로 받기](https://github.com/sidetool/moa-android/releases/download/v0.1.7/MOA-Android-0.1.7-arm64.apk)** · [최신 정식 릴리스](https://github.com/sidetool/moa-android/releases/latest) · [정식·베타 전체 릴리스](https://github.com/sidetool/moa-android/releases)

[설치하기](#설치하기) · [시작하기](#시작하기) · [TMDB 설정](#tmdb-설정) · [앱 업데이트](#앱-업데이트) · [이용 안내](#이용-안내) · [직접 빌드하기](#직접-빌드하기) · [문서와 라이선스](#문서와-라이선스)

## 설치하기

**Android 10 이상 · 64비트 ARM(`arm64-v8a`) · APK 약 105 MB**

패키지 이름은 `com.sidetool.moa.android`입니다. 첫 실행에 약 221 MB의 추가 공간이 필요합니다. 가져온 영상과 다운로드는 별도입니다. Android System WebView를 최신 상태로 유지해 주세요.

1. [MOA-Android-0.1.7-arm64.apk](https://github.com/sidetool/moa-android/releases/download/v0.1.7/MOA-Android-0.1.7-arm64.apk) 파일 하나를 내려받습니다. 함께 제공되는 `.apk.sha256` 검증 파일과 소스 ZIP은 설치에 필요하지 않습니다.
2. 받은 APK를 엽니다. Android가 권한을 요청하면 다운로드에 사용한 브라우저나 파일 앱의 **이 출처 허용**을 켜고 설치합니다.
3. 앱을 실행하면 로그인이나 서버 주소 입력 없이 **나** 프로필로 열립니다. 최초 실행·업데이트 직후에는 런타임 준비에 잠시 시간이 걸릴 수 있습니다.

> [!IMPORTANT]
> **시청 기록과 다운로드를 유지하려면 기존 앱을 삭제하지 마세요.** 0.1.6은 [앱 안에서 업데이트](#앱-업데이트)할 수 있습니다. 앱 삭제나 저장공간 초기화 시 앱에 보관된 데이터가 삭제됩니다. Android 자동 백업과 기기 간 자동 이전은 꺼져 있습니다.

## 시작하기

### 시작 가이드

처음 설치하면 두 장의 안내가 열립니다. 옆으로 밀거나 **다음**을 눌러 넘기세요. **건너뛰기**를 누르면 바로 홈으로 이동합니다.

<p align="center">
  <img src="docs/images/guide-repository.png" width="240" alt="확장 저장소 안내와 영상 소스 설정 열기 버튼">
  &nbsp;
  <img src="docs/images/guide-tmdb.png" width="240" alt="선택 사항인 TMDB 작품 정보와 TMDB 설정 열기 버튼">
</p>

1. **확장 저장소**에서 **영상 소스 설정 열기**를 누르면 저장소 주소를 등록할 수 있습니다.
2. **TMDB 작품 정보**에서 **TMDB 설정 열기**를 누르면 포스터와 줄거리를 불러올 키를 입력할 수 있습니다.

업데이트한 기기에서는 가이드가 자동으로 열리지 않습니다. **마이 → 설정 → 정보 → 시작 가이드 → 다시 보기**에서 언제든 다시 열 수 있습니다.

### 로컬 영상 보기

기본 설치에는 영상, 저장소, 사이트별 확장, API 키가 포함되지 않습니다. 기기의 영상은 별도 설정 없이 바로 볼 수 있습니다.

- 영상 한 편은 홈 상단의 **로컬 라이브러리 → 영상 가져오기**에서 고릅니다.
- 폴더 전체는 **마이 → 설정 → 라이브러리 → 폴더 추가 → 기기 폴더 선택**에서 개수와 용량을 확인하고 **복사하고 추가**를 누릅니다. 같은 폴더에 있는 NFO 작품 정보와 포스터 파일도 함께 가져올 수 있습니다.
- 가져온 영상은 앱 저장공간에 복사됩니다. **라이브러리 → 가져온 파일 관리**에서 앱에 저장된 사본을 삭제할 수 있습니다. 기기의 원본 파일은 그대로 남습니다.

### 원격 영상 소스 연결

1. 시작 가이드의 **영상 소스 설정 열기** 또는 **마이 → 설정 → 영상 소스 → 확장 저장소**를 엽니다.
2. 형식(**Mangayomi** 또는 **Aniyomi APK**)을 고르고 신뢰하는 저장소의 공개 HTTPS 인덱스 주소를 입력해 **저장소 추가**를 누릅니다.
3. 원하는 소스를 **설치**하고 **켜짐** 상태인지 확인합니다. 기본 홈에는 활성화한 소스가 자동으로 표시됩니다. 탭을 직접 편집했다면 **마이 → 설정 → 홈 화면 → 홈 화면 탭**에서 해당 소스를 선택하고 저장하세요.

## TMDB 설정

**TMDB 연결은 선택 사항입니다.** 키를 입력하면 포스터, 줄거리, 출연진, 회차 정보를 가져올 수 있습니다. 키 없이도 로컬 영상과 설치한 소스를 사용할 수 있습니다.

1. [TMDB 계정 설정 → API](https://www.themoviedb.org/settings/api)에 로그인해 API 이용을 신청합니다(모바일 신청이 불편하면 PC 브라우저 권장). **API Read Access Token**(`Bearer ` 제외) 또는 32자리 **API Key**(`api_key=` 제외) 중 하나를 복사합니다.
2. 시작 가이드의 **TMDB 설정 열기** 또는 **마이 → 설정 → 라이브러리 → 작품 정보 → 작품 정보 (TMDB)**의 **TMDB 키** 칸에 붙여 넣고 **저장**을 누릅니다.
3. **설정됨**이 표시되면 연결이 끝났습니다. 나중에 **저장된 키 연결 테스트**를 눌러 확인할 수 있습니다. 저장한 키는 화면에 다시 표시되지 않습니다.

자세한 절차와 오류 확인은 **[TMDB API 설정 안내](docs/API.md)**를 참고하세요.

## 앱 업데이트

1. 0.1.6 이상에서는 **마이 → 설정 → 정보 → 앱 업데이트**에서 **정식** 또는 **베타**를 선택합니다. 선택한 채널의 새 버전만 표시됩니다.
2. **지금 확인 → 변경 사항**에서 달라진 점을 읽고 **업데이트**를 누릅니다. 설치 권한을 요청하면 **허용하고 설치**를 누른 뒤 Android 설정에서 MOA의 **이 출처 허용**을 켭니다.
3. Android 설치 화면에서 업데이트를 승인합니다. 설치를 미뤘다면 앱 업데이트 화면에서 다시 열 수 있습니다.

**0.1.5 이하**에서는 APK를 직접 받아 기존 앱 위에 설치하세요. 직접 빌드한 앱은 같은 키로 서명한 APK가 필요합니다.

## 이용 안내

| 항목 | 경로와 사용 방법 |
| --- | --- |
| 네트워크 | **설정 → 네트워크 → 소스 연결**에서 프록시와 ByeDPI를 설정하고 연결을 테스트합니다. |
| 다운로드 | **설정 → 다운로드**에서 다운로드 사용 여부와 저장 한도를 정합니다. 저장된 영상은 오프라인에서도 볼 수 있습니다. |
| 자막 | ZIP, 7z, RAR 압축 파일을 가져올 수 있습니다. **설정 → 자막 관리**에서 내보내거나 삭제합니다. |
| 쇼츠 | **설정 → 실험 기능 → 예고편**에서 쇼츠를 켭니다. TMDB 키가 필요합니다. |
| 호환 재생 | 영상이 검게 보이면 **재생 설정 → 호환 재생**을 사용해 보세요. |
| Chromecast | 같은 로컬 네트워크에서 **TV 스트리밍 → Chromecast 연결**을 누르고 플레이어를 열어 둡니다. [수신기 지원 형식](https://developers.google.com/cast/docs/media)을 확인하세요. 실제 TV 출력은 아직 확인하지 못했습니다. |

### 저장 위치와 외부 연결

- 라이브러리, 설정과 기록은 기기 내부 앱 저장공간에 보관합니다. 로컬 파일을 바꾼 경우 가져온 사본은 자동으로 바뀌지 않습니다. Android 절전 설정에 따라 긴 다운로드가 중단될 수 있습니다.
- 내부 API는 기기의 루프백 주소에서 실행됩니다. 연결한 영상 소스와 메타데이터 서비스에는 필요한 요청이 전송됩니다. Chromecast 재생 중에는 선택한 수신기에 영상과 자막을 전달합니다.
- **업데이트 알림**을 켜면 앱이 GitHub의 공개 릴리스를 주기적으로 확인합니다. 알림을 꺼도 수동으로 확인할 수 있습니다. 설치 전 APK의 SHA-256, 패키지 이름, 서명 인증서, 버전과 기기 호환성을 확인합니다.
- [영상 소스와 확장](docs/SOURCES.md)에서 실행 환경과 지원 범위를 확인하세요. 신뢰하는 출처의 확장만 설치하세요.

## 직접 빌드하기

Windows PowerShell에서 저장소 루트를 작업 위치로 사용합니다. JDK 21, Android SDK 37과 Build Tools 36.0.0, NDK 28.2.13676358, Node.js 22.17 이상과 Corepack, Python 3.14, WSL2 Ubuntu가 필요합니다. `JAVA_HOME`과 `ANDROID_HOME`을 지정하고 공백이 없는 프로젝트 경로를 사용합니다. [미디어 빌드](docs/MEDIA.md), [압축 자막](docs/ARCHIVES.md), [쇼츠](docs/SHORTS.md)에서 필요한 WSL 도구를 확인하세요.

```powershell
# 첫 ARM64 빌드에서 이 Windows 계정의 서명 키 생성
powershell -NoProfile -ExecutionPolicy Bypass -File tools/build.ps1 -Abi arm64-v8a -CreateSigningKey

# 이후 같은 키로 빌드
powershell -NoProfile -ExecutionPolicy Bypass -File tools/build.ps1 -Abi arm64-v8a

# 별도 에뮬레이터용 디버그 빌드
powershell -NoProfile -ExecutionPolicy Bypass -File tools/build.ps1 -DebugApk -Abi x86_64
```

ARM64 결과물은 `app/build/outputs/apk/personal/app-personal.apk`입니다. [서명 스크립트](tools/sign.ps1)는 서명을 확인하고 SHA-256을 출력합니다. `$HOME/.android/moa-android/`의 키와 암호는 프로젝트 밖에서 별도로 보호하세요. 암호 파일은 Windows 사용자 프로필에 묶여 있으므로 컴퓨터를 바꾸기 전에 기존 프로필에서 복구 가능한 백업을 준비하세요.

## 문서와 라이선스

[TMDB API 안내](docs/API.md) · [영상 소스와 확장](docs/SOURCES.md) · [Aniyomi APK 소스](docs/APK-SOURCES.md) · [플러그인](docs/PLUGINS.md) · [쇼츠](docs/SHORTS.md) · [미디어 빌드](docs/MEDIA.md) · [압축 자막](docs/ARCHIVES.md) · [릴리스 준비](docs/RELEASING.md) · [디자인 시스템](spec/design-system/README.md)

MOA Android 작성 코드는 [GPL-3.0-or-later](LICENSE)를 따르며 제3자 구성 요소는 원본 조건을 유지합니다. [원본 고지](NOTICE) · [구성 요소와 대응 소스](docs/THIRD-PARTY-SOURCES.md) · [제3자 고지](THIRD_PARTY_NOTICES.md)

> This product uses the TMDB API but is not endorsed or certified by TMDB.
