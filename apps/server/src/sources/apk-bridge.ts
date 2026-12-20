import { isIP } from 'node:net';
import type { SourcePreference } from '@moa/shared';
import { ApiFailure } from '../util.js';
import { AndroidApk } from './apk-android.js';
import { APK_RELAY, parseApkIndex, type ApkEntry } from './apk-repository.js';
import { ApkStore } from './apk-store.js';
import { installError } from './install-error.js';
import { compatibilityHttp } from './extensions/http.js';
import { validatePreferenceChanges } from './extensions/preferences.js';
import { publicUrl } from './extensions/repository.js';
import type { SourceItem, SourceVideo } from './extensions/types.js';
import { isPublicSourceAddress } from './extensions/vendor/source-http.mjs';

export { APK_RELAY, apkIconUrl, type ApkEntry } from './apk-repository.js';
export type ExtractedVideos = SourceVideo[] & { apkLease?: string };

const invalid = () => new ApiFailure(502, 'apk_invalid_response');
function list(value: unknown, limit: number): any[] {
  if (!Array.isArray(value) || value.length > limit) throw invalid();
  return value;
}
function text(value: unknown, limit: number) {
  return typeof value === 'string' ? value.slice(0, limit) : '';
}

function item(value: any): SourceItem {
  if (!value || typeof value.url !== 'string' || value.url.length > 16384) throw invalid();
  return {
    name: text(value.title, 2048), link: value.url, imageUrl: text(value.cover, 8192),
    description: text(value.description, 20000), author: text(value.author, 2048),
    genre: text(value.genre, 8192).split(',').map(s => s.trim()).filter(Boolean),
    status: Number.isInteger(value.status) ? value.status : undefined,
  };
}

function mediaUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 16384) return;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (url.protocol !== 'https:' || url.username || url.password || url.origin === APK_RELAY ||
        host === 'localhost' || host.endsWith('.localhost') || (isIP(host) && !isPublicSourceAddress(host))) return;
    return url.href;
  } catch { return; }
}

function tracks(value: unknown) {
  return list(value ?? [], 256).flatMap(track => {
    const file = mediaUrl(track?.url);
    return file ? [{ file, label: text(track.label, 512) }] : [];
  });
}

function videos(value: unknown): ExtractedVideos {
  const rows = list(value, 100);
  const streams = rows.flatMap(video => {
    const url = mediaUrl(video?.url);
    if (!url || video.requiresRuntime) return [];
    const headers: Record<string, string> = Object.create(null);
    for (const [key, field] of Object.entries(video.headers || {}).slice(0, 32)) {
      if (/^[a-zA-Z0-9-]{1,80}$/.test(key) && !/^(host|connection|content-length|transfer-encoding|proxy-.*|accept-encoding)$/i.test(key) &&
          typeof field === 'string' && field.length <= 8192 && !/[\r\n]/.test(field)) headers[key] = field;
    }
    return [{ url, headers, quality: text(video.quality, 512), subtitles: tracks(video.subtitles), audios: tracks(video.audio) }];
  });
  if (rows.length && !streams.length) throw new ApiFailure(502, 'unsupported-stream-format');
  return streams;
}

function preferences(value: unknown): SourcePreference[] {
  const seen = new Set<string>();
  return list(value, 128).map(field => {
    const key = field?.key;
    if (typeof key !== 'string' || !key || key.length > 256 || seen.has(key) ||
        ['__proto__', 'constructor', 'prototype'].includes(key) ||
        !['boolean', 'text', 'select', 'multi-select'].includes(field.kind)) throw invalid();
    seen.add(key);
    const title = text(field.title, 512) || key;
    const secret = /password|secret|token|credential|access.?key|auth.*key|api.?key|접속.?키|인증.?키|비밀번호/i.test(key + ' ' + title);
    const choices = field.choices === undefined ? undefined : list(field.choices, 128).map(c => ({
      label: text(c?.label, 512), value: text(c?.value, 4096),
    }));
    validatePreferenceChanges({ [key]: field.value });
    return { key, title, kind: field.kind, secret, disabled: field.disabled === true, choices,
      ...(secret ? { configured: Boolean(field.value) } : { value: field.value }) };
  });
}

export class ApkBridge {
  private readonly store: ApkStore;
  constructor(private readonly host = new AndroidApk()) {
    this.store = new ApkStore(host);
  }

  async status(): Promise<{ available: boolean; state: 'disabled' | 'ready' | 'unreachable'; workers: number | null }> {
    if (!this.host.configured) return { available: false, state: 'disabled', workers: null };
    try {
      const probe = await this.host.rpc({ op: 'status' }, AbortSignal.timeout(12000));
      if (probe.isolated === true) return { available: true, state: 'ready', workers: 4 };
    } catch { /* A failed bind or pipe read must not report a usable runtime. */ }
    return { available: false, state: 'unreachable', workers: null };
  }

  async registry(url: string, signal: AbortSignal, proxy?: string): Promise<ApkEntry[]> {
    const r = await compatibilityHttp({ url: publicUrl(url), options: { timeout: 20 } }, signal, [], 4 * 1024 * 1024, proxy);
    if (r.statusCode !== 200) throw new ApiFailure(502, 'apk-repository-unavailable');
    return parseApkIndex(r.bytes, url);
  }

  async install(entry: ApkEntry, repository: string, signal: AbortSignal, proxy?: string) {
    const url = publicUrl(entry.package.apkUrl);
    const r = await compatibilityHttp({ url, options: { timeout: 60 } }, signal, [], 32 * 1024 * 1024, proxy)
      .catch(error => { throw installError('download', error); });
    if (r.statusCode !== 200) throw new ApiFailure(502, 'apk-download-failed');
    return this.store.install(entry, repository, r.bytes, signal);
  }

  remove(id: string) { return this.store.remove(id); }

  async call(id: string, entry: ApkEntry, action: string, params: Record<string, unknown>, proxy: string | undefined, signal: AbortSignal) {
    if (!['list', 'detail', 'filters', 'videos'].includes(action)) throw new ApiFailure(400, 'apk-action-unsupported');
    const response = await this.store.run(id, action, { ...params, sourceId: entry.id }, signal, proxy);
    if (action === 'list') return { list: list(response?.items, 5000).map(item), hasNextPage: response.hasNextPage === true };
    if (action === 'detail') return {
      ...item(response), chapters: list(response.episodes, 10000).map(episode => ({
        name: text(episode?.title, 2048), url: episode?.url, number: Number.isFinite(episode?.number) ? episode.number : undefined,
      })),
    };
    if (action === 'filters') return {
      browse: { filters: list(response, 8192), availableModes: entry.supportsLatest ? ['popular', 'latest', 'search'] : ['popular', 'search'] },
    };
    return videos(response);
  }

  async preferences(id: string, entry: ApkEntry, changes?: Record<string, unknown>): Promise<SourcePreference[]> {
    const signal = AbortSignal.timeout(60_000);
    const read = async (changes?: Record<string, unknown>) =>
      preferences(await this.store.run(id, 'preferences', { sourceId: entry.id, changes }, signal));
    const fields = await read();
    if (!changes) return fields;
    try { validatePreferenceChanges(changes); }
    catch { throw new ApiFailure(400, 'invalid-source-preference'); }
    for (const [key, value] of Object.entries(changes)) {
      const field = fields.find(f => f.key === key);
      if (!field || field.disabled || (field.kind === 'boolean' ? typeof value !== 'boolean'
        : field.kind === 'text' ? typeof value !== 'string' || value.length > 4096
        : field.kind === 'select' ? !field.choices?.some(c => c.value === value)
        : !Array.isArray(value) || !value.every(v => field.choices?.some(c => c.value === v))))
        throw new ApiFailure(400, 'invalid-source-preference');
    }
    return read(changes);
  }

  // Direct HTTPS streams are handled by the existing publicStream transport. No guest-local HTTP listener exists.
  release(_lease?: string): void {}
  async renew(_lease: string): Promise<never> { throw new ApiFailure(410, 'apk_lease_expired'); }
  async stream(_url: string, _lease: string | undefined, _range: string | undefined, _signal: AbortSignal): Promise<never> {
    throw new ApiFailure(502, 'apk-stream-forbidden');
  }
}
