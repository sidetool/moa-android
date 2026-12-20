/**
 * Android app update state. The app checks, stores the channel and downloads, the web only shows
 * the latest full state and sends commands. One listener for the whole document, and `status`
 * is requested once when the first screen subscribes.
 */
export type AppUpdatePhase = 'idle' | 'checking' | 'empty' | 'current' | 'available' | 'downloading' | 'verifying' | 'downloaded' | 'permission' | 'failed';
export type AppUpdateChannel = 'stable' | 'beta';
export type AppUpdateError = 'network' | 'rate-limited' | 'invalid-release' | 'incomplete' | 'storage' | 'integrity' | 'incompatible' | 'installer' | 'unavailable';
export interface AppUpdateRelease { tag: string; name: string; body: string; publishedAt: string; size: number }
export interface AppUpdateState {
  currentVersion: string;
  channel: AppUpdateChannel;
  notices: boolean;
  snoozed: boolean;
  phase: AppUpdatePhase;
  checkedAt: number | null;
  release: AppUpdateRelease | null;
  received: number;
  total: number;
  error: AppUpdateError | null;
}
export type AppUpdateCommand =
  | { command: 'status' } | { command: 'check' } | { command: 'snooze' } | { command: 'cancel' }
  | { command: 'channel'; channel: AppUpdateChannel }
  | { command: 'notices'; enabled: boolean }
  | { command: 'download'; tag: string }
  | { command: 'install'; tag: string };

const PHASES: AppUpdatePhase[] = ['idle', 'checking', 'empty', 'current', 'available', 'downloading', 'verifying', 'downloaded', 'permission', 'failed'];
const ERRORS: AppUpdateError[] = ['network', 'rate-limited', 'invalid-release', 'incomplete', 'storage', 'integrity', 'incompatible', 'installer', 'unavailable'];
/** Running transfers stay visible even when the notice is snoozed or off. A declined install does not. */
export const APP_UPDATE_RUNNING: AppUpdatePhase[] = ['downloading', 'verifying'];
/** Phases the notice offers while notices are on and this release is not snoozed. */
export const APP_UPDATE_OFFERED: AppUpdatePhase[] = ['available', 'downloaded', 'permission', 'failed'];
/** Phases where the channel and check must wait. */
export const APP_UPDATE_BUSY: AppUpdatePhase[] = ['checking', 'downloading', 'verifying'];

export const APP_UPDATE_ERRORS: Record<AppUpdateError, string> = {
  network: '인터넷 연결을 확인한 뒤 다시 시도해 주세요.',
  'rate-limited': '확인 요청이 많아 잠시 멈췄어요. 나중에 다시 확인해 주세요.',
  'invalid-release': '새 버전 정보를 확인하지 못했어요. 나중에 다시 확인해 주세요.',
  incomplete: '파일을 끝까지 받지 못했어요. 다시 시도해 주세요.',
  storage: '기기 저장 공간이 부족해요. 공간을 확보한 뒤 다시 시도해 주세요.',
  integrity: '받은 파일이 올바르지 않아 설치를 멈췄어요. 다시 받아 주세요.',
  incompatible: '이 기기에는 설치할 수 없는 버전이에요.',
  installer: '설치 화면을 열지 못했어요. 다시 시도해 주세요.',
  unavailable: '지금은 업데이트를 확인할 수 없어요.'
};

export const APP_UPDATE_LABELS: Record<AppUpdatePhase, string> = {
  idle: '확인 전', checking: '확인 중…', empty: '공개 버전 없음', current: '최신 버전', available: '새 버전 있음',
  downloading: '받는 중', verifying: '파일 확인 중…', downloaded: '설치 준비됨', permission: '설치 허용 필요', failed: '업데이트 실패'
};

const text = (value: unknown, limit: number) => typeof value === 'string' ? value.slice(0, limit) : '';
const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

/** Accepts only the documented fields. Release text stays plain data for the safe Markdown view. */
export function readAppUpdateState(detail: unknown): AppUpdateState | null {
  if (!detail || typeof detail !== 'object') return null;
  const value = detail as Record<string, unknown>;
  const phase = PHASES.includes(value.phase as AppUpdatePhase) ? value.phase as AppUpdatePhase : null;
  const currentVersion = text(value.currentVersion, 40);
  if (!phase || !currentVersion) return null;
  const raw = value.release && typeof value.release === 'object' ? value.release as Record<string, unknown> : null;
  const tag = raw ? text(raw.tag, 40) : '';
  return {
    currentVersion,
    channel: value.channel === 'beta' ? 'beta' : 'stable',
    notices: value.notices !== false,
    snoozed: value.snoozed === true,
    phase,
    checkedAt: count(value.checkedAt) || null,
    release: raw && tag ? { tag, name: text(raw.name, 200), body: text(raw.body, 60_000), publishedAt: text(raw.publishedAt, 40), size: count(raw.size) } : null,
    received: count(value.received),
    total: count(value.total),
    error: ERRORS.includes(value.error as AppUpdateError) ? value.error as AppUpdateError : null
  };
}

/** Whole percent of the APK received, below 100 until the file is verified. Null without a size. */
export function appUpdatePercent(state: Pick<AppUpdateState, 'received' | 'total'>): number | null {
  if (!state.total) return null;
  return Math.min(99, Math.max(0, Math.floor(state.received * 100 / state.total + 1e-7)));
}

/**
 * One plain line from untrusted release Markdown for the notice, preferring the first list item.
 * Tags, images, link targets, bare addresses, code and emphasis marks are removed. Null when nothing
 * readable is left, so the notice keeps its original single line.
 */
export function releaseSummary(body: string, limit = 90): string | null {
  const lines: string[] = [];
  let fenced = false;
  for (const raw of body.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/).slice(0, 200)) {
    if (/^\s*(```|~~~)/.test(raw)) { fenced = !fenced; continue; }
    if (!fenced) lines.push(raw);
  }
  const clean = (line: string) => line
    .replace(/<[^>]*>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/\b(?:https?|ftp|file|data|javascript|intent|content):\S*/gi, ' ')
    .replace(/www\.\S+/gi, ' ')
    .replace(/^\s{0,3}(?:>\s*)*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '')
    .replace(/[`*_~|\\]+/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const readable = (line: string) => /[\p{L}\p{N}]/u.test(line);
  const prose = lines.filter(line => !/^\s{0,3}(#{1,6}\s|[-=]{3,}\s*$|\[[^\]]+\]:\s)/.test(line));
  const items = prose.filter(line => /^\s{0,3}(?:>\s*)*(?:[-*+]|\d+[.)])\s+/.test(line)).map(clean).filter(readable);
  const first = items[0] ?? prose.map(clean).find(readable);
  if (!first) return null;
  const chars = [...first];
  return chars.length > limit ? `${chars.slice(0, limit - 1).join('').trimEnd()}…` : first;
}

/** `v0.1.6` for display, whether or not the source has the prefix. */
export const appVersion = (value: string) => /^v/i.test(value) ? value : `v${value}`;

export type AppUpdateSnapshot = { state: AppUpdateState | null; pending: AppUpdateCommand['command'] | null };

let snapshot: AppUpdateSnapshot = { state: null, pending: null };
const listeners = new Set<() => void>();
let started = false;

const publish = (next: AppUpdateSnapshot) => { snapshot = next; for (const listener of listeners) listener(); };
const onState = (event: Event) => {
  const state = readAppUpdateState((event as CustomEvent).detail);
  if (state) publish({ state, pending: null });
};

/** True when the Android app took the command. A browser preview has no bridge. */
export function sendAppUpdate(message: AppUpdateCommand): boolean {
  const device = typeof window === 'undefined' ? undefined : window.MoaDevice;
  if (!device) return false;
  try {
    device.postMessage(JSON.stringify({ action: 'appUpdate', ...message }));
  } catch { return false; }
  if (message.command !== 'status') publish({ ...snapshot, pending: message.command });
  return true;
}

export function subscribeAppUpdate(listener: () => void) {
  listeners.add(listener);
  if (!started && typeof window !== 'undefined' && window.MoaDevice) {
    started = true;
    window.addEventListener('moa:app-update', onState);
    sendAppUpdate({ command: 'status' });
  }
  return () => { listeners.delete(listener); };
}

export const appUpdateSnapshot = () => snapshot;
