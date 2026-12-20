# MOA Android 릴리스

앱은 [sidetool/moa-android의 공개 릴리스](https://github.com/sidetool/moa-android/releases)를 조회합니다. 정식과 베타는 각각 독립된 채널입니다. 한 채널에서도 등록 날짜와 Latest 표시보다 버전 번호를 우선합니다.

| 구분 | 정식 예시 | 베타 예시 |
| --- | --- | --- |
| Gradle `versionName` | `0.1.7` | `0.1.8-beta.1` |
| Git 태그 | `v0.1.7` | `v0.1.8-beta.1` |
| GitHub Pre-release | 끔 | 켬 |
| 설치 파일 | `MOA-Android-0.1.7-arm64.apk` | `MOA-Android-0.1.8-beta.1-arm64.apk` |

`versionCode`는 정식과 베타를 합쳐 **이전에 배포한 모든 값보다 크게** 지정합니다. 예를 들어 0.1.7이 8이면 0.1.8-beta.1은 9, 다음 0.1.8은 10입니다. 같은 번호의 정식은 그 번호의 모든 베타보다 높습니다. 예전 채널로 돌아와도 현재 앱보다 낮은 버전은 제안하지 않습니다.

## 파일 준비

1. [Gradle 설정](../app/build.gradle.kts)의 두 버전을 올리고 `docs/releases/v<버전>.md`에 변경 사항을 작성합니다. 첫 목록 항목은 앱 하단의 한 줄 요약에 쓰입니다. 앱은 링크를 일반 글자로 표시하고 외부 이미지와 HTML을 읽지 않습니다.
2. 공개할 커밋의 스냅샷에서 [빌드 환경](../README.md#직접-빌드하기)을 준비합니다. 개인 키와 암호를 Git, 빌드 폴더, 배포 파일에 포함하지 마세요. 기존 설치를 업데이트하려면 기존 서명 키가 필요합니다.
3. PowerShell에서 아래 명령을 실행합니다. 마지막 명령은 결과물을 로컬에 준비하며 GitHub에 접속하지 않습니다.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/build.ps1 -Abi arm64-v8a
corepack.cmd pnpm --filter @moa/web test
.\gradlew.bat :app:testDebugUnitTest -PmoaAbi=arm64-v8a
python tools/stage-release.py
```

[준비 도구](../tools/stage-release.py)는 패키지, 버전, 서명 인증서, ABI, 디버그 여부, 런타임 및 미디어 소스 해시를 확인합니다. `.generated/release/v<버전>/`에 APK, `.apk.sha256`, `-media-source.zip`, `-android-api-source.zip`을 만듭니다. 다른 내용으로 준비한 폴더가 있으면 그대로 보존합니다. 포크를 배포하려면 저장소 주소, 패키지, 파일 규칙과 서명자 정보를 포크에 맞게 변경하세요.

## 공개 전 점검

- GitHub에 올릴 브랜치와 태그가 같은 공개 소스를 가리키는지 확인합니다. 기존 저장소의 내부 기록과 태그, 사용자 데이터, 비밀 설정, 확장 자료 및 테스트 빌드는 포함하지 않습니다.
- [Android 구성 요소 고지](THIRD-PARTY-SOURCES.md)의 미확정 출처와 WASM·SDK별 고지, 수정·교체 자료를 검토합니다. 태그의 앱 전체 소스 및 빌드 도구, 위의 대응 소스 ZIP과 추가로 필요한 자료를 함께 제공합니다.
- 이전 버전 위에 설치해 설정과 라이브러리가 유지되는지 확인합니다. 서명이 바뀌거나 버전 코드가 낮아지면 기존 앱에서 업데이트할 수 없습니다. 공개한 태그와 파일을 나중에 같은 이름으로 교체하지 마세요.

## GitHub 초안

공개할 커밋과 태그가 대상 저장소에 올라간 뒤 [GitHub CLI의 릴리스 생성 명령](https://cli.github.com/manual/gh_release_create)으로 초안을 만듭니다. 아래 예시는 배포용 네 파일만 명시합니다. 추가 고지와 소스는 검토에 따라 초안에 첨부합니다.

```powershell
$version = '0.1.7'
$tag = "v$version"
$repo = 'sidetool/moa-android'
$stem = ".generated/release/$tag/MOA-Android-$version"
$assets = @("$stem-arm64.apk", "$stem-arm64.apk.sha256", "$stem-media-source.zip", "$stem-android-api-source.zip")
$flags = @('--draft', '--verify-tag')
if ($version.Contains('-beta.')) { $flags += @('--prerelease', '--latest=false') }
gh release create $tag --repo $repo @flags --title "MOA Android $version" --notes-file "docs/releases/$tag.md" @assets
```

초안에 첨부한 APK가 정확히 한 개인지 확인합니다. [GitHub 릴리스 파일 정보](https://docs.github.com/en/rest/releases/assets#get-a-release-asset)의 `state`가 `uploaded`이고 `digest`가 `sha256:` 뒤에 로컬 해시를 붙인 값이어야 합니다. 정식은 공개할 때 최신 릴리스로 지정하고 베타는 사전 릴리스로 표시합니다. 공개한 후 이전 기기에서 해당 채널을 선택한 뒤 **지금 확인**을 눌러 버전, 변경 사항, 다운로드와 설치를 확인합니다.

## 기기 동작

- 자동 확인은 앱의 첫 화면 준비와 분리됩니다. 앱이 보이고 알림을 켠 경우에만 처음 약 4초 뒤, 성공 후 6시간 간격으로 확인합니다. 자동 확인이 실패하면 다음 시도까지 최소 30분을 둡니다. 채널 변경과 **지금 확인**은 바로 실행됩니다.
- [공개 릴리스 목록](https://docs.github.com/en/rest/releases/releases#list-releases)을 인증 토큰 없이 조회합니다. 초안, 태그와 사전 릴리스 표시가 다른 항목, 미지원 태그는 제외합니다. 한 페이지에 50건, 최대 5페이지까지 확인하며 불완전한 목록에서 임의로 후보를 고르지 않습니다.
- WebView는 상태 표시와 선택한 태그 전달만 담당합니다. 앱이 정해진 HTTPS 경로에서 APK를 받은 뒤 크기, SHA-256, 패키지, 버전, Android 지원 범위와 서명 인증서를 확인합니다. 설치 가능한 파일 하나에만 임시 읽기 권한을 부여합니다.
- 첫 설치 시 [Android의 출처별 설치 설정](https://developer.android.com/reference/android/provider/Settings#ACTION_MANAGE_UNKNOWN_APP_SOURCES)으로 이동할 수 있습니다. 사용자가 돌아오면 권한을 다시 확인하고 시스템 설치 창을 엽니다. 취소한 경우 캐시에 남은 파일을 재검사한 뒤 다시 설치할 수 있습니다. 기기가 캐시 파일을 정리했다면 다시 받아야 합니다.
