// Run in the installed debug runtime, just like device-smoke.mjs.
// Synthetic subtitles, no network or app database. ZIP contains traversal
// and symlink entries, 7z is solid LZMA2, RAR4 uses the store method.
import assert from 'node:assert/strict';
import { importSubtitles } from './apps/server/dist/subtitles/upload.js';
import { extractSubtitleBuffer } from './apps/server/dist/subtitles/korean/archive.js';

const samples = {
  zip: 'UEsDBBQAAAAIAHeVk12Aepn7CQAAAAcAAAAOAAAALi4vaWdub3JlZC5zcnTLzCtLzMlMAQBQSwMEFAAACAgAd5WTXVasbDEbAAAAJAAAABYAAABmb2xkZXIv7J6Q66eJIFswMl0uc3J0M+QyMLACIx0DAwMFXV07BaiAEUiAy9ffkQsAUEsDBBQAAAAAAAAAIQCAepn7BwAAAAcAAAAIAAAAbGluay5zcnRpbnZhbGlkUEsBAhQDFAAAAAgAd5WTXYB6mfsJAAAABwAAAA4AAAAAAAAAAAAAAIABAAAAAC4uL2lnbm9yZWQuc3J0UEsBAhQDFAAACAgAd5WTXVasbDEbAAAAJAAAABYAAAAAAAAAAAAAAIABNQAAAGZvbGRlci/snpDrp4kgWzAyXS5zcnRQSwECFAMUAAAAAAAAACEAgHqZ+wcAAAAHAAAACAAAAAAAAAAAAAAA/6GEAAAAbGluay5zcnRQSwUGAAAAAAMAAwC2AAAAsQAAAAAA',
  '7z': 'N3q8ryccAARUJ84liAAAAAAAAAAgAAAAAAAAAEJZCe7gAEkAJl0AGIKCQtIPrCmlGXC10YSggi6+DWYF5AH0Bj0wafO9SAuTYgJEAAAAAACBMweuD9Dij7yfP0dBBA9xDQYrrJ3rXE5BwXnn8zA1RJAu2rg2zs8KjUwUlYU4dzjfC+5e+Oe++kqOqdrvoWfo3EBTrApjwtss4jen3FqbbngtRX1qBhcAFwYuAQlaAAcLAQABIwMBAQVdABAAAAxuCgE7HZgRAAA=',
  rar: 'UmFyIRoHAM+QcwAADQAAAAAAAAAAtHQAgC4AJAAAACQAAAADVqxsMQFEoVcUMA4ApIEAAGNhcHRpb24gMDIuc3J0MQowMDowMDowMCwwMDAgLS0+IDAwOjAwOjAyLDAwMApNT0EKxD17AEAHAA=='
};

for (const [format, encoded] of Object.entries(samples)) {
  const name = 'test.' + format;
  const data = Buffer.from(encoded, 'base64');
  const files = await importSubtitles(name, encoded);
  assert.equal(files.length, format === '7z' ? 2 : 1);
  assert.equal(files[0].filename, format === 'rar' ? 'caption 02.srt' : '자막 [02].srt');
  assert.match(files[0].content, /MOA/);
  const selected = await extractSubtitleBuffer(data, name, { episode: 2 });
  assert.equal(selected?.exactEpisode, true);
  assert.equal(selected?.content, files[0].content);
  assert.equal(await extractSubtitleBuffer(data, name, { episode: 4 }), null);
  await assert.rejects(extractSubtitleBuffer(data, name, { episode: 2, maxZipBytes: 1 }));
  if (format === '7z') {
    const third = await extractSubtitleBuffer(data, name, { episode: 3 });
    assert.match(third.content, /Other/);
    await assert.rejects(extractSubtitleBuffer(data, name, { episode: 3, maxEntries: 1 }));
  }
  console.log('subtitle upload and episode selection OK', format);
}
await assert.rejects(importSubtitles('invalid.zip', 'YWJj'), { error: 'invalid-subtitle-archive' });
