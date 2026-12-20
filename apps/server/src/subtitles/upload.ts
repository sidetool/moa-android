import path from 'node:path';
import { ArchiveTooLarge, readArchive } from './archive-reader.js';
import { convertSubtitle, decodeSubtitleBuffer } from './korean/index.js';
import { ApiFailure } from '../util.js';

const MAX_FILE = 10 * 1024 * 1024;
const MAX_SUBTITLE = 4 * 1024 * 1024;
const subtitleName = /\.(?:srt|vtt|vvt|ass|ssa|smi|sami)$/i;

export async function importSubtitles(filename: string, data: string) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4) throw new ApiFailure(400, 'invalid-subtitle-file');
  const input = Buffer.from(data, 'base64');
  if (input.length > MAX_FILE) throw new ApiFailure(413, 'subtitle-file-too-large');
  const convert = (name: string, content: Buffer) => {
    if (content.length > MAX_SUBTITLE) throw new ApiFailure(413, 'subtitle-file-too-large');
    try { return { filename: path.posix.basename(name.replace(/\\/g, '/')), ...convertSubtitle(decodeSubtitleBuffer(content)) }; }
    catch { throw new ApiFailure(400, 'invalid-subtitle-file'); }
  };
  if (subtitleName.test(filename)) return [convert(filename, input)];
  if (!/\.(?:zip|7z|rar)$/i.test(filename)) throw new ApiFailure(400, 'unsupported-subtitle-file');
  try {
    const files = await readArchive(input, {}, entries => {
      const names = new Set<string>();
      const selected = [];
      let total = 0;
      for (const entry of entries) {
        if (!subtitleName.test(entry.name) || names.has(entry.name)) continue;
        names.add(entry.name);
        total += entry.size;
        if (names.size > 32 || entry.size > MAX_SUBTITLE || total > 16 * 1024 * 1024) throw new ArchiveTooLarge();
        selected.push(entry);
      }
      return selected;
    });
    if (!files.length) throw new ApiFailure(400, 'subtitle-archive-empty');
    return files.map(file => convert(file.name, file.content));
  } catch (error) {
    if (error instanceof ApiFailure) throw error;
    if (error instanceof ArchiveTooLarge) throw new ApiFailure(413, 'subtitle-archive-too-large');
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new ApiFailure(503, 'subtitle-archive-unavailable');
    throw new ApiFailure(400, 'invalid-subtitle-archive');
  }
}
