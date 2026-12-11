import { extname } from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type {
  AlbumDetail,
  AlbumSummary,
  ArtistDetail,
  ArtistSummary,
  TrackFileInfo,
} from '@musicmash/shared';
import { NotConfiguredError } from './errors';
import {
  type LidarrAlbum,
  type LidarrArtist,
  type LidarrClient,
  type LidarrImage,
  type LidarrTrackFile,
  type MediaEntity,
} from './lidarr';

const MEDIA_FILE =
  /^(poster|banner|fanart|clearlogo|logo|cover|disc|headshot)(-\d{2,3})?\.(jpg|png|gif)$/;

export const idParams = z.object({ id: z.coerce.number().int().positive().max(2_147_483_647) });
const mediaParams = z.object({
  entity: z.enum(['artist', 'album']),
  id: z.coerce.number().int().positive().max(2_147_483_647),
  file: z.string().regex(MEDIA_FILE),
});

export function mediaUrl(
  entity: MediaEntity,
  id: number,
  images: LidarrImage[] | null | undefined,
  coverType: string,
  height?: number,
): string | null {
  const image = images?.find((candidate) => candidate.coverType === coverType);
  // Lidarr only adds lastWrite when it holds a local copy it can serve.
  const lastWrite = image?.url
    ? new URL(image.url, 'http://lidarr').searchParams.get('lastWrite')
    : null;
  if (!image || !lastWrite || !/^\d+$/.test(lastWrite)) return null;

  const filename = `${coverType}${height ? `-${height}` : ''}${image.extension ?? '.jpg'}`;
  if (!MEDIA_FILE.test(filename)) return null;
  return `/api/media/${entity}/${id}/${filename}?v=${lastWrite}`;
}

export function toArtistSummary(artist: LidarrArtist, posterHeight: number): ArtistSummary {
  return {
    id: artist.id,
    name: artist.artistName,
    sortName: artist.sortName ?? artist.artistName.toLowerCase(),
    genres: artist.genres ?? [],
    albumCount: artist.statistics?.albumCount ?? 0,
    trackCount: artist.statistics?.trackCount ?? 0,
    trackFileCount: artist.statistics?.trackFileCount ?? 0,
    sizeOnDisk: artist.statistics?.sizeOnDisk ?? 0,
    posterUrl: mediaUrl('artist', artist.id, artist.images, 'poster', posterHeight),
  };
}

export function toAlbumSummary(album: LidarrAlbum): AlbumSummary {
  return {
    id: album.id,
    artistId: album.artistId,
    title: album.title,
    disambiguation: album.disambiguation ?? '',
    releaseDate: album.releaseDate ?? null,
    albumType: album.albumType ?? 'Other',
    secondaryTypes: album.secondaryTypes ?? [],
    trackCount: album.statistics?.trackCount ?? 0,
    trackFileCount: album.statistics?.trackFileCount ?? 0,
    sizeOnDisk: album.statistics?.sizeOnDisk ?? 0,
    coverUrl: mediaUrl('album', album.id, album.images, 'cover', 500),
  };
}

export function toTrackFileInfo(file: LidarrTrackFile): TrackFileInfo {
  const info = file.mediaInfo;
  return {
    id: file.id,
    size: file.size,
    extension: extname(file.path).slice(1).toLowerCase(),
    quality: file.quality?.quality.name ?? 'Unknown',
    codec: info?.audioCodec || null,
    bitrate: info?.audioBitRate || null,
    sampleRate: info?.audioSampleRate || null,
    bitDepth: info?.audioBits || null,
    channels: info?.audioChannels || null,
  };
}

const byReleaseDateDesc = (a: AlbumSummary, b: AlbumSummary) =>
  (b.releaseDate ?? '').localeCompare(a.releaseDate ?? '') || a.title.localeCompare(b.title);

export async function libraryRoutes(
  app: FastifyInstance,
  { lidarr }: { lidarr: LidarrClient | null },
) {
  const requireLidarr = () => {
    if (!lidarr) throw new NotConfiguredError();
    return lidarr;
  };

  app.get('/api/artists', async (): Promise<ArtistSummary[]> => {
    const artists = await requireLidarr().getArtists();
    return artists
      .map((artist) => toArtistSummary(artist, 250))
      .sort((a, b) => a.sortName.localeCompare(b.sortName));
  });

  app.get('/api/artists/:id', async (request): Promise<ArtistDetail> => {
    const { id } = idParams.parse(request.params);
    const client = requireLidarr();
    const [artist, albums] = await Promise.all([client.getArtist(id), client.getAlbums(id)]);
    return {
      ...toArtistSummary(artist, 500),
      overview: artist.overview ?? '',
      disambiguation: artist.disambiguation ?? '',
      fanartUrl: mediaUrl('artist', artist.id, artist.images, 'fanart'),
      albums: albums.map(toAlbumSummary).sort(byReleaseDateDesc),
    };
  });

  app.get('/api/albums/:id', async (request): Promise<AlbumDetail> => {
    const { id } = idParams.parse(request.params);
    const client = requireLidarr();
    const [album, tracks, files] = await Promise.all([
      client.getAlbum(id),
      client.getTracks(id),
      client.getTrackFiles(id),
    ]);
    const filesById = new Map(files.map((file) => [file.id, file]));

    return {
      ...toAlbumSummary(album),
      artistName: album.artist?.artistName ?? '',
      overview: album.overview ?? '',
      genres: album.genres ?? [],
      duration: album.duration ?? 0,
      media: (album.media ?? [])
        .filter((medium) => medium.mediumNumber > 0)
        .map((medium) => ({
          number: medium.mediumNumber,
          name: medium.mediumName ?? '',
          format: medium.mediumFormat ?? '',
        })),
      tracks: tracks
        .sort(
          (a, b) =>
            a.mediumNumber - b.mediumNumber || a.absoluteTrackNumber - b.absoluteTrackNumber,
        )
        .map((track) => {
          const file = track.hasFile ? filesById.get(track.trackFileId) : undefined;
          return {
            id: track.id,
            title: track.title,
            trackNumber: track.trackNumber || String(track.absoluteTrackNumber),
            absoluteTrackNumber: track.absoluteTrackNumber,
            mediumNumber: track.mediumNumber,
            duration: track.duration,
            explicit: track.explicit ?? false,
            file: file ? toTrackFileInfo(file) : null,
          };
        }),
    };
  });

  app.get('/api/media/:entity/:id/:file', async (request, reply) => {
    const { entity, id, file } = mediaParams.parse(request.params);
    const response = await requireLidarr().getMediaCover(entity, id, file);
    const contentType = response.headers.get('content-type') ?? '';
    const versioned = typeof (request.query as Record<string, unknown>).v === 'string';

    reply
      .type(contentType.startsWith('image/') ? contentType : 'application/octet-stream')
      .header(
        'cache-control',
        versioned ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
      );
    const length = response.headers.get('content-length');
    if (length) reply.header('content-length', length);

    return reply.send(response.body ? Readable.fromWeb(response.body as ReadableStream) : '');
  });
}
