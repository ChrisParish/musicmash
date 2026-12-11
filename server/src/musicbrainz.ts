import { z } from 'zod';

const uuid = z.uuid();

const creditSchema = z.array(
  z.object({
    name: z.string(),
    joinphrase: z.string().nullish(),
    artist: z.object({ id: z.string(), name: z.string() }),
  }),
);

const releaseSchema = z.object({
  id: z.string(),
  media: z.array(
    z.object({
      tracks: z
        .array(z.object({ id: z.string(), 'artist-credit': creditSchema.nullish() }))
        .nullish(),
    }),
  ),
});

export const releaseCreditSchema = z.object({
  credit: z.string(),
  artists: z.array(z.object({ mbid: z.string(), name: z.string(), joinPhrase: z.string() })),
});

export type ReleaseCredit = z.infer<typeof releaseCreditSchema>;
/** Credits keyed by MusicBrainz track ID. */
export type ReleaseCredits = Record<string, ReleaseCredit>;

export class MusicBrainzError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'MusicBrainzError';
  }
}

export interface MusicBrainzClientOptions {
  /** MusicBrainz requires an identifying User-Agent with contact details. */
  userAgent: string;
  baseUrl?: string;
  /** MusicBrainz allows one request per second per client. */
  minIntervalMs?: number;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export const isMusicBrainzId = (value: string) => uuid.safeParse(value).success;

export function createMusicBrainzClient({
  userAgent,
  baseUrl = 'https://musicbrainz.org/ws/2',
  minIntervalMs = 1100,
  timeoutMs = 15_000,
  fetch: doFetch = fetch,
}: MusicBrainzClientOptions) {
  let queue: Promise<unknown> = Promise.resolve();
  let lastRequest = 0;

  // Requests are serialised so the rate limit holds however many albums are opened at once.
  function throttled<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(async () => {
      const wait = lastRequest + minIntervalMs - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      lastRequest = Date.now();
      return task();
    });
    queue = run.catch(() => undefined);
    return run;
  }

  async function getReleaseCredits(releaseId: string): Promise<ReleaseCredits> {
    if (!isMusicBrainzId(releaseId)) {
      throw new MusicBrainzError(`Invalid release ID "${releaseId}"`, null);
    }
    const url = `${baseUrl}/release/${releaseId}?inc=recordings+artist-credits&fmt=json`;
    const response = await throttled(() =>
      doFetch(url, {
        headers: { 'User-Agent': userAgent, Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      }).catch((error: Error) => {
        throw new MusicBrainzError(`MusicBrainz request failed: ${error.message}`, null);
      }),
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new MusicBrainzError(`MusicBrainz responded ${response.status}`, response.status);
    }
    const parsed = releaseSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new MusicBrainzError(
        `Unexpected MusicBrainz response: ${z.prettifyError(parsed.error)}`,
        null,
      );
    }

    const credits: ReleaseCredits = {};
    for (const medium of parsed.data.media) {
      for (const track of medium.tracks ?? []) {
        const artistCredit = track['artist-credit'];
        if (!artistCredit?.length) continue;
        credits[track.id] = {
          credit: artistCredit.map((part) => part.name + (part.joinphrase ?? '')).join(''),
          artists: artistCredit.map((part) => ({
            mbid: part.artist.id,
            name: part.name,
            joinPhrase: part.joinphrase ?? '',
          })),
        };
      }
    }
    return credits;
  }

  return { getReleaseCredits };
}

export type MusicBrainzClient = ReturnType<typeof createMusicBrainzClient>;
