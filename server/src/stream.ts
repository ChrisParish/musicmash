import { posix } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { HttpError, NotConfiguredError } from './errors';
import { localTrackFile, sendLocalFile, type PathResolver } from './files';
import type { LidarrClient } from './lidarr';
import { idParams } from './library';
import { getPreset } from './presets';
import type { TrackCache } from './trackCache';

const LISTENING_PRESET = getPreset('mp3-320')!;

export async function streamRoutes(
  app: FastifyInstance,
  {
    lidarr,
    resolvePath,
    trackCache,
  }: { lidarr: LidarrClient | null; resolvePath: PathResolver; trackCache: TrackCache },
) {
  const trackFile = async (params: unknown) => {
    if (!lidarr) throw new NotConfiguredError();
    const { id } = idParams.parse(params);
    return localTrackFile(resolvePath, await lidarr.getTrackFile(id));
  };

  // HEAD is routed explicitly because Fastify's implicit HEAD route drains stream bodies.
  app.route({
    method: ['GET', 'HEAD'],
    url: '/api/stream/track/:id',
    exposeHeadRoute: false,
    handler: async (request, reply) => {
      const local = await trackFile(request.params);
      return sendLocalFile(request, reply, local, posix.basename(local.path), 'inline');
    },
  });

  // Waits for the whole encode so the response has a length and supports seeking; HEAD warms the cache.
  app.route({
    method: ['GET', 'HEAD'],
    url: '/api/stream/track/:id/mp3',
    exposeHeadRoute: false,
    handler: async (request, reply) => {
      const local = await trackFile(request.params);
      const output = await trackCache
        .get(local, LISTENING_PRESET, { coverArt: false })
        .catch((error: unknown) => {
          request.log.error({ err: error, source: local.path }, 'Listening encode failed');
          throw new HttpError(500, 'Could not convert this track for playback');
        });
      const name = posix.basename(local.path, posix.extname(local.path));
      return sendLocalFile(request, reply, output, `${name}.mp3`, 'inline');
    },
  });
}
