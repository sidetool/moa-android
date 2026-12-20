import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readdir, rmdir, unlink } from 'node:fs/promises';
import childProcess from 'node:child_process';
import { Downloads } from '../../src/downloads/service.js';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { transferVideo } from '../../src/downloads/transfer.js';
import { RemotePlayback } from '../../src/playback/remote.js';
import { publicStream } from '../../src/sources/extensions/stream.js';
import { StreamPool } from '../../src/sources/extensions/stream-pool.js';
import { SourceSessions } from '../../src/sources/session.js';

const source = 'sample';
const origin = 'https://media.invalid';
const root = origin + '/watch/index.m3u8';
const elsewhere = 'https://other.invalid';
const state = {
  userAgent: 'SyntheticBrowser', engine: 'mock', cookies: [
    { domain: 'media.invalid', name: 'sid', value: 'example', path: '/watch', secure: true, httpOnly: true, expires: -1 },
    { domain: 'media.invalid', name: 'expired', value: 'old', path: '/', secure: true, httpOnly: true, expires: 1 },
  ],
};
function memory() {
  const sessions = new SourceSessions(async () => { throw new Error('Unexpected browser launch'); });
  sessions.capture(source, undefined, origin, state);
  return sessions;
}

test('stream credentials respect origin, port, path boundaries, source, proxy and session removal', t => {
  const sessions = memory();
  t.after(() => sessions.close());
  const session = sessions.stream(source, undefined, root + '?signed=' + 'x'.repeat(6000))!;
  assert.equal(sessions.stream('other', undefined, root), undefined);
  assert.equal(sessions.stream(source, 'http://proxy.invalid', root), undefined);
  assert.equal(sessions.stream(source, undefined, elsewhere), undefined);
  assert.equal(session(new URL(elsewhere)), undefined);
  assert.equal(session(new URL(origin + ':444/watch')), undefined);
  assert.equal(session(new URL(origin + '/watching/movie.mp4'))!.cookie, '');
  const media = session(new URL(origin + '/watch/movie.mp4'), 'sid=stale; independent=1')!;
  assert.equal(media.cookie, 'sid=example; independent=1');
  assert.equal(media.userAgent, state.userAgent);
  assert.equal(JSON.stringify({ session }), '{}');
  sessions.clear(source);
  sessions.capture(source, undefined, origin, state);
  media.receive(['sid=late; Path=/watch; Secure']);
  assert.equal(session(new URL(root)), undefined);
  assert.equal(sessions.stream(source, undefined, root)!(new URL(root))!.cookie, 'sid=example');
});

test('actual HTTPS request options refresh cookies per path and drop them permanently after a cross-origin redirect', async t => {
  const sessions = memory();
  const pool = new StreamPool(async () => [{ address: '93.184.216.34', family: 4 }]);
  const sends: Record<string, string>[] = [];
  const redirects = ['/captions/sub.vtt', '/watch/segment.ts', elsewhere + '/cdn', root];
  const mock = t.mock.method(https, 'request', (_url: URL, options: https.RequestOptions, callback: Function) => {
    sends.push({ ...options.headers } as Record<string, string>);
    const location = redirects.shift();
    const response = Object.assign(Readable.from([]), {
      statusCode: location ? 302 : 200,
      headers: { location, 'set-cookie': [sends.length === 1 ? 'sid=rotated; Path=/watch; Secure' : 'unused=x; Path=/none'] },
    });
    return Object.assign(new EventEmitter(), { setTimeout() {}, end() { callback(response); } });
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
    pool.close();
    sessions.close();
  });
  const input = Object.freeze({ Cookie: 'extra=1', Authorization: 'sample', Range: 'bytes=3-7' });
  const result = await publicStream(root, input, AbortSignal.timeout(2000), undefined, pool, 'playback',
    sessions.stream(source, undefined, root));
  result.response.destroy();
  assert.equal(result.credentialsStripped, true);
  assert.equal(sends.length, 5);
  assert.equal(sends[0].cookie, 'sid=example; extra=1');
  assert.equal(sends[1].cookie, 'extra=1');
  assert.equal(sends[2].cookie, 'sid=rotated; extra=1');
  for (const sent of sends.slice(3)) {
    assert.equal(sent.cookie, undefined);
    assert.equal(sent.authorization, undefined);
    assert.notEqual(sent['user-agent'], state.userAgent);
    assert.equal(sent.range, input.Range);
  }
  assert.equal(input.Cookie, 'extra=1');
});

test('download playlist descendants cannot regain credentials after foreign variants or redirect bounces', async t => {
  const parent = join(homedir(), '.cache', 'agent-work', 'moa-android');
  await mkdir(parent, { recursive: true });
  for (const mode of ['same', 'foreign', 'bounce']) {
    const dir = await mkdtemp(join(parent, 'stream-test-'));
    t.after(async () => {
      for (const file of await readdir(dir)) await unlink(join(dir, file));
      await rmdir(dir);
    });
    const calls: [string, boolean][] = [];
    const variant = (mode === 'foreign' ? elsewhere : origin) + '/watch/variant.m3u8';
    const segment = origin + '/watch/segment.ts';
    const map = origin + '/watch/map.bin';
    const key = origin + '/watch/key';
    await assert.rejects(transferVideo({} as never, dir, { url: root }, async (url, _range, _ifRange, crossed) => {
      calls.push([url, Boolean(crossed)]);
      const body = url === root ? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n' + variant :
        url === variant ? '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="' + key + '"\n#EXT-X-MAP:URI="' + map +
          '"\n#EXTINF:1,\n' + segment + '\n#EXT-X-ENDLIST' : '0123456789abcdef';
      const response = Object.assign(Readable.from([Buffer.from(body)]), { statusCode: 200, headers: {} });
      return { url, response: response as never, credentialsStripped: mode === 'bounce' && url === variant };
    }, AbortSignal.timeout(3000), async () => {}, () => { throw new Error('stop before ffmpeg'); }), /stop before ffmpeg/);
    assert.deepEqual(calls, [[root, false], [variant, mode === 'foreign'], [key, mode !== 'same'],
      [map, mode !== 'same'], [segment, mode !== 'same']]);
  }
});

async function progressDirectory(t: TestContext) {
  const parent = join(homedir(), '.cache', 'agent-work', 'moa-android');
  await mkdir(parent, { recursive: true });
  const dir = await mkdtemp(join(parent, 'progress-test-'));
  t.after(async () => {
    for (const file of await readdir(dir)) await unlink(join(dir, file));
    await rmdir(dir);
  });
  return dir;
}

test('HLS progress counts finished video ranges and separate audio, excluding manifests and maps', async t => {
  const dir = await progressDirectory(t);
  const master = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",DEFAULT=YES,URI="audio.m3u8"\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=2000,AUDIO="a",RESOLUTION=1920x1080\nother.m3u8\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=1000,AUDIO="a",RESOLUTION=1280x720\nvideo.m3u8';
  const video = '#EXTM3U\n#EXT-X-MAP:URI="map.bin"\n#EXTINF:1,\n#EXT-X-BYTERANGE:4@0\nv.bin\n' +
    '#EXTINF:1,\n#EXT-X-BYTERANGE:4\nv.bin\n#EXT-X-ENDLIST\n';
  const audio = '#EXTM3U\n#EXTINF:2,\nsound.ts\n#EXT-X-ENDLIST\n';
  const calls: string[] = [];
  const events: { completed: number; total: number }[] = [];
  await assert.rejects(transferVideo({} as never, dir, { url: root }, async (url, range) => {
    const name = url.split('/').pop()!;
    calls.push(name);
    const body = name === 'index.m3u8' ? master : name === 'video.m3u8' ? video : name === 'audio.m3u8' ? audio : 'data';
    const response = Object.assign(Readable.from([Buffer.from(body)]), {
      statusCode: range ? 206 : 200,
      headers: range ? { 'content-range': 'bytes ' + range.slice(6) + '/8' } : {},
    });
    return { url, response: response as never };
  }, AbortSignal.timeout(5000), async (_bytes, total) => {
    assert.equal(total, undefined);
  }, () => { throw Error('stop before remux'); }, '720p', undefined, progress => events.push(progress)), /stop before remux/);
  assert.deepEqual(calls, ['index.m3u8', 'video.m3u8', 'audio.m3u8', 'map.bin', 'v.bin', 'v.bin', 'sound.ts']);
  assert.deepEqual(events, [0, 1, 2, 3].map(completed => ({ completed, total: 3 })));
});

test('a truncated segment is never counted as downloaded', async t => {
  const dir = await progressDirectory(t);
  const events: number[] = [];
  await assert.rejects(transferVideo({} as never, dir, { url: root }, async url => {
    const body = url === root ? '#EXTM3U\n#EXTINF:5,\npart.ts\n#EXT-X-ENDLIST\n' : 'short';
    const response = Object.assign(Readable.from([Buffer.from(body)]), {
      statusCode: 200, headers: url === root ? {} : { 'content-length': '20' },
    });
    return { url, response: response as never };
  }, AbortSignal.timeout(5000), async () => {}, () => assert.fail('not complete'), 'best', undefined,
  progress => events.push(progress.completed)), { error: 'download-truncated' });
  assert.deepEqual(events, [0]);
});

test('playback applies a host callback to MP4 ranges, same-origin HLS and subtitles only', async t => {
  const sessions = memory();
  const item = {
    url: root, quality: '720p', headers: { Authorization: 'example source' },
    subtitles: [
      { file: origin + '/watch/sub.vtt', label: 'Local' },
      { file: elsewhere + '/watch/sub.vtt', label: 'External' },
    ],
  };
  const sources = {
    remoteEpisode: () => ({ source_id: source, media_id: 'm' }),
    row: () => ({ live: false }), proxy: () => undefined, videos: async () => [item],
    mediaSession: sessions.stream.bind(sessions),
  };
  const media = { detail: () => ({ title: 'Demo', type: 'movie', seasons: [{ episodes: [{ id: 'e' }] }] }) };
  const sent: { url: string; cookie?: string; range?: string; authorization?: string }[] = [];
  const remote = new RemotePlayback({ settings: () => ({}) } as never, media as never, sources as never,
    async (url, headers, _signal, _proxy, _pool, _purpose, session) => {
      const auth = session?.(new URL(url));
      assert.doesNotMatch(JSON.stringify(headers), /sid=example|SyntheticBrowser/);
      sent.push({ url, cookie: auth?.cookie, range: headers.Range, authorization: headers.Authorization });
      const body = url === root ? '#EXTM3U\n#EXTINF:1,\npart.ts\n#EXTINF:1,\n' + elsewhere + '/ext.ts\n#EXT-X-ENDLIST' :
        url.endsWith('.vtt') ? 'WEBVTT\n\n' : 'data';
      const response = Object.assign(Readable.from([Buffer.from(body)]), { statusCode: 200, headers: {} });
      return { response: response as never, url };
    });
  t.after(() => { remote.close(); sessions.close(); });
  const get = async (url: string, range?: string) => {
    const [, id, asset] = /playback\/([^/]+)\/remote\/([^/]+)/.exec(url)!;
    let body: unknown;
    const reply = { raw: new EventEmitter(), code() { return this; }, type() { return this; }, header() { return this; },
      send(data: unknown) { body = data; } };
    await remote.proxy({ method: 'GET', moaProfile: 'p', headers: { range } } as never, reply as never, id, asset);
    if (body instanceof Readable) body.destroy();
    return String(body);
  };
  const playback = await remote.create('p', 'e');
  const playlist = await get(playback.url);
  for (const line of playlist.split('\n').filter(v => v.startsWith('/api/'))) await get(line);
  for (const subtitle of playback.subtitles) await get(subtitle.url);
  item.url = origin + '/watch/video.mp4';
  const direct = await remote.create('p', 'e');
  await get(direct.url, 'bytes=8-');
  assert.equal(sent.length, 6);
  for (const request of sent) {
    const same = request.url.startsWith(origin + '/');
    assert.equal(request.cookie, same ? 'sid=example' : undefined);
    assert.equal(request.authorization, same ? 'example source' : undefined);
  }
  assert.equal(sent.at(-1)?.range, 'bytes=8-');
  const assets = Array.from(remote.get(playback.sessionId).assets.values());
  assert.doesNotMatch(JSON.stringify([assets, item, playback, direct]), /sid=example|SyntheticBrowser/);
});

test('download worker applies sessions to direct video and subtitle requests without persisting credentials', async t => {
  const sessions = memory();
  const parent = join(homedir(), '.cache', 'agent-work', 'moa-android');
  await mkdir(parent, { recursive: true });
  const dir = await mkdtemp(join(parent, 'stream-test-'));
  const destination = join(dir, 'files');
  await mkdir(destination);
  const id = 'test';
  const jobDir = join(destination, 'job-' + id);
  const item = { url: origin + '/watch/direct.mp4', headers: { Authorization: 'source' }, subtitles: [
    { file: origin + '/watch/sub.vtt' }, { file: elsewhere + '/watch/external.vtt' },
  ] };
  let queued = true;
  const writes: unknown[][] = [], activity: boolean[] = [], calls: unknown[] = [];
  const db = {
    db: { exec() {} }, run: (...args: unknown[]) => writes.push(args), all: () => [],
    get: (sql: string) => {
      if (sql.includes("WHERE state='queued' ORDER")) {
        if (!queued) return;
        queued = false;
        return { id, profile_id: 'profile', episode_id: 'episode', selection: 'auto:best' };
      }
      if (sql.includes('downloadQuota')) return { value: '100000000' };
      if (sql.includes('downloadEnabled')) return { value: 'true' };
      return { n: 0 };
    },
    transaction: (fn: Function) => fn(),
  };
  const sources = {
    remoteEpisode: () => ({ source_id: source, media_id: 'm' }), row: () => ({ live: false }),
    proxy: () => undefined, videos: async () => [item], mediaSession: sessions.stream.bind(sessions),
    apk: { release() {} },
  };
  const cfg = { dataDir: join(dir, 'data'), mediaRoot: join(dir, 'media'), downloadRoot: destination, ffprobe: 'mock' };
  const downloads = new Downloads(db as never, cfg as never, sources as never, {} as never,
    async (url, headers, _signal, _proxy, _pool, _purpose, session) => {
      const auth = session?.(new URL(url));
      calls.push([url, auth?.cookie, headers.Authorization]);
      const bytes = url.endsWith('.vtt') ? 'WEBVTT\n\n' : 'sample';
      const response = Object.assign(Readable.from([Buffer.from(bytes)]), { statusCode: 200, headers: {} });
      return { response: response as never, url };
    });
  const proc = t.mock.method(childProcess, 'spawn', (command: string, args: string[]) => {
    assert.equal(command, 'mock');
    assert.doesNotMatch(JSON.stringify(args), /sid=example|SyntheticBrowser|https:/);
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
    queueMicrotask(() => {
      child.stdout.write(JSON.stringify({ format: { duration: '20' }, streams: [{ codec_type: 'video' }] }));
      child.emit('close', 0);
    });
    return child;
  });
  syncBuiltinESMExports();
  t.after(async () => {
    proc.mock.restore(); syncBuiltinESMExports();
    sessions.close(); await downloads.close();
    if ((await readdir(destination)).includes('job-' + id)) {
      for (const file of await readdir(jobDir)) await unlink(join(jobDir, file));
      await rmdir(jobDir);
    }
    await rmdir(destination); await rmdir(dir);
  });
  await downloads.initialize();
  const finished = new Promise<void>(resolve => { downloads.onActivity = busy => { activity.push(busy); if (!busy) resolve(); }; });
  downloads.start();
  await finished;
  assert.deepEqual(activity, [true, false]);
  assert.deepEqual(calls, [[item.url, 'sid=example', 'source'], [item.subtitles[0].file, 'sid=example', 'source'],
    [item.subtitles[1].file, undefined, undefined]]);
  assert.ok(writes.some(([sql]) => String(sql).includes('INSERT INTO download_assets')));
  assert.doesNotMatch(JSON.stringify([writes, item]), /sid=example|SyntheticBrowser/);
});

test('browser HTTP redirect bounces cannot restore credentials or expose Set-Cookie to the source', async t => {
  const delivered: Record<string, string>[] = [];
  const locations = [elsewhere, root];
  const sessions = new SourceSessions(async () => {}, async input => {
    delivered.push({ ...input.headers });
    const location = locations.shift();
    return { statusCode: location ? 302 : 200, bytes: Buffer.from('test'), contentType: 'text/plain',
      url: input.url, headers: { location, 'set-cookie': ['sample=hidden; Secure; Path=/'] } };
  });
  t.after(() => sessions.close());
  sessions.capture(source, undefined, origin, state);
  const result = await sessions.request(source, undefined, {
    url: root, headers: { Authorization: 'test' }, options: { browserSession: { url: origin } },
  }, AbortSignal.timeout(1000));
  assert.equal(delivered[0].cookie, 'sid=example');
  assert.equal(delivered.length, 3);
  for (const headers of delivered.slice(1)) {
    assert.equal(headers.cookie, undefined);
    assert.equal(headers.authorization, undefined);
    assert.equal(headers['user-agent'], undefined);
  }
  assert.equal(result.headers['set-cookie'], undefined);
});
