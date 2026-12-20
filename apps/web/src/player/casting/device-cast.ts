import type { PlaybackSession } from '@moa/shared';

export type CastGrant = { token: string; expiresAt: number };
export type CastProgress = { position: number; duration: number };
type Control = { command: 'play' | 'pause' } | { command: 'seek'; position: number } | { command: 'volume'; volume: number };
export type DevicePlayback = CastProgress & {
  name: string; paused: boolean; buffering: boolean; volume: number;
  send: (control: Control) => void;
};
type Status = Partial<Pick<DevicePlayback, 'position' | 'duration' | 'name' | 'paused' | 'volume'>> & {
  token: string; sessionId: string; message?: string;
  state: 'connecting' | 'playing' | 'paused' | 'buffering' | 'ended' | 'cancelled' | 'error';
};
type Options = {
  device: NonNullable<Window['MoaDevice']>;
  session: PlaybackSession;
  video: HTMLVideoElement;
  prepare: (signal: AbortSignal) => Promise<CastGrant>;
  revoke: (token: string) => void;
  update: (value: DevicePlayback) => void;
  finish: (last: DevicePlayback | null, error?: unknown) => void;
};

const valid = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const unavailable = 'TV에 연결하지 못했어요. 네트워크를 확인하고 다시 시도해 주세요.';

/** One grant belongs to one attempt, including the time spent in Android's route picker. */
export function connectDeviceCast({ device, session, video, prepare, revoke, update, finish }: Options) {
  const { sessionId, live } = session;
  const abort = new AbortController();
  let token: string | undefined;
  let resume = false;
  let playback: DevicePlayback | null = null;
  let name = 'Chromecast', volume = 1, position = 0, duration = 0;
  const pauseLocal = () => video.pause();
  const leaving = () => end('leave');
  const timeout = setTimeout(() => end('stop', 'TV 연결 시간이 초과됐어요. 다시 시도해 주세요.'), 90_000);
  const post = (message: Control | { command: 'stop' } | { command: 'connect'; title: string; position: number }) =>
    device.postMessage(JSON.stringify({ action: 'cast', sessionId, token, ...message }));

  function end(reason: 'stop' | 'native' | 'leave' | 'dispose', error?: unknown) {
    if (abort.signal.aborted) return;
    abort.abort();
    clearTimeout(timeout);
    window.removeEventListener('moa:cast', receive);
    window.removeEventListener('pagehide', leaving);
    video.removeEventListener('play', pauseLocal);
    if (token) {
      if (reason !== 'native') {
        try { post({ command: 'stop' }); } catch { /* The bridge can disappear before pagehide. */ }
      }
      revoke(token);
    }
    // On unmount the player saves its last remote progress before detaching the engine.
    if (reason === 'dispose') return;
    if (playback && !live) {
      try { video.currentTime = playback.position; } catch { /* The local source may already be detached. */ }
    }
    finish(playback, error);
    if (!playback && resume && reason !== 'leave') void video.play().catch(() => {});
  }

  function send(control: Control) {
    if (!playback || abort.signal.aborted) return;
    try {
      if (control.command === 'seek') {
        if (live || !Number.isFinite(control.position) || !duration) return;
        post({ command: 'seek', position: Math.max(0, Math.min(duration, control.position)) });
      } else if (control.command === 'volume') {
        if (Number.isFinite(control.volume)) post({ command: 'volume', volume: Math.max(0, Math.min(1, control.volume)) });
      } else post({ command: control.command });
    } catch { end('stop', unavailable); }
  }

  function receive(event: Event) {
    const status = (event as CustomEvent<Status>).detail;
    if (!status || !token || status.sessionId !== sessionId || status.token !== token) return;
    const { state } = status;
    if (typeof status.name === 'string' && status.name.trim()) name = status.name.trim();
    if (valid(status.volume) && status.volume <= 1) volume = status.volume;
    if (state === 'connecting') return;
    const ended = state === 'ended' || state === 'cancelled' || state === 'error';
    if (state === 'playing' || state === 'paused' || (playback && (state === 'buffering' || ended))) {
      clearTimeout(timeout);
      if (!live && valid(status.duration) && status.duration > 0) duration = status.duration;
      if (valid(status.position)) position = status.position;
      if (duration) position = Math.min(position, duration);
      const paused = state === 'paused' || (state !== 'playing' && (typeof status.paused === 'boolean' ? status.paused : playback?.paused ?? false));
      playback = { name, position, duration, volume, paused, buffering: state === 'buffering', send };
      if (!ended) update(playback);
    }
    if (ended) end('native', state === 'error' ? status.message || unavailable : undefined);
  }

  async function start() {
    try {
      const grant = await prepare(abort.signal);
      if (!grant?.token || typeof grant.token !== 'string') return end('stop', unavailable);
      if (abort.signal.aborted) return revoke(grant.token);
      token = grant.token;
      if (!live) {
        position = video.readyState && valid(video.currentTime) ? video.currentTime : session.startPosition;
        duration = valid(video.duration) && video.duration > 0 ? video.duration : session.duration;
      }
      resume = !video.paused;
      video.addEventListener('play', pauseLocal);
      pauseLocal();
      window.addEventListener('moa:cast', receive);
      post({ command: 'connect', title: session.mediaTitle, position });
    } catch (error) { end('stop', error); }
  }
  window.addEventListener('pagehide', leaving);
  void start();
  return { stop: () => end('stop'), dispose: () => end('dispose') };
}
