import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PlaybackSession } from '@moa/shared';
import { object, params, profile, string } from '../http.js';
import { subtitleDocument } from '../translation/subtitle.js';
import { ApiFailure } from '../util.js';
import { castRoot, lanPair, listenCast } from './cast-relay.js';

type Caption = { content: string; format: 'ass' | 'vtt'; offset?: number; label: string; lang?: string };
type Identity = { sessionId: string; token: string };
type Grant = Identity & {
  profile: string; expiresAt: number; cookie: string; opening?: boolean;
  subtitle?: { content: string; label: string; lang?: string };
  close?: () => void;
};
type Session = (id: string, profile: string, touch: boolean) => PlaybackSession;
const heartbeatTtl = 100_000;
const timestamp = (seconds: number) => {
  const ms = Math.max(0, Math.round(seconds * 1000));
  return [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
    .map(value => String(value).padStart(2, '0')).join(':') + '.' + String(ms % 1000).padStart(3, '0');
};

export function castSubtitle({ content, format, offset = 0 }: Caption) {
  return 'WEBVTT\n\n' + subtitleDocument(content, format).lines
    .filter(line => line.end + offset > 0)
    .map(line => timestamp(line.start + offset) + ' --> ' + timestamp(line.end + offset) + '\n'
      + line.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '\n').join('\n');
}

const identity = { sessionId: string, token: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' } };
const control = object(identity, ['sessionId', 'token']);
const captionSchema = object({
  content: { type: 'string', maxLength: 1024 * 1024 }, format: { enum: ['ass', 'vtt'] },
  offset: { type: 'number', minimum: -600, maximum: 600 }, label: string, lang: { type: 'string', maxLength: 32 },
}, ['content', 'format', 'label']);

/** Registered only on the authenticated loopback app. WebView can prepare a
 * grant, but only the native chooser can bind it to a receiver and renew it. */
export function registerAndroidCast(app: FastifyInstance, key: string, session: Session, network = lanPair, now = Date.now) {
  let pending: Grant | undefined, active: Grant | undefined;
  const revoke = (grant: Grant) => {
    if (pending === grant) pending = undefined;
    if (active === grant) active = undefined;
    grant.close?.();
  };
  const valid = (grant: Grant) => {
    if (grant.expiresAt <= now()) return false;
    try { session(grant.sessionId, grant.profile, false); return true; }
    catch { return false; }
  };
  const expire = () => {
    if (pending && !valid(pending)) revoke(pending);
    if (active && !valid(active)) revoke(active);
  };
  let timer: NodeJS.Timeout | undefined;
  const monitor = () => {
    expire();
    timer = pending || active ? setTimeout(monitor, 2_000).unref() : undefined;
  };
  app.addHook('preClose', async () => {
    clearTimeout(timer);
    if (pending) revoke(pending);
    if (active) revoke(active);
  });
  app.addHook('onResponse', async (req, reply) => {
    if (req.method === 'DELETE' && req.routeOptions.url === '/api/playback/:sessionId' && reply.statusCode === 204) expire();
  });
  const native = async (req: FastifyRequest) => {
    if (req.headers['x-moa-cast'] !== key) throw new ApiFailure(403, 'private-device');
    expire();
  };
  const matches = (grant: Grant | undefined, input: Identity): grant is Grant =>
    !!grant && grant.sessionId === input.sessionId && grant.token === input.token;

  app.post('/api/playback/:sessionId/cast', {
    bodyLimit: 2 * 1024 * 1024, schema: { body: object({ subtitle: captionSchema }) }
  }, async (req, reply) => {
    const { sessionId } = params(req), owner = profile(req);
    const media = session(sessionId, owner, true);
    castRoot(sessionId, media.url);
    const { subtitle } = req.body as { subtitle?: Caption };
    const token = randomBytes(32).toString('base64url'), expiresAt = now() + 120_000;
    const unlock = /(?:^|;\s*)(moa_profile_unlock=[\w-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    pending = {
      sessionId, profile: owner, token, expiresAt, cookie: 'moa_device=' + key + (unlock ? '; ' + unlock : ''),
      subtitle: subtitle && { content: castSubtitle(subtitle), label: subtitle.label, lang: subtitle.lang }
    };
    timer ??= setTimeout(monitor, 2_000).unref();
    return reply.header('Cache-Control', 'no-store').send({ token, expiresAt });
  });
  app.delete('/api/playback/:sessionId/cast/:token', async (req, reply) => {
    const { token, sessionId } = params(req);
    for (const grant of [pending, active]) if (grant?.token === token) {
      if (grant.profile !== profile(req) || grant.sessionId !== sessionId) throw new ApiFailure(403, 'session-forbidden');
      revoke(grant);
    }
    return reply.code(204).send();
  });

  app.post('/android/cast/open', {
    onRequest: native, schema: { body: object({ ...identity, host: string, receiver: string }, ['sessionId', 'token', 'host', 'receiver']) }
  }, async (req, reply) => {
    const input = req.body as Identity & { host: string; receiver: string }, grant = pending;
    if (!matches(grant, input) || grant.opening || !valid(grant)) throw new ApiFailure(404, 'cast-expired');
    if (!network(input.host, input.receiver)) throw new ApiFailure(400, 'cast-network');
    const address = app.server.address();
    if (!address || typeof address === 'string' || address.address !== '127.0.0.1') throw new ApiFailure(503, 'cast-unavailable');
    const media = session(grant.sessionId, grant.profile, true);
    const root = castRoot(grant.sessionId, media.url);
    grant.opening = true;
    let relay: Awaited<ReturnType<typeof listenCast>>;
    try {
      relay = await listenCast({
        host: input.host, receiver: input.receiver, port: address.port, cookie: grant.cookie,
        sessionId: grant.sessionId, token: grant.token, root, caption: grant.subtitle?.content,
        valid: () => grant === active && valid(grant)
      });
    } catch {
      revoke(grant);
      throw new ApiFailure(503, 'cast-network');
    }
    if (pending !== grant || !valid(grant)) {
      relay.close();
      throw new ApiFailure(404, 'cast-expired');
    }
    if (active) revoke(active);
    pending = undefined;
    active = grant;
    active.close = relay.close;
    active.expiresAt = now() + heartbeatTtl;
    return reply.header('Cache-Control', 'no-store').send({
      url: relay.base + root, mime: media.mime, live: Boolean(media.live), duration: media.duration,
      hlsSegmentFormat: root === 'index.m3u8' ? 'fmp4' : undefined,
      subtitle: grant.subtitle && { url: relay.base + 'captions.vtt', label: grant.subtitle.label, lang: grant.subtitle.lang }
    });
  });
  app.post('/android/cast/heartbeat', { onRequest: native, schema: { body: control } }, async (req, reply) => {
    if (!matches(active, req.body as Identity) || !valid(active)) throw new ApiFailure(404, 'cast-expired');
    session(active.sessionId, active.profile, true);
    active.expiresAt = now() + heartbeatTtl;
    return reply.code(204).send();
  });
  app.post('/android/cast/close', { onRequest: native, schema: { body: control } }, async (req, reply) => {
    for (const grant of [pending, active]) if (matches(grant, req.body as Identity)) revoke(grant);
    return reply.code(204).send();
  });
}
