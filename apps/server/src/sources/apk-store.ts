import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ApiFailure } from '../util.js';
import { AndroidApk } from './apk-android.js';
import { descriptors, type ApkEntry } from './apk-repository.js';

interface Installation {
  id: string;
  digest: string;
  metadata: { pkg: string; code: number; version: string; entry: string; signers: string[] };
  state: string;
}
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const hex = /^[a-f0-9]{64}$/;

async function replace(path: string, data: string | Buffer, mode: number) {
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, data, { mode, flag: 'wx' });
    await rename(temp, path);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

function checkUpdate(entry: ApkEntry, candidate: Installation, old?: Installation) {
  const { pkg, code, version, signers, entry: main } = candidate.metadata;
  if (pkg !== entry.package.pkg || code !== entry.package.code || version !== entry.package.version
    || typeof main !== 'string' || !main || !Array.isArray(signers) || !signers.length || signers.some(s => !hex.test(s)))
    throw new ApiFailure(502, 'apk_manifest_mismatch');
  if (!old) return;
  if (old.metadata.signers.join(',') !== signers.join(',')) throw new ApiFailure(409, 'apk_signer_mismatch');
  if (old.metadata.code > code || (old.metadata.code === code && old.digest !== candidate.digest))
    throw new ApiFailure(409, 'apk_version_conflict');
}

/** SourceService serializes all operations by repository + package, including multi-source factories. */
export class ApkStore {
  constructor(private readonly host: AndroidApk) {}

  private path(id: string, digest?: string) {
    if (!this.host.configured) throw new ApiFailure(503, 'apk-bridge-unavailable');
    if (!hex.test(id) || (digest !== undefined && !hex.test(digest))) throw new ApiFailure(400, 'apk_package_invalid');
    return join(this.host.directory, digest ? id + '-' + digest + '.apk' : id + '.json');
  }

  private async read(id: string): Promise<Installation | undefined> {
    let raw;
    try { raw = await readFile(this.path(id), 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    const record = JSON.parse(raw);
    if (record?.id !== id || !hex.test(record.digest) || typeof record.state !== 'string' || !record.metadata?.entry)
      throw new ApiFailure(409, 'apk_installation_invalid');
    return record;
  }

  private save(record: Installation) {
    return replace(this.path(record.id), JSON.stringify(record), 0o600);
  }

  private async invoke(record: Installation, method: string, params: Record<string, unknown>, signal: AbortSignal, proxy?: string) {
    const { id, digest, state, metadata } = record;
    const reply = await this.host.rpc({ op: 'invoke', id, digest }, signal, { method, entry: metadata.entry, params, state }, proxy);
    if (!Object.hasOwn(reply, 'result') || typeof reply.state !== 'string' || Buffer.byteLength(reply.state) > 1024 * 1024)
      throw new ApiFailure(502, 'apk_invalid_response');
    // Keep 64-bit values intact by storing the original JSON, independent of JS number precision.
    const parsed = JSON.parse(reply.state);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new ApiFailure(502, 'apk_invalid_response');
    record.state = reply.state;
    return reply.result;
  }

  async install(entry: ApkEntry, repository: string, bytes: Buffer, signal: AbortSignal) {
    const id = sha256(JSON.stringify([repository, entry.package.pkg]));
    const old = await this.read(id);
    const digest = sha256(bytes);
    const path = this.path(id, digest);
    await replace(path, bytes, 0o400);
    try {
      const metadata = await this.host.rpc({ op: 'inspect', id, digest }, signal);
      const candidate = { id, digest, metadata, state: old?.state ?? '{}' };
      // Pin before running even the constructor of an update or handing it saved settings.
      checkUpdate(entry, candidate, old);
      const sources = descriptors(await this.invoke(candidate, 'describe', {}, signal));
      if (!sources.some(s => s.id === entry.id) && sources.filter(s => s.name === entry.name && s.lang === entry.lang).length !== 1)
        throw new ApiFailure(502, 'apk-source-missing');
      signal.throwIfAborted();
      await this.save(candidate);
      if (old && old.digest !== digest) await unlink(this.path(id, old.digest)).catch(() => {});
      return { id, digest, metadata, sources };
    } catch (error) {
      if (old?.digest !== digest) await unlink(path).catch(() => {});
      throw error;
    }
  }

  async run(id: string, method: string, params: Record<string, unknown>, signal: AbortSignal, proxy?: string) {
    const record = await this.read(id);
    if (!record) throw new ApiFailure(409, 'apk-installation-missing');
    const old = record.state;
    const result = await this.invoke(record, method, params, signal, proxy);
    if (old !== record.state) await this.save(record);
    return result;
  }

  async remove(id: string) {
    const path = this.path(id);
    // Also discard this package's unfinished writes left by a killed app.
    const file = new RegExp('^' + id + '(?:\\.json|-[a-f0-9]{64}\\.apk)(?:\\.[a-f0-9-]{36}\\.tmp)?$');
    for (const name of await readdir(this.host.directory)) {
      const target = join(this.host.directory, name);
      if (target !== path && file.test(name)) await unlink(target);
    }
    try { await unlink(path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}
