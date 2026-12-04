import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { JobInfo } from '@musicmash/shared';
import { buildApp } from './app';
import { loadConfig } from './config';
import type { FfmpegRunner } from './ffmpeg';
import { WorkerPool } from './jobs';
import type { LidarrClient, LidarrTrackFile } from './lidarr';

describe('WorkerPool', () => {
  it('limits concurrency and drops aborted queued tasks', async () => {
    const pool = new WorkerPool(2);
    let running = 0;
    let peak = 0;
    const releases: (() => void)[] = [];
    const task = () =>
      new Promise<void>((resolve) => {
        running++;
        peak = Math.max(peak, running);
        releases.push(() => {
          running--;
          resolve();
        });
      });

    const controller = new AbortController();
    const done = [
      pool.run(task, new AbortController().signal),
      pool.run(task, new AbortController().signal),
      pool.run(task, controller.signal),
      pool.run(task, new AbortController().signal),
    ];
    expect(pool.active).toBe(2);
    expect(pool.queued).toBe(2);

    controller.abort(new Error('stop'));
    await expect(done[2]).rejects.toThrow('stop');
    expect(pool.queued).toBe(1);

    releases.shift()!();
    await done[0];
    await new Promise((resolve) => setImmediate(resolve));
    releases.splice(0).forEach((release) => release());
    await Promise.all([done[1], done[3]]);
    expect(peak).toBe(2);
    expect(pool.active).toBe(0);
  });
});

const outputPath = (args: string[]) => args.at(-1)!.replace(/^file:/, '');

describe('transcode routes', () => {
  let root: string;
  let cacheDir: string;
  let app: FastifyInstance;
  let baseUrl: string;
  let gate: Promise<void> | null = null;
  let failOn: string | null = null;
  const calls: string[][] = [];

  const ffmpeg: FfmpegRunner = async (args, { signal, onProgress }) => {
    calls.push(args);
    onProgress?.(30);
    if (gate) {
      await Promise.race([
        gate,
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
      ]);
    }
    if (failOn && args.some((arg) => arg.includes(failOn!))) throw new Error('encoder exploded');
    await writeFile(outputPath(args), `encoded ${args.find((arg) => arg.startsWith('file:'))}`);
  };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'musicmash-jobs-'));
    cacheDir = join(root, 'cache');
    const album = join(root, 'music', 'The Band', 'New (2020)');
    await mkdir(album, { recursive: true });
    await writeFile(join(album, '01 One.flac'), 'one');
    await writeFile(join(album, '02 Two.flac'), 'two');
    await mkdir(join(cacheDir, 'jobs', 'stale'), { recursive: true });

    const file = (id: number, name: string): LidarrTrackFile => ({
      id,
      artistId: 1,
      albumId: 11,
      path: join(album, name),
      size: 3,
    });
    const files = [file(5, '01 One.flac'), file(6, '02 Two.flac')];
    const lidarr = {
      getTrackFile: async (id: number) => files.find((candidate) => candidate.id === id)!,
      getAlbum: async () => ({
        id: 11,
        artistId: 1,
        title: 'New',
        releaseDate: '2020-01-01',
        artist: { artistName: 'The Band' },
      }),
      getTrackFiles: async () => files,
      getTracks: async () =>
        [
          { id: 1, albumId: 11, title: 'One', absoluteTrackNumber: 1, mediumNumber: 1 },
          { id: 2, albumId: 11, title: 'Two', absoluteTrackNumber: 2, mediumNumber: 1 },
        ].map((track, index) => ({
          ...track,
          duration: 60_000,
          trackFileId: files[index]!.id,
          hasFile: true,
        })),
    } as unknown as LidarrClient;

    app = await buildApp(
      loadConfig({
        LOG_LEVEL: 'silent',
        MUSIC_ROOT: join(root, 'music'),
        CACHE_DIR: cacheDir,
        TRANSCODE_CONCURRENCY: '1',
      }),
      { lidarr, ffmpeg },
    );
    await app.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  });

  afterEach(() => {
    gate = null;
    failOn = null;
    calls.length = 0;
  });

  afterAll(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  const create = async (body: object) => {
    const response = await app.inject({ method: 'POST', url: '/api/jobs', payload: body });
    return { status: response.statusCode, job: response.json<JobInfo>() };
  };

  /** Follows the shared SSE stream until the job finishes and returns its updates. */
  const events = async (id: string) => {
    const response = await fetch(`${baseUrl}/api/jobs/events`);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const updates: JobInfo[] = [];
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of response.body!) {
      buffer += decoder.decode(chunk, { stream: true });
      let end: number;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = /^event: (\w+)$/m.exec(block)?.[1];
        const data = /^data: (.*)$/m.exec(block)?.[1];
        if (!data || (event !== 'snapshot' && event !== 'update')) continue;
        const infos = (event === 'snapshot' ? JSON.parse(data) : [JSON.parse(data)]) as JobInfo[];
        updates.push(...infos.filter((info) => info.id === id));
        if (['done', 'failed', 'cancelled'].includes(updates.at(-1)?.status ?? '')) return updates;
      }
    }
    return updates;
  };

  it('removes leftover job output at startup', async () => {
    expect(await readdir(join(cacheDir, 'jobs')).catch(() => [])).not.toContain('stale');
  });

  it('lists presets', async () => {
    const presets = (await app.inject({ url: '/api/presets' })).json();
    expect(presets).toContainEqual({
      id: 'mp3-320',
      group: 'MP3',
      label: 'MP3 320 kbps CBR',
      extension: 'mp3',
      lossless: false,
    });
    expect(JSON.stringify(presets)).not.toContain('libmp3lame');
  });

  it.each([
    { kind: 'album', id: 11, preset: 'mp3-999' },
    { kind: 'album', id: 11, preset: '-f' },
    { kind: 'folder', id: 11, preset: 'flac' },
    { kind: 'album', id: '11', preset: 'flac' },
    { kind: 'album', id: -1, preset: 'flac' },
  ])('rejects invalid job %j', async (body) => {
    expect((await create(body)).status).toBe(400);
  });

  it('rejects malformed JSON', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/jobs',
      headers: { 'content-type': 'application/json' },
      payload: '{',
    });
    expect(response.statusCode).toBe(400);
  });

  it('transcodes an album, streams progress and serves a ZIP', async () => {
    const { status, job } = await create({ kind: 'album', id: 11, preset: 'opus-128' });
    expect(status).toBe(201);
    expect(job).toMatchObject({ kind: 'album', title: 'The Band - New', filesTotal: 2 });

    const updates = await events(job.id);
    const last = updates.at(-1)!;
    expect(last).toMatchObject({ status: 'done', progress: 1, filesDone: 2 });
    expect(last.downloadUrl).toBe(`/api/jobs/${job.id}/download`);
    expect(updates.some((update) => update.progress > 0 && update.progress < 1)).toBe(true);

    const download = await app.inject({ url: last.downloadUrl! });
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-disposition']).toContain(
      'filename="The Band - New (2020) [Opus 128 kbps].zip"',
    );
    expect(download.rawPayload.includes('New (2020)/01 One.opus')).toBe(true);
    expect(download.rawPayload.includes('New (2020)/02 Two.opus')).toBe(true);

    const ranged = await app.inject({ url: last.downloadUrl!, headers: { range: 'bytes=10-' } });
    expect(ranged.rawPayload.equals(download.rawPayload.subarray(10))).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('libopus');
  });

  it('transcodes a single track with a cover art remux', async () => {
    const { job } = await create({ kind: 'track', id: 6, preset: 'mp3-v0' });
    expect(job.title).toBe('The Band - Two');
    expect((await events(job.id)).at(-1)!.status).toBe('done');

    const download = await app.inject({ url: `/api/jobs/${job.id}/download` });
    expect(download.headers['content-type']).toBe('audio/mpeg');
    expect(download.headers['content-disposition']).toContain('filename="02 Two.mp3"');
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain('attached_pic');
  });

  it('reports failures without leaking paths', async () => {
    failOn = '02 Two';
    const { job } = await create({ kind: 'album', id: 11, preset: 'flac' });
    const last = (await events(job.id)).at(-1)!;
    expect(last).toMatchObject({ status: 'failed', error: 'Transcoding failed for "02 Two.flac"' });
    expect(JSON.stringify(last)).not.toContain(root);
    expect((await app.inject({ url: `/api/jobs/${job.id}/download` })).statusCode).toBe(409);
  });

  it('cancels running jobs and removes their output', async () => {
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    const { job } = await create({ kind: 'album', id: 11, preset: 'wav-16' });
    const stream = events(job.id);

    const cancelled = await app.inject({ method: 'DELETE', url: `/api/jobs/${job.id}` });
    expect(cancelled.statusCode).toBe(204);
    expect((await stream).at(-1)!.status).toBe('cancelled');
    release();
    expect(await readdir(join(cacheDir, 'jobs'))).not.toContain(job.id);
  });

  it('lists jobs newest first', async () => {
    const jobs = (await app.inject({ url: '/api/jobs' })).json<JobInfo[]>();
    expect(jobs[0]!.status).toBe('cancelled');
    expect(jobs.length).toBeGreaterThanOrEqual(4);
  });

  it.each(['/api/jobs/not-a-uuid', `/api/jobs/${crypto.randomUUID()}`])(
    'handles unknown job %s',
    async (url) => {
      expect([400, 404]).toContain((await app.inject({ url })).statusCode);
    },
  );

  it('dismisses finished jobs', async () => {
    const [latest] = (await app.inject({ url: '/api/jobs' })).json<JobInfo[]>();
    const url = `/api/jobs/${latest!.id}`;
    expect((await app.inject({ method: 'DELETE', url })).statusCode).toBe(204);
    expect((await app.inject({ url })).statusCode).toBe(404);
  });
});
