import { z } from 'zod';

const imageSchema = z.object({
  coverType: z.string(),
  url: z.string().nullish(),
  extension: z.string().nullish(),
});

const artistSchema = z.object({
  id: z.number(),
  artistName: z.string(),
  foreignArtistId: z.string().nullish(),
  sortName: z.string().nullish(),
  disambiguation: z.string().nullish(),
  overview: z.string().nullish(),
  genres: z.array(z.string()).nullish(),
  images: z.array(imageSchema).nullish(),
  statistics: z
    .object({
      albumCount: z.number(),
      trackCount: z.number(),
      trackFileCount: z.number(),
      sizeOnDisk: z.number(),
    })
    .partial()
    .nullish(),
});

const albumSchema = z.object({
  id: z.number(),
  artistId: z.number(),
  title: z.string(),
  disambiguation: z.string().nullish(),
  overview: z.string().nullish(),
  releaseDate: z.string().nullish(),
  albumType: z.string().nullish(),
  secondaryTypes: z.array(z.string()).nullish(),
  genres: z.array(z.string()).nullish(),
  duration: z.number().nullish(),
  images: z.array(imageSchema).nullish(),
  media: z
    .array(
      z.object({
        mediumNumber: z.number(),
        mediumName: z.string().nullish(),
        mediumFormat: z.string().nullish(),
      }),
    )
    .nullish(),
  artist: z.object({ artistName: z.string() }).nullish(),
  releases: z
    .array(z.object({ foreignReleaseId: z.string(), monitored: z.boolean().nullish() }))
    .nullish(),
  statistics: z
    .object({ trackCount: z.number(), trackFileCount: z.number(), sizeOnDisk: z.number() })
    .partial()
    .nullish(),
});

const trackSchema = z.object({
  id: z.number(),
  albumId: z.number(),
  title: z.string(),
  trackNumber: z.string().nullish(),
  absoluteTrackNumber: z.number(),
  mediumNumber: z.number(),
  duration: z.number(),
  explicit: z.boolean().nullish(),
  foreignTrackId: z.string().nullish(),
  trackFileId: z.number(),
  hasFile: z.boolean(),
});

const trackFileSchema = z.object({
  id: z.number(),
  artistId: z.number(),
  albumId: z.number(),
  path: z.string(),
  size: z.number(),
  quality: z.object({ quality: z.object({ name: z.string() }) }).nullish(),
  mediaInfo: z
    .object({
      audioChannels: z.number().nullish(),
      audioBitRate: z.string().nullish(),
      audioCodec: z.string().nullish(),
      audioBits: z.string().nullish(),
      audioSampleRate: z.string().nullish(),
    })
    .nullish(),
});

export type LidarrImage = z.infer<typeof imageSchema>;
export type LidarrArtist = z.infer<typeof artistSchema>;
export type LidarrAlbum = z.infer<typeof albumSchema>;
export type LidarrTrack = z.infer<typeof trackSchema>;
export type LidarrTrackFile = z.infer<typeof trackFileSchema>;
export type MediaEntity = 'artist' | 'album';

export class LidarrError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'LidarrError';
  }
}

export interface LidarrClientOptions {
  url: string;
  apiKey: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export function createLidarrClient({
  url,
  apiKey,
  timeoutMs = 15_000,
  fetch: doFetch = fetch,
}: LidarrClientOptions) {
  async function request(path: string): Promise<Response> {
    let response: Response;
    try {
      response = await doFetch(`${url}/api/v1/${path}`, {
        headers: { 'X-Api-Key': apiKey },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new LidarrError(`Lidarr request for ${path} failed: ${reason}`, null);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new LidarrError(`Lidarr responded ${response.status} for ${path}`, response.status);
    }
    return response;
  }

  async function getJson<T extends z.ZodType>(path: string, schema: T): Promise<z.infer<T>> {
    const response = await request(path);
    const result = schema.safeParse(await response.json());
    if (!result.success) {
      throw new LidarrError(
        `Unexpected Lidarr response for ${path}: ${z.prettifyError(result.error)}`,
        null,
      );
    }
    return result.data;
  }

  return {
    getArtists: () => getJson('artist', z.array(artistSchema)),
    getArtist: (id: number) => getJson(`artist/${id}`, artistSchema),
    getAlbums: (artistId: number) => getJson(`album?artistId=${artistId}`, z.array(albumSchema)),
    getAllAlbums: () => getJson('album', z.array(albumSchema)),
    getAlbum: (id: number) => getJson(`album/${id}`, albumSchema),
    getTracks: (albumId: number) => getJson(`track?albumId=${albumId}`, z.array(trackSchema)),
    getArtistTracks: (artistId: number) =>
      getJson(`track?artistId=${artistId}`, z.array(trackSchema)),
    getTrackFiles: (albumId: number) =>
      getJson(`trackfile?albumId=${albumId}`, z.array(trackFileSchema)),
    getArtistTrackFiles: (artistId: number) =>
      getJson(`trackfile?artistId=${artistId}`, z.array(trackFileSchema)),
    getTrackFile: (id: number) => getJson(`trackfile/${id}`, trackFileSchema),
    /** Callers must validate `filename`; it is placed in the URL path. */
    getMediaCover: (entity: MediaEntity, id: number, filename: string) =>
      request(`mediacover/${entity}/${id}/${encodeURIComponent(filename)}`),
  };
}

export type LidarrClient = ReturnType<typeof createLidarrClient>;
