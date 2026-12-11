import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';
import { loadConfig } from './config';
import { LidarrError, type LidarrClient } from './lidarr';
import { mediaUrl } from './library';

const images = (prefix: string, ...types: string[]) =>
  types.map((coverType) => ({
    coverType,
    url: `${prefix}/${coverType}.jpg?lastWrite=638000000000000000`,
    extension: '.jpg',
  }));

const stub = {
  getArtists: vi.fn(async () => [
    { id: 2, artistName: 'Zed', sortName: 'zed' },
    {
      id: 1,
      artistName: 'The Band',
      sortName: 'band, the',
      images: images('/MediaCover/1', 'poster', 'fanart'),
      statistics: { albumCount: 2, trackCount: 20, trackFileCount: 10, sizeOnDisk: 1000 },
    },
  ]),
  getArtist: vi.fn(async (id: number) => {
    if (id !== 1) throw new LidarrError('missing', 404);
    return {
      id: 1,
      artistName: 'The Band',
      overview: 'Bio',
      images: images('/MediaCover/1', 'poster', 'fanart'),
    };
  }),
  getAlbums: vi.fn(async () => [
    { id: 10, artistId: 1, title: 'Old', releaseDate: '1999-01-01T00:00:00Z', albumType: 'Album' },
    {
      id: 11,
      artistId: 1,
      title: 'New',
      releaseDate: '2020-01-01T00:00:00Z',
      albumType: 'EP',
      images: images('/MediaCover/Albums/11', 'cover'),
    },
  ]),
  getAlbum: vi.fn(async () => ({
    id: 11,
    artistId: 1,
    title: 'New',
    artist: { artistName: 'The Band' },
    media: [{ mediumNumber: 1, mediumName: '', mediumFormat: 'CD' }],
  })),
  getTracks: vi.fn(async () => [
    {
      id: 2,
      albumId: 11,
      title: 'Second',
      trackNumber: '2',
      absoluteTrackNumber: 2,
      mediumNumber: 1,
      duration: 1000,
      trackFileId: 0,
      hasFile: false,
    },
    {
      id: 1,
      albumId: 11,
      title: 'First',
      trackNumber: '1',
      absoluteTrackNumber: 1,
      mediumNumber: 1,
      duration: 2000,
      trackFileId: 5,
      hasFile: true,
    },
  ]),
  getTrackFiles: vi.fn(async () => [
    {
      id: 5,
      artistId: 1,
      albumId: 11,
      path: '/mnt/music/The Band/New/01 First.FLAC',
      size: 123,
      quality: { quality: { name: 'FLAC' } },
      mediaInfo: { audioCodec: 'FLAC', audioBitRate: '900 kbps', audioBits: '' },
    },
  ]),
  getTrackFile: vi.fn(async () => {
    throw new LidarrError('missing', 404);
  }),
  getAllAlbums: vi.fn(async () => []),
  getArtistTracks: vi.fn(async () => []),
  getArtistTrackFiles: vi.fn(async () => []),
  getMediaCover: vi.fn(
    async () => new Response('jpeg-bytes', { headers: { 'content-type': 'image/jpeg' } }),
  ),
} satisfies LidarrClient;

const config = loadConfig({ LOG_LEVEL: 'silent' });

describe('library routes', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp(config, { lidarr: stub });
  });

  afterAll(() => app.close());

  it('lists artists sorted by sort name with poster URLs', async () => {
    const response = await app.inject({ url: '/api/artists' });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.map((a: { name: string }) => a.name)).toEqual(['The Band', 'Zed']);
    expect(body[0]).toMatchObject({
      trackFileCount: 10,
      posterUrl: '/api/media/artist/1/poster-250.jpg?v=638000000000000000',
    });
    expect(body[1].posterUrl).toBeNull();
  });

  it('returns artist details with albums newest first', async () => {
    const response = await app.inject({ url: '/api/artists/1' });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({
      overview: 'Bio',
      posterUrl: '/api/media/artist/1/poster-500.jpg?v=638000000000000000',
      fanartUrl: '/api/media/artist/1/fanart.jpg?v=638000000000000000',
    });
    expect(body.albums.map((a: { title: string }) => a.title)).toEqual(['New', 'Old']);
    expect(body.albums[0].coverUrl).toBe('/api/media/album/11/cover-500.jpg?v=638000000000000000');
  });

  it('maps Lidarr 404s to 404', async () => {
    const response = await app.inject({ url: '/api/artists/99' });
    expect(response.statusCode).toBe(404);
  });

  it.each(['/api/artists/abc', '/api/artists/0', '/api/artists/-1', '/api/albums/1.5'])(
    'rejects invalid id %s',
    async (url) => {
      expect((await app.inject({ url })).statusCode).toBe(400);
    },
  );

  it('merges tracks with their files and hides file paths', async () => {
    const response = await app.inject({ url: '/api/albums/11' });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.artistName).toBe('The Band');
    expect(body.tracks.map((t: { title: string }) => t.title)).toEqual(['First', 'Second']);
    expect(body.tracks[0].file).toEqual({
      id: 5,
      size: 123,
      extension: 'flac',
      quality: 'FLAC',
      codec: 'FLAC',
      bitrate: '900 kbps',
      sampleRate: null,
      bitDepth: null,
      channels: null,
    });
    expect(body.tracks[1].file).toBeNull();
    expect(response.body).not.toContain('/mnt/music');
  });

  it('proxies media covers with caching headers', async () => {
    const response = await app.inject({ url: '/api/media/album/11/cover-500.jpg?v=1' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/jpeg');
    expect(response.headers['cache-control']).toContain('immutable');
    expect(response.body).toBe('jpeg-bytes');
    expect(stub.getMediaCover).toHaveBeenCalledWith('album', 11, 'cover-500.jpg');
  });

  it.each([
    '/api/media/artist/1/..%2F..%2Fconfig.xml',
    '/api/media/artist/1/poster.svg',
    '/api/media/series/1/poster.jpg',
    '/api/media/artist/1/poster.jpg%00.png',
  ])('rejects unsafe media request %s', async (url) => {
    stub.getMediaCover.mockClear();
    expect((await app.inject({ url })).statusCode).toBe(400);
    expect(stub.getMediaCover).not.toHaveBeenCalled();
  });

  it('reports Lidarr failures as 502', async () => {
    stub.getArtists.mockRejectedValueOnce(new LidarrError('down', null));
    expect((await app.inject({ url: '/api/artists' })).statusCode).toBe(502);
  });
});

describe('library routes without Lidarr', () => {
  it('responds 503', async () => {
    const app = await buildApp(config, { lidarr: null });
    expect((await app.inject({ url: '/api/artists' })).statusCode).toBe(503);
    await app.close();
  });
});

describe('mediaUrl', () => {
  it('skips images Lidarr has not cached locally', () => {
    expect(
      mediaUrl('album', 1, [{ coverType: 'disc', url: '/MediaCover/Albums/1/disc.jpg' }], 'disc'),
    ).toBeNull();
  });

  it('keeps the original extension', () => {
    expect(
      mediaUrl(
        'artist',
        1,
        [{ coverType: 'clearlogo', url: '/x.png?lastWrite=5', extension: '.png' }],
        'clearlogo',
      ),
    ).toBe('/api/media/artist/1/clearlogo.png?v=5');
  });
});
