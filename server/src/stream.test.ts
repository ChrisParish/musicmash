import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app';
import { loadConfig } from './config';
import type { FfmpegRunner } from './ffmpeg';
import { WorkerPool } from './jobs';
import type { LidarrClient, LidarrTrackFile } from './lidarr';
import { TrackCache } from './trackCache';

const exec = promisify(execFile);
const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const outputPath = (args: string[]) => args.at(-1)!.replace(/^file:/, '');

describe('stream routes', () => {
  let root: string;
  let source: string;
  let app: FastifyInstance;
  let gate: Promise<void> | null = null;
  let fail = false;
  const calls: string[][] = [];

  const ffmpeg: FfmpegRunner = async (args) => {
    calls.push(args);
    if (gate) await gate;
    if (fail) throw new Error('encoder exploded');
    await writeFile(outputPath(args), `mp3 of ${args[args.indexOf('-i') + 1]}`);
  };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'musicmash-stream-'));
    const album = join(root, 'music', 'Band', 'Album');
    await mkdir(album, { recursive: true });
    source = join(album, '01 Song.flac');
    await writeFile(source, 'flac audio bytes');

    const files: Record<number, LidarrTrackFile> = {
      5: { id: 5, artistId: 1, albumId: 2, path: source, size: 16 },
      6: { id: 6, artistId: 1, albumId: 2, path: '/etc/passwd', size: 1 },
    };
    const lidarr = {
      getTrackFile: async (id: number) => files[id]!,
    } as unknown as LidarrClient;

    app = await buildApp(
      loadConfig({
        LOG_LEVEL: 'silent',
        MUSIC_ROOT: join(root, 'music'),
        CACHE_DIR: join(root, 'cache'),
      }),
      { lidarr, ffmpeg },
    );
  });

  afterEach(() => {
    gate = null;
    fail = false;
    calls.length = 0;
  });

  afterAll(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  it('streams the original inline with ranges', async () => {
    const response = await app.inject({
      url: '/api/stream/track/5',
      headers: { range: 'bytes=0-3' },
    });
    expect(response.statusCode).toBe(206);
    expect(response.body).toBe('flac');
    expect(response.headers['content-type']).toBe('audio/flac');
    expect(response.headers['content-disposition']).toMatch(/^inline; filename="01 Song.flac"/);
  });

  it('refuses files outside the music root', async () => {
    for (const url of ['/api/stream/track/6', '/api/stream/track/6/mp3']) {
      expect((await app.inject({ url })).statusCode).toBe(404);
    }
    expect(calls).toHaveLength(0);
  });

  it('encodes MP3 once and serves it from the cache afterwards', async () => {
    const first = await app.inject({ url: '/api/stream/track/5/mp3' });
    expect(first.statusCode).toBe(200);
    expect(first.headers['content-type']).toBe('audio/mpeg');
    expect(first.headers['content-disposition']).toMatch(/^inline; filename="01 Song.mp3"/);
    expect(first.body).toBe(`mp3 of file:${source}`);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('libmp3lame');
    expect(calls[0]).toContain('320k');
    expect(calls[0]).not.toContain('attached_pic');

    const again = await app.inject({
      url: '/api/stream/track/5/mp3',
      headers: { range: 'bytes=4-' },
    });
    expect(again.statusCode).toBe(206);
    expect(again.headers.etag).toBe(first.headers.etag);
    expect(calls).toHaveLength(1);
  });

  it('shares one encode between concurrent requests and HEAD warms the cache', async () => {
    await utimes(source, new Date(), new Date(Date.now() + 60_000));
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));

    const head = app.inject({ method: 'HEAD', url: '/api/stream/track/5/mp3' });
    const get = app.inject({ url: '/api/stream/track/5/mp3' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();

    const [headResponse, getResponse] = await Promise.all([head, get]);
    expect(headResponse.statusCode).toBe(200);
    expect(headResponse.body).toBe('');
    expect(Number(headResponse.headers['content-length'])).toBe(getResponse.rawPayload.length);
    expect(calls).toHaveLength(1);
  });

  it('re-encodes when the source changes', async () => {
    await utimes(source, new Date(), new Date(Date.now() + 120_000));
    await app.inject({ url: '/api/stream/track/5/mp3' });
    expect(calls).toHaveLength(1);
  });

  it('reports encode failures without leaking paths and leaves no partial files', async () => {
    await utimes(source, new Date(), new Date(Date.now() + 180_000));
    fail = true;
    const response = await app.inject({ url: '/api/stream/track/5/mp3' });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: 'Could not convert this track for playback' });
    const leftovers = await readdir(join(root, 'cache', 'tracks'));
    expect(leftovers.filter((name) => name.includes('.part.'))).toEqual([]);
  });
});

describe.skipIf(!hasFfmpeg)('MP3 listening stream with FFmpeg', () => {
  it('serves a playable 320 kbps MP3 without cover art', async () => {
    const root = await mkdtemp(join(tmpdir(), 'musicmash-stream-real-'));
    const source = join(root, 'music', 'Tone.flac');
    await mkdir(join(root, 'music'));
    await exec('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2:sample_rate=96000',
      '-c:a',
      'flac',
      '-metadata',
      'title=Tone',
      source,
    ]);
    const lidarr = {
      getTrackFile: async () => ({ id: 1, artistId: 1, albumId: 1, path: source, size: 0 }),
    } as unknown as LidarrClient;
    const app = await buildApp(
      loadConfig({
        LOG_LEVEL: 'silent',
        MUSIC_ROOT: join(root, 'music'),
        CACHE_DIR: join(root, 'cache'),
      }),
      { lidarr },
    );

    const response = await app.inject({ url: '/api/stream/track/1/mp3' });
    expect(response.statusCode).toBe(200);
    const output = join(root, 'out.mp3');
    await writeFile(output, response.rawPayload);
    const { stdout } = await exec('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_name,sample_rate,bit_rate:format_tags=title',
      '-of',
      'json',
      output,
    ]);
    const info = JSON.parse(stdout) as {
      streams: { codec_name: string; sample_rate: string; bit_rate: string }[];
      format: { tags?: { title?: string } };
    };
    expect(info.streams).toHaveLength(1);
    expect(info.streams[0]).toMatchObject({
      codec_name: 'mp3',
      sample_rate: '48000',
      bit_rate: '320000',
    });
    expect(info.format.tags?.title).toBe('Tone');

    await app.close();
    await rm(root, { recursive: true, force: true });
  });
});

describe('TrackCache.sweep', () => {
  it('removes files unused for longer than the TTL', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'musicmash-sweep-'));
    const old = new Date(Date.now() - 2 * 3_600_000);
    await writeFile(join(dir, 'old.mp3'), 'x');
    await utimes(join(dir, 'old.mp3'), old, old);
    await writeFile(join(dir, 'read-recently.mp3'), 'x');
    await utimes(join(dir, 'read-recently.mp3'), new Date(), old);
    await writeFile(join(dir, 'new.mp3'), 'x');

    const cache = new TrackCache({
      dir,
      ttlMs: 3_600_000,
      pool: new WorkerPool(1),
      run: async () => undefined,
      ffmpegVersion: async () => 'test',
      log: { warn: () => undefined } as never,
    });
    await cache.sweep();
    expect((await readdir(dir)).sort()).toEqual(['new.mp3', 'read-recently.mp3']);
    await rm(dir, { recursive: true, force: true });
  });
});
