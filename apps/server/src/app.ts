import fastifyStatic from '@fastify/static';
import { randomUUID } from 'node:crypto';
import { ACCOUNT_PERMISSIONS } from '@moa/shared';
import Fastify from 'fastify';
import { access, rm } from 'node:fs/promises';
import path from 'node:path';
import { Franchises } from './catalog/franchise.js';
import { registerCatalogRoutes } from './catalog/routes.js';
import { Catalog } from './catalog/service.js';
import { TitleGroups } from './catalog/title-groups.js';
import { config as makeConfig, type Config } from './config.js';
import { Store } from './db.js';
import { registerDownloadRoutes } from './downloads/routes.js';
import { Downloads } from './downloads/service.js';
import { params, requestDevice } from './http.js';
import { registerLibraryRoutes } from './library/routes.js';
import { Library } from './library/service.js';
import { AniListClient } from './metadata/anilist-client.js';
import { ImageCache } from './metadata/image-cache.js';
import { registerMetadataRoutes } from './metadata/routes.js';
import { Tmdb } from './metadata/tmdb.js';
import { YouTubeTrailers } from './metadata/youtube-trailers.js';
import { registerNetworkRoutes } from './network/routes.js';
import { registerAndroidCast } from './playback/casting.js';
import { Enrichment, type EnrichmentOptions } from './playback/enrichment.js';
import { GeneralMarkers } from './playback/general-markers.js';
import { RemotePlayback } from './playback/remote.js';
import { registerPlaybackRoutes } from './playback/routes.js';
import { Playback } from './playback/service.js';
import { PluginBoxOffice, type BoxOfficeOptions } from './plugins/boxoffice.js';
import { PluginDiscovery } from './plugins/discovery.js';
import { PluginNews } from './plugins/news.js';
import { PluginPeople } from './plugins/people.js';
import { PluginReviews, type ReviewOptions } from './plugins/reviews.js';
import { PluginSchedule, type ScheduleOptions } from './plugins/schedule.js';
import { registerWebsitePlugins } from './plugins/service.js';
import { AniListRecommendations } from './profiles/anilist-recommendations.js';
import { ProfilePins } from './profiles/pin.js';
import { Recommendations } from './profiles/recommendations.js';
import { registerProfileRoutes } from './profiles/routes.js';
import { registerSettingsRoutes } from './profiles/settings.js';
import { NativeShorts, ytDlpExtractor } from './shorts/native.js';
import { registerShortsRoutes } from './shorts/routes.js';
import { Shorts } from './shorts/service.js';
import { searchKoreanTrailer } from './shorts/korean-trailer.js';
import { registerSourceRoutes } from './sources/routes.js';
import { Sources } from './sources/service.js';
import { SubtitleLibrary } from './subtitles/library.js';
import { OnlineSubtitles, type OnlineClient } from './subtitles/online.js';
import { registerSubtitleRoutes } from './subtitles/routes.js';
import { TranslationClient } from './translation/client.js';
import { Jimaku } from './translation/jimaku.js';
import { registerTranslationRoutes } from './translation/routes.js';
import { Translations } from './translation/service.js';
import { ApiFailure } from './util.js';

export async function buildApp(overrides: Partial<Config> = {}, logger = true, services: EnrichmentOptions & { reviews?: ReviewOptions; boxoffice?:BoxOfficeOptions; schedule?:ScheduleOptions; downloadTransport?: typeof import('./sources/extensions/index.js').publicStream; generalMarkerFetch?:typeof fetch; store?: Store; subtitleClient?: OnlineClient; translationFetch?: typeof fetch; jimakuFetch?: typeof fetch; youtube?: { apiKey?: string; fetch?: typeof fetch }; tmdb?: { token?: string; key?: string; fetch?: typeof fetch } } = {}) {
  const cfg = makeConfig(overrides);
  const app = Fastify({ logger: logger ? { serializers: { req: req => {
    let url: string;
    try { url = decodeURIComponent(req.url).replace(/(\/cast\/)[^/?]+/g, '$1[redacted]'); } catch { url = '[invalid-url]'; }
    return { method: req.method, url, hostname: req.hostname, remoteAddress: req.ip, remotePort: req.socket?.remotePort };
  } } } : false, bodyLimit: 1024 * 1024, ajv: { customOptions: { removeAdditional: false, coerceTypes: 'array', allowUnionTypes: true } } });
  // The device process accepts only the app WebView. Port locality alone is
  // insufficient on Android, where unrelated apps can also connect to loopback.
  const key = process.env.MOA_ANDROID_KEY;
  if (key) app.addHook('onRequest', async (req, reply) => {
    const host = '127.0.0.1:' + req.socket.localPort;
    const origin = req.headers.origin;
    if (req.headers.host !== host || (origin && origin !== 'http://' + host)
        || (req.headers['sec-fetch-site'] && !['none', 'same-origin'].includes(String(req.headers['sec-fetch-site'])))
        || !req.headers.cookie?.split(/;\s*/).includes('moa_device=' + key))
      return reply.code(403).send({ error: 'private-device' });
    for (const name of ['x-moa-account','x-moa-role','x-moa-username','x-moa-permissions','x-forwarded-host','x-forwarded-proto'])
      delete req.headers[name];
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin').header('X-Content-Type-Options', 'nosniff');
  });
  const db = services.store ?? new Store(cfg.dataDir), catalog = new Catalog(db);
  const pins = new ProfilePins(db);
  const sources = new Sources(db, catalog);
  await sources.startNetwork();

  // The PWA's existing settings, library and progress all use a profile ID.
  // Provision it atomically, before the first request or download is processed.
  db.transaction(() => {
    if (db.get("SELECT id FROM profiles WHERE account_id='local'")) return;
    const id = randomUUID();
    db.run("INSERT INTO profiles(id,name,color,kids,created_at,account_id) VALUES(?,?,?,0,?,'local')",
      id, '나', 'violet', new Date().toISOString());
    // Opt in only while creating the device's first profile. Existing installations
    // have no marker and must not be interrupted when they upgrade.
    db.run("INSERT OR REPLACE INTO admin_settings(key,value) VALUES('setup-guide-pending',?)", id);
    db.run('INSERT INTO settings VALUES(?,?)', id, JSON.stringify({
      hardwareTranscoding: false, ...(cfg.shortsExtractor && { shortsPlayback: 'native' }),
    }));
  });

  const imageCache = new ImageCache(path.join(cfg.dataDir,'images'),undefined,Date.now,()=>app.log.warn({event:'image-cache-io-error'}));
  const cacheStatsTimer = setInterval(()=>app.log.info({event:'cache-stats',...sources.stats.snapshot()}),5*60_000); cacheStatsTimer.unref();
  const tmdb = new Tmdb(db, value => app.log.info(value), services.tmdb);
  const youtube = new YouTubeTrailers(db, services.youtube);
  const nativeShorts = new NativeShorts(cfg.shortsExtractor ? ytDlpExtractor(cfg.shortsExtractor, {mode: cfg.shortsExtractorMode}) : undefined);
  catalog.metadata = tmdb.enabled;
  const anilist = new AniListClient(services.reviews?.fetch);
  const recommendations = new Recommendations(catalog, tmdb, Date.now, new AniListRecommendations(q=>tmdb.search(q),undefined,Date.now,anilist));
  const groups = new TitleGroups(catalog);
  const franchises = new Franchises(catalog, groups, sources, tmdb);
  // Session tokens live only in memory. Remove their obsolete segments after a restart.
  await rm(path.join(cfg.dataDir, 'sessions'), { recursive: true, force: true });
  const online = new OnlineSubtitles(db, value => app.log.info(value), services.subtitleClient, groups);
  const jimaku = new Jimaku(db, catalog, services.jimakuFetch);
  const translations = new Translations(db, catalog, cfg.dataDir, new TranslationClient(services.translationFetch));
  const subtitleLibrary = new SubtitleLibrary(db, catalog, translations, online, groups);
  const subtitleMemoryTimer = setInterval(() => subtitleLibrary.memory(), 60 * 60_000); subtitleMemoryTimer.unref();
  const remotePlayback = new RemotePlayback(db, catalog, sources, undefined, online);
  const generalMarkers = new GeneralMarkers(db,services.generalMarkerFetch);
  const enrichment = new Enrichment(db, cfg, online, value => app.log.info(value), services);
  const library = new Library(db, cfg, message => app.log.warn(message), () => enrichment.schedule());
  const playback = new Playback(db, catalog, cfg, value => app.log.info(value), online, enrichment);
  const downloads = new Downloads(db,cfg,sources,playback,services.downloadTransport);
  await downloads.initialize();
  app.addHook('onReady', async () => { downloads.start(); });
  app.decorateRequest('moaProfile', undefined);
  app.decorateRequest('moaAccount');
  app.setErrorHandler((err, _request, reply) => {
    const error = err as Error & { validation?: unknown; statusCode?: number };
    if (error instanceof ApiFailure) return reply.code(error.statusCode).send({ error: error.error });
    if (error.validation) return reply.code(400).send({ error: 'invalid-request', message: error.message });
    if (error.statusCode && error.statusCode < 500) return reply.code(error.statusCode).send({ error: error.statusCode === 404 ? 'not-found' : 'invalid-request' });
    app.log.error(error); return reply.code(500).send({ error: 'internal-error' });
  });
  app.addHook('onRequest', async req => {
    // The router decodes static path segments; authorize its matched route, not the raw URL.
    const url = req.routeOptions.url ?? req.url.split('?')[0];
    if (!url.startsWith('/api/') || url === '/api/health') return;
    // A local compatibility object for existing permission-aware PWA components.
    // No request or gateway headers can select a different identity.
    req.moaAccount = { id: 'local', username: 'local', role: 'admin', permissions: [...ACCOUNT_PERMISSIONS] };
    const route = url;
    const sessionAsset = ['GET','HEAD'].includes(req.method) && /^\/api\/playback\/[^/]+\//.test(url);
    const scoped = !(/^\/api\/(me$|profiles(?:\/|$)|admin\/|images\/)/.test(url)) && !sessionAsset;
    const header = req.headers['x-moa-profile'];
    const downloadProfile = route === '/api/admin/downloads/batch' || route === '/api/admin/downloads/choices' || route === '/api/admin/downloads' && req.method === 'POST' || route === '/api/admin/downloads/:id/retry';
    if (scoped || downloadProfile || sessionAsset && header !== undefined) {
      if (typeof header !== 'string' || !db.get('SELECT id FROM profiles WHERE id=? AND account_id=?', header, req.moaAccount.id)) throw new ApiFailure(401, 'profile-required');
      req.moaProfile = header;
      pins.assert(header, req);
      if (!sessionAsset && req.method !== 'DELETE') remotePlayback.preparations.profileChanged(req.moaAccount.id, header, requestDevice(req));
    }
    if (sessionAsset) {
      const sessionId = params(req).sessionId;
      const owner = playback.sessions.get(sessionId)?.profile ?? remotePlayback.sessions.get(sessionId)?.profile ?? online.assetProfile(sessionId) ?? translations.assetProfile(sessionId) ?? subtitleLibrary.assetProfile(sessionId) ?? nativeShorts.owner(sessionId);
      if (owner && !db.get('SELECT 1 FROM profiles WHERE id=? AND account_id=?', owner, req.moaAccount.id)) throw new ApiFailure(403, 'session-account-mismatch');
      if (owner) pins.assert(owner, req);
    }
  });
  const watchlistRefresh = registerProfileRoutes(app, { db, pins, recommendations, catalog, groups, sources });
  const discovery = new PluginDiscovery(db, tmdb);
  const binary = cfg.shortsExtractor;
  const shorts = new Shorts(catalog, tmdb, recommendations, youtube, Date.now, binary
    ? (target, signal) => searchKoreanTrailer(binary, target, sources.proxy() ?? '', signal) : undefined);
  registerShortsRoutes(app, { db, shorts, nativeShorts, sources, pins, translations });
  registerWebsitePlugins(app, db, discovery,
    new PluginPeople(db, tmdb, Date.now, { catalog, groups }),
    new PluginSchedule(db, tmdb, services.schedule),
    new PluginNews(db, tmdb, services.schedule?.now),
    new PluginBoxOffice(db, services.boxoffice),
    { reviews: new PluginReviews(db, tmdb, { ...services.reviews, anilist, translations }), pins },
    undefined, imageCache);
  registerSourceRoutes(app, { db, cfg, sources, online, remotePlayback, playback, tmdb, catalog, pins });
  registerMetadataRoutes(app, { db, cfg, tmdb, youtube, catalog, imageCache, sources });
  registerNetworkRoutes(app, sources);
  app.get('/api/me', async req => req.moaAccount);
  registerTranslationRoutes(app, { jimaku, translations, subtitleLibrary });

  app.get('/api/health', async () => ({ ok: true, version: process.env.MOA_ANDROID_VERSION ?? 'development' }));
  registerSettingsRoutes(app, { db, onSettingsChange: (account, profile, device) => remotePlayback.settingsChanged(account, profile, device) });
  registerCatalogRoutes(app, { db, catalog, groups, tmdb, sources, franchises, youtube, pins });
  registerLibraryRoutes(app, { db, cfg, library, playback });
  registerPlaybackRoutes(app, { db, pins, catalog, sources, playback, remotePlayback, downloads, subtitleLibrary, online, translations, enrichment, generalMarkers });
  if (key) registerAndroidCast(app, key, (id, profile, touch) => {
    const remote = remotePlayback.sessions.get(id);
    const session = remote ?? playback.sessions.get(id);
    if (!session || !db.get("SELECT 1 FROM profiles WHERE id=? AND account_id='local'", profile))
      throw new ApiFailure(404, 'session-expired');
    if (session.profile !== profile) throw new ApiFailure(403, 'session-forbidden');
    if (remote?.leaseLost) throw new ApiFailure(409, 'playback-restart-required');
    if (touch) {
      if (remote) remotePlayback.heartbeat(id, profile);
      else playback.get(id, profile);
    }
    return session.response;
  });
  registerSubtitleRoutes(app, { subtitleLibrary, online, playback, remotePlayback });
  registerDownloadRoutes(app, { downloads });
  let web = false;
  try { await access(path.join(cfg.webDir, 'index.html')); web = true; } catch {}
  if (web) {
    // Android ships an immutable asset list. Keep SPA fallback and API routes
    // separate, and only serve the files explicitly included at package time.
    const files = cfg.webFiles;
    await app.register(fastifyStatic, {
      root: cfg.webDir, wildcard: !!files,
      allowedPath: files && (file => file === '/' || files.has(file.replace(/^\//, ''))),
    });
  }
  app.setNotFoundHandler(async (req, reply) => {
    if (web && ['GET', 'HEAD'].includes(req.method) && req.url.split('?')[0] !== '/api' && !req.url.startsWith('/api/')) return reply.type('text/html').sendFile('index.html');
    return reply.code(404).send({ error: 'not-found' });
  });
  // Android imports trigger scans explicitly. There is no mounted server folder to poll.
  app.addHook('onReady', async () => { enrichment.schedule(); void tmdb.backfill().catch(error => app.log.warn({ event: 'tmdb-backfill-error', error: String(error) })); });
  app.addHook('onClose', async () => { const watchlistDone = watchlistRefresh.close(); recommendations.close(); anilist.close(); nativeShorts.close(); shorts.close(); youtube.close(); generalMarkers.close(); clearInterval(cacheStatsTimer); clearInterval(subtitleMemoryTimer); await imageCache.close(); await franchises.close(); tmdb.close(); await jimaku.close(); await translations.close(); online.close(); remotePlayback.close(); await downloads.close(); await sources.close(); await watchlistDone; await library.pending; await enrichment.close(); await playback.close(); db.close(); });
  return { app, db, downloads, sources, remotePlayback, catalog, library, playback, online, translations, jimaku, enrichment, config: cfg };
}
