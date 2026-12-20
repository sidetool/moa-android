import { once } from 'node:events';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildApp } from './app.js';
import { registerImportedFiles } from './library/imports.js';

const home = process.env.MOA_ANDROID_ROOT;
const key = process.env.MOA_ANDROID_KEY;
if (!home || !path.isAbsolute(home) || !key || !/^[0-9a-f]{64}$/.test(key)) throw Error('missing-android-config');
// The parent starts Node before WebView finishes initializing. Match its one-byte
// capabilities message before opening the API or sharing this pipe with the browser.
if (process.env.MOA_ANDROID_BROWSER === 'pending') {
  const [flag] = await once(process.stdin, 'data');
  process.stdin.pause();
  if (!Buffer.isBuffer(flag) || flag.length !== 1 || flag[0] > 1) throw Error('invalid-browser-capability');
  process.env.MOA_ANDROID_BROWSER = String(flag[0]);
}
// Android may give Java /data/user/0 while realpath returns /data/data.
// Every path written to SQLite and every subsequent containment check must agree.
const root = await realpath(home);
const mediaRoot = path.join(root, 'media'), downloadRoot = path.join(root, 'downloads');
const imported = path.join(mediaRoot, 'imported');
for (const dir of [imported, downloadRoot]) await mkdir(dir, { recursive: true });

const { app, library, downloads, playback } = await buildApp({
  dataDir: path.join(root, 'data'), mediaRoot, downloadRoot, webDir: path.resolve('web'),
  webFiles: new Set<string>(JSON.parse(await readFile('web-files.json', 'utf8'))),
  maxTranscodes: 1, vaapiDevice: '',
}, false);
downloads.onActivity = busy => console.log('MOA_TRANSFER ' + Number(busy));
registerImportedFiles(app, library, playback, key);

// Preserve the PWA origin (Web Storage, WebView permissions) across launches.
// A previous port can be taken by another app. Never open it until our own bind succeeds.
const savedPort = path.join(root, 'port');
const preferred = Number(await readFile(savedPort, 'utf8').catch(() => ''));
const host = '127.0.0.1';
const port = Number.isInteger(preferred) && preferred > 1024 && preferred <= 65535 ? preferred : 0;
try { await app.listen({ host, port }); }
catch (error) {
  if (!port || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
  await app.listen({ host, port: 0 });
}
const address = app.server.address();
if (!address || typeof address === 'string') throw Error('missing-runtime-address');
await writeFile(savedPort, String(address.port), { mode: 0o600 });
console.log('MOA_READY ' + address.port);
process.stdin.resume();
process.stdin.on('end', () => void app.close().finally(() => process.exit(0)));
