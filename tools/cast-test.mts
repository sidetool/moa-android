// Synthetic playback only. Both HTTP listeners stay on loopback.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test, type TestContext } from 'node:test';
import { castRoot, lanPair } from '../apps/server/src/playback/cast-relay.js';
import { castSubtitle, registerAndroidCast } from '../apps/server/src/playback/casting.js';
import { ApiFailure } from '../apps/server/src/util.js';

const Fastify = createRequire(new URL('../apps/server/package.json', import.meta.url))('fastify');
const key = 'f'.repeat(64), host = '127.0.0.1';
const base = '/api/playback/one/';
const subtitle = { format: 'vtt' as const, label: '한국어', lang: 'ko', offset: -1.5,
  content: 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\ngone\n\n00:00:01.000 --> 00:00:03.000\n<b>하나</b> &amp; 둘\n' };
const captionText = 'WEBVTT\n\n00:00:00.000 --> 00:00:01.500\n하나 &amp; 둘\n';

async function setup(t: TestContext, root = 'original') {
  const app = Fastify();
  t.after(() => app.close());
  let time = 1, alive = true, touches = 0;
  const assets = new Map<string, string>();
  const profile = 'viewer';
  app.addHook('onRequest', async (req, reply) => {
    if (req.headers.cookie !== 'moa_device=' + key) return reply.code(403).send();
    req.moaProfile = req.headers['x-moa-profile'];
  });
  const stream = Promise.withResolvers<void>();
  let streaming = false;
  app.get(base + '*', async (req, reply) => {
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.origin, undefined);
    assert.equal(req.headers['x-moa-cast'], undefined);
    if (streaming) {
      reply.hijack();
      reply.raw.once('close', () => stream.resolve());
      reply.raw.writeHead(200, { 'Content-Type': 'video/mp4' }).write('playing');
      return;
    }
    const path = req.url.slice(base.length);
    reply.header('Set-Cookie', 'private=yes').header('X-Private', 'hidden');
    if (assets.has(path)) return reply.type('application/vnd.apple.mpegurl').send(assets.get(path));
    if (req.headers.range === 'bytes=1-2') return reply.code(206).header('Content-Range', 'bytes 1-2/4')
      .header('Accept-Ranges', 'bytes').type('video/mp4').send(Buffer.from('bc'));
    if (req.headers.range) return reply.code(416).header('Content-Range', 'bytes */4').send('secret');
    return reply.type('video/mp4').send(Buffer.from('abcd'));
  });
  registerAndroidCast(app, key, (id, owner, touch) => {
    if (id !== 'one' || !alive) throw new ApiFailure(404, 'session-expired');
    if (owner !== profile) throw new ApiFailure(403, 'session-forbidden');
    if (touch) ++touches;
    return { url: base + root, duration: 45, mime: root === 'original' ? 'video/mp4' : 'application/vnd.apple.mpegurl' } as any;
  }, (ip, receiver) => ip === host && (receiver === host || receiver === '127.0.0.2'), () => time);
  await app.listen({ host, port: 0 });
  const send = (url: string, payload?: unknown, native = false, owner = profile) => app.inject({
    method: payload === undefined ? 'DELETE' : 'POST', url, payload,
    headers: { cookie: 'moa_device=' + key, 'x-moa-profile': owner, ...(native && { 'x-moa-cast': key }) }
  });
  const issue = async (payload: unknown = {}) => {
    const result = await send(base + 'cast', payload);
    assert.equal(result.statusCode, 200);
    const grant = result.json();
    assert.deepEqual(Object.keys(grant).sort(), ['expiresAt', 'token']);
    assert.match(grant.token, /^[\w-]{43}$/);
    return { token: grant.token, sessionId: 'one' };
  };
  const open = async (grant: object, receiver = host) => {
    const response = await send('/android/cast/open', { ...grant, host, receiver }, true);
    assert.equal(response.statusCode, 200);
    return response.json();
  };
  return { send, issue, open, assets, advance: (ms: number) => time += ms,
    end: () => alive = false, touches: () => touches,
    stream: () => { streaming = true; return stream.promise; } };
}

test('only distinct LAN addresses and playback roots qualify', () => {
  assert.ok(lanPair('192.168.1.1', '192.168.1.2'));
  for (const invalid of [host, '0.0.0.0', 'localhost', '::1', '224.0.0.1', '192.168.1.999', '10.0.0.1'])
    assert.ok(!lanPair('10.0.0.1', invalid) && !lanPair(invalid, '10.0.0.1'));
  for (const path of [base + 'preview', base + '../other/original', base + 'original?x', '/api/playback/two/original', '/api/admin'])
    assert.throws(() => castRoot('one', path));
  assert.equal(castSubtitle({ format: 'ass', label: 'en', offset: 0.5, content:
    '[Script Info]\n[Events]\nFormat: Start, End, Text\nDialogue: 0:00:01.00,0:00:02.00,{\\b1}hi\\N<&\n'
  }), 'WEBVTT\n\n00:00:01.500 --> 00:00:02.500\nhi\n&lt;&amp;\n');
});

test('native-only activation, exact path, CORS, captions, Range and revocation', async t => {
  const s = await setup(t);
  assert.equal((await s.send(base + 'cast', {}, false, 'wrong')).statusCode, 403);
  const id = await s.issue({ subtitle });
  const body = { ...id, host, receiver: host };
  assert.equal((await s.send('/android/cast/open', body)).statusCode, 403);
  assert.equal((await s.send('/android/cast/open', { ...body, sessionId: 'two' }, true)).statusCode, 404);
  const media = await s.open(id);
  assert.equal(media.duration, 45);
  assert.equal(media.live, false);
  assert.equal(media.subtitle.lang, 'ko');
  assert.equal(await (await fetch(media.subtitle.url)).text(), captionText);
  const url = media.url;
  const preflight = await fetch(url, { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true');
  const head = await fetch(url, { method: 'HEAD' });
  assert.equal(head.headers.get('content-length'), '4');
  assert.equal(await head.text(), '');
  const slice = await fetch(url, { headers: { range: 'bytes=1-2', cookie: 'attacker', authorization: 'bad', origin: 'https://example.invalid' } });
  assert.equal(slice.status, 206);
  assert.equal(slice.headers.get('content-range'), 'bytes 1-2/4');
  assert.equal(slice.headers.get('set-cookie'), null);
  assert.equal(slice.headers.get('x-private'), null);
  assert.equal(await slice.text(), 'bc');
  for (const range of ['bytes=1-2,4-5', 'bytes=10-']) {
    const bad = await fetch(url, { headers: { range } });
    assert.equal(bad.status, 416);
    assert.equal(await bad.text(), '');
  }
  for (const path of ['preview', 'original?extra', 'init.mp4', '/api/health', '/api/admin', 'remote/' + 'a'.repeat(32)]) {
    assert.equal((await fetch(new URL(path, url))).status, 404);
  }
  assert.equal((await fetch(url, { method: 'POST' })).status, 405);
  assert.equal((await s.send(base + 'cast/' + id.token, undefined, false, 'bad')).statusCode, 403);
  for (let i = 0; i < 2; i++) assert.equal((await s.send(base + 'cast/' + id.token)).statusCode, 204);
  await assert.rejects(fetch(url));
});

test('local HLS exposes only referenced segments and initialization', async t => {
  const s = await setup(t, 'index.m3u8');
  s.assets.set('index.m3u8', '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:2,\nseg-0.m4s\n');
  const media = await s.open(await s.issue());
  assert.equal(media.hlsSegmentFormat, 'fmp4');
  const body = await (await fetch(media.url)).text();
  assert.match(body, /URI="\/cast\/[\w-]+\/init\.mp4"/);
  assert.match(body, /\/cast\/[\w-]+\/seg-0\.m4s/);
  assert.equal((await fetch(new URL('seg-0.m4s', media.url))).status, 200);
  assert.equal((await fetch(new URL('seg-1.m4s', media.url))).status, 404);
});

test('nested remote HLS resolves proxied URI attributes and fails closed on unsafe references', async t => {
  const [master, variant, key, segment] = ['a','b','c','d'].map(c => 'remote/' + c.repeat(32));
  const s = await setup(t, master);
  s.assets.set(master, '#EXTM3U\n# https://example.invalid/private\n#EXT-X-STREAM-INF:BANDWIDTH=1\n' + base + variant + '\n');
  s.assets.set(variant, '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="' + base + key + '"\n#EXTINF:1,\n' + base + segment + '\n');
  const media = await s.open(await s.issue());
  const body = await (await fetch(media.url)).text();
  assert.doesNotMatch(body, /example|\/api\//);
  const child = new URL(body.trim().split('\n').at(-1)!, media.url);
  const playlist = await (await fetch(child)).text();
  assert.match(playlist, /URI="\/cast\/[\w-]+\/remote\/c{32}"/);
  assert.equal(await (await fetch(new URL(playlist.trim().split('\n').at(-1)!, media.url))).text(), 'abcd');
  for (const unsafe of ['/api/playback/two/' + key, base + 'preview', 'https://example.invalid/test']) {
    s.assets.set(master, '#EXTM3U\n#EXT-X-MAP:URI="' + unsafe + '"\n');
    const denied = await fetch(media.url);
    assert.equal(denied.status, 502);
    assert.equal(await denied.text(), '');
  }
});

test('wrong receiver, single active grant, expiry, heartbeat, playback end and close', async t => {
  const s = await setup(t);
  const expired = await s.issue();
  s.advance(120_001);
  assert.equal((await s.send('/android/cast/open', { ...expired, host, receiver: host }, true)).statusCode, 404);
  const wrong = await s.open(await s.issue(), '127.0.0.2');
  await assert.rejects(fetch(wrong.url));
  const first = await s.open(await s.issue());
  const current = await s.issue(), second = await s.open(current);
  await assert.rejects(fetch(first.url));
  const before = s.touches();
  s.advance(90_000);
  assert.equal((await s.send('/android/cast/heartbeat', current, true)).statusCode, 204);
  assert.equal(s.touches(), before + 1);
  s.advance(90_000);
  assert.equal((await fetch(second.url)).status, 200);
  s.advance(11_000);
  assert.equal((await s.send('/android/cast/heartbeat', current, true)).statusCode, 404);
  await assert.rejects(fetch(second.url));
  const last = await s.issue(), media = await s.open(last);
  assert.equal((await s.send('/android/cast/close', last, true)).statusCode, 204);
  await assert.rejects(fetch(media.url));
  const stale = await s.issue(), old = await s.open(stale);
  s.end();
  assert.equal((await s.send('/android/cast/heartbeat', stale, true)).statusCode, 404);
  await assert.rejects(fetch(old.url));
});

test('closing the native relay interrupts an in-flight playback request', { timeout: 8_000 }, async t => {
  const s = await setup(t);
  const id = await s.issue(), media = await s.open(id);
  const closed = s.stream();
  const response = await fetch(media.url, { signal: AbortSignal.timeout(5_000) });
  assert.equal(response.status, 200);
  const interrupted = assert.rejects(response.text());
  assert.equal((await s.send('/android/cast/close', id, true)).statusCode, 204);
  await Promise.all([closed, interrupted]);
});
