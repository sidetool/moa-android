import { createConnection, type Socket } from 'node:net';
import { isAbsolute } from 'node:path';
import { ApiFailure } from '../util.js';
import { compatibilityHttp } from './extensions/http.js';

// Capture once at server startup, before child processes are spawned.
const token = process.env.MOA_ANDROID_APK_SECRET || '';
delete process.env.MOA_ANDROID_APK_SECRET;
const MiB = 1024 * 1024;
const errors = new Set(['apk_signature_or_manifest_invalid', 'apk_request_timeout', 'apk_network_failed',
  'apk_android_feature_unsupported', 'apk_request_failed']);

function frame(value: unknown, max = 8 * MiB) {
  const body = Buffer.from(JSON.stringify(value));
  if (!body.length || body.length > max) throw new ApiFailure(502, 'apk_request_limit');
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length);
  return Buffer.concat([size, body]);
}

// Read one bounded length-prefixed message at a time. Never trust a child to send a terminator.
async function* messages(socket: Socket) {
  const size = Buffer.alloc(4);
  let target = size, offset = 0;
  for await (const chunk of socket as AsyncIterable<Buffer>) {
    for (let start = 0; start < chunk.length;) {
      const n = chunk.copy(target, offset, start, start + target.length - offset);
      start += n;
      offset += n;
      if (offset !== target.length) continue;
      offset = 0;
      if (target === size) {
        const length = size.readUInt32BE();
        if (length < 2 || length > 8 * MiB) throw new ApiFailure(502, 'apk_response_limit');
        target = Buffer.alloc(length);
      } else {
        const value = JSON.parse(target.toString('utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiFailure(502, 'apk_invalid_response');
        target = size;
        yield value;
      }
    }
  }
}

type Invocation = { method: string; entry: string; params: Record<string, unknown>; state: unknown };
type Command = { op: 'status' } | { op: 'inspect' | 'invoke'; id: string; digest: string };

/** Only this broker can make requests for the isolated process. It receives no app cookies or private origins. */
async function http(request: any, signal: AbortSignal, proxy?: string) {
  if (!request || typeof request.url !== 'string' || !['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'].includes(request.method)
    || (request.body !== undefined && typeof request.body !== 'string')) throw new Error('invalid_request');
  const { url, method, headers, body } = request;
  const response = await compatibilityHttp({ url, method, headers, body }, signal, [], 4 * MiB, proxy, false);
  const fields = { ...response.headers };
  // compatibilityHttp returns decompressed bytes.
  delete fields['content-encoding'];
  delete fields['transfer-encoding'];
  fields['content-length'] = String(response.bytes.length);
  return { statusCode: response.statusCode, headers: fields, data: response.bytes.toString('base64') };
}

export class AndroidApk {
  readonly #secret: string;
  constructor(
    private readonly port = Number(process.env.MOA_ANDROID_APK_PORT),
    secret = token,
    readonly directory = process.env.MOA_ANDROID_APK_DIR || '',
  ) { this.#secret = secret; }

  get configured() {
    return Number.isInteger(this.port) && this.port > 0 && this.port <= 65535 &&
      /^[a-f0-9]{64}$/.test(this.#secret) && isAbsolute(this.directory);
  }

  async rpc(command: Command, signal: AbortSignal, request?: Invocation, proxy?: string) {
    if (!this.configured) throw new ApiFailure(503, 'apk-bridge-unavailable');
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(70_000)]);
    deadline.throwIfAborted();
    const socket = createConnection({ host: '127.0.0.1', port: this.port, signal: deadline });
    try {
      socket.write(this.#secret, 'ascii');
      socket.write(frame(command, 2048));
      if (request) socket.write(frame(request, 3 * MiB));
      let count = 0, remaining = 48 * MiB;
      for await (const message of messages(socket)) {
        if (message.error) throw new ApiFailure(502, errors.has(message.error) ? message.error : 'apk_request_failed');
        if (command.op !== 'invoke' || !Object.hasOwn(message, 'http')) return message;
        if (!request || !['filters', 'list', 'detail', 'videos'].includes(request.method) || ++count > 64)
          throw new ApiFailure(502, 'apk_network_denied');
        const response = await http(message.http, deadline, proxy).catch(() => ({ error: 'apk_network_failed' }));
        const reply = frame(response);
        remaining -= reply.length;
        if (remaining < 0) throw new ApiFailure(502, 'apk_response_limit');
        socket.write(reply);
      }
      throw new ApiFailure(502, 'apk_worker_unavailable');
    } catch (error) {
      if (error instanceof ApiFailure) throw error;
      throw new ApiFailure(502, deadline.aborted ? 'apk_request_timeout' : 'apk_worker_unavailable');
    } finally {
      socket.destroy();
    }
  }
}
