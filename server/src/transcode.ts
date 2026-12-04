import { PassThrough } from 'node:stream';
import { posix } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { CreateJobRequest } from '@musicmash/shared';
import { FileUnavailableError, HttpError, NotConfiguredError } from './errors';
import {
  albumFilename,
  archiveNames,
  localTrackFile,
  naturalOrder,
  sendLocalFile,
  type PathResolver,
} from './files';
import { sendDownload } from './httpRange';
import type { CreateJobOptions, Job, JobManager } from './jobs';
import type { LidarrClient } from './lidarr';
import { getPreset, listPresets, PRESET_IDS, type PresetDefinition } from './presets';
import { CrcCache, createZip } from './zip';

const createBody = z.object({
  kind: z.enum(['track', 'album']),
  id: z.number().int().positive().max(2_147_483_647),
  preset: z.enum(PRESET_IDS),
}) satisfies z.ZodType<CreateJobRequest>;
const jobParams = z.object({ id: z.uuid() });

const HEARTBEAT_MS = 15_000;

export async function transcodeRoutes(
  app: FastifyInstance,
  {
    lidarr,
    resolvePath,
    jobs,
  }: { lidarr: LidarrClient | null; resolvePath: PathResolver; jobs: JobManager },
) {
  const requireLidarr = () => {
    if (!lidarr) throw new NotConfiguredError();
    return lidarr;
  };
  const crcCache = new CrcCache();

  const getJob = (params: unknown): Job => {
    const job = jobs.get(jobParams.parse(params).id);
    if (!job) throw new HttpError(404, 'Job not found');
    return job;
  };

  async function trackJob(id: number, preset: PresetDefinition): Promise<CreateJobOptions> {
    const client = requireLidarr();
    const file = await client.getTrackFile(id);
    const [album, tracks, local] = await Promise.all([
      client.getAlbum(file.albumId),
      client.getTracks(file.albumId),
      localTrackFile(resolvePath, file),
    ]);
    const track = tracks.find((candidate) => candidate.trackFileId === file.id);
    const name = posix.basename(local.path);
    return {
      kind: 'track',
      albumId: file.albumId,
      title: [album.artist?.artistName, track?.title ?? name].filter(Boolean).join(' - '),
      downloadName: albumFilename(album),
      preset,
      sources: [{ path: local.path, name, durationMs: track?.duration ?? 0 }],
    };
  }

  async function albumJob(id: number, preset: PresetDefinition): Promise<CreateJobOptions> {
    const client = requireLidarr();
    const [album, files, tracks] = await Promise.all([
      client.getAlbum(id),
      client.getTrackFiles(id),
      client.getTracks(id),
    ]);
    if (files.length === 0) throw new FileUnavailableError(`Album ${id} has no track files`);

    const durations = new Map<number, number>();
    for (const track of tracks) {
      if (track.hasFile) {
        durations.set(track.trackFileId, (durations.get(track.trackFileId) ?? 0) + track.duration);
      }
    }
    const locals = (
      await Promise.all(
        files.map(async (file) => ({ file, local: await localTrackFile(resolvePath, file) })),
      )
    ).sort((a, b) => naturalOrder(a.local.path, b.local.path));
    const names = archiveNames(locals.map(({ local }) => local.path));

    return {
      kind: 'album',
      albumId: id,
      title: [album.artist?.artistName, album.title].filter(Boolean).join(' - '),
      downloadName: albumFilename(album),
      preset,
      sources: locals.map(({ file, local }, index) => ({
        path: local.path,
        name: names[index]!,
        durationMs: durations.get(file.id) ?? 0,
      })),
    };
  }

  app.get('/api/presets', async () => listPresets());

  app.get('/api/jobs', async () => jobs.list().map((job) => job.info()));

  app.post('/api/jobs', async (request, reply) => {
    const body = createBody.parse(request.body);
    const preset = getPreset(body.preset)!;
    const options =
      body.kind === 'track' ? await trackJob(body.id, preset) : await albumJob(body.id, preset);
    return reply.code(201).send(jobs.create(options).info());
  });

  app.get('/api/jobs/:id', async (request) => getJob(request.params).info());

  app.delete('/api/jobs/:id', async (request) => {
    const job = getJob(request.params);
    jobs.cancel(job);
    return job.info();
  });

  app.get('/api/jobs/:id/events', async (request, reply) => {
    const job = getJob(request.params);
    const stream = new PassThrough();
    const send = () => stream.write(`data: ${JSON.stringify(job.info())}\n\n`);
    const heartbeat = setInterval(() => stream.write(': keep-alive\n\n'), HEARTBEAT_MS);
    const stop = () => {
      job.off('update', onUpdate);
      clearInterval(heartbeat);
      stream.end();
    };
    const onUpdate = () => {
      send();
      if (job.terminal) stop();
    };

    send();
    if (job.terminal) stop();
    else {
      job.on('update', onUpdate);
      reply.raw.once('close', stop);
    }

    return reply
      .type('text/event-stream')
      .header('cache-control', 'no-cache')
      .header('x-accel-buffering', 'no')
      .send(stream);
  });

  // HEAD is routed explicitly because Fastify's implicit HEAD route drains stream bodies.
  app.route({
    method: ['GET', 'HEAD'],
    url: '/api/jobs/:id/download',
    exposeHeadRoute: false,
    handler: async (request, reply) => {
      const job = getJob(request.params);
      if (job.status !== 'done') throw new HttpError(409, 'Job has not finished');

      if (job.options.kind === 'track') {
        return sendLocalFile(request, reply, job.outputs[0]!, job.downloadFilename);
      }
      const zip = createZip(job.outputs, crcCache);
      return sendDownload(request, reply, {
        size: zip.size,
        etag: zip.etag,
        lastModified: zip.lastModified,
        contentType: 'application/zip',
        filename: job.downloadFilename,
        open: (range) => zip.stream(range),
      });
    },
  });
}
