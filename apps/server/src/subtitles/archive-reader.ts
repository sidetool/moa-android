import { execFile } from 'node:child_process';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import iconv from 'iconv-lite';

const run = promisify(execFile);
const decoder = join(dirname(process.execPath), 'libmoaarchive.so');
const utf8 = new TextDecoder('utf-8', { fatal: true });
let activeArchives = 0;

export function decodeArchivePath(raw: Buffer): string {
  try { return utf8.decode(raw); }
  catch { return iconv.decode(raw, 'cp949'); }
}

export function safeZipPath(name: string): boolean {
  const normalized = name.replace(/\\/g, '/');
  return !!name && !/[\x00-\x1f]/.test(name) && !/^(?:\/|[A-Za-z]:)/.test(normalized) &&
    !normalized.split('/').includes('..') && !normalized.startsWith('__MACOSX/');
}

export class ArchiveTooLarge extends Error {
  constructor() { super('Archive exceeds entry or expansion limit'); }
}

interface Member { index: number; name: string; size: number }
interface Limits { maxEntries?: number; maxZipBytes?: number; signal?: AbortSignal }

function members(list: Buffer, limits: Limits) {
  const files: Member[] = [];
  let count = 0, total = 0;
  for (let offset = 0; offset < list.length;) {
    const size = list.readUInt32LE(offset), len = list.readUInt32LE(offset + 4);
    offset += 8;
    total += size;
    if (++count > (limits.maxEntries ?? 300) || total > (limits.maxZipBytes ?? 40 * 1024 * 1024)) throw new ArchiveTooLarge();
    if (offset + len > list.length) throw new Error('Truncated archive listing');
    const raw = list.subarray(offset, offset + len);
    offset += len;
    const name = decodeArchivePath(raw);
    if (safeZipPath(name)) files.push({ index: count, name, size });
  }
  return files;
}

/** Pass the same immutable input to both runs. No temporary files or path arguments. */
export async function readArchive<T extends Member>(input: Buffer, limits: Limits, select: (files: Member[]) => T[]) {
  limits.signal?.throwIfAborted();
  if (activeArchives >= 2) throw new Error('Archive decoder busy');
  const deadline = AbortSignal.timeout(15000);
  const signal = limits.signal ? AbortSignal.any([deadline, limits.signal]) : deadline;
  const decode = async (indices: string[], maxBuffer: number) => {
    signal.throwIfAborted();
    const result = run(decoder, [String(input.length), ...indices], {
      signal, timeout: 8000, killSignal: 'SIGKILL', encoding: 'buffer', maxBuffer, env: {}
    });
    // An early decoder exit can close stdin. Prefer its exit code to EPIPE.
    const stdin = result.child.stdin;
    const writing = stdin ? pipeline([input], stdin).catch(error => error) : undefined;
    const { stdout } = await result;
    const error = await writing;
    if (error) throw error;
    return stdout;
  };
  activeArchives++;
  try {
    const chosen = select(members(await decode([], 2 * 1024 * 1024), limits));
    if (!chosen.length) return [];
    chosen.sort((a, b) => a.index - b.index);
    const total = chosen.reduce((sum, file) => sum + file.size, 0);
    const bytes = await decode(chosen.map(file => String(file.index)), Math.max(total, 1));
    if (bytes.length !== total) throw new Error('Archive member size mismatch');
    let offset = 0;
    return chosen.map(file => {
      const content = bytes.subarray(offset, offset + file.size);
      offset += file.size;
      return { ...file, content };
    });
  } catch (error) {
    const code = (error as { code?: string | number }).code;
    if (code === 2 || code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new ArchiveTooLarge();
    throw error;
  } finally { activeArchives--; }
}
