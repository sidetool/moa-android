import { ApiFailure } from '../util.js';

const networkErrors = new Set([
  'source_request_timeout', 'source_connection_failed', 'source_tls_failed',
  'source_address_denied', 'source_url_denied', 'source_body_limit',
]);

/** Errors can contain remote URLs, script text or device paths. Keep the
 * useful stage and known codes, never return exception text to the page. */
export function installError(stage: 'download' | 'validate' | 'save', error: unknown): ApiFailure {
  if (error instanceof ApiFailure) return error;
  const code = error instanceof Error ? error.message : '';
  const system = error as { code?: string; errcode?: number } | undefined;
  if (system?.code === 'ENOSPC' || (system?.code === 'ERR_SQLITE_ERROR' && system.errcode === 13))
    return new ApiFailure(507, 'extension-storage-full');
  if (networkErrors.has(code)) return new ApiFailure(code === 'source_request_timeout' ? 504 : 502, code);
  if (stage === 'download') {
    if (/^extension-http-[1-5]\d{2}$/.test(code) || code === 'extension-source-invalid')
      return new ApiFailure(502, code);
    if (code === 'source_redirect_denied' || code === 'repository-url-invalid')
      return new ApiFailure(502, 'source_url_denied');
    return new ApiFailure(502, 'extension-download-failed');
  }
  if (stage === 'validate') {
    if (code === 'execution_busy') return new ApiFailure(429, 'source-busy');
    if (code === 'execution_timeout') return new ApiFailure(504, 'extension-validation-timeout');
    if (code === 'compatibility_runtime_unavailable' || code === 'runtime_unavailable')
      return new ApiFailure(503, 'extension-runtime-unavailable');
    return new ApiFailure(422, 'extension-validation-failed');
  }
  return new ApiFailure(500, 'extension-install-failed');
}
