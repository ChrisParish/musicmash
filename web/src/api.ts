import { queryOptions } from '@tanstack/react-query';
import type {
  AlbumDetail,
  ApiError,
  ArtistDetail,
  ArtistSummary,
  SystemInfo,
} from '@musicmash/shared';

export async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path, { headers: { Accept: 'application/json' } });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ApiError | null;
    throw new Error(body?.error ?? `Request failed: ${response.status} ${response.statusText}`);
  }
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
