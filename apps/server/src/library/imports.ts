import { randomUUID } from 'node:crypto';
import { lstat, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { object, typeQuery } from '../http.js';
import type { Playback } from '../playback/service.js';
import { ApiFailure, contained, hash, safePath } from '../util.js';
import { VIDEO_EXTENSIONS, SUBTITLE_EXTENSIONS } from './filename.js';
import type { Library } from './service.js';

type Copy = { id: string; name: string; bytes: number };
type Import = { directory: string; type: string; label: string };

async function listCopies(root: string): Promise<Copy[]> {
  const files: Copy[] = [];
  async function walk(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { await walk(file); continue; }
      const ext = path.extname(entry.name).toLowerCase();
      // Keep sidecars manageable even after their video copy has been removed.
      const metadata = ext === '.nfo' || /^(poster|folder|fanart)\.(jpg|jpeg|png|webp)$/i.test(entry.name);
      if (!entry.isFile() || (!VIDEO_EXTENSIONS.has(ext) && !SUBTITLE_EXTENSIONS.has(ext) && !metadata)) continue;
      const name = path.relative(root, file);
      const info = await lstat(file);
      const id = hash(JSON.stringify([name, info.ino, info.size, info.mtimeMs]));
      files.push({ id, name, bytes: info.size });
    }
  }
  await walk(root);
  return files.sort((a,b) => a.name.localeCompare(b.name, 'ko', { numeric: true }));
}

/** The Android picker owns access to originals. Only completed private copies
 * are visible here. No document URI or client-supplied path is used for deletion. */
export function registerImportedFiles(app: FastifyInstance, library: Library, playback: Playback, key: string) {
  const root = library.config.mediaRoot;
  const db = library.db;
  app.post('/android/import', { schema: { body: object({
    directory: { type: 'string', minLength: 1, maxLength: 255 }, type: typeQuery,
    label: { type: 'string', minLength: 1, maxLength: 255 },
  }, ['directory', 'type', 'label']) } }, async (req, reply) => {
    if (req.headers['x-moa-import'] !== key) return reply.code(403).send();
    const { directory, type, label } = req.body as Import;
    if (path.basename(directory) !== directory || ['.', '..'].includes(directory)) throw new ApiFailure(400, 'invalid-folder');
    await library.pending;
    const dir = await safePath(root, directory, true);
    if (!library.folders().some(row => contained(row.path, dir) || contained(dir, row.path))) {
      db.run('INSERT INTO folders(id,path,type,label) VALUES(?,?,?,?)', randomUUID(), dir, type, label);
    }
    return library.start();
  });
  app.get('/api/library/imports', async (_req, reply) =>
    reply.header('Cache-Control', 'no-store').send(await listCopies(root)));
  app.delete('/api/library/imports', { schema: { body: object({
    ids: { type: 'array', uniqueItems: true, minItems: 1, maxItems: 256,
      items: { type: 'string', pattern: '^[a-f0-9]{32}$' } },
  }, ['ids']) } }, async req => {
    await library.pending;
    const requested = new Set((req.body as { ids: string[] }).ids);
    const files = (await listCopies(root)).filter(row => requested.has(row.id));
    if (files.length !== requested.size) throw new ApiFailure(409, 'import-changed');
    const paths = new Set(await Promise.all(files.map(row => safePath(root, row.name))));
    for (const session of playback.sessions.values()) {
      if (paths.has(session.file) || Array.from(session.subtitleSources.values()).some(t => paths.has(t.file)))
        throw new ApiFailure(409, 'import-in-use');
    }
    let removed = 0;
    try {
      for (const file of paths) { await unlink(file); removed++; }
    } finally {
      if (removed) { await library.pending; library.start(); }
    }
    return { removed };
  });
}
