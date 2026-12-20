import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { importMedia, installDeviceBridge, notifyDeviceReady } from '../src/lib/android.ts';
import { timedSignal } from '../src/lib/abort.ts';
import { pickMediaFolder, importMediaFolder, mediaFolderPath } from "../src/lib/device-media.ts";
import { canRetryCompatibility, CompatibilityRetry, compatibilityPlayback, detectCapabilities, setCompatibilityPlayback } from '../src/player/playback/capabilities.ts';
import { playbackLocationFromQuery, savedEpisodes, watchPath } from '../src/player/playback/location.ts';
import { currentProfileId, setCurrentProfileId } from '../src/lib/current-profile.ts';
import { pickPluginFolder } from '../src/features/plugins/device-folder.ts';
import { sourceInstallError } from '../src/features/sources/source-install.ts';
import { watchFirstFrame } from '../src/features/shorts/first-frame.ts';
import { connectDeviceCast } from '../src/player/casting/device-cast.ts';
import { deviceCueTop, deviceSubtitleLayout, deviceSubtitlePaint, visibleVideoBox } from '../src/player/subtitles/subtitle-layout.ts';
import { downloadGroupMeter, downloadMeter, downloadPercent, downloadPollInterval, downloadRatio } from '../src/lib/download-progress.ts';
import { appUpdatePercent, appUpdateSnapshot, readAppUpdateState, releaseSummary, sendAppUpdate, subscribeAppUpdate } from '../src/lib/app-update.ts';
import { SETUP_STEPS, firstRunAction, markSetupGuideSeen, pageFromScroll, setupGuideSeen } from '../src/lib/setup-guide.ts';

// Exercise the WebView boundary without a device, network or private fixtures.
beforeEach(() => {
  globalThis.window = new EventTarget();
  globalThis.KeyboardEvent = class extends Event {
    constructor(type, options) { super(type, options); this.key = options.key; }
  };
  const attributes = new Set();
  const properties = new Map();
  globalThis.document = {
    documentElement: {
      style: {
        setProperty(name, value) { properties.set(name, value); },
        removeProperty(name) { properties.delete(name); },
        getPropertyValue(name) { return properties.get(name) ?? ''; },
      },
      toggleAttribute(name, value) { if (value) attributes.add(name); else attributes.delete(name); },
      removeAttribute(name) { attributes.delete(name); },
      hasAttribute(name) { return attributes.has(name); },
    },
    body: new EventTarget(),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
});

test('Shorts keeps the artwork until both a frame and data arrive, without playing a preview', () => {
  for (const dataFirst of [true, false]) {
    const video = new EventTarget();
    const seeks = [];
    let paint, reveals = 0;
    Object.defineProperty(video, 'currentTime', { get: () => 0, set: t => seeks.push(t) });
    video.paused = true;
    video.requestVideoFrameCallback = fn => { paint = fn; return 12; };
    const stop = watchFirstFrame(video, () => true, () => reveals++);
    video.dispatchEvent(new Event('loadedmetadata'));
    assert.deepEqual(seeks, [0]);
    assert.equal(reveals, 0);
    const data = () => video.dispatchEvent(new Event('loadeddata'));
    if (dataFirst) data(); else paint();
    assert.equal(reveals, 0);
    if (dataFirst) paint(); else data();
    assert.equal(reveals, 1);
    assert.deepEqual(seeks, [0]);
    assert.equal(video.paused, true);
    stop();
  }
});

test('Discarding a Shorts preview cancels its frame and ignores late events', () => {
  const video = new EventTarget();
  let paint, cancelled;
  video.requestVideoFrameCallback = fn => { paint = fn; return 15; };
  video.cancelVideoFrameCallback = id => { cancelled = id; };
  const stop = watchFirstFrame(video, () => true, () => assert.fail('stale preview revealed'));
  stop();
  assert.equal(cancelled, 15);
  video.dispatchEvent(new Event('loadeddata'));
  paint();
});

test('Back closes a dropdown inside a confirmation, then the dialog, then the sheet and finally uses WebView history', () => {
  const dispose = installDeviceBridge();
  const closed = [];
  const combo = new EventTarget();
  const dialog = new EventTarget();
  dialog.querySelector = () => combo;
  document.querySelectorAll = () => [dialog];
  document.querySelector = selector => selector.includes('aria-modal') ? {} : null;
  combo.addEventListener('keydown', event => {
    closed.push(event.key);
    dialog.querySelector = () => null;
  });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    closed.push('dialog');
    document.querySelectorAll = () => [];
  });
  document.body.addEventListener('keydown', event => {
    closed.push('sheet:' + event.key);
    document.querySelector = () => null;
  });
  assert.equal(window.moaHandleBack(), true);
  assert.deepEqual(closed, ['Escape']);
  assert.equal(window.moaHandleBack(), true);
  assert.deepEqual(closed, ['Escape', 'dialog']);
  assert.equal(window.moaHandleBack(), true);
  assert.deepEqual(closed, ['Escape', 'dialog', 'sheet:Escape']);
  assert.equal(window.moaHandleBack(), false);
  dispose();
  assert.equal(window.moaHandleBack, undefined);
});

test('Back gives the player panel priority over leaving fullscreen', () => {
  installDeviceBridge();
  document.fullscreenElement = {};
  document.exitFullscreen = async () => { document.fullscreenElement = null; };
  window.addEventListener('moa:device-back', event => event.preventDefault(), { once: true });
  assert.equal(window.moaHandleBack(), true);
  assert.ok(document.fullscreenElement);
  assert.equal(window.moaHandleBack(), true);
  assert.equal(document.fullscreenElement, null);
  assert.equal(window.moaHandleBack(), false);
});

test('media import and PiP use the device bridge without leaking listeners', () => {
  const dispose = installDeviceBridge();
  const messages = [];
  window.MoaDevice = { postMessage: message => messages.push(message) };
  importMedia();
  assert.deepEqual(messages, ['importMedia']);
  const pip = active => window.dispatchEvent(new CustomEvent('moa:pip', { detail: active }));
  pip(true);
  assert.ok(document.documentElement.hasAttribute('data-device-pip'));
  pip(false);
  assert.ok(!document.documentElement.hasAttribute('data-device-pip'));
  dispose();
  pip(true);
  assert.ok(!document.documentElement.hasAttribute('data-device-pip'));
});

test('fullscreen converts physical insets to CSS pixels and clears stale edges on rotation and exit', () => {
  window.devicePixelRatio = 3;
  const dispose = installDeviceBridge();
  const send = (left, top, right, bottom) => window.dispatchEvent(
    new CustomEvent('moa:player-insets', { detail: { left, top, right, bottom } })
  );
  const values = () => ['left', 'top', 'right', 'bottom'].map(edge =>
    document.documentElement.style.getPropertyValue(`--safe-${edge}`));
  send(81, 0, 0, 24);
  assert.deepEqual(values(), ['27px', '0px', '0px', '8px']);
  send(0, 72, 81, 0);
  assert.deepEqual(values(), ['0px', '24px', '27px', '0px']);
  window.devicePixelRatio = 2.40625;
  window.dispatchEvent(new CustomEvent('moa:player-insets', { detail: { width: 2000, height: 922 } }));
  // Immersive fullscreen: hidden bars are zero, not the WebView's env() fallback.
  assert.deepEqual(values(), ['0px', '0px', '0px', '0px']);
  const css = document.documentElement.style;
  assert.equal(parseFloat(css.getPropertyValue('--device-player-width')) * window.devicePixelRatio, 2000);
  assert.equal(parseFloat(css.getPropertyValue('--device-player-height')) * window.devicePixelRatio, 922);
  send(0, 0, 0, 0);
  assert.deepEqual(values(), ['', '', '', '']);
  assert.equal(css.getPropertyValue('--device-player-width'), '');
  assert.equal(css.getPropertyValue('--device-player-height'), '');
  send(0, 0, 81, 24);
  dispose();
  send(81, 0, 0, 24);
  assert.deepEqual(values(), ['', '', '', '']);
});

async function castAttempt(t, options = {}) {
  const messages = [], updates = [], finishes = [], revoked = [];
  const video = Object.assign(new EventTarget(), {
    readyState: 4, paused: false, currentTime: 15, duration: 180,
    pause() { this.paused = true; },
    async play() { this.paused = false; this.dispatchEvent(new Event('play')); },
  });
  const attempt = connectDeviceCast({
    video, device: { postMessage: data => messages.push(JSON.parse(data)) },
    session: { sessionId: 'episode', mediaTitle: '제목', startPosition: 10, duration: 180, url: '/private/video' },
    prepare: async () => ({ token: 'ticket', expiresAt: Date.now() + 120000, subtitle: { url: '/private/subtitle' } }),
    revoke: token => revoked.push(token),
    update: value => updates.push(value),
    finish: (last, error) => finishes.push({ last, error }),
    ...options,
  });
  t.after(attempt.dispose);
  const status = (state, detail = {}) => window.dispatchEvent(new CustomEvent('moa:cast', {
    detail: { state, sessionId: 'episode', token: 'ticket', ...detail }
  }));
  await Promise.resolve();
  return { ...attempt, status, video, messages, updates, finishes, revoked };
}

test('Cast sends only the grant, waits for playback and controls the TV without playing locally', async t => {
  const { status, video, messages, updates, finishes, revoked, stop } = await castAttempt(t);
  const common = { action: 'cast', sessionId: 'episode', token: 'ticket' };
  assert.deepEqual(messages, [{ ...common, command: 'connect', title: '제목', position: 15 }]);
  assert.equal(video.paused, true);
  status('connecting', { name: ' 거실 ' });
  status('buffering');
  status('playing', { token: 'old' });
  status('cancelled', { sessionId: 'other' });
  assert.deepEqual(updates, []);
  assert.deepEqual(finishes, []);
  status('playing', { position: 18, duration: 160, volume: 0.4 });
  await video.play();
  assert.equal(video.paused, true);
  const { send, ...player } = updates.at(-1);
  assert.deepEqual(player, { name: '거실', paused: false, buffering: false, position: 18, duration: 160, volume: 0.4 });
  send({ command: 'pause' });
  status('paused', { position: 19 });
  assert.equal(updates.at(-1).paused, true);
  send({ command: 'seek', position: 1000 });
  send({ command: 'seek', position: -1 });
  send({ command: 'volume', volume: 0.3 });
  send({ command: 'play' });
  status('buffering', { position: 0, paused: false, volume: NaN, duration: -3 });
  assert.equal(updates.at(-1).buffering, true);
  assert.equal(updates.at(-1).volume, 0.4);
  assert.equal(updates.at(-1).duration, 160);
  stop();
  send({ command: 'play' });
  stop();
  assert.deepEqual(messages.slice(1), [
    { ...common, command: 'pause' }, { ...common, command: 'seek', position: 160 },
    { ...common, command: 'seek', position: 0 }, { ...common, command: 'volume', volume: 0.3 },
    { ...common, command: 'play' }, { ...common, command: 'stop' },
  ]);
  assert.deepEqual(revoked, ['ticket']);
  assert.equal(finishes[0].last.position, 0);
  assert.equal(video.currentTime, 0);
  await video.play();
  assert.equal(video.paused, false);
});

test('picker cancellation and connection errors restore the phone only before TV playback', async t => {
  for (const state of ['cancelled', 'error']) {
    const cast = await castAttempt(t);
    cast.status(state, { message: '연결 실패' });
    assert.equal(cast.video.paused, false);
    assert.deepEqual(cast.revoked, ['ticket']);
    assert.deepEqual(cast.finishes, [{ last: null, error: state === 'error' ? '연결 실패' : undefined }]);
  }
  const cast = await castAttempt(t);
  cast.status('paused', { position: 37 });
  assert.equal(cast.updates[0].name, 'Chromecast');
  cast.status('error', { position: 38, message: '연결이 끊겼어요.' });
  cast.status('playing', { position: 39 });
  assert.equal(cast.video.currentTime, 38);
  assert.equal(cast.video.paused, true);
  assert.equal(cast.finishes[0].last.position, 38);
  assert.equal(cast.updates.length, 1);
  assert.deepEqual(cast.revoked, ['ticket']);
});

test('cancelling the native picker is idempotent and bridge failure allows a new attempt', async t => {
  const cast = await castAttempt(t);
  cast.stop();
  cast.status('playing');
  cast.stop();
  assert.equal(cast.video.paused, false);
  assert.deepEqual(cast.messages.map(item => item.command), ['connect', 'stop']);
  assert.deepEqual(cast.revoked, ['ticket']);
  assert.deepEqual(cast.updates, []);
  const failed = await castAttempt(t, { device: { postMessage() { throw new Error('detached'); } } });
  assert.equal(failed.video.paused, false);
  assert.deepEqual(failed.revoked, ['ticket']);
  assert.equal(failed.finishes.length, 1);
  assert.ok(failed.finishes[0].error);
  const retry = await castAttempt(t);
  retry.status('playing');
  assert.equal(retry.updates.length, 1);
});

test('late Cast grant after cancellation is revoked without opening a picker or interfering with retry', async t => {
  let grant, signal;
  const old = await castAttempt(t, { prepare: pending => {
    signal = pending;
    return new Promise(resolve => { grant = resolve; });
  } });
  old.stop();
  assert.equal(signal.aborted, true);
  const next = await castAttempt(t);
  grant({ token: 'old' });
  await Promise.resolve();
  assert.deepEqual(old.messages, []);
  assert.deepEqual(old.revoked, ['old']);
  next.status('playing');
  next.status('ended', { position: 86, duration: 90 });
  assert.equal(next.video.currentTime, 86);
  assert.deepEqual(next.revoked, ['ticket']);
  assert.equal(next.finishes[0].last.duration, 90);
});

test('leaving the player stops a pending picker or live Cast and removes all controls', async t => {
  const first = await castAttempt(t);
  first.dispose();
  first.status('playing');
  assert.equal(first.video.paused, true);
  assert.deepEqual(first.updates, []);
  assert.deepEqual(first.finishes, []);
  assert.deepEqual(first.revoked, ['ticket']);
  assert.equal(first.messages.at(-1).command, 'stop');
  const live = await castAttempt(t, { session: { sessionId: 'episode', live: true, mediaTitle: '생방송' } });
  live.status('playing', { position: 22, duration: 600 });
  live.updates[0].send({ command: 'seek', position: 65 });
  window.dispatchEvent(new Event('pagehide'));
  live.dispose();
  assert.deepEqual(live.messages.map(m => m.command), ['connect', 'stop']);
  assert.equal(live.messages[0].position, 0);
  assert.equal(live.video.currentTime, 15);
  assert.deepEqual(live.revoked, ['ticket']);
});

test('install feedback belongs to the attempted source and version, and clears on retry', () => {
  const source = { id: 'one', repository: 'repo', installed: false, version: '2' };
  const failed = { ...source, action: 'install', code: 'extension-http-404' };
  const notice = sourceInstallError(source, failed);
  assert.match(notice, /설치 실패.*HTTP 404/);
  assert.doesNotMatch(notice, /기존 버전/);
  for (const change of [{ id: 'two' }, { repository: 'other' }, { version: '3' }, { installed: true }]) {
    assert.equal(sourceInstallError({ ...source, ...change }, failed), undefined);
  }
  assert.equal(sourceInstallError(source, undefined), undefined);
  assert.match(sourceInstallError(source, { ...failed, code: 'source_request_timeout' }), /응답 시간/);
  assert.match(sourceInstallError(source, { ...failed, code: 'extension-storage-full' }), /저장 공간/);
  assert.match(sourceInstallError(source, { ...failed, code: 'extension-validation-timeout' }), /실행 시간/);
  for (const code of ['extension-http-403?token=secret', 'https://example.invalid/secret', '__proto__']) {
    assert.doesNotMatch(sourceInstallError(source, { ...failed, code }), /HTTP|secret|__proto__/);
  }
});

test('source updates and APK preparation describe the failed action only while it applies', () => {
  const source = { id: 'one', repository: 'repo', installed: true, installedVersion: '1', version: '2' };
  const failed = { ...source, action: 'update', code: 'extension-validation-failed' };
  assert.match(sourceInstallError(source, failed), /업데이트 실패.*실행.*기존 버전/);
  assert.equal(sourceInstallError({ ...source, installedVersion: '2' }, failed), undefined);
  const prepare = { ...failed, action: 'prepare', code: 'apk_signer_mismatch' };
  assert.match(sourceInstallError({ ...source, health: { code: 'preparation-required' } }, prepare), /APK 준비 실패.*서명/);
  assert.equal(sourceInstallError(source, prepare), undefined);
});

test('plugin folder preserves relative paths and UTF-8 for the normal preview', async () => {
  const files = [{ name: 'sample/manifest.json', content: '{"name":"테스트"}' }];
  const selected = await pickPluginFolder({
    postMessage(message) {
      assert.equal(message, 'pluginFolder');
      window.dispatchEvent(new CustomEvent('moa:plugin-folder', { detail: { files } }));
    },
  }, new AbortController().signal);
  assert.equal(selected[0].name, files[0].name);
  assert.equal(selected[0].file.name, 'manifest.json');
  assert.equal(await selected[0].file.text(), files[0].content);
});

test('cancel, invalid paths and native folder errors do not produce a package', async () => {
  const choose = detail => pickPluginFolder({
    postMessage() { window.dispatchEvent(new CustomEvent('moa:plugin-folder', { detail })); },
  }, new AbortController().signal);
  assert.deepEqual(await choose({ files: [] }), []);
  await assert.rejects(choose({ error: '선택 오류' }), /선택 오류/);
  await assert.rejects(choose({ files: [{ name: '../manifest.json', content: '{}' }] }), /파일/);
  const controller = new AbortController();
  const pending = pickPluginFolder({ postMessage() {} }, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('an unavailable DOM store does not lose the selected local profile', () => {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() { throw new Error('storage unavailable'); },
  });
  setCurrentProfileId('local-test');
  assert.equal(currentProfileId(), 'local-test');
  setCurrentProfileId(null);
  assert.equal(currentProfileId(), null);
});

test('a repeated React mount acknowledges the first rendered screen just once', () => {
  const messages = [];
  notifyDeviceReady();
  window.MoaDevice = { postMessage() { throw new Error('detached'); } };
  notifyDeviceReady();
  window.MoaDevice = { postMessage: message => messages.push(message) };
  notifyDeviceReady();
  notifyDeviceReady();
  assert.deepEqual(messages, ['ready']);
});

test('older WebViews keep both cancellation and timeout without AbortSignal.any or timeout', async () => {
  const { any, timeout } = AbortSignal;
  try {
    AbortSignal.any = undefined;
    const source = new AbortController();
    const child = timedSignal(1000, source.signal);
    const reason = new Error('left player');
    source.abort(reason);
    assert.equal(child.reason, reason);
    assert.equal(timedSignal(1000, source.signal).reason, reason);

    AbortSignal.timeout = undefined;
    const parent = new AbortController();
    const expired = timedSignal(1, parent.signal);
    await new Promise(resolve => expired.addEventListener('abort', resolve, { once: true }));
    assert.equal(expired.reason.name, 'TimeoutError');
    assert.equal(parent.signal.aborted, false);
    const standalone = timedSignal(1);
    await new Promise(resolve => standalone.addEventListener('abort', resolve, { once: true }));
    assert.equal(standalone.reason.name, 'TimeoutError');
  } finally {
    AbortSignal.any = any;
    AbortSignal.timeout = timeout;
  }
});

test('saved links select an encoded episode and only list ready downloads of this title', () => {
  const path = watchPath('회차/2?x=1', true);
  const url = new URL(path, 'http://localhost');
  assert.equal(url.pathname, '/watch/' + encodeURIComponent('회차/2?x=1'));
  assert.equal(playbackLocationFromQuery(url.searchParams.get('location')), 'saved');
  assert.equal(playbackLocationFromQuery('source'), 'source');
  assert.equal(playbackLocationFromQuery('bad'), 'auto');
  assert.equal(watchPath('ep2'), '/watch/ep2');
  const item = { mediaId: 'show', state: 'ready' };
  const jobs = [
    { ...item, episodeId: 'ten', episodeTitle: '10화' },
    { ...item, episodeId: 'missing', episodeTitle: '1화', state: 'failed' },
    { ...item, episodeId: 'two', episodeTitle: '2화' },
    { ...item, episodeId: 'other', episodeTitle: '3화', mediaId: 'other' },
  ];
  assert.deepEqual(savedEpisodes('show', jobs), [{ id: 'two', title: '2화' }, { id: 'ten', title: '10화' }]);
  assert.equal(jobs[0].episodeId, 'ten');
});

test('Android tries the detected native and MSE codecs, without persisting a forced retry', () => {
  const values = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  } });
  globalThis.screen = { height: 600 };
  globalThis.devicePixelRatio = 1;
  window.MoaDevice = {};
  const native = ['avc1.42E01E', 'hvc1.1.6.L120.B0', 'vp9', 'vorbis'];
  document.createElement = tag => {
    assert.equal(tag, 'video');
    return { canPlayType: type => native.some(codec => type.endsWith(`"${codec}"`)) ? 'probably' : '' };
  };
  window.MediaSource = { isTypeSupported: type => type.includes('mp4a.40.2') };
  assert.equal(compatibilityPlayback(), false);
  const direct = detectCapabilities();
  assert.equal(direct.h264, true);
  assert.equal(direct.hevc, true);
  assert.equal(direct.av1, false);
  assert.equal(direct.vp9, true);
  assert.ok(direct.audioCodecs.includes('aac') && direct.audioCodecs.includes('vorbis'));
  assert.equal(direct.forceTranscode, undefined);
  setCompatibilityPlayback(false);
  const retry = detectCapabilities(true, true);
  assert.equal(retry.hevc, false);
  assert.equal(retry.vp9, false);
  assert.equal(retry.forceTranscode, true);
  assert.equal(compatibilityPlayback(), false);
  assert.equal(values.get('moa.compatibility'), '0');
  setCompatibilityPlayback(true);
  assert.equal(compatibilityPlayback(), true);
  assert.equal(detectCapabilities().forceTranscode, undefined);
});

test('compatibility fallback excludes remote, live, already transcoded and browser playback', () => {
  const local = { sessionId: 'test', mode: 'direct', url: '/api/playback/test/original' };
  assert.equal(canRetryCompatibility(local), false);
  window.MoaDevice = {};
  assert.equal(canRetryCompatibility(local), true);
  assert.equal(canRetryCompatibility({ ...local, mode: 'remux', url: '/api/playback/test/index.m3u8' }), true);
  assert.equal(canRetryCompatibility({ ...local, saved: true }), true);
  assert.equal(canRetryCompatibility({ ...local, mode: 'transcode', saved: true }), false);
  assert.equal(canRetryCompatibility({ ...local, url: '/api/playback/test/remote/asset' }), false);
  assert.equal(canRetryCompatibility({ ...local, runtimeDependent: true }), false);
  assert.equal(canRetryCompatibility({ ...local, live: true }), false);
});

test('two failure events force one retry, pinned to the saved file and limited to this episode', () => {
  window.MoaDevice = {};
  const saved = { sessionId: 'test', mode: 'direct', saved: true };
  const retry = new CompatibilityRetry();
  assert.equal(retry.active, false);
  assert.equal(retry.start(saved), true);
  assert.equal(retry.start(saved), false);
  assert.equal(retry.active, true);
  assert.equal(retry.saved, true);
  retry.disable();
  assert.equal(retry.active, false);
  assert.equal(retry.saved, false);
  assert.equal(retry.start(saved), false);
  assert.equal(new CompatibilityRetry().start(saved), true);
});

test('device folder selection only previews, then confirmation sends the token, type and label', async () => {
  const messages = [];
  const preview = { token: 'opaque', name: '테스트 폴더', count: 2, bytes: 2048 };
  const device = { postMessage: message => messages.push(message) };
  const pending = pickMediaFolder(device, new AbortController().signal);
  window.dispatchEvent(new CustomEvent('moa:media-folder', { detail: preview }));
  const folder = await pending;
  assert.deepEqual(folder, preview);
  assert.deepEqual(messages, ['pickMediaFolder']);
  importMediaFolder(device, folder, 'series', ' 드라마 ');
  assert.deepEqual(JSON.parse(messages[1]), { action: 'importFolder', token: 'opaque', type: 'series', label: '드라마' });
});

test('folder picker handles unknown size, cancellation, errors and closing the sheet', async () => {
  const choose = detail => pickMediaFolder({
    postMessage() { window.dispatchEvent(new CustomEvent('moa:media-folder', { detail })); }
  }, new AbortController().signal);
  const preview = { token: 'opaque', name: '샘플', count: 1, bytes: null };
  assert.deepEqual(await choose(preview), preview);
  const withMetadata = { ...preview, count: 4, metadataCount: 3, bytes: 2048 };
  assert.deepEqual(await choose(withMetadata), withMetadata);
  await assert.rejects(choose({ ...preview, metadataCount: 1 }), /영상/);
  for (const metadataCount of [-1, 1.5, 2, '1', null]) {
    await assert.rejects(choose({ ...preview, metadataCount }), /폴더 정보/);
  }
  assert.equal(await choose({}), null);
  await assert.rejects(choose({ error: '폴더가 없어요' }), /폴더가 없어요/);
  await assert.rejects(choose({ ...preview, count: 0 }), /영상/);
  await assert.rejects(choose({ ...preview, token: '' }), /폴더 정보/);
  const controller = new AbortController();
  const pending = pickMediaFolder({ postMessage() {} }, controller.signal);
  controller.abort();
  window.dispatchEvent(new CustomEvent('moa:media-folder', { detail: preview }));
  await assert.rejects(pending, { name: 'AbortError' });
});

test('library paths show the app storage root and relative folders', () => {
  assert.equal(mediaFolderPath('/data/user/0/app/files/media'), '앱 저장공간');
  assert.equal(mediaFolderPath('/data/user/0/app/files/media/연재/시즌 1'), '앱 저장공간 / 연재 / 시즌 1');
  assert.equal(mediaFolderPath('/data/legacy/보관'), '앱 저장공간 / 보관');
});

const landscapeSource = { width: 1920, height: 1080 };
const frame = (width, height) => ({ width, height, left: 0, top: 0 });

test('two-line Android subtitles leave room below the last line across densities, rotation and PiP', () => {
  for (const player of [frame(2000, 923), frame(800, 369.2), frame(360, 800), frame(1024, 768), frame(180, 102)]) {
    const picture = visibleVideoBox(player, player, landscapeSource, false);
    const layout = deviceSubtitleLayout(picture, player, 100, 0);
    const extent = Math.ceil(layout.fontSize * 1.35 * 2);
    const top = deviceCueTop(picture.height, extent, layout);
    assert.ok(top >= layout.top);
    assert.ok(picture.height - top - extent >= picture.height * .074);
    assert.ok(layout.inset >= picture.width * .05);
    assert.ok(layout.fontSize <= picture.height * .09);
    if (player.width >= 360) assert.ok(layout.fontSize >= 15);
    assert.ok(deviceCueTop(picture.height, extent + 15, layout) <= top - 14.9);
  }
});

test('controls and safe areas use only their overlap with the picture, including after scale-to-fill', () => {
  const portrait = frame(360, 800);
  const letterbox = visibleVideoBox(portrait, portrait, landscapeSource, false);
  assert.equal(letterbox.height, 202.5);
  assert.equal(letterbox.top, (800 - 202.5) / 2);
  const idle = deviceSubtitleLayout(letterbox, portrait, 100, 0);
  assert.deepEqual(deviceSubtitleLayout(letterbox, portrait, 100, 0, undefined, 665), idle);
  const wide = frame(800, 360);
  const fill = visibleVideoBox(wide, { left: -100, top: -45, width: 1000, height: 450 }, landscapeSource, false);
  assert.deepEqual(fill, wide);
  assert.deepEqual(visibleVideoBox(wide, wide, landscapeSource, true), wide);
  const safe = { left: 50, right: 0, top: 0, bottom: 32 };
  const controls = deviceSubtitleLayout(fill, wide, 100, 0, safe, 266);
  assert.ok(controls.inset > safe.left);
  assert.ok(deviceCueTop(360, 62, controls) + 62 < 266);
  const hidden = deviceSubtitleLayout(fill, wide, 100, 0, safe);
  assert.ok(hidden.bottom > safe.bottom && hidden.bottom < controls.bottom);
});

test('a lifted two-line cue stays below the touch play button on a 640x320 landscape phone', () => {
  const player = frame(640, 320);
  const picture = visibleVideoBox(player, player, landscapeSource, false);
  const seekTop = 240;
  const extent = cue => Math.ceil(cue.fontSize * 1.35 * 2);
  const open = deviceSubtitleLayout(picture, player, 100, 0, undefined, seekTop, 150);
  assert.equal(deviceCueTop(picture.height, extent(open), open) + extent(open), picture.height - open.bottom);
  for (const centerBottom of [188, 199]) {
    const layout = deviceSubtitleLayout(picture, player, 100, 0, undefined, seekTop, centerBottom);
    const top = deviceCueTop(picture.height, extent(layout), layout);
    assert.ok(top >= centerBottom);
    if (centerBottom === 188) assert.ok(top + extent(layout) <= seekTop);
  }
  const hidden = deviceSubtitleLayout(picture, player, 100, 0);
  assert.equal(hidden.bottom, hidden.rest);
  assert.equal(hidden.clear, 0);
});

test('Android preview and playback respect size, position, boxes and explicit zero effects', () => {
  const portrait = frame(360, 640);
  const standard = deviceSubtitleLayout(portrait, portrait, 100, 0);
  const enlarged = deviceSubtitleLayout(portrait, portrait, 150, 20);
  assert.ok(standard.fontSize <= portrait.width * .05);
  assert.equal(enlarged.fontSize, standard.fontSize * 1.5);
  assert.ok(enlarged.bottom > standard.bottom);
  assert.equal(deviceCueTop(640, 610, enlarged), enlarged.top);
  const defaults = deviceSubtitlePaint({ background: 'original' });
  assert.equal(defaults.background, 'transparent');
  assert.match(defaults.WebkitTextStroke, /em/);
  assert.notEqual(defaults.textShadow, 'none');
  const saved = deviceSubtitlePaint({ background: 'solid', padding: 12, outline: 0, shadow: 0 });
  assert.equal(saved.background, '#000');
  assert.equal(saved.padding, '6px 12px');
  assert.equal(saved.WebkitTextStroke, '0px #000');
  assert.equal(saved.textShadow, 'none');
  assert.equal(deviceSubtitlePaint({ background: 'soft', shadow: 3 }).textShadow, '0 3px 4.5px #000');
});

const job = (state, extra = {}) => ({ id: `${state}-${Math.random()}`, mediaId: 'm', state, bytes: 0, totalBytes: null, ...extra });

test('download percent follows bytes, then HLS segments, and never invents a number', () => {
  assert.equal(downloadPercent(job('downloading', { bytes: 29, totalBytes: 100 })), 29);
  for (let done = 0; done <= 100; done++) assert.equal(downloadPercent(job('downloading', { segments: { completed: done, total: 100 } })), Math.min(99, done));
  assert.equal(downloadPercent(job('downloading', { bytes: 0.29 * 7e9, totalBytes: 7e9 })), 29);
  assert.equal(downloadPercent(job('downloading', { bytes: 5e9, totalBytes: 4e9 })), 99);
  assert.equal(downloadPercent(job('downloading', { bytes: 10, totalBytes: 100, segments: { completed: 90, total: 100 } })), 10);
  assert.equal(downloadPercent(job('downloading', { bytes: 3e8 })), null);
  assert.equal(downloadRatio(job('downloading', { bytes: 3e8, segments: { completed: 0, total: 0 } })), null);
  assert.deepEqual(downloadMeter(job('downloading', { bytes: 3e8 })), { indeterminate: true });
  assert.deepEqual(downloadMeter(job('resolving')), { indeterminate: true });
  assert.deepEqual(downloadMeter(job('finalizing', { bytes: 5, totalBytes: 5 })), { percent: 100, finishing: true });
  for (const state of ['queued', 'ready', 'failed', 'cancelled', 'interrupted']) assert.equal(downloadMeter(job(state, { bytes: 5, totalBytes: 10 })), null);
});

test('a title group follows the running episode and does not move backwards as others wait or finish', () => {
  const running = job('downloading', { bytes: 60, totalBytes: 100 });
  assert.deepEqual(downloadGroupMeter([job('ready'), running, job('queued'), job('queued')]), { percent: 60 });
  assert.deepEqual(downloadGroupMeter([job('ready'), running]), { percent: 60 });
  assert.deepEqual(downloadGroupMeter([job('finalizing'), job('queued')]), { percent: 100, finishing: true });
  assert.equal(downloadGroupMeter([job('queued'), job('ready')]), null);
});

test('only a running job of the open title polls every second', () => {
  const page = jobs => ({ jobs, activeJobs: jobs.filter(item => ['queued', 'resolving', 'downloading', 'finalizing'].includes(item.state)).length });
  assert.equal(downloadPollInterval([page([job('downloading')])], 'm'), 1000);
  assert.equal(downloadPollInterval([page([job('downloading')])]), 2000);
  assert.equal(downloadPollInterval([page([job('queued')])], 'm'), 2000);
  assert.equal(downloadPollInterval([{ jobs: [job('ready')], activeJobs: 1 }], 'm'), 2000);
  assert.equal(downloadPollInterval([page([job('ready'), job('failed')])], 'm'), false);
  assert.equal(downloadPollInterval(undefined, 'm'), false);
});

const updateState = (extra = {}) => ({ currentVersion: '0.1.6', channel: 'stable', notices: true, snoozed: false, phase: 'available', checkedAt: 1, release: { tag: 'v0.1.7', name: 'v0.1.7', body: '# 변경', publishedAt: '2026-12-24T00:00:00Z', size: 10 }, received: 0, total: 0, error: null, ...extra });

test('app update listens once, asks for status once and shares the latest full state', () => {
  const sent = [];
  window.MoaDevice = { postMessage: message => sent.push(JSON.parse(message)) };
  let calls = 0;
  const first = subscribeAppUpdate(() => { calls++; });
  const second = subscribeAppUpdate(() => { calls++; });
  assert.deepEqual(sent, [{ action: 'appUpdate', command: 'status' }]);
  window.dispatchEvent(new CustomEvent('moa:app-update', { detail: updateState({ phase: 'downloading', received: 29, total: 100 }) }));
  assert.equal(calls, 2);
  assert.equal(appUpdateSnapshot().state.phase, 'downloading');
  assert.equal(appUpdatePercent(appUpdateSnapshot().state), 29);
  assert.ok(sendAppUpdate({ command: 'download', tag: 'v0.1.7' }));
  assert.equal(appUpdateSnapshot().pending, 'download');
  window.dispatchEvent(new CustomEvent('moa:app-update', { detail: { phase: 'nonsense' } }));
  assert.equal(appUpdateSnapshot().pending, 'download');
  window.dispatchEvent(new CustomEvent('moa:app-update', { detail: updateState({ phase: 'downloaded' }) }));
  assert.equal(appUpdateSnapshot().pending, null);
  assert.deepEqual(sent.at(1), { action: 'appUpdate', command: 'download', tag: 'v0.1.7' });
  first(); second();
  subscribeAppUpdate(() => {})();
  assert.equal(sent.filter(message => message.command === 'status').length, 1);
});

test('app update state keeps only the documented fields and values', () => {
  assert.equal(readAppUpdateState(null), null);
  assert.equal(readAppUpdateState(updateState({ phase: 'unknown' })), null);
  const state = readAppUpdateState(updateState({ channel: 'nightly', error: '<b>x</b>', received: -5, total: Number.NaN, extra: 'x', release: { tag: 'v0.1.7', body: 7, url: 'https://example.com' } }));
  assert.equal(state.channel, 'stable');
  assert.equal(state.error, null);
  assert.equal(state.received, 0);
  assert.equal(state.total, 0);
  assert.equal('extra' in state, false);
  assert.deepEqual(state.release, { tag: 'v0.1.7', name: '', body: '', publishedAt: '', size: 0 });
  assert.equal(readAppUpdateState(updateState({ release: { tag: '' } })).release, null);
  assert.equal(appUpdatePercent({ received: 100, total: 100 }), 99);
  assert.equal(appUpdatePercent({ received: 5, total: 0 }), null);
  delete window.MoaDevice;
  assert.equal(sendAppUpdate({ command: 'check' }), false);
});

test('the notice summary is one plain line of the first change, or nothing', () => {
  assert.equal(releaseSummary('## 바뀐 점\n\n- **쇼츠** 첫 화면이 [더 빨리](https://example.com) 보여요 <b>x</b>\n- 둘째'), '쇼츠 첫 화면이 더 빨리 보여요 x');
  assert.equal(releaseSummary('```\n- 코드 안\n```\n1. [x] 첫 항목 [참고][1]\n\n[1]: https://example.com'), '첫 항목 참고');
  assert.equal(releaseSummary('소개 https://example.com/a 문장 `code` www.example.com'), '소개 문장 code');
  for (const body of ['', '   ', '# 제목만', '<img src=x onerror=alert(1)>', '![그림](https://example.com/a.png)', '<!-- 숨김 -->', '---']) assert.equal(releaseSummary(body), null);
  const long = releaseSummary(`- ${'가'.repeat(200)}`);
  assert.equal([...long].length, 90);
  assert.ok(long.endsWith('…'));
  assert.equal(releaseSummary('- javascript:alert(1) 안전'), '안전');
});

test('the start guide is two short pages, repository then TMDB, each opening its settings place', () => {
  assert.deepEqual(SETUP_STEPS.map(step => [step.id, step.link]), [['sources', '/settings#sources'], ['tmdb', '/settings#tmdb']]);
  for (const step of SETUP_STEPS) assert.doesNotMatch(`${step.title} ${step.body} ${step.action}`, /플러그인|YouTube|KOBIS/);
  assert.equal(pageFromScroll(0, 360), 0);
  assert.equal(pageFromScroll(170, 360), 0);
  assert.equal(pageFromScroll(190, 360), 1);
  assert.equal(pageFromScroll(9999, 360), 1);
  assert.equal(pageFromScroll(-40, 360), 0);
  assert.equal(pageFromScroll(200, 0), 0);
});

test('the start guide opens only for a fresh setup and never again once seen on this device', t => {
  assert.equal(firstRunAction(undefined, false), 'none');
  assert.equal(firstRunAction(false, false), 'none');
  assert.equal(firstRunAction(true, false), 'open');
  assert.equal(firstRunAction(true, true), 'record');
  const store = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)),
  } });
  assert.equal(setupGuideSeen(), false);
  markSetupGuideSeen();
  assert.equal(setupGuideSeen(), true);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('blocked'); } });
  assert.doesNotThrow(markSetupGuideSeen);
  assert.equal(setupGuideSeen(), false);
});
