// Run in a disposable *debug* emulator with tools/device-smoke.ps1. No actual
// repository, website, credentials, or existing app DB are used.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildApp } from './apps/server/dist/app.js';
import { parseRepository } from './apps/server/dist/sources/extensions/repository.js';
import sharp from 'sharp';
const dir = await mkdtemp(tmpdir() + '/smoke-');
const binary = name => path.join(path.dirname(process.execPath), 'lib' + name + '.so');
const file = path.join(dir, 'demo.mp4');
await mkdir(dir + '/downloads');
const { app, sources, catalog } = await buildApp({
  dataDir: dir + '/data', mediaRoot: dir + '/media', webDir: dir + '/web', downloadRoot: dir + '/downloads',
  ffprobe: binary('ffprobe'), ffmpeg: binary('ffmpeg'), vaapiDevice: '',
}, false, {
  // Replace the network boundary only. Use a real MP4, SQLite, the download queue and the player.
  async downloadTransport(url) {
    assert.equal(url, 'https://example.org/demo.mp4');
    const data = await readFile(file);
    return { url, response: Object.assign(Readable.from([data]), {
      statusCode: 200, headers: { 'content-type': 'video/mp4', 'content-length': String(data.length) },
    }) };
  },
});
try {
  const call = async (method, url, payload, headers) => {
    const response = await app.inject({ method, url, payload, headers });
    assert.ok(response.statusCode < 300, url + ': ' + response.body.slice(0, 120));
    return response.json();
  };
  const profiles = await call('GET', '/api/profiles');
  assert.equal(profiles.length, 1);
  const [profile] = profiles;
  assert.equal(profile.name, '나');
  assert.equal((await app.inject({ method: 'POST', url: '/api/profiles', payload: { name: 'extra' } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/profiles/' + profile.id })).statusCode, 404);
  assert.equal((await call('PATCH', '/api/profiles/' + profile.id, {name: 'Local'})).name, 'Local');
  const headers = { 'x-moa-profile': profile.id };
  assert.equal(profile.needsSetup, true);
  const complete = '/api/device/setup/complete';
  assert.equal((await app.inject({ method: 'POST', url: complete })).statusCode, 401);
  assert.equal((await call('GET', '/api/profiles'))[0].needsSetup, true);
  for (let i = 0; i < 2; i++) assert.deepEqual(await call('POST', complete, undefined, headers), { ok: true });
  assert.equal((await call('GET', '/api/profiles'))[0].needsSetup, false);
  const manifest = { apiVersion: 2, id: 'offline-check', name: 'Offline', version: '1.0.0',
    description: 'Local smoke', placements: ['app','detail'], permissions: ['catalog.modify','ui'],
    hooks: ['catalog.transform'], connect: [] };
  const preview = await call('POST','/api/admin/plugins/preview',{ files: [
    { name: 'manifest.json', content: JSON.stringify(manifest) }, { name: 'plugin.js',content:'void 0;' }] });
  const installed = await call('POST','/api/admin/plugins',preview);
  assert.equal(installed.enabled, true);
  assert.ok((await call('GET','/api/plugin-runtime',undefined,headers)).some(item=>item.id===manifest.id));
  console.log('plugin preview/install/enable OK');
  const source = `class DefaultExtension extends MProvider {
    getPopular(){return {list:[{name:'Sample',link:'/item'}],hasNextPage:false}}
    getDetail(){return {name:'Sample',link:'/item',chapters:[{name:'Episode 1',url:'/episode'}]}}
    getVideoList(){return [{url:'https://example.org/demo.mp4',quality:'180p'}]}
  }`;
  sources.fetchRegistry = async () => parseRepository([{id:'demo',lang:'ko',name:'Offline',
    itemType:1,sourceCodeLanguage:1,version:'1',baseUrl:'https://example.org',sourceCodeUrl:'https://example.org/demo.js'}]);
  sources.fetchCode = async () => ({ source, sha256:createHash('sha256').update(source).digest('hex') });
  const [row] = await sources.refresh('https://example.org/index.json','mangayomi-js');
  assert.ok((await sources.install(row.id)).enabled);
  const page = await sources.browse(row.id, profile.id);
  assert.equal(page.items[0].title, 'Sample');
  console.log('repository/install/QuickJS/catalog OK');
  const frame = await sharp({create:{width:64,height:64,channels:3,background:'#987612'}}).webp().toBuffer();
  assert.equal((await sharp(frame).metadata()).format, 'webp');
  console.log('sharp WASM/WebP OK');
  execFileSync(binary('ffmpeg'), ['-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=24',
    '-f','lavfi','-i','sine=frequency=440','-t','3','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart',file],
    { timeout:20000 });
  const probe = JSON.parse(execFileSync(binary('ffprobe'), ['-v','error','-show_streams','-of','json',file],
    { encoding:'utf8',timeout:8000 }));
  assert.deepEqual(probe.streams.map(row=>row.codec_name), ['h264','aac']);
  console.log('FFmpeg/ffprobe H.264 + AAC OK');
  await sources.detail(page.items[0].id);
  const episodeId = catalog.episodes(page.items[0].id, profile.id)[0].id;
  await call('PUT','/api/admin/downloads/config',{ enabled: true, quotaBytes: 2 ** 30 },headers);
  await call('POST','/api/admin/downloads',{ episodeId },headers);
  const end = Date.now() + 20000;
  let job;
  do {
    await delay(120);
    job = (await call('GET','/api/admin/downloads',undefined,headers)).jobs[0];
  } while (Date.now() < end && ['queued','resolving','downloading','finalizing'].includes(job.state));
  assert.equal(job.state, 'ready', job.error);
  await sources.configure(row.id,{ enabled: false });
  const saved = await call('POST','/api/playback',{ episodeId, location:'saved',
    capabilities:{ h264:true, hevc:false, av1:false } },headers);
  assert.ok(saved.saved);
  const response = await app.inject({ url:saved.url, method:'GET', headers:{ ...headers, range:'bytes=0-15' } });
  assert.equal(response.statusCode,206);
  assert.deepEqual(response.rawPayload,(await readFile(file)).subarray(0,16));
  console.log('download -> disabled provider -> saved MP4 range OK');
  await import('./archives-smoke.mjs');
  const version = execFileSync(binary('moaytdlp'), ['--ignore-config','--no-plugin-dirs','--version'], {
    encoding:'utf8',timeout:30000, env:{PATH:process.env.PATH,TMPDIR:tmpdir(),LD_LIBRARY_PATH:path.dirname(process.execPath),
      PYTHONHOME:path.resolve('shorts'),PYTHONUTF8:'1'} });
  assert.match(version.trim(), /^20[0-9]{2}[.]/);
  console.log('yt-dlp', version.trim());
} finally {
  await app.close();
  await rm(dir,{recursive:true,force:true});
}
