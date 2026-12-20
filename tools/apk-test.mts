// Node 24 + tsx. Offline only. Synthetic bytes are never passed to Android or interpreted as executable code.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rmdir, stat, unlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AndroidApk } from '../apps/server/src/sources/apk-android.js';
import { ApkBridge } from '../apps/server/src/sources/apk-bridge.js';
import { parseApkIndex } from '../apps/server/src/sources/apk-repository.js';
import { ApkStore } from '../apps/server/src/sources/apk-store.js';

const repository = 'https://example.invalid/sources/index.min.json';
const source = { id: '9223372036854775807', name: 'Sample', lang: 'en' };
const pkg = { name: 'Sample', version: '16.2', code: 2, pkg: 'example.demo', apk: 'demo.apk', sources: [source] };
const parse = (rows: unknown) => parseApkIndex(Buffer.from(JSON.stringify(rows)), repository);
const signal = AbortSignal.timeout(8000);

test('index handles 64-bit identity, supported versions and adjacent directories', () => {
  const body = JSON.stringify([pkg, { ...pkg, pkg: 'example.other', version: '15.1' }]).replaceAll('"' + source.id + '"', source.id);
  const entries = parseApkIndex(Buffer.from(body), repository);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, source.id);
  assert.equal(entries[0].package.apkUrl, 'https://example.invalid/sources/apk/demo.apk');
  assert.equal(entries[0].iconUrl, 'https://example.invalid/sources/icon/example.demo.png');
  assert.equal(parse([{ ...pkg, version: '14.4' }]).length, 1);
});

test('index rejects duplicate packages/IDs, path traversal, oversized IDs and oversized input', () => {
  assert.throws(() => parse([pkg, pkg]));
  assert.throws(() => parse([{ ...pkg, sources: [source, source] }]));
  assert.throws(() => parse([{ ...pkg, apk: '../demo.apk' }]));
  assert.throws(() => parse([{ ...pkg, sources: [{ ...source, id: '9223372036854775808' }] }]));
  assert.throws(() => parseApkIndex(Buffer.alloc(4 * 1024 * 1024 + 1), repository));
  assert.throws(() => parseApkIndex(Buffer.from('[]'), 'http://example.invalid/index.json'));
});

test('only verified updates see saved state, failures preserve the prior package, deletion removes private files', async t => {
  const root = join(homedir(), '.cache', 'agent-work', 'moa-android');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'apk-test-'));
  t.after(async () => {
    for (const name of await readdir(directory)) await unlink(join(directory, name));
    await rmdir(directory);
  });
  const host = new AndroidApk(1, '1'.repeat(64), directory);
  const store = new ApkStore(host);
  const bridge = new ApkBridge(host);
  const entry = parse([pkg])[0];
  const metadata = { pkg: pkg.pkg, code: 2, version: pkg.version, entry: 'example.demo.Main', signers: ['a'.repeat(64)] };
  let invocations = 0;
  const state = '{"source":{"id":9223372036854775807}}';
  let result: unknown = [source];
  host.rpc = async (command, _, request) => {
    if (command.op === 'inspect') return metadata;
    assert.ok(request);
    assert.equal(request.state, invocations++ ? state : '{}');
    return { result, state };
  };
  const first = await store.install(entry, repository, Buffer.from('synthetic first'), signal);
  const original = join(directory, first.id + '-' + first.digest + '.apk');
  // Windows exposes a read-only attribute rather than POSIX owner/group bits.
  const mode = (await stat(original)).mode;
  if (process.platform === 'win32') assert.equal(mode & 0o222, 0);
  else assert.equal(mode & 0o777, 0o400);
  metadata.signers = ['b'.repeat(64)];
  await assert.rejects(store.install(entry, repository, Buffer.from('synthetic second'), signal), /apk_signer_mismatch/);
  metadata.signers = ['a'.repeat(64)];
  await assert.rejects(store.install(entry, repository, Buffer.from('synthetic second'), signal), /apk_version_conflict/);
  metadata.code = entry.package.code = 1;
  await assert.rejects(store.install(entry, repository, Buffer.from('synthetic older'), signal), /apk_version_conflict/);
  assert.equal(invocations, 1);
  metadata.code = entry.package.code = 3;
  result = [];
  await assert.rejects(store.install(entry, repository, Buffer.from('missing source'), signal), /apk-source-missing/);
  assert.equal(await readFile(original, 'utf8'), 'synthetic first');
  assert.equal((await readdir(directory)).length, 2);
  result = [{ ...source, id: '3' }];
  const next = await store.install(entry, repository, Buffer.from('synthetic upgrade'), signal);
  assert.equal(next.id, first.id);
  assert.equal(next.sources[0].id, '3');
  await assert.rejects(stat(original), { code: 'ENOENT' });
  const call = (action: string) => bridge.call(next.id, entry, action, {}, undefined, signal);
  result = { items: [{ title: 'Title', url: '/item' }], hasNextPage: true };
  const listing = await call('list');
  assert.ok('list' in listing && listing.list[0].link === '/item' && listing.hasNextPage);
  result = { title: 'Title', url: '/item', episodes: [{ title: 'Episode', number: 1, url: '/1' }] };
  const details = await call('detail');
  assert.ok('chapters' in details && details.chapters[0].number === 1);
  result = [{ key: 'api_key', title: 'API key', kind: 'text', value: 'example' }];
  const fields = await bridge.preferences(next.id, entry);
  assert.ok(fields[0].secret && fields[0].configured && fields[0].value === undefined);
  await assert.rejects(bridge.preferences(next.id, entry, { unknown: true }), /invalid-source-preference/);
  result = [{ url: 'https://127.0.0.1/x' }, { url: 'http://localhost/x' }, { url: 'https://example.invalid/runtime', requiresRuntime: true }];
  await assert.rejects(call('videos'), /unsupported-stream-format/);
  result = [{ url: 'https://example.invalid/master.m3u8', headers: { Host: 'localhost', Referer: repository },
    subtitles: [{ url: 'https://example.invalid/sub.vtt', label: 'English' }] }];
  const videos = await call('videos');
  assert.ok(Array.isArray(videos) && videos.length === 1 && !videos[0].headers?.Host && videos[0].subtitles?.length === 1);
  await store.remove(next.id);
  await store.remove(next.id);
  assert.deepEqual(await readdir(directory), []);
});

test('loopback framing handles split replies and rejects oversized or unauthorised worker requests', async t => {
  const secret = 'f'.repeat(64);
  let mode = 'status';
  const server = createServer(socket => {
    socket.on('error', () => {});
    let message = Buffer.alloc(0);
    socket.on('data', chunk => {
      message = Buffer.concat([message, chunk]);
      if (message.length < 68 || message.length < 68 + message.readUInt32BE(64)) return;
      assert.equal(message.subarray(0, 64).toString(), secret);
      const body = Buffer.from(JSON.stringify(mode === 'status' ? { isolated: true } : { http: { url: 'https://example.invalid/' } }));
      const size = Buffer.alloc(4);
      size.writeUInt32BE(mode === 'large' ? 9000000 : body.length);
      socket.write(size.subarray(0, 1));
      setImmediate(() => socket.end(Buffer.concat([size.subarray(1), body])));
    });
  });
  t.after(() => { server.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const host = new AndroidApk(address.port, secret, '/unused');
  assert.equal((await new ApkBridge(host).status()).state, 'ready');
  mode = 'large';
  await assert.rejects(host.rpc({ op: 'status' }, signal), /apk_response_limit/);
  mode = 'http';
  await assert.rejects(host.rpc({ op: 'invoke', id: '', digest: '' }, signal,
    { method: 'describe', entry: 'Demo', state: '{}', params: {} }), /apk_network_denied/);
});

test('guest HTTP is denied for private addresses and cannot choose a private-origin exception', async t => {
  const secret = 'c'.repeat(64);
  let refused = false;
  const server = createServer(socket => {
    socket.on('error', () => {});
    let pending = Buffer.alloc(0), step = 0;
    const send = (value: unknown) => {
      const bytes = Buffer.from(JSON.stringify(value));
      const prefix = Buffer.alloc(4);
      prefix.writeUInt32BE(bytes.length);
      socket.write(Buffer.concat([prefix, bytes]));
    };
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      if (!step) {
        if (pending.length < 64) return;
        assert.equal(pending.subarray(0, 64).toString(), secret);
        pending = pending.subarray(64);
        step++;
      }
      while (pending.length >= 4) {
        const size = pending.readUInt32BE();
        if (pending.length < 4 + size) return;
        const data = JSON.parse(pending.subarray(4, 4 + size).toString());
        pending = pending.subarray(4 + size);
        if (step === 2) {
          assert.equal(data.method, 'list');
          assert.equal(data.secret, undefined);
          send({ http: { url: 'https://127.0.0.1/', method: 'GET', privateOrigins: ['https://127.0.0.1'] } });
        }
        if (step === 3) {
          assert.deepEqual(data, { error: 'apk_network_failed' });
          refused = true;
          send({ result: [], state: '{}' });
        }
        step++;
      }
    });
  });
  t.after(() => { server.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const host = new AndroidApk(address.port, secret, '/unused');
  assert.equal(JSON.stringify(host).includes(secret), false);
  await host.rpc({ op: 'invoke', id: '', digest: '' }, signal, { method: 'list', entry: 'Demo', state: '{}', params: {} });
  assert.ok(refused);
});
