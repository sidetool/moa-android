# Android의 Aniyomi APK 소스

MOA의 확장 저장소 화면에서 **Aniyomi APK**를 고르고 HTTPS 인덱스 주소를 추가한다. 목록에서 사용할 소스를 직접 설치한 뒤 활성화하면 기존 탐색·검색·상세·재생 화면을 쓸 수 있다. 저장소 추가와 새로고침은 인덱스만 읽는다. Android 시스템의 앱 설치 권한이나 별도 Docker 서비스는 필요하지 않다.

## 지원 범위

- Aniyomi API 14·16 계열의 `AnimeHttpSource`와 `AnimeSourceFactory`를 대상으로 한다. 64비트 소스 ID, 다국어 패키지, 인기·최신·검색, 필터, 상세, 회차, 호스터별 영상 추출, HTTPS 영상과 자막·음성 트랙 정보를 기존 MOA API에 연결한다. 최신 목록은 소스가 지원할 때만 제공한다.
- AndroidX의 일반 텍스트·스위치·목록·복수 선택 설정을 지원한다. 패키지 설정을 앱 전용 저장소에 보존한다. 확장 자체의 설정 화면, 외부 앱 호출, 별도 Activity·WebView 로그인은 지원하지 않는다.
- 호스트가 주입한 OkHttp 클라이언트를 사용하는 공개 HTTPS 요청을 중계한다. 응답 쿠키는 한 번의 호출 안에서 사용하고 영상 URL에 맞는 쿠키를 재생 헤더에 적용한다. 별도 클라이언트, 독자적인 소켓·DNS·인증 처리, 일부 사용자 정의 인터셉터, 호출 사이의 쿠키 유지, WebView 인증이 필요한 확장은 작동하지 않을 수 있다.
- 영상은 MOA의 기존 스트리밍·다운로드 경로로 전달한다. 확장의 로컬 HTTP 서버, 네이티브 라이브러리, APK 전용 리소스·자산, DRM, 별도 플레이어 옵션에 의존하는 소스는 지원 범위에서 제외한다. APK 호환 여부는 소스별로 다르며 설치 성공만으로 영상 재생을 보장할 수 없다.

## 설치와 실행 경계

1. 서버가 공개 HTTPS 주소와 DNS 결과를 검사하고 기기에 설정한 프록시를 적용한다. 저장소 인덱스는 최대 4 MiB, 패키지는 최대 32 MiB다. Android에서 ZIP 항목 수·압축 해제 크기, 매니페스트, 확장 종류, 패키지명, 버전, 서명 인증서를 확인한다.
2. 첫 설치 때는 사용자가 신뢰하는 저장소를 선택해야 한다. APK 서명 확인만으로 작성자의 신뢰성을 판별할 수 없다. 저장소·패키지별로 처음 확인한 서명자를 기록하고, 서명자가 다르거나 버전 코드가 낮거나 같은 버전 코드에 내용이 바뀐 업데이트를 거절한다. 설치를 지우면 해당 기록도 삭제한다.
3. 실행 전에 SHA-256을 다시 대조한다. Android 앱은 서명 검사를 마친 APK의 DEX와 요청 데이터만 파이프로 전송한다. [비공개 격리 서비스](https://developer.android.com/guide/topics/manifest/service-element#isolated)에서 [호출별 서비스 인스턴스](https://developer.android.com/reference/android/content/Context#bindIsolatedService(android.content.Intent,int,java.lang.String,java.util.concurrent.Executor,android.content.ServiceConnection))를 만들고 `Process.isIsolated()` 확인 후 [메모리에서 DEX를 로드](https://developer.android.com/reference/dalvik/system/InMemoryDexClassLoader)한다. 격리에 실패하면 실행을 중단한다.
4. 내장 Node와 앱 사이에는 임의 포트의 루프백 연결과 프로세스 전용 인증 키를 쓴다. 격리 프로세스에는 앱 인증 키, APK 저장 경로, 네트워크 소켓을 전달하지 않는다. 격리 프로세스가 보낸 값은 신뢰하지 않으며, HTTP 중계는 탐색·검색·필터·상세·영상 추출 요청에서만 허용한다. 검색어와 해당 패키지에 저장한 설정은 확장에 전달되므로 신뢰할 수 있는 확장만 사용한다.
5. 요청당 HTTP 호출은 최대 64회, 단일 응답은 4 MiB, 인코딩된 HTTP 응답 합계는 48 MiB다. 요청 본문은 UTF-8 텍스트 256 KiB까지 지원한다. 패키지 상태는 1 MiB, 결과 프레임은 8 MiB로 제한한다. 중계 시간 제한과 서비스 연결 해제 타이머를 따로 둔다.
6. 패키지와 설정은 `noBackupFilesDir/apk`에 기록한다. 새 버전에서 소스 ID 또는 유일한 이름·언어 조합을 확인한 뒤 설치 기록을 교체한다. 한 APK를 사용하는 여러 소스 중 마지막 소스를 제거할 때 공유 파일을 지운다.

## 빌드와 점검

Windows에서 `tools/build.ps1`이 Gradle 실행 전에 `python tools/apk-prepare.py`를 호출한다. `gradlew clean`으로 생성물을 지운 뒤에는 준비 단계를 다시 실행한다. 원본 MOA 47caa58의 Aniyomi 워커에서 네트워크 도우미와 영상 API 고정 버전, 필터·호출 변환 로직을 가져왔다. 빌드 입력은 아래 공개 호스트 구성 요소로 한정한다.

| 구성 요소 | 고정 버전과 사용 범위 |
| --- | --- |
| [Aniyomi](https://github.com/aniyomiorg/aniyomi/tree/97414446b8a95994c72dd33c41c971a89d4d25b8/source-api) | `97414446b8a95994c72dd33c41c971a89d4d25b8`의 영상 소스 API와 모델. Compose 전용 어노테이션을 제외하고 AndroidX 설정과 Rx 코루틴 연결을 적용한다. |
| [Suwayomi](https://github.com/Suwayomi/Suwayomi-Server/tree/v2.3.2243) | `v2.3.2243`의 HTTP·Jsoup·Rx 도우미. Android 프레임워크 클래스는 기기 것을 사용한다. |
| [Injekt-Koin](https://github.com/null2264/injekt-koin/tree/ee267b2e27) | `ee267b2e27`의 의존성 주입 API. |

준비 스크립트가 원본 아카이브와 Injekt JAR의 SHA-256을 검사한다. 생성 소스와 원본 라이선스는 `app/build/generated/apk`에 둔다. [기존 외부 구성 요소 고지](../THIRD_PARTY_NOTICES.md)도 참고한다. 앱에 사이트별 확장, 인덱스 또는 사용자 인증 자료를 포함하지 않는다.

- 의존성 설치 후 `corepack pnpm --filter @moa/server exec tsx --test ../../tools/apk-test.mts`로 오프라인 테스트를 실행한다. 저장소 검증, 업데이트 실패 시 기존 설치 보존, 결과 변환, 삭제, 분할된 내부 응답과 크기 제한을 확인한다. 서명 검사 결과와 확장 응답은 테스트 대역이 제공한다.
- 인증된 앱 내부의 `GET /api/admin/apk/status`는 격리 서비스 시작과 파이프, 네트워크 도우미 주입, 메모리 설정 저장을 검사한다. `ready`는 이 경로가 응답했다는 뜻이다. `disabled`는 호스트 연결 정보가 없을 때, `unreachable`은 서비스 시작이나 검사 실패 시 반환한다.

### 서명한 합성 APK로 격리 실행 확인

2026-12-19 Android 15 x86_64 에뮬레이터에서 통과했다. 디버그 APK의 실제 `ApkHost`와 `ApkService`를 사용해 로컬에서 만든 API 16 확장의 매니페스트와 서명자 인증서 SHA-256을 확인했다. 격리 프로세스에서 DEX를 로드한 뒤 `describe`와 인기 목록 7페이지를 호출해 `Offline 7`과 `/offline/7`을 확인했다.

Windows에서 디버그 빌드 결과와 Gradle 캐시를 유지한 채 `JAVA_HOME`과 `ANDROID_HOME`을 설정하고 `python tools/apk-smoke.py emulator-5554`를 실행한다. 마지막 인수는 일회용 에뮬레이터의 실제 시리얼로 바꾼다. 스크립트는 별도 테스트 앱과 임시 서명 키를 만들고 종료 시 제거한다. 기존 MOA 앱과 DB는 건드리지 않는다.

이 점검은 외부 저장소에서의 설치, 개별 확장의 검색·네트워크·영상 재생, ARM 기기 호환성을 검증하지 않는다.
