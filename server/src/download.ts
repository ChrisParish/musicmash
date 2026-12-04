import { posix } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { FileUnavailableError, NotConfiguredError } from './errors';
import {
  albumFilename,
  archiveNames,
  localTrackFile,
  naturalOrder,
  sendLocalFile,
  type PathResolver,
} from './files';
import { sendDownload } from './httpRange';
import type { LidarrClient } from './lidarr';
import { idParams } from './library';
import { CrcCache, createZip } from './zip';

export async function downloadRoutes(
  app: FastifyInstance,
  { lidarr, resolvePath }: { lidarr: LidarrClient | null; resolvePath: PathResolver },
) {
  const requireLidarr = () => {
    if (!lidarr) throw new NotConfiguredError();
    return lidarr;
  };
  const crcCache = new CrcCache();

  // HEAD is routed explicitly because Fastify's implicit HEAD route drains stream bodies.
  app.route({
    method: ['GET', 'HEAD'],
    url: '/api/download/track/:id',
    exposeHeadRoute: false,
    handler: async (request, reply) => {
      const { id } = idParams.parse(request.params);
      const local = await localTrackFile(resolvePath, await requireLidarr().getTrackFile(id));
      return sendLocalFile(request, reply, local, posix.basename(local.path));
    },
  });

  app.route({
    method: ['GET', 'HEAD'],
    url: '/api/download/album/:id',
    exposeHeadRoute: false,
    handler: async (request, reply) => {
      const { id } = idParams.parse(request.params);
      const client = requireLidarr();
      const [album, files] = await Promise.all([client.getAlbum(id), client.getTrackFiles(id)]);
      if (files.length === 0) throw new FileUnavailableError(`Album ${id} has no track files`);

      const locals = (
        await Promise.all(files.map((file) => localTrackFile(resolvePath, file)))
      ).sort((a, b) => naturalOrder(a.path, b.path));
      const names = archiveNames(locals.map((local) => local.path));
      const zip = createZip(
        locals.map((local, index) => ({ ...local, name: names[index]! })),
        crcCache,
      );

      return sendDownload(request, reply, {
        size: zip.size,
        etag: zip.etag,
        lastModified: zip.lastModified,
        contentType: 'application/zip',
        filename: `${albumFilename(album)}.zip`,
        open: (range) => zip.stream(range),
      });
    },
  });
}
