import { once } from 'node:events';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import { isIPv4 } from 'node:net';
import { pipeline } from 'node:stream/promises';
import { ApiFailure } from '../util.js';
import { rewritePlaylist } from './preview-tracks.js';

const localAddress = (ip: string) => isIPv4(ip) && /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.|169\.254\.)/.test(ip);
export const lanPair = (host: string, receiver: string) => host !== receiver && localAddress(host) && localAddress(receiver);
const remoteAsset = /^remote\/[A-Za-z0-9_-]{32}$/;
const localSegment = /^(?:init\.mp4|seg-\d{1,7}\.m4s)$/;
const hls = 'application/vnd.apple.mpegurl';

export function castRoot(sessionId: string, url: string) {
  const prefix = '/api/playback/' + sessionId + '/';
  const asset = url.slice(prefix.length);
  if (!/^[\w-]+$/.test(sessionId) || !url.startsWith(prefix) ||
      (asset !== 'original' && asset !== 'index.m3u8' && !remoteAsset.test(asset)))
    throw new ApiFailure(422, 'cast-unavailable');
  return asset;
}

interface Relay {
  host: string; receiver: string; port: number; cookie: string;
  token: string; sessionId: string; root: string; caption?: string;
  valid: () => boolean;
}

// The playlist received here has already been resolved by the playback proxy.
// Publish only children of this exact stream. A session can also contain
// unselected subtitle tracks, previews and other assets that must stay private.
function playlist(body: string, base: string, prefix: string, remote: boolean, allowed: Set<string>) {
  const children = new Set<string>();
  const filtered = body.split(/\r?\n/).map(line => {
    if (!line.startsWith('#')) return line;
    if (!line.startsWith('#EXT') || /^#EXT-X-(?:IMAGE-STREAM-INF|I-FRAME-STREAM-INF|SESSION-DATA|CONTENT-STEERING|DATERANGE):/.test(line)) return '';
    if (line.startsWith('#EXTINF:')) return line.replace(/,.*/, ',');
    if (/\bURI\s*=/i.test(line.replace(/\bURI="[^"]+"/g, ''))) throw Error('invalid-cast-uri');
    return line;
  }).join('\n');
  const result = rewritePlaylist(filtered, base, target => {
    if (!target.startsWith(base)) throw Error('invalid-cast-origin');
    const asset = target.slice(base.length);
    if (!(remote ? remoteAsset : localSegment).test(asset)) throw Error('invalid-cast-asset');
    children.add(asset);
    return prefix + asset;
  });
  if (/\/\/|\\|\/api\/playback\/|[\r\0]/.test(result)) throw Error('invalid-cast-playlist');
  for (const asset of children) allowed.add(asset);
  return result;
}

function fail(res: ServerResponse, code: number) {
  if (res.destroyed) return;
  if (res.headersSent) res.destroy();
  else res.writeHead(code, { 'Cache-Control': 'no-store' }).end();
}

function sendText(res: ServerResponse, type: string, body: string) {
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) }).end(body);
}

async function forward(relay: Relay, req: IncomingMessage, res: ServerResponse, asset: string, prefix: string, allowed: Set<string>) {
  const range = req.headers.range;
  if (range !== undefined && !/^bytes=(?:\d{1,16}-\d{0,16}|-\d{1,16})$/.test(range)) return fail(res, 416);
  const path = '/api/playback/' + relay.sessionId + '/';
  // Never follow redirects, copy receiver cookies, or derive the target from Host.
  // GET lets us calculate the rewritten Content-Length for manifest HEAD requests.
  const upstream = request({
    hostname: '127.0.0.1', port: relay.port, path: path + asset, agent: false,
    headers: { Cookie: relay.cookie, ...(range && { Range: range }) }
  });
  res.once('close', () => upstream.destroy());
  upstream.setTimeout(65_000, () => upstream.destroy(Error('cast-timeout')));
  try {
    // Keep the error listener even after the response begins. An idle timeout
    // or early disconnect can destroy the socket while the body is streaming.
    const source = await new Promise<IncomingMessage>((resolve, reject) => {
      upstream.once('error', reject);
      upstream.once('response', resolve);
      upstream.end();
    });
    const status = source.statusCode, headers = source.headers;
    const contentRange = headers['content-range'];
    if (contentRange && /^bytes (?:\d+-\d+|\*)\/(?:\d+|\*)$/.test(contentRange)) res.setHeader('Content-Range', contentRange);
    if (status !== 200 && status !== 206) return fail(res, status === 416 ? 416 : 502);
    const type = headers['content-type']?.split(';')[0] || '';
    if (/mpegurl/i.test(type)) {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of source) {
        if ((size += chunk.length) > 8 * 1024 * 1024) throw Error('cast-playlist-limit');
        chunks.push(chunk);
      }
      const body = playlist(Buffer.concat(chunks).toString('utf8'), 'http://moa.local' + path, prefix, remoteAsset.test(asset), allowed);
      return sendText(res, hls, body);
    }
    if (headers['accept-ranges'] === 'bytes') res.setHeader('Accept-Ranges', 'bytes');
    if (headers['content-length']) res.setHeader('Content-Length', headers['content-length']);
    res.setHeader('Content-Type', /^(?:audio|video|image)\/[\w.+-]+$/i.test(type) ? type : 'application/octet-stream');
    res.statusCode = status;
    if (req.method === 'HEAD') res.end();
    else await pipeline(source, res);
  } finally { upstream.destroy(); }
}

export async function listenCast(relay: Relay) {
  const prefix = '/cast/' + relay.token + '/';
  const allowed = new Set([relay.root]);
  const server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, (req, res) => {
    const url = req.url || '';
    const asset = url.slice(prefix.length);
    const caption = asset === 'captions.vtt' && relay.caption;
    if (req.socket.remoteAddress !== relay.receiver || req.headers.host !== relay.host + ':' + req.socket.localPort ||
        !url.startsWith(prefix) || (!caption && !allowed.has(asset)) || !relay.valid()) return fail(res, 404);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method || '')) return fail(res, 405);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    if (caption) return sendText(res, 'text/vtt; charset=utf-8', caption);
    void forward(relay, req, res, asset, prefix, allowed).catch(() => fail(res, 502));
  });
  server.maxConnections = 24;
  server.on('connection', socket => {
    if (socket.remoteAddress !== relay.receiver || socket.localAddress !== relay.host) socket.destroy();
  });
  const close = () => { server.close(); server.closeAllConnections(); };
  // On Android, enumerating interfaces via netlink can be restricted. Bind to
  // the exact Wi-Fi address supplied by native code and verify the actual bind.
  server.listen({ host: relay.host, port: 0, exclusive: true });
  await once(server, 'listening');
  server.on('error', close);
  const address = server.address();
  if (!address || typeof address === 'string' || address.address !== relay.host) {
    close();
    throw Error('cast-bind-failed');
  }
  return { base: 'http://' + address.address + ':' + address.port + prefix, close };
}
