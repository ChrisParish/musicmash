import { describe, expect, it, vi } from 'vitest';
import { createLidarrClient, LidarrError } from './lidarr';

function clientWith(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) =>
    handler(String(input), init),
  );
  return { fetch, client: createLidarrClient({ url: 'http://lidarr:8686', apiKey: 'key', fetch }) };
}

describe('createLidarrClient', () => {
  it('sends the API key and parses responses', async () => {
    const { fetch, client } = clientWith(() =>
      Response.json([{ id: 1, artistName: 'Artist', extra: 'ignored' }]),
    );
    await expect(client.getArtists()).resolves.toEqual([{ id: 1, artistName: 'Artist' }]);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('http://lidarr:8686/api/v1/artist');
    expect(init?.headers).toEqual({ 'X-Api-Key': 'key' });
  });

  it('reports HTTP errors with their status', async () => {
    const { client } = clientWith(() => new Response('missing', { status: 404 }));
    await expect(client.getArtist(9)).rejects.toMatchObject({ name: 'LidarrError', status: 404 });
  });

  it('reports network failures without a status', async () => {
    const { client } = clientWith(() => {
      throw new TypeError('fetch failed');
    });
    const error = await client.getAlbum(1).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LidarrError);
    expect(error).toMatchObject({ status: null });
  });

  it('rejects responses with an unexpected shape', async () => {
    const { client } = clientWith(() => Response.json({ id: 'one' }));
    await expect(client.getAlbum(1)).rejects.toThrow(/Unexpected Lidarr response/);
  });

  it('encodes media cover file names', async () => {
    const { fetch, client } = clientWith(() => new Response('img'));
    await client.getMediaCover('album', 3, 'cover-500.jpg');
    expect(fetch.mock.calls[0]![0]).toBe(
      'http://lidarr:8686/api/v1/mediacover/album/3/cover-500.jpg',
    );
  });
});
