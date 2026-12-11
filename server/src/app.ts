import { existsSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import fastifyHelmet from '@fastify/helmet';
import fastifyStatic from '@fastify/static';
import type { HealthResponse, SystemInfo } from '@musicmash/shared';
import type { Config } from './config';
import { CreditsService, creditRoutes } from './credits';
import { downloadRoutes } from './download';
import { apiErrorHandler } from './errors';
import { getFfmpegVersion, runFfmpeg, type FfmpegRunner } from './ffmpeg';
import { createIpAllowlist } from './ipAllowlist';
import { JobManager, WorkerPool } from './jobs';
import { createLidarrClient, type LidarrClient } from './lidarr';
import { libraryRoutes } from './library';
import { createMusicBrainzClient, type MusicBrainzClient } from './musicbrainz';
import { createPathResolver } from './pathMapping';
import { SearchIndex, searchRoutes } from './search';
import { streamRoutes } from './stream';
import { readArtistTags, type TagReader } from './tags';
import { TrackCache } from './trackCache';
import { transcodeRoutes } from './transcode';

export interface AppDependencies {
  lidarr?: LidarrClient | null;
  ffmpeg?: FfmpegRunner;
  musicBrainz?: MusicBrainzClient | null;
  readTags?: TagReader;
}

export async function buildApp(config: Config, deps: AppDependencies = {}) {
  const app = Fastify({
    logger: { level: config.logLevel },
    trustProxy: config.trustProxy.length > 0 ? config.trustProxy : false,
  });

  const isAllowed = createIpAllowlist(config.allowedNetworks);
  if (config.allowedNetworks.some((network) => network.endsWith('/0'))) {
    app.log.warn('ALLOWED_NETWORKS contains a /0 range, so every client address is allowed');
  }

  app.addHook('onRequest', async (request, reply) => {
    if (!isAllowed(request.ip)) {
      request.log.warn(
        { ip: request.ip },
        'Rejected request from address outside ALLOWED_NETWORKS',
      );
      return reply.code(403).send({ error: 'Forbidden' });
    }
  });

  // Served over plain HTTP on the LAN, so HTTPS upgrades and HSTS would break the UI.
  await app.register(fastifyHelmet, {
    hsts: false,
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } },
  });

  app.get('/api/health', async (): Promise<HealthResponse> => ({ status: 'ok' }));

  app.get('/api/system', async (): Promise<SystemInfo> => {
    const ffmpegVersion = await getFfmpegVersion();
    return {
      version: config.version,
      ffmpeg: { available: ffmpegVersion !== null, version: ffmpegVersion },
      lidarr: { configured: config.lidarr !== null, url: config.lidarr?.url ?? null },
      cacheTtlHours: config.cacheTtlHours,
      transcodeConcurrency: config.transcodeConcurrency,
    };
  });

  const lidarr =
    deps.lidarr !== undefined ? deps.lidarr : config.lidarr && createLidarrClient(config.lidarr);
  const resolvePath = createPathResolver(config.pathMappings, config.musicRoot);
  const ttlMs = config.cacheTtlHours * 3_600_000;
  const jobs = await JobManager.create({
    cacheDir: config.cacheDir,
    concurrency: config.transcodeConcurrency,
    ttlMs,
    log: app.log,
    run: deps.ffmpeg,
  });
  // Listening encodes get their own slots so playback never waits behind conversion jobs.
  const trackCache = new TrackCache({
    dir: join(config.cacheDir, 'tracks'),
    ttlMs,
    pool: new WorkerPool(2),
    run: deps.ffmpeg ?? runFfmpeg,
    ffmpegVersion: getFfmpegVersion,
    log: app.log,
  });
  trackCache.start();
  app.addHook('onClose', async () => {
    trackCache.close();
    await jobs.close();
  });

  const credits = new CreditsService({
    lidarr,
    resolvePath,
    musicBrainz:
      deps.musicBrainz !== undefined
        ? deps.musicBrainz
        : createMusicBrainzClient({
            userAgent: `MusicMash/${config.version} ( https://github.com/ChrisParish/musicmash )`,
          }),
    readTags: deps.readTags ?? readArtistTags,
    cacheDir: join(config.configDir, 'musicbrainz'),
    log: app.log,
  });
  const searchIndex = new SearchIndex({ lidarr, credits, log: app.log });
  app.decorate('searchIndex', searchIndex);
  app.addHook('onClose', async () => searchIndex.close());

  await app.register(async (api) => {
    api.setErrorHandler(apiErrorHandler);
    await api.register(libraryRoutes, { lidarr });
    await api.register(creditRoutes, { credits });
    await api.register(searchRoutes, { index: searchIndex });
    await api.register(downloadRoutes, { lidarr, resolvePath });
    await api.register(streamRoutes, { lidarr, resolvePath, trackCache });
    await api.register(transcodeRoutes, { lidarr, resolvePath, jobs });
  });

  const webRoot =
    config.webDist && existsSync(join(config.webDist, 'index.html')) ? config.webDist : null;
  if (webRoot) {
    await app.register(fastifyStatic, { root: webRoot, wildcard: false });
  }

  app.setNotFoundHandler((request, reply) => {
    if (webRoot && request.method === 'GET' && !request.url.startsWith('/api/')) {
      return reply.sendFile('index.html');
    }
    return reply.code(404).send({ error: 'Not Found' });
  });

  return app;
}
