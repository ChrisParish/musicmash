import MiniSearch, { type Query, type SearchResult } from 'minisearch';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import type {
  AlbumSearchHit,
  ArtistSummary,
  SearchResults,
  TrackSearchHit,
} from '@musicmash/shared';
import type { CreditsService } from './credits';
import { NotConfiguredError } from './errors';
import { WorkerPool } from './jobs';
import type { LidarrAlbum, LidarrClient } from './lidarr';
import { toAlbumSummary, toArtistSummary, toTrackFileInfo } from './library';
import type { ReleaseCredits } from './musicbrainz';
import { normalize, parseQuery, type SearchClause, type SearchField } from './searchQuery';

const REFRESH_MS = 15 * 60_000;
const WARM_BATCH = 25;
const VARIOUS_ARTISTS_MBID = '89ad4ac3-39f7-470e-963a-56509c546377';
const FIELDS: SearchField[] = ['title', 'album', 'artist'];

declare module 'fastify' {
  interface FastifyInstance {
    searchIndex: SearchIndex;
  }
}

interface SearchDoc {
  id: string;
  type: 'artist' | 'album' | 'track';
  ref: number;
  hasFiles: boolean;
  title?: string;
  album?: string;
  artist?: string;
}

interface Snapshot {
  index: MiniSearch<SearchDoc>;
  artists: Map<number, ArtistSummary>;
  albums: Map<number, AlbumSearchHit>;
  tracks: Map<number, TrackSearchHit>;
  /** Releases ordered for credit warming: compilations first. */
  releaseIds: string[];
}

export interface SearchIndexOptions {
  lidarr: LidarrClient | null;
  credits: CreditsService;
  log: FastifyBaseLogger;
  refreshMs?: number;
}

const monitoredRelease = (album: LidarrAlbum) =>
  (album.releases?.find((release) => release.monitored) ?? album.releases?.[0])?.foreignReleaseId;

const isCompilation = (album: LidarrAlbum, artistMbid: string | null | undefined) =>
  artistMbid === VARIOUS_ARTISTS_MBID || (album.secondaryTypes ?? []).includes('Compilation');

// Typo tolerance only for longer words, so short queries stay precise.
const fuzzy = (term: string) => (term.length >= 4 ? 0.2 : false);

/**
 * In-memory full-text index of the Lidarr library. Built on the first search, then refreshed
 * every 15 minutes. Track artists include MusicBrainz credits already in the cache, which is
 * filled in the background (compilations first) so featured artists become searchable.
 */
export class SearchIndex {
  #snapshot: Snapshot | null = null;
  #building: Promise<Snapshot> | null = null;
  #timer: NodeJS.Timeout | undefined;
  #warming = false;
  readonly #controller = new AbortController();
  readonly #pool = new WorkerPool(4);

  constructor(readonly options: SearchIndexOptions) {}

  close() {
    clearInterval(this.#timer);
    this.#controller.abort(new Error('Shutting down'));
  }

  refresh(): Promise<Snapshot> {
    this.#building ??= this.#build()
      .then((snapshot) => {
        this.#snapshot = snapshot;
        this.#timer ??= setInterval(
          () => void this.refresh().catch(() => undefined),
          this.options.refreshMs ?? REFRESH_MS,
        ).unref();
        void this.#warm(snapshot.releaseIds);
        return snapshot;
      })
      .catch((error: unknown) => {
        this.options.log.warn({ err: error }, 'Building the search index failed');
        throw error;
      })
      .finally(() => (this.#building = null));
    return this.#building;
  }

  async search(query: string, { limit, hasFiles }: { limit: number; hasFiles: boolean }) {
    const snapshot = this.#snapshot ?? (await this.refresh());
    const results: SearchResults = {
      artists: [],
      albums: [],
      tracks: [],
      totals: { artists: 0, albums: 0, tracks: 0 },
    };
    const clauses = parseQuery(query);
    if (clauses.length === 0) return results;

    const phrases = clauses.filter((clause) => clause.phrase);
    const matches = snapshot.index.search(toMiniSearchQuery(clauses), {
      filter: (result) =>
        (!hasFiles || result.hasFiles) && phrases.every((phrase) => phraseMatches(result, phrase)),
    });

    for (const match of matches) {
      const type = match.type as SearchDoc['type'];
      const ref = match.ref as number;
      const bucket = `${type}s` as const;
      results.totals[bucket]++;
      if (results[bucket].length >= limit) continue;
      if (type === 'artist') results.artists.push(snapshot.artists.get(ref)!);
      else if (type === 'album') results.albums.push(snapshot.albums.get(ref)!);
      else results.tracks.push(snapshot.tracks.get(ref)!);
    }
    return results;
  }

  async #build(): Promise<Snapshot> {
    const { lidarr, credits } = this.options;
    if (!lidarr) throw new NotConfiguredError();
    const signal = this.#controller.signal;
    const [artists, albums] = await Promise.all([lidarr.getArtists(), lidarr.getAllAlbums()]);
    const perArtist = await Promise.all(
      artists.map((artist) =>
        this.#pool.run(
          () =>
            Promise.all([lidarr.getArtistTracks(artist.id), lidarr.getArtistTrackFiles(artist.id)]),
          signal,
        ),
      ),
    );
    const albumCredits = new Map<number, ReleaseCredits | null>(
      await Promise.all(
        albums.map(async (album) => {
          const releaseId = monitoredRelease(album);
          const cached = releaseId
            ? await credits.releaseCredits(releaseId, { network: false })
            : null;
          return [album.id, cached] as const;
        }),
      ),
    );

    const docs: SearchDoc[] = [];
    const snapshot: Snapshot = {
      index: new MiniSearch<SearchDoc>({
        fields: FIELDS,
        storeFields: ['type', 'ref', 'hasFiles', ...FIELDS],
        processTerm: (term) => normalize(term).replace(/'/g, '') || null,
        searchOptions: { boost: { title: 1.5 }, fuzzy, prefix: true },
      }),
      artists: new Map(),
      albums: new Map(),
      tracks: new Map(),
      releaseIds: [],
    };

    const artistsById = new Map(artists.map((artist) => [artist.id, artist]));
    for (const artist of artists) {
      snapshot.artists.set(artist.id, toArtistSummary(artist, 250));
      docs.push({
        id: `artist:${artist.id}`,
        type: 'artist',
        ref: artist.id,
        hasFiles: (artist.statistics?.trackFileCount ?? 0) > 0,
        artist: artist.artistName,
      });
    }

    const albumsById = new Map(albums.map((album) => [album.id, album]));
    for (const album of albums) {
      const artist = artistsById.get(album.artistId);
      const artistName = album.artist?.artistName ?? artist?.artistName ?? '';
      snapshot.albums.set(album.id, { ...toAlbumSummary(album), artistName });
      docs.push({
        id: `album:${album.id}`,
        type: 'album',
        ref: album.id,
        hasFiles: (album.statistics?.trackFileCount ?? 0) > 0,
        album: album.title,
        artist: artistName,
      });
    }
    snapshot.releaseIds = albums
      .map((album) => ({
        releaseId: monitoredRelease(album),
        first: isCompilation(album, artistsById.get(album.artistId)?.foreignArtistId),
      }))
      .filter((entry): entry is { releaseId: string; first: boolean } => !!entry.releaseId)
      .sort((a, b) => Number(b.first) - Number(a.first))
      .map((entry) => entry.releaseId);

    for (const [tracks, files] of perArtist) {
      const filesById = new Map(files.map((file) => [file.id, file]));
      for (const track of tracks) {
        const album = albumsById.get(track.albumId);
        if (!album) continue;
        const albumArtist = snapshot.albums.get(album.id)!.artistName;
        const credit = track.foreignTrackId
          ? albumCredits.get(album.id)?.[track.foreignTrackId]?.credit
          : undefined;
        const file = track.hasFile ? filesById.get(track.trackFileId) : undefined;
        snapshot.tracks.set(track.id, {
          id: track.id,
          title: track.title,
          credit: credit || albumArtist,
          albumId: album.id,
          albumTitle: album.title,
          albumArtist,
          coverUrl: snapshot.albums.get(album.id)!.coverUrl,
          duration: track.duration,
          file: file ? toTrackFileInfo(file) : null,
        });
        docs.push({
          id: `track:${track.id}`,
          type: 'track',
          ref: track.id,
          hasFiles: file !== undefined,
          title: track.title,
          album: album.title,
          artist: credit && credit !== albumArtist ? `${credit}\n${albumArtist}` : albumArtist,
        });
      }
    }

    snapshot.index.addAll(docs);
    this.options.log.info(
      { artists: artists.length, albums: albums.length, tracks: snapshot.tracks.size },
      'Search index built',
    );
    return snapshot;
  }

  /** Fetches missing credits in batches, rebuilding the index after each batch that added any. */
  async #warm(releaseIds: string[]) {
    if (this.#warming) return;
    this.#warming = true;
    try {
      for (let start = 0; start < releaseIds.length; start += WARM_BATCH) {
        const { fetched, failed } = await this.options.credits.warm(
          releaseIds.slice(start, start + WARM_BATCH),
          this.#controller.signal,
        );
        if (this.#controller.signal.aborted) return;
        if (fetched > 0) await this.refresh().catch(() => undefined);
        // Resume at the next scheduled refresh rather than pressing on through an outage.
        if (failed) return;
      }
    } finally {
      this.#warming = false;
    }
  }
}

function toMiniSearchQuery(clauses: SearchClause[]): Query {
  return {
    combineWith: 'AND',
    queries: clauses.map((clause) => ({
      queries: [clause.text],
      combineWith: 'AND',
      ...(clause.field ? { fields: [clause.field] } : {}),
      ...(clause.phrase ? { fuzzy: false, prefix: false } : {}),
    })),
  };
}

function phraseMatches(result: SearchResult, phrase: SearchClause) {
  const needle = normalize(phrase.text);
  return (phrase.field ? [phrase.field] : FIELDS).some((field) =>
    normalize(String(result[field] ?? '')).includes(needle),
  );
}

const searchParams = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  files: z.enum(['with', 'all']).default('with'),
});

export async function searchRoutes(app: FastifyInstance, { index }: { index: SearchIndex }) {
  app.get('/api/search', async (request): Promise<SearchResults> => {
    const { q, limit, files } = searchParams.parse(request.query);
    return index.search(q, { limit, hasFiles: files === 'with' });
  });
}
