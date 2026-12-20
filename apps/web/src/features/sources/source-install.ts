import type { VideoSource } from '@moa/shared';

export type InstallAction = 'install' | 'update' | 'prepare';
type InstallTarget = Pick<VideoSource, 'id' | 'repository' | 'version' | 'installedVersion'>;
type SourceState = InstallTarget & Pick<VideoSource, 'installed' | 'health'>;
export type InstallRequest = InstallTarget & { action: InstallAction };
export type InstallFailure = InstallRequest & { code?: string };

// Only display known causes. Exception text and unrecognized codes may contain private URLs.
function installReason(code?: string) {
  const status = typeof code === 'string' && /^extension-http-([1-5]\d{2})$/.exec(code)?.[1];
  if (status) {
    if (status === '404' || status === '410') return `확장 파일이 없어요(HTTP ${status}). 저장소에서 업데이트를 확인해 주세요.`;
    if (status === '401' || status === '403') return `저장소에서 파일 접근을 거부했어요(HTTP ${status}).`;
    return `확장 파일을 받지 못했어요(HTTP ${status}). 잠시 후 다시 시도해 주세요.`;
  }
  switch (code) {
    case 'source-unavailable': return '소스를 찾을 수 없어요. 저장소에서 업데이트를 확인해 주세요.';
    case 'byedpi-unavailable':
    case 'byedpi-start-failed': return 'ByeDPI에 연결할 수 없어요. 소스 연결 설정에서 다시 시작해 주세요.';
    case 'source-changed': return '소스 정보가 바뀌었어요. 버전을 확인하고 다시 시도해 주세요.';
    case 'source-removing': return '이 소스를 삭제하고 있어요. 삭제가 끝난 뒤 다시 시도해 주세요.';
    case 'source-busy':
    case 'source_busy':
    case 'execution_busy':
    case 'apk_worker_busy': return '다른 작업이 진행 중이에요. 잠시 후 다시 시도해 주세요.';
    case 'source_connection_failed':
    case 'apk_network_failed': return '연결할 수 없어요. 네트워크와 프록시 설정을 확인해 주세요.';
    case 'source_request_timeout':
    case 'apk_request_timeout': return '응답 시간이 초과됐어요. 잠시 후 다시 시도해 주세요.';
    case 'source_tls_failed': return '보안 연결에 실패했어요. 기기 날짜와 시간을 확인해 주세요.';
    case 'source_url_denied':
    case 'source_address_denied':
    case 'apk_network_denied': return '허용되지 않는 주소에 연결하려는 요청이 차단됐어요.';
    case 'source_body_limit':
    case 'apk_response_limit':
    case 'apk_request_limit': return '데이터가 허용 크기를 넘었어요.';
    case 'extension-download-failed': return '확장 파일을 받지 못했어요. 저장소에서 업데이트를 확인해 주세요.';
    case 'extension-source-invalid': return '받은 파일이 올바른 Mangayomi 확장이 아니에요. 저장소 형식을 확인해 주세요.';
    case 'execution_timeout':
    case 'extension-validation-timeout': return '확장 실행 시간이 초과됐어요. 잠시 후 다시 시도해 주세요.';
    case 'execution_failed':
    case 'extension-validation-failed': return '확장 실행 중 오류가 발생했어요. 저장소에서 업데이트를 확인해 주세요.';
    case 'extension-runtime-unavailable': return '확장 실행 환경을 시작하지 못했어요. 앱을 다시 열어 주세요.';
    case 'extension-storage-full': return '기기 저장 공간이 부족해요. 공간을 확보한 뒤 다시 시도해 주세요.';
    case 'extension-install-failed': return '기기에 확장을 저장하지 못했어요. 다시 시도해 주세요.';
    case 'apk_playback_active': return 'APK 소스로 재생 중인 영상을 종료한 뒤 다시 시도해 주세요.';
    case 'apk-bridge-unavailable':
    case 'apk_worker_unavailable': return 'APK 실행 서비스에 연결하지 못했어요. 앱을 다시 열어 주세요.';
    case 'apk-download-failed': return 'APK 파일을 받지 못했어요. 저장소에서 업데이트를 확인해 주세요.';
    case 'apk_installation_invalid': return '기기에 저장된 APK 설치 정보를 읽을 수 없어요.';
    case 'apk_package_invalid':
    case 'apk_signature_or_manifest_invalid': return 'APK 서명이나 패키지 정보를 확인할 수 없어요.';
    case 'apk_signer_mismatch': return '설치된 APK와 새 파일의 서명이 달라요.';
    case 'apk_version_conflict': return '설치된 APK보다 오래된 버전이거나 같은 버전의 파일이 변경됐어요.';
    case 'apk_manifest_mismatch':
    case 'apk-source-missing': return 'APK와 저장소의 소스 정보가 달라요. 저장소에서 업데이트를 확인해 주세요.';
    case 'apk_android_feature_unsupported': return '이 APK에 필요한 Android 기능을 지원하지 않아요.';
    case 'apk_request_failed':
    case 'apk_sources_invalid':
    case 'apk_invalid_response': return 'APK를 실행해 소스 정보를 확인하지 못했어요.';
    case 'internal-error': return '앱 내부에서 오류가 발생했어요. 앱을 다시 열어 주세요.';
    default: return '저장소에서 업데이트를 확인한 뒤 다시 시도해 주세요.';
  }
}

export function sourceInstallError(source: SourceState, failure?: InstallFailure) {
  if (!failure || failure.id !== source.id || failure.repository !== source.repository ||
      failure.version !== source.version || failure.installedVersion !== source.installedVersion ||
      source.installed !== (failure.action !== 'install') ||
      (failure.action === 'prepare' && source.health?.code !== 'preparation-required')) return;
  if (!failure.code) return '앱에서 처리 결과를 확인하지 못했어요. 소스 목록을 다시 열어 확인해 주세요.';
  const reason = installReason(failure.code);
  if (failure.action === 'update') return `업데이트 실패 · ${reason} 기존 버전은 유지돼요.`;
  return `${failure.action === 'prepare' ? 'APK 준비' : '설치'} 실패 · ${reason}`;
}
