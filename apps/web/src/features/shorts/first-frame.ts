/** Keep MOA's artwork visible until a frame has reached the compositor. A
 *  paused WebView video can still show Android's default play poster after
 *  loadeddata, even with a decoded frame underneath. A same-position seek
 *  dismisses that poster without playing, moving forward or starting audio. */
export function watchFirstFrame(video: HTMLVideoElement, standby: () => boolean, reveal: () => void) {
  let done = false, loaded = false, frame: number | undefined, fallback: number | undefined;
  let posterCleared = false;
  let presented = typeof video.requestVideoFrameCallback !== "function";
  function stop() {
    done = true;
    video.removeEventListener("loadedmetadata", clearPoster);
    video.removeEventListener("loadeddata", data);
    video.removeEventListener("playing", playing);
    if (frame !== undefined) video.cancelVideoFrameCallback(frame);
    if (fallback !== undefined) cancelAnimationFrame(fallback);
  }
  function show() {
    if (done || !loaded || !presented) return;
    stop();
    reveal();
  }
  // Seek before decoding the first frame, not after it (which can decode it
  // twice). Some streams only become seekable once the first data arrives.
  function clearPoster() {
    if (posterCleared || !standby() || !video.paused || video.seeking) return;
    try { video.currentTime = video.currentTime; posterCleared = true; }
    catch { /* Leave the artwork up until the slide actually plays. */ }
  }
  function data() {
    clearPoster();
    if (standby() && !posterCleared) return;
    loaded = true;
    show();
  }
  function playing() {
    if (standby() || done) return;
    loaded = true;
    show();
    // Some embedded decoders defer frame callbacks for fully transparent
    // elements. Only an actually playing, visible slide may use this fallback.
    if (done || fallback !== undefined) return;
    fallback = requestAnimationFrame(() => {
      fallback = requestAnimationFrame(() => {
        fallback = undefined;
        if (video.readyState >= 2) { presented = true; show(); }
      });
    });
  }
  if (!presented) frame = video.requestVideoFrameCallback(() => {
    frame = undefined;
    presented = true;
    show();
  });
  video.addEventListener("loadedmetadata", clearPoster, { once: true });
  video.addEventListener("loadeddata", data, { once: true });
  video.addEventListener("playing", playing);
  return stop;
}
