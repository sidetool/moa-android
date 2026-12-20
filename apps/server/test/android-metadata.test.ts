import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import Fastify from 'fastify';
import { config } from '../src/config.js';
import { Catalog } from '../src/catalog/service.js';
import { Store } from '../src/db.js';
import { registerImportedFiles } from '../src/library/imports.js';
import { Library } from '../src/library/service.js';
import { Tmdb } from '../src/metadata/tmdb.js';
import { THUMBNAIL_VERSION } from '../src/playback/thumbnail.js';
import type { Playback } from '../src/playback/service.js';
import { PluginBoxOffice } from '../src/plugins/boxoffice.js';
import { registerWebsitePlugins } from '../src/plugins/service.js';
import { hash } from '../src/util.js';

function memory() {
  const db = new Store('.', new DatabaseSync(':memory:'));
  db.run("INSERT INTO profiles(id,name,color,kids,created_at,account_id) VALUES('p','Test','violet',0,'2026-01-01','local')");
  return db;
}

test('remote episode durations use the measured time until the source provides a length', t => {
  const db = memory();
  t.after(() => db.close());
  const catalog = new Catalog(db);
  db.run("INSERT INTO media(id,title,type,metadata,added_at) VALUES('m','Sample','series','{}','2026-01-01')");
  db.run("INSERT INTO episodes(id,media_id,season,number,title,duration) VALUES('e','m',1,1,'Sample',0)");
  db.run("INSERT INTO progress(profile_id,episode_id,position,duration,completed,updated_at) VALUES('p','e',35,360,0,'2026-01-01')");
  assert.equal(catalog.episodes('m', 'p')[0].duration, 360);
  assert.equal(catalog.episodes('m', 'unknown')[0].duration, 0);
  db.run("UPDATE episodes SET duration=375 WHERE id='e'");
  assert.equal(catalog.episodes('m', 'p')[0].duration, 375);
});

test('TMDB validates replacements independently, keeps a working credential and clears offline', async t => {
  const db = memory();
  const key = '1'.repeat(32);
  const token = 'example.read.access';
  let offline = false;
  const tmdb = new Tmdb(db, () => {}, { fetch: async (input, init) => {
    if (offline) throw new Error('request ' + key);
    const url = new URL(String(input));
    assert.equal(url.pathname, '/3/configuration');
    assert.equal(init?.redirect, 'error');
    const auth = new Headers(init?.headers).get('authorization');
    assert.ok(!auth || !url.searchParams.has('api_key'));
    if (auth !== 'Bearer ' + token && url.searchParams.get('api_key') !== key) return new Response('', { status: 401 });
    return Response.json({ images: { secure_base_url: 'https://example.invalid/' } });
  } });
  t.after(() => { tmdb.close(); db.close(); });
  await tmdb.configure({ token });
  await assert.rejects(tmdb.configure({ apiKey: '0'.repeat(32) }), { error: 'tmdb-credential-invalid' });
  assert.equal(tmdb.status().credentialType, 'token');
  assert.ok(!JSON.stringify(tmdb.status()).includes(token));
  await tmdb.checkCredential();
  await tmdb.configure({ apiKey: key });
  assert.equal(tmdb.status().credentialType, 'apiKey');
  await assert.rejects(tmdb.configure({ token: 'invalid-test-value' }), { error: 'tmdb-credential-invalid' });
  offline = true;
  await assert.rejects(tmdb.checkCredential(), { message: 'tmdb-unreachable' });
  assert.equal(tmdb.status().credentialType, 'apiKey');
  assert.equal((await tmdb.configure({ clear: true })).configured, false);
});

test('KOBIS configuration is write-only, persists, invalidates ranking cache and honors managed keys', async t => {
  const db = memory();
  const app = Fastify();
  t.after(async () => { await app.close(); db.close(); });
  const requests: string[] = [];
  const options = {
    key: '', // never use an environment credential in a test
    fetch: async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      const day = url.searchParams.get('targetDt');
      requests.push(url.searchParams.get('key')!);
      return Response.json({ boxOfficeResult: { showRange: `${day}~${day}`, dailyBoxOfficeList: [
        { rank: '1', audiCnt: '23', audiAcc: '45', movieCd: '123', movieNm: 'Example' },
      ] } });
    },
  };
  const box = new PluginBoxOffice(db, options);
  registerWebsitePlugins(app, db, undefined, undefined, undefined, undefined, box);
  const url = '/api/admin/kobis/config';
  const patch = (payload: object) => app.inject({ method: 'PATCH', url, payload });
  const first = 'a'.repeat(32), second = 'b'.repeat(32);
  const initial = { configured: false, locked: false }, saved = { configured: true, locked: false };
  assert.deepEqual((await app.inject(url)).json(), initial);
  for (const invalid of [{}, {clear: false}, {apiKey: first, clear: true}, {apiKey: [first]}, {apiKey: first + '&unsafe'}]) {
    const error = await patch(invalid);
    assert.equal(error.statusCode, 400);
    assert.ok(!error.body.includes(first));
  }
  assert.equal((await box.list('p', 'day')).status, 'unconfigured');
  const changed = await patch({apiKey: first});
  assert.deepEqual(changed.json(), saved);
  assert.equal(changed.headers['cache-control'], 'private, no-store');
  assert.deepEqual((await app.inject(url)).json(), saved);
  assert.deepEqual(new PluginBoxOffice(db, options).status(), saved);
  assert.equal((await box.list('p', 'day')).status, 'ready');
  assert.equal((await box.list('p', 'day')).items[0].title, 'Example');
  assert.deepEqual(requests, [first]);
  assert.deepEqual((await patch({apiKey: second})).json(), saved);
  assert.equal((await box.list('p', 'day')).status, 'ready');
  assert.deepEqual(requests, [first, second]);
  const managed = new PluginBoxOffice(db, { ...options, key: first });
  assert.deepEqual(managed.status(), { configured: true, locked: true });
  assert.throws(() => managed.configure({ clear: true }), /managed-by-environment/);
  managed.close();
  assert.deepEqual((await patch({clear: true})).json(), initial);
  assert.deepEqual(new PluginBoxOffice(db, options).status(), initial);
  assert.equal((await box.list('p', 'day')).status, 'unconfigured');
  assert.deepEqual(requests, [first, second]);
});

test('copied NFO and artwork are removable without losing watch progress or using another video’s NFO', async t => {
  const parent = join(homedir(), '.cache', 'agent-work', 'moa-android');
  await mkdir(parent, { recursive: true });
  const root = await realpath(await mkdtemp(join(parent, 'metadata-')));
  const media = join(root, 'media'), thumbnails = join(root, 'thumbnails');
  const db = memory();
  const library = new Library(db, config({ dataDir: root, mediaRoot: media }));
  const app = Fastify();
  const files: string[] = [];
  t.after(async () => {
    await library.pending;
    await app.close();
    db.close();
    for (const file of files) await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    for (const dir of [thumbnails, media, root]) await rmdir(dir);
  });
  const create = async (file: string, value = 'synthetic') => {
    files.push(file);
    await writeFile(file, value);
  };
  await mkdir(media);
  await mkdir(thumbnails);
  const video = join(media, 'Sample.mp4');
  await create(video);
  await create(join(media, 'Sample.NFO'), '<movie><title>Display</title><plot>Story</plot></movie>');
  await create(join(media, 'Other.nfo'), '<movie><title>Other title</title></movie>');
  for (const name of ['poster.jpg', 'fanart.WEBP', 'private.png']) await create(join(media, name));
  // Seed the original filename-based IDs, probe and thumbnail to exercise a real rescan offline.
  const info = await stat(video);
  const id = hash('folder:movie:sample:'), episode = hash(id + ':1:1');
  const thumb = hash(`${THUMBNAIL_VERSION}:${video}:${info.mtimeMs}:${info.size}`) + '.webp';
  await create(join(thumbnails, thumb));
  db.run("INSERT INTO folders VALUES('folder',?,'movie','Test',NULL)", media);
  db.run("INSERT INTO media VALUES(?,'folder','Sample','movie','{}','2026-01-01')", id);
  db.run("INSERT INTO episodes VALUES(?,?,1,1,'Sample',100,NULL)", episode, id);
  db.run("INSERT INTO files VALUES(?,?,?,?,'old',?,'[]')", episode, video, info.size, info.mtimeMs, JSON.stringify({duration: 100}));
  db.run("INSERT INTO progress VALUES('p',?,42,100,0,'2026-01-01')", episode);
  await library.scan();
  assert.equal(library.status.error, undefined);
  const row = () => db.get('SELECT title,metadata FROM media WHERE id=?', id)!;
  assert.equal(row().title, 'Display');
  assert.equal(JSON.parse(row().metadata).overview, 'Story');
  assert.ok(JSON.parse(row().metadata).poster);
  registerImportedFiles(app, library, {sessions: new Map()} as Playback, 'test');
  const url = '/api/library/imports';
  const copies: {id: string; name: string}[] = (await app.inject(url)).json();
  assert.deepEqual(copies.map(x => x.name).sort(), ['Other.nfo','Sample.NFO','Sample.mp4','fanart.WEBP','poster.jpg']);
  const ids = copies.filter(x => ['Sample.NFO', 'poster.jpg', 'fanart.WEBP'].includes(x.name)).map(x => x.id);
  const result = await app.inject({ method: 'DELETE', url, payload: { ids } });
  assert.deepEqual(result.json(), { removed: 3 });
  await library.pending;
  assert.equal(library.status.error, undefined);
  assert.equal(row().title, 'Sample');
  assert.equal(JSON.parse(row().metadata).poster, undefined);
  assert.equal(db.get('SELECT position FROM progress WHERE episode_id=?', episode)?.position, 42);
});
