import type { ClientCapabilities, PlaybackSession } from "@moa/shared";

function devicePlayer() {
  return typeof window !== "undefined" && !!window.MoaDevice;
}

export function compatibilityPlayback(): boolean {
  try { const saved = localStorage.getItem("moa.compatibility"); if (saved !== null) return saved === "1"; } catch { /* unavailable storage */ }
  return !devicePlayer() && typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);
}

export function setCompatibilityPlayback(value: boolean) {
  try { localStorage.setItem("moa.compatibility", value ? "1" : "0"); } catch { /* unavailable storage */ }
}

export function detectCapabilities(compatible = compatibilityPlayback(), forceTranscode = false): ClientCapabilities {
  const ms = (window as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource ?? window.MediaSource;
  // Direct files go through HTMLMediaElement. Some Android decoders aren't exposed by MSE.
  const video = devicePlayer() ? document.createElement("video") : null;
  const supports = (type: string) => {
    try { if (video?.canPlayType(type)) return true; } catch { /* try MSE */ }
    try { return Boolean(ms?.isTypeSupported(type)); } catch { return false; }
  };
  const mp4 = (codec: string) => supports(`video/mp4; codecs="${codec}"`);
  const audioCodecs = ["mp4a.40.2:aac", "mp3:mp3", "opus:opus", "flac:flac", "ac-3:ac3", "ec-3:eac3"]
    .filter(entry => supports(`audio/mp4; codecs="${entry.split(":")[0]}"`))
    .map(entry => entry.split(":")[1]);
  if (video) {
    for (const codec of ["opus", "vorbis"]) {
      if (!audioCodecs.includes(codec) && supports(`audio/webm; codecs="${codec}"`)) audioCodecs.push(codec);
    }
  }
  const screenHeight = Math.round(screen.height * (devicePixelRatio || 1));
  return {
    h264: mp4("avc1.640028") || (!!video && mp4("avc1.42E01E")),
    hevc: !compatible && (mp4("hvc1.2.4.L153.B0") || mp4("hev1.2.4.L153.B0") || (!!video && (mp4("hvc1.1.6.L120.B0") || mp4("hev1.1.6.L120.B0")))),
    av1: !compatible && (mp4("av01.0.08M.08") || (!!video && supports('video/webm; codecs="av01.0.08M.08"'))),
    vp9: !compatible && (mp4("vp09.00.10.08") || (!!video && supports('video/webm; codecs="vp9"'))),
    audioCodecs,
    // Rotation must not trigger a software downscale of a supported file on a small display.
    maxHeight: video && !compatible ? 2160 : Math.min(2160, Math.max(720, screenHeight)),
    ...(forceTranscode && { forceTranscode: true })
  };
}

/** Only local file sessions can be reopened as H.264. Remote sources have their own recovery path. */
export function canRetryCompatibility(session: PlaybackSession): boolean {
  if (!devicePlayer() || session.live || session.runtimeDependent || session.mode === "transcode") return false;
  const base = `/api/playback/${encodeURIComponent(session.sessionId)}`;
  return !!session.saved || session.url === `${base}/original` || session.url === `${base}/index.m3u8`;
}

/** At most one automatic attempt per episode, even when play() and the media element both fail. */
export class CompatibilityRetry {
  private state: "available" | "local" | "saved" | "disabled" = "available";

  get active() { return this.state === "local" || this.state === "saved"; }
  get saved() { return this.state === "saved"; }

  start(session: PlaybackSession) {
    if (this.state !== "available" || !canRetryCompatibility(session)) return false;
    this.state = session.saved ? "saved" : "local";
    return true;
  }

  disable() { this.state = "disabled"; }
}
