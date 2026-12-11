import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SearchResults } from '@musicmash/shared';
import { buildApp } from './app';
import { loadConfig } from './config';
import type { LidarrClient } from './lidarr';
import type { MusicBrainzClient } from './musicbrainz';

const NOW_RELEASE = '258c907f-2925-48da-ab48-9b594f4410ab';
const FOLKLORE_RELEASE = 'eacebff7-132c-4553-8946-7dd80d478643';

const artists = [
  {
    id: 1,
    artistName: 'Michael Bublé',
    foreignArtistId: 'mb-buble',
    statistics: { trackFileCount: 2 },
  },
  {
    id: 2,
    artistName: 'Metallica',
    foreignArtistId: 'mb-metallica',
    statistics: { trackFileCount: 1 },
  },
  {
    id: 3,
    artistName: 'Taylor Swift',
    foreignArtistId: 'mb-taylor',
    statistics: { trackFileCount: 1 },
  },
  {
    id: 5,
    artistName: 'Various Artists',
    foreignArtistId: '89ad4ac3-39f7-470e-963a-56509c546377',
    statistics: { trackFileCount: 2 },
  },
];

const album = (
  id: number,
  artistId: number,
  title: string,
  trackFileCount: number,
  release?: string,
) => ({
  id,
  artistId,
  title,
  artist: { artistName: artists.find((artist) => artist.id === artistId)!.artistName },
  releases: release ? [{ foreignReleaseId: release, monitored: true }] : [],
  statistics: { trackCount: 2, trackFileCount, sizeOnDisk: 1 },
});

const albums = [
  album(12, 1, 'Christmas', 2),
  album(13, 1, 'Unreleased Demos', 0),
  album(160, 2, 'Kill ’Em All', 1),
  album(79, 3, 'folklore', 1, FOLKLORE_RELEASE),
  album(291, 5, 'Now That’s What I Call Christmas', 2, NOW_RELEASE),
];

const track = (
  id: number,
  albumId: number,
  title: string,
  trackFileId: number,
  foreignTrackId?: string,
) => ({
  id,
  albumId,
  title,
  absoluteTrackNumber: 1,
  mediumNumber: 1,
  duration: 200_000,
  foreignTrackId,
  trackFileId,
  hasFile: trackFileId > 0,
});

const tracksByArtist: Record<number, ReturnType<typeof track>[]> = {
  1: [
    track(1, 12, 'White Christmas', 101),
    track(2, 12, 'Jingle Bells', 102),
    track(3, 13, 'Demo', 0),
  ],
  2: [track(4, 160, 'Seek & Destroy', 103)],
  3: [track(5, 79, 'exile', 104, 'mb-exile')],
  5: [
    track(6, 291, 'Fairytale of New York', 105, 'mb-fairytale'),
    track(7, 291, 'Merry Christmas', 106, 'mb-merry'),
  ],
};

const lidarr = {
  getArtists: async () => artists,
  getAllAlbums: async () => albums,
  getArtistTracks: async (artistId: number) => tracksByArtist[artistId] ?? [],
  getArtistTrackFiles: async (artistId: number) =>
    (tracksByArtist[artistId] ?? [])
      .filter((t) => t.hasFile)
      .map((t) => ({
        id: t.trackFileId,
        artistId,
        albumId: t.albumId,
        path: `/music/${t.trackFileId}.flac`,
        size: 1,
        quality: { quality: { name: 'FLAC' } },
      })),
} as unknown as LidarrClient;

const credit = (text: string, ...names: string[]) => ({
  credit: text,
  artists: names.map((name, index) => ({
    mbid: `mb-${name}`,
    name,
    joinPhrase: index < names.length - 1 ? ' & ' : '',
  })),
});

describe('search', () => {
  let root: string;
  let app: FastifyInstance;
  const getReleaseCredits = vi.fn(async (releaseId: string) =>
    releaseId === NOW_RELEASE
      ? {
          'mb-fairytale': credit('The Pogues feat. Kirsty MacColl', 'The Pogues', 'Kirsty MacColl'),
          'mb-merry': credit('Ed Sheeran & Elton John', 'Ed Sheeran', 'Elton John'),
        }
      : { 'mb-exile': credit('Taylor Swift featuring Bon Iver', 'Taylor Swift', 'Bon Iver') },
  );

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'musicmash-search-'));
    app = await buildApp(loadConfig({ LOG_LEVEL: 'silent', CONFIG_DIR: join(root, 'config') }), {
      lidarr,
      musicBrainz: { getReleaseCredits } as unknown as MusicBrainzClient,
    });
  });

  afterAll(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  const search = async (q: string, extra: Record<string, string> = {}) => {
    const response = await app.inject({ url: '/api/search', query: { q, ...extra } });
    expect(response.statusCode).toBe(200);
    return response.json<SearchResults>();
  };
  const titles = (results: SearchResults) => ({
    artists: results.artists.map((a) => a.name),
    albums: results.albums.map((a) => a.title),
    tracks: results.tracks.map((t) => t.title),
  });

  it('matches across fields with typos, prefixes and without accents', async () => {
    expect(titles(await search('buble'))).toMatchObject({
      artists: ['Michael Bublé'],
      albums: expect.arrayContaining(['Christmas']),
    });
    expect(titles(await search('metalica')).artists).toEqual(['Metallica']);
    expect(titles(await search('kill em'))).toMatchObject({ albums: ['Kill ’Em All'] });
    expect(titles(await search('chris')).albums).toEqual(
      expect.arrayContaining(['Christmas', 'Now That’s What I Call Christmas']),
    );
  });

  it('requires every word to match, in any field', async () => {
    const { tracks } = await search('white buble');
    expect(tracks.map((t) => t.title)).toEqual(['White Christmas']);
    expect((await search('white metallica')).totals).toEqual({ artists: 0, albums: 0, tracks: 0 });
  });

  it('restricts filtered words to their field', async () => {
    expect(titles(await search('title:christmas'))).toEqual({
      artists: [],
      albums: [],
      tracks: ['White Christmas', 'Merry Christmas'],
    });
    expect(titles(await search('album:christmas title:jingle')).tracks).toEqual(['Jingle Bells']);
    expect(titles(await search('artist:metallica')).albums).toEqual(['Kill ’Em All']);
  });

  it('matches quoted phrases exactly', async () => {
    expect(titles(await search('"new york"')).tracks).toEqual(['Fairytale of New York']);
    expect((await search('"york new"')).totals.tracks).toBe(0);
  });

  it('hides albums and tracks without files unless asked', async () => {
    expect(titles(await search('demo')).albums).toEqual([]);
    const all = titles(await search('demo', { files: 'all' }));
    expect(all.albums).toEqual(['Unreleased Demos']);
    expect(all.tracks).toEqual(['Demo']);
  });

  it('limits results per type and reports totals', async () => {
    const results = await search('christmas', { limit: '1' });
    expect(results.tracks).toHaveLength(1);
    // Two titles plus two more tracks on albums named Christmas.
    expect(results.totals.tracks).toBe(4);
    expect(results.tracks[0]).toMatchObject({
      albumTitle: expect.any(String),
      file: { id: expect.any(Number) },
    });
  });

  it('finds featured artists once their credits have been fetched in the background', async () => {
    await vi.waitFor(async () => {
      expect(titles(await search('kirsty')).tracks).toEqual(['Fairytale of New York']);
    });
    expect(getReleaseCredits.mock.calls[0]?.[0]).toBe(NOW_RELEASE);
    expect(titles(await search('artist:"bon iver"')).tracks).toEqual(['exile']);
    const [hit] = (await search('ed sheeran christmas')).tracks;
    expect(hit).toMatchObject({ title: 'Merry Christmas', credit: 'Ed Sheeran & Elton John' });
    expect(titles(await search('artist:"various artists" title:merry')).tracks).toEqual([
      'Merry Christmas',
    ]);
  });

  it.each<Record<string, string>>([
    {},
    { q: '' },
    { q: 'x'.repeat(201) },
    { q: 'a', limit: '0' },
    { q: 'a', files: 'x' },
  ])('rejects invalid query %j', async (query) => {
    expect((await app.inject({ url: '/api/search', query })).statusCode).toBe(400);
  });
});

describe('search without Lidarr', () => {
  it('responds 503', async () => {
    const app = await buildApp(loadConfig({ LOG_LEVEL: 'silent' }), { lidarr: null });
    expect((await app.inject({ url: '/api/search?q=a' })).statusCode).toBe(503);
    await app.close();
  });
});
