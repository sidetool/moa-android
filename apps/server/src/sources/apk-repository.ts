import { ApiFailure } from '../util.js';
import { publicUrl } from './extensions/repository.js';

export const APK_RELAY = 'https://moa-apk.invalid';
export interface ApkEntry {
  id: string; name: string; lang: string; version: string; baseUrl: string; iconUrl?: string; format: 'aniyomi-apk';
  package: { pkg: string; code: number; version: string; apkUrl: string }; supportsLatest?: boolean;
}

/** Aniyomi repositories store package artwork next to apk/ under icon/. */
export function apkIconUrl(repository: string, pkg: string, declared?: unknown): string | undefined {
  try {
    const path = typeof declared === 'string' && declared ? declared : 'icon/' + encodeURIComponent(pkg) + '.png';
    return publicUrl(new URL(path, repository).href);
  } catch { return undefined; }
}

export type Descriptor = Pick<ApkEntry, 'id' | 'name' | 'lang' | 'baseUrl' | 'supportsLatest'>;

export function descriptors(raw: any): Descriptor[] {
  if (!Array.isArray(raw) || raw.length > 1000) throw new ApiFailure(502, 'apk_sources_invalid');
  const seen = new Set<string>();
  return raw.map(source => {
    if (!source || typeof source.id !== 'string' || !/^[1-9]\d{0,18}$/.test(source.id)
      || BigInt(source.id) > 9223372036854775807n || seen.has(source.id)
      || typeof source.name !== 'string' || !source.name.trim() || source.name.length > 512
      || typeof source.lang !== 'string' || source.lang.length > 32) throw new ApiFailure(502, 'apk_sources_invalid');
    seen.add(source.id);
    const baseUrl = typeof source.baseUrl === 'string' && source.baseUrl.length <= 4096 ? source.baseUrl : '';
    return { id: source.id, name: source.name, lang: source.lang, baseUrl, supportsLatest: source.supportsLatest === true };
  });
}

export function parseApkIndex(bytes: Buffer, repository: string): ApkEntry[] {
  const base = publicUrl(repository);
  if (bytes.length > 4 * 1024 * 1024) throw new ApiFailure(502, 'apk_index_limit');
  const invalid = () => new ApiFailure(502, 'apk_index_invalid');
  let rows;
  try {
    // A repository can publish signed 64-bit IDs as JSON integers. Preserve the original token on Node 24.
    rows = JSON.parse(bytes.toString('utf8'), (key, value, context?: { source?: string }) =>
      key === 'id' && typeof value === 'number' ? context?.source ?? (Number.isSafeInteger(value) ? String(value) : undefined) : value);
  } catch { throw invalid(); }
  if (!Array.isArray(rows) || rows.length > 1000) throw invalid();
  const used = new Set<string>();
  const entries: ApkEntry[] = [];
  for (const row of rows) {
    if (!row || typeof row.pkg !== 'string' || !/^[A-Za-z]\w*(?:\.[A-Za-z]\w*)+$/.test(row.pkg)
      || row.pkg.length > 256 || used.has(row.pkg) || !Number.isSafeInteger(row.code) || row.code < 1
      || typeof row.version !== 'string' || row.version.length > 64
      || typeof row.apk !== 'string' || !/^[\w.-]+\.apk$/.test(row.apk) || row.apk.length > 512 || row.apk.includes('..')
      || typeof row.name !== 'string' || row.name.length > 512) throw invalid();
    used.add(row.pkg);
    if (!/^(?:14|16)\.\d+$/.test(row.version)) continue;
    const apkUrl = publicUrl(new URL('apk/' + row.apk, base).href);
    const iconUrl = apkIconUrl(base, row.pkg, row.icon);
    const { pkg, code, version } = row;
    for (const descriptor of descriptors(row.sources)) {
      entries.push({ ...descriptor, version, iconUrl, format: 'aniyomi-apk', package: { pkg, code, version, apkUrl } });
      if (entries.length > 10000) throw invalid();
    }
  }
  return entries;
}
