import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AlbumCredits } from '@musicmash/shared';
import { buildApp } from './app';
import { loadConfig } from './config';
import { CreditsService } from './credits';
import type { LidarrClient } from './lidarr';
import { createMusicBrainzClient, MusicBrainzError, type MusicBrainzClient } from './musicbrainz';
import { readArtistTags } from './tags';

const exec = promisify(execFile);
const hasFfmpeg = (() => {
  try {
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const RELEASE = '258c907f-2925-48da-ab48-9b594f4410ab';
const POGUES = '3a2d9d47-0a0b-4b1c-9c3e-5a8f2a3c3a01';
const KIRSTY = '7c1b2a55-1e0b-4b8b-9a0d-2e6c1f4d5a02';

const releaseJson = {
  id: RELEASE,
  media: [
    {
      tracks: [
        {
          id: 'mb-track-1',
          'artist-credit': [
            {
              name: 'The Pogues',
              joinphrase: ' feat. ',
              artist: { id: POGUES, name: 'The Pogues' },
            },
            {
              name: 'Kirsty MacColl',
              joinphrase: '',
              artist: { id: KIRSTY, name: 'Kirsty MacColl' },
            },
          ],
        },
        { id: 'mb-track-2', 'artist-credit': [] },
      ],
    },
  ],
};

describe('MusicBrainz client', () => {
  it('requests release credits with an identifying User-Agent', async () => {
    const fetch = vi.fn(async () => Response.json(releaseJson));
    const client = createMusicBrainzClient({ userAgent: 'MusicMash/test ( x )', fetch });
    const credits = await client.getReleaseCredits(RELEASE);

    expect(credits).toEqual({
      'mb-track-1': {
        credit: 'The Pogues feat. Kirsty MacColl',
        artists: [
          { mbid: POGUES, name: 'The Pogues', joinPhrase: ' feat. ' },
          { mbid: KIRSTY, name: 'Kirsty MacColl', joinPhrase: '' },
        ],
      },
    });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      `https://musicbrainz.org/ws/2/release/${RELEASE}?inc=recordings+artist-credits&fmt=json`,
    );
    expect(new Headers(init.headers).get('user-agent')).toBe('MusicMash/test ( x )');
  });

  it('rejects invalid release IDs without a request', async () => {
    const fetch = vi.fn();
    const client = createMusicBrainzClient({ userAgent: 'x', fetch });
    await expect(client.getReleaseCredits('../../etc')).rejects.toBeInstanceOf(MusicBrainzError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports HTTP errors', async () => {
    const client = createMusicBrainzClient({
      userAgent: 'x',
      fetch: async () => new Response('gone', { status: 500 }),
    });
    await expect(client.getReleaseCredits(RELEASE)).rejects.toMatchObject({ status: 500 });
  });

  it('retries rate-limit responses, honouring Retry-After, before giving up', async () => {
    const fetch = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(new Response('', { status: 503, headers: { 'retry-after': '0.01' } }))
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(Response.json(releaseJson));
    const client = createMusicBrainzClient({ userAgent: 'x', fetch, retryDelayMs: 5 });
    await expect(client.getReleaseCredits(RELEASE)).resolves.toHaveProperty('mb-track-1');
    expect(fetch).toHaveBeenCalledTimes(3);

    const limited = createMusicBrainzClient({
      userAgent: 'x',
      retryDelayMs: 1,
      maxRetries: 2,
      fetch: async () => new Response('', { status: 503 }),
    });
    await expect(limited.getReleaseCredits(RELEASE)).rejects.toMatchObject({ status: 503 });
  });

  it('spaces requests out to respect the rate limit', async () => {
    const starts: number[] = [];
    const client = createMusicBrainzClient({
      userAgent: 'x',
      minIntervalMs: 60,
      fetch: async () => {
        starts.push(Date.now());
        return Response.json(releaseJson);
      },
    });
    await Promise.all([client.getReleaseCredits(RELEASE), client.getReleaseCredits(RELEASE)]);
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(55);
  });
});

describe('album credits', () => {
  let root: string;
  let musicRoot: string;
  const apps: FastifyInstance[] = [];

  const track = (id: number, foreignTrackId: string, trackFileId: number) => ({
    id,
    albumId: 291,
    title: `Track ${id}`,
    absoluteTrackNumber: id,
    mediumNumber: 1,
    duration: 1000,
    foreignTrackId,
    trackFileId,
    hasFile: trackFileId > 0,
  });

  const lidarr = () =>
    ({
      getAlbum: async () => ({
        id: 291,
        artistId: 5,
        title: 'Now Christmas',
        artist: { artistName: 'Various Artists' },
        releases: [
          { foreignReleaseId: '8fc3a511-3aa5-4219-b621-bde9a5896007', monitored: false },
          { foreignReleaseId: RELEASE, monitored: true },
        ],
      }),
      getTracks: async () => [
        track(1, 'mb-track-1', 11),
        track(2, 'mb-track-2', 12),
        track(3, 'mb-track-3', 0),
      ],
      getTrackFiles: async () =>
        [11, 12].map((id) => ({
          id,
          artistId: 5,
          albumId: 291,
          path: join(musicRoot, `${id}.flac`),
          size: 1,
        })),
      getArtists: async () => [
        { id: 14, artistName: 'The Pogues', foreignArtistId: POGUES },
        { id: 13, artistName: 'The Waitresses', foreignArtistId: 'other' },
      ],
    }) as unknown as LidarrClient;

  const readTags = vi.fn(async (path: string) =>
    path.endsWith('12.flac')
      ? { artist: 'The Waitresses & Friends', artists: ['The Waitresses', 'Friends'] }
      : { artist: 'Tag Artist', artists: ['Tag Artist'] },
  );

  async function credits(musicBrainz: MusicBrainzClient | null) {
    const app = await buildApp(
      loadConfig({
        LOG_LEVEL: 'silent',
        MUSIC_ROOT: musicRoot,
        CONFIG_DIR: join(root, 'config'),
        CACHE_DIR: join(root, 'cache'),
      }),
      { lidarr: lidarr(), musicBrainz, readTags },
    );
    apps.push(app);
    const response = await app.inject({ url: '/api/albums/291/credits' });
    expect(response.statusCode).toBe(200);
    return response.json<AlbumCredits>();
  }

  const mbClient = (impl: () => Promise<unknown>) => {
    const getReleaseCredits = vi.fn(impl);
    return { client: { getReleaseCredits } as unknown as MusicBrainzClient, getReleaseCredits };
  };
  const workingMb = () =>
    mbClient(async () => ({
      'mb-track-1': {
        credit: 'The Pogues feat. Kirsty MacColl',
        artists: [
          { mbid: POGUES, name: 'The Pogues', joinPhrase: ' feat. ' },
          { mbid: KIRSTY, name: 'Kirsty MacColl', joinPhrase: '' },
        ],
      },
    }));
  const failingMb = () =>
    mbClient(async () => {
      throw new MusicBrainzError('offline', null);
    });

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'musicmash-credits-'));
    musicRoot = join(root, 'music');
    await mkdir(musicRoot);
    await writeFile(join(musicRoot, '11.flac'), 'x');
    await writeFile(join(musicRoot, '12.flac'), 'x');
  });

  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()));
    await rm(root, { recursive: true, force: true });
  });

  it('combines MusicBrainz credits, file tags and the album artist', async () => {
    const mb = workingMb();
    const { tracks } = await credits(mb.client);

    expect(mb.getReleaseCredits).toHaveBeenCalledWith(RELEASE);
    expect(tracks[1]).toEqual({
      credit: 'The Pogues feat. Kirsty MacColl',
      artists: [
        { name: 'The Pogues', joinPhrase: ' feat. ', mbid: POGUES, artistId: 14 },
        { name: 'Kirsty MacColl', joinPhrase: '', mbid: KIRSTY, artistId: null },
      ],
      source: 'musicbrainz',
    });
    expect(tracks[2]).toEqual({
      credit: 'The Waitresses & Friends',
      artists: [
        { name: 'The Waitresses', joinPhrase: ', ', mbid: null, artistId: 13 },
        { name: 'Friends', joinPhrase: '', mbid: null, artistId: null },
      ],
      source: 'tags',
    });
    expect(tracks[3]).toMatchObject({ credit: 'Various Artists', source: 'lidarr' });
    expect(readTags).toHaveBeenCalledTimes(1);
  });

  it('reuses the on-disk cache without calling MusicBrainz', async () => {
    const cacheFile = join(root, 'config', 'musicbrainz', `${RELEASE}.json`);
    expect(JSON.parse(await readFile(cacheFile, 'utf8'))).toHaveProperty('fetchedAt');

    const mb = failingMb();
    const { tracks } = await credits(mb.client);
    expect(tracks[1]?.source).toBe('musicbrainz');
    expect(mb.getReleaseCredits).not.toHaveBeenCalled();
  });

  it('uses a stale cache when a refresh fails, and backs off before retrying', async () => {
    const cacheFile = join(root, 'config', 'musicbrainz', `${RELEASE}.json`);
    const cached = JSON.parse(await readFile(cacheFile, 'utf8'));
    await writeFile(cacheFile, JSON.stringify({ ...cached, fetchedAt: 0 }));

    const mb = failingMb();
    const app = await buildApp(
      loadConfig({ LOG_LEVEL: 'silent', MUSIC_ROOT: musicRoot, CONFIG_DIR: join(root, 'config') }),
      { lidarr: lidarr(), musicBrainz: mb.client, readTags },
    );
    apps.push(app);
    for (let i = 0; i < 2; i++) {
      const { tracks } = (
        await app.inject({ url: '/api/albums/291/credits' })
      ).json<AlbumCredits>();
      expect(tracks[1]?.source).toBe('musicbrainz');
    }
    expect(mb.getReleaseCredits).toHaveBeenCalledTimes(1);
  });

  it('falls back to tags when MusicBrainz is unavailable and nothing is cached', async () => {
    await rm(join(root, 'config'), { recursive: true, force: true });
    const { tracks } = await credits(failingMb().client);
    expect(tracks[1]).toMatchObject({ credit: 'Tag Artist', source: 'tags' });
    expect(tracks[3]?.source).toBe('lidarr');
  });

  it('works with MusicBrainz disabled', async () => {
    const { tracks } = await credits(null);
    expect(tracks[1]?.source).toBe('tags');
  });
});

describe('CreditsService.warm', () => {
  const service = (getReleaseCredits: MusicBrainzClient['getReleaseCredits'], cacheDir: string) =>
    new CreditsService({
      lidarr: null,
      resolvePath: () => null,
      musicBrainz: { getReleaseCredits } as MusicBrainzClient,
      readTags: async () => ({ artist: null, artists: [] }),
      cacheDir,
      log: { warn: () => undefined } as never,
    });
  const ids = [
    RELEASE,
    '8fc3a511-3aa5-4219-b621-bde9a5896007',
    'f43addc2-37e4-4caa-a23f-3703c3762e00',
  ];

  it('fetches uncached releases, skips cached ones and caches 404s as empty', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'musicmash-warm-'));
    const get = vi.fn(async (id: string) => {
      if (id === ids[1]) throw new MusicBrainzError('not found', 404);
      return {};
    });
    expect(await service(get, dir).warm(ids, new AbortController().signal)).toEqual({
      fetched: 3,
      failed: false,
    });
    expect(await service(get, dir).warm(ids, new AbortController().signal)).toEqual({
      fetched: 0,
      failed: false,
    });
    expect(get).toHaveBeenCalledTimes(3);
    await rm(dir, { recursive: true, force: true });
  });

  it('stops at the first failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'musicmash-warm-'));
    const get = vi.fn(async () => {
      throw new MusicBrainzError('busy', 503);
    });
    expect(await service(get, dir).warm(ids, new AbortController().signal)).toEqual({
      fetched: 0,
      failed: true,
    });
    expect(get).toHaveBeenCalledTimes(1);
    await rm(dir, { recursive: true, force: true });
  });
});

describe.skipIf(!hasFfmpeg)('readArtistTags', () => {
  it('reads ARTIST and multi-valued ARTISTS from FLAC and Ogg Opus', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'musicmash-tags-'));
    const make = (name: string, codec: string) =>
      exec('ffmpeg', [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=duration=0.2',
        '-c:a',
        codec,
        '-metadata',
        'ARTIST=Ed Sheeran & Elton John',
        '-metadata',
        'ARTISTS=Ed Sheeran;Elton John',
        join(dir, name),
      ]);
    await make('a.flac', 'flac');
    await make('a.opus', 'libopus');

    for (const name of ['a.flac', 'a.opus']) {
      expect(await readArtistTags(join(dir, name))).toEqual({
        artist: 'Ed Sheeran & Elton John',
        artists: ['Ed Sheeran', 'Elton John'],
      });
    }
    await rm(dir, { recursive: true, force: true });
  });
});
