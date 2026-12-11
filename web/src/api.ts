import { queryOptions } from '@tanstack/react-query';
import type {
  AlbumCredits,
  AlbumDetail,
  ApiError,
  ArtistDetail,
  ArtistSummary,
  SystemInfo,
} from '@musicmash/shared';

export async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path, { headers: { Accept: 'application/json' } });
  return readResponse<T>(response);
}

export async function sendJson<T>(method: 'POST' | 'DELETE', path: string, body?: unknown) {
  const response = await fetch(path, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return readResponse<T>(response);
}

async function readResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ApiError | null;
    throw new Error(body?.error ?? `Request failed: ${response.status} ${response.statusText}`);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export const systemQuery = queryOptions({
  queryKey: ['system'],
  queryFn: () => getJson<SystemInfo>('/api/system'),
});

export const artistsQuery = queryOptions({
  queryKey: ['artists'],
  queryFn: () => getJson<ArtistSummary[]>('/api/artists'),
});

export const artistQuery = (id: number) =>
  queryOptions({
    queryKey: ['artists', id],
    queryFn: () => getJson<ArtistDetail>(`/api/artists/${id}`),
  });

export const albumQuery = (id: number) =>
  queryOptions({
    queryKey: ['albums', id],
    queryFn: () => getJson<AlbumDetail>(`/api/albums/${id}`),
  });

// Credits change rarely and may need a MusicBrainz lookup, so they load separately.
export const albumCreditsQuery = (id: number) =>
  queryOptions({
    queryKey: ['albums', id, 'credits'],
    queryFn: () => getJson<AlbumCredits>(`/api/albums/${id}/credits`),
    staleTime: 10 * 60_000,
  });
