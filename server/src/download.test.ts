import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app';
import { loadConfig } from './config';
import { archiveNames } from './files';
import { LidarrError, type LidarrClient, type LidarrTrackFile } from './lidarr';

describe('download routes', () => {
  let root: string;
  let app: FastifyInstance;
  const first = Buffer.from('first track audio data');
  const second = Buffer.alloc(5000, 1);

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'musicmash-dl-'));
    const album = join(root, 'The Band', 'New (2020)');
    await mkdir(join(album, 'CD 2'), { recursive: true });
    await writeFile(join(album, '01 Café.flac'), first);
    await writeFile(join(album, 'CD 2', '01 Second.mp3'), second);

    const file = (id: number, path: string): LidarrTrackFile => ({
      id,
      artistId: 1,
      albumId: 11,
      path,
      size: 0,
    });
    const files: Record<number, LidarrTrackFile> = {
      5: file(5, join(album, '01 Café.flac')),
      6: file(6, join(album, 'CD 2', '01 Second.mp3')),
      7: file(7, '/etc/passwd'),
      8: file(8, join(album, 'missing.flac')),
      9: file(9, album),
    };
    const lidarr = {
      getTrackFile: async (id: number) => {
        if (!files[id]) throw new LidarrError('missing', 404);
        return files[id];
      },
      getAlbum: async (id: number) => ({
        id,
        artistId: 1,
        title: 'New: Live',
        releaseDate: '2020-05-01T00:00:00Z',
        artist: { artistName: 'The Band' },
      }),
      getTrackFiles: async (albumId: number) =>
        albumId === 11 ? [files[6]!, files[5]!] : albumId === 13 ? [files[5]!, files[8]!] : [],
    } as unknown as LidarrClient;

    app = await buildApp(loadConfig({ LOG_LEVEL: 'silent', MUSIC_ROOT: root }), { lidarr });
  });

  afterAll(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  it('downloads a track as an attachment', async () => {
    const response = await app.inject({ url: '/api/download/track/5' });
    expect(response.statusCode).toBe(200);
    expect(response.headers).toMatchObject({
      'content-type': 'audio/flac',
      'content-length': String(first.length),
      'accept-ranges': 'bytes',
      'content-disposition': `attachment; filename="01 Caf_.flac"; filename*=UTF-8''01%20Caf%C3%A9.flac`,
    });
    expect(response.rawPayload.equals(first)).toBe(true);
  });

  it('serves byte ranges', async () => {
    const response = await app.inject({
      url: '/api/download/track/5',
      headers: { range: 'bytes=6-10' },
    });
    expect(response.statusCode).toBe(206);
    expect(response.headers['content-range']).toBe(`bytes 6-10/${first.length}`);
    expect(response.body).toBe('track');
  });

  it('ignores the range when If-Range does not match', async () => {
    const response = await app.inject({
      url: '/api/download/track/5',
      headers: { range: 'bytes=6-10', 'if-range': '"stale"' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload.length).toBe(first.length);
  });

  it('honours If-Range with the current ETag', async () => {
    const { headers } = await app.inject({ method: 'HEAD', url: '/api/download/track/5' });
    const response = await app.inject({
      url: '/api/download/track/5',
      headers: { range: 'bytes=0-4', 'if-range': headers.etag as string },
    });
    expect(response.statusCode).toBe(206);
    expect(response.body).toBe('first');
  });

  it('answers 416 for unsatisfiable ranges', async () => {
    const response = await app.inject({
      url: '/api/download/track/5',
      headers: { range: 'bytes=999-' },
    });
    expect(response.statusCode).toBe(416);
    expect(response.headers['content-range']).toBe(`bytes */${first.length}`);
  });

  it('answers HEAD without a body', async () => {
    const response = await app.inject({ method: 'HEAD', url: '/api/download/track/6' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-length']).toBe(String(second.length));
    expect(response.headers['content-type']).toBe('audio/mpeg');
    expect(response.body).toBe('');
  });

  it.each([
    ['outside the music root', 7],
    ['missing on disk', 8],
    ['a directory', 9],
    ['unknown to Lidarr', 99],
  ])('responds 404 for a file %s', async (_, id) => {
    const response = await app.inject({ url: `/api/download/track/${id}` });
    expect(response.statusCode).toBe(404);
    expect(response.body).not.toContain(root);
    expect(response.body).not.toContain('passwd');
  });

  it('rejects invalid ids', async () => {
    expect((await app.inject({ url: '/api/download/track/..%2Fetc' })).statusCode).toBe(400);
  });

  it('downloads an album as a ZIP with ranges', async () => {
    const response = await app.inject({ url: '/api/download/album/11' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('application/zip');
    expect(response.headers['content-disposition']).toContain(
      'filename="The Band - New_ Live (2020).zip"',
    );
    const archive = response.rawPayload;
    expect(archive.length).toBe(Number(response.headers['content-length']));
    expect(archive.subarray(0, 4).toString('latin1')).toBe('PK\x03\x04');
    expect(archive.includes('New (2020)/01 Café.flac')).toBe(true);
    expect(archive.indexOf('New (2020)/01 Café.flac')).toBeLessThan(
      archive.indexOf('New (2020)/CD 2/01 Second.mp3'),
    );

    const ranged = await app.inject({
      url: '/api/download/album/11',
      headers: { range: 'bytes=100-', 'if-range': response.headers.etag as string },
    });
    expect(ranged.statusCode).toBe(206);
    expect(ranged.rawPayload.equals(archive.subarray(100))).toBe(true);
  });

  it('responds 404 for albums without files or with missing files', async () => {
    expect((await app.inject({ url: '/api/download/album/12' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/api/download/album/13' })).statusCode).toBe(404);
  });
});

describe('download routes without Lidarr', () => {
  it('responds 503', async () => {
    const app = await buildApp(loadConfig({ LOG_LEVEL: 'silent' }), { lidarr: null });
    expect((await app.inject({ url: '/api/download/album/1' })).statusCode).toBe(503);
    await app.close();
  });
});

describe('archiveNames', () => {
  it('keeps the album folder and disc subfolders', () => {
    expect(
      archiveNames(['/m/A/Album/CD 1/01.flac', '/m/A/Album/CD 2/01.flac', '/m/A/Album/x.flac']),
    ).toEqual(['Album/CD 1/01.flac', 'Album/CD 2/01.flac', 'Album/x.flac']);
  });

  it('uses the containing folder for a single file', () => {
    expect(archiveNames(['/m/A/Album/01.flac'])).toEqual(['Album/01.flac']);
  });
});
