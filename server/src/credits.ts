import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AlbumCredits, CreditedArtist, TrackCredit } from '@musicmash/shared';
import { NotConfiguredError } from './errors';
import type { LocalFile, PathResolver } from './files';
import { localTrackFile } from './files';
import { WorkerPool } from './jobs';
import type { LidarrClient, LidarrTrackFile } from './lidarr';
import { idParams } from './library';
import {
  isMusicBrainzId,
  MusicBrainzError,
  releaseCreditSchema,
  type MusicBrainzClient,
  type ReleaseCredits,
} from './musicbrainz';
import type { ArtistTags, TagReader } from './tags';

const CACHE_MAX_AGE_MS = 30 * 24 * 3_600_000;
const RETRY_AFTER_FAILURE_MS = 10 * 60_000;
const TAG_CACHE_LIMIT = 10_000;

const cacheFileSchema = z.object({
  fetchedAt: z.number(),
  tracks: z.record(z.string(), releaseCreditSchema),
});

export interface CreditsServiceOptions {
  lidarr: LidarrClient | null;
  resolvePath: PathResolver;
  musicBrainz: MusicBrainzClient | null;
  readTags: TagReader;
  /** Directory for cached MusicBrainz releases, normally `CONFIG_DIR/musicbrainz`. */
  cacheDir: string;
  log: FastifyBaseLogger;
}

/**
 * Per-track artist credits: MusicBrainz first (cached on disk, refreshed after 30 days and
 * reused if a refresh fails), then the file's own tags, then the album artist from Lidarr.
 */
export class CreditsService {
  readonly #inFlight = new Map<string, Promise<ReleaseCredits>>();
  readonly #failedAt = new Map<string, number>();
  readonly #tags = new Map<string, ArtistTags>();
  readonly #tagPool = new WorkerPool(4);

  constructor(readonly options: CreditsServiceOptions) {}

  #cachePath(releaseId: string) {
    return join(this.options.cacheDir, `${releaseId}.json`);
  }

  #readCache(releaseId: string) {
    return readFile(this.#cachePath(releaseId), 'utf8')
      .then((text) => cacheFileSchema.parse(JSON.parse(text)))
      .catch(() => null);
  }

  #recentlyFailed(releaseId: string) {
    return Date.now() - (this.#failedAt.get(releaseId) ?? 0) < RETRY_AFTER_FAILURE_MS;
  }

  /** Returns cached credits, fetching them from MusicBrainz unless `network` is false. */
  async releaseCredits(releaseId: string, { network = true } = {}): Promise<ReleaseCredits | null> {
    if (!isMusicBrainzId(releaseId)) return null;
    const cached = await this.#readCache(releaseId);
    const fresh = cached !== null && Date.now() - cached.fetchedAt < CACHE_MAX_AGE_MS;
    if (fresh || !network || !this.options.musicBrainz || this.#recentlyFailed(releaseId)) {
      return cached?.tracks ?? null;
    }
    return this.#fetch(releaseId).catch(() => cached?.tracks ?? null);
  }

  /**
   * Fetches missing or stale releases one at a time. Returns how many were fetched, and
   * whether it stopped at a failure, so an outage is not retried for every album.
   */
  async warm(
    releaseIds: Iterable<string>,
    signal: AbortSignal,
  ): Promise<{ fetched: number; failed: boolean }> {
    let fetched = 0;
    if (!this.options.musicBrainz) return { fetched, failed: false };
    for (const releaseId of releaseIds) {
      if (signal.aborted) break;
      if (!isMusicBrainzId(releaseId) || this.#recentlyFailed(releaseId)) continue;
      const cached = await this.#readCache(releaseId);
      if (cached && Date.now() - cached.fetchedAt < CACHE_MAX_AGE_MS) continue;
      try {
        await this.#fetch(releaseId);
        fetched++;
      } catch {
        return { fetched, failed: true };
      }
    }
    return { fetched, failed: false };
  }

  #fetch(releaseId: string): Promise<ReleaseCredits> {
    const musicBrainz = this.options.musicBrainz!;
    let pending = this.#inFlight.get(releaseId);
    if (!pending) {
      pending = musicBrainz
        .getReleaseCredits(releaseId)
        .catch((error: unknown) => {
          // A release removed from MusicBrainz is cached as empty so it is not requested again.
          if (error instanceof MusicBrainzError && error.status === 404) return {};
          throw error;
        })
        .then(async (tracks) => {
          this.#failedAt.delete(releaseId);
          await this.#writeCache(this.#cachePath(releaseId), { fetchedAt: Date.now(), tracks });
          return tracks;
        })
        .catch((error: unknown) => {
          this.#failedAt.set(releaseId, Date.now());
          this.options.log.warn({ err: error, releaseId }, 'MusicBrainz lookup failed');
          throw error;
        })
        .finally(() => this.#inFlight.delete(releaseId));
      this.#inFlight.set(releaseId, pending);
    }
    return pending;
  }

  async albumCredits(albumId: number): Promise<AlbumCredits> {
    const { lidarr } = this.options;
    if (!lidarr) throw new NotConfiguredError();
    const [album, tracks, files, artists] = await Promise.all([
      lidarr.getAlbum(albumId),
      lidarr.getTracks(albumId),
      lidarr.getTrackFiles(albumId),
      lidarr.getArtists(),
    ]);

    const release = album.releases?.find((candidate) => candidate.monitored) ?? album.releases?.[0];
    const fromMusicBrainz = release ? await this.releaseCredits(release.foreignReleaseId) : null;

    const idByMbid = new Map(
      artists.flatMap((artist) =>
        artist.foreignArtistId ? [[artist.foreignArtistId, artist.id] as const] : [],
      ),
    );
    const idByName = new Map(artists.map((artist) => [artist.artistName.toLowerCase(), artist.id]));
    const filesById = new Map(files.map((file) => [file.id, file]));
    const albumArtist = album.artist?.artistName ?? '';

    const entries = await Promise.all(
      tracks.map(async (track): Promise<[number, TrackCredit]> => {
        const credit = track.foreignTrackId ? fromMusicBrainz?.[track.foreignTrackId] : undefined;
        if (credit) {
          return [
            track.id,
            {
              credit: credit.credit,
              artists: credit.artists.map(({ mbid, name, joinPhrase }) => ({
                name,
                joinPhrase,
                mbid,
                artistId: idByMbid.get(mbid) ?? null,
              })),
              source: 'musicbrainz',
            },
          ];
        }

        const file = track.hasFile ? filesById.get(track.trackFileId) : undefined;
        const tags = file ? await this.#readTags(file) : null;
        if (tags && tags.artists.length > 0) {
          return [
            track.id,
            {
              credit: tags.artist ?? tags.artists.join(', '),
              artists: tags.artists.map((name, index): CreditedArtist => ({
                name,
                joinPhrase: index < tags.artists.length - 1 ? ', ' : '',
                mbid: null,
                artistId: idByName.get(name.toLowerCase()) ?? null,
              })),
              source: 'tags',
            },
          ];
        }

        return [
          track.id,
          {
            credit: albumArtist,
            artists: [{ name: albumArtist, joinPhrase: '', mbid: null, artistId: album.artistId }],
            source: 'lidarr',
          },
        ];
      }),
    );
    return { tracks: Object.fromEntries(entries) };
  }

  async #readTags(file: LidarrTrackFile): Promise<ArtistTags | null> {
    let local: LocalFile;
    try {
      local = await localTrackFile(this.options.resolvePath, file);
    } catch {
      return null;
    }
    const key = `${local.path}\0${local.size}\0${local.mtime.getTime()}`;
    const cached = this.#tags.get(key);
    if (cached) return cached;

    try {
      const tags = await this.#tagPool.run(
        () => this.options.readTags(local.path),
        AbortSignal.timeout(60_000),
      );
      this.#tags.set(key, tags);
      if (this.#tags.size > TAG_CACHE_LIMIT) this.#tags.delete(this.#tags.keys().next().value!);
      return tags;
    } catch (error) {
      this.options.log.warn({ err: error, trackFile: file.id }, 'Reading tags failed');
      return null;
    }
  }

  async #writeCache(path: string, data: z.infer<typeof cacheFileSchema>) {
    const partial = `${path}.${randomUUID()}.part`;
    try {
      await mkdir(this.options.cacheDir, { recursive: true });
      await writeFile(partial, JSON.stringify(data));
      await rename(partial, path);
    } catch (error) {
      await rm(partial, { force: true });
      this.options.log.warn({ err: error, path }, 'Could not cache MusicBrainz credits');
    }
  }
}

export async function creditRoutes(app: FastifyInstance, { credits }: { credits: CreditsService }) {
  app.get('/api/albums/:id/credits', async (request): Promise<AlbumCredits> => {
    const { id } = idParams.parse(request.params);
    return credits.albumCredits(id);
  });
}
