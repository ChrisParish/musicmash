import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';

const execFileAsync = promisify(execFile);

const probeSchema = z.object({
  format: z.object({ tags: z.record(z.string(), z.string()).nullish() }).nullish(),
  streams: z.array(z.object({ tags: z.record(z.string(), z.string()).nullish() })).nullish(),
});

export interface ArtistTags {
  /** The ARTIST tag, which may already be a joined credit. */
  artist: string | null;
  /** Individual artists from a multi-valued ARTISTS tag, or the ARTIST tag alone. */
  artists: string[];
}

export type TagReader = (path: string) => Promise<ArtistTags>;

/** Reads artist tags with ffprobe; container tags (FLAC, MP3, M4A) and stream tags (Ogg) are merged. */
export const readArtistTags: TagReader = async (path) => {
  if (!path.startsWith('/')) throw new Error('Tag paths must be absolute');
  const { stdout } = await execFileAsync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format_tags:stream_tags', '-of', 'json', `file:${path}`],
    { timeout: 15_000, maxBuffer: 1024 * 1024 },
  );
  const probe = probeSchema.parse(JSON.parse(stdout));
  const tags = new Map<string, string>();
  for (const source of [...(probe.streams ?? []).map((s) => s.tags), probe.format?.tags]) {
    for (const [key, value] of Object.entries(source ?? {})) tags.set(key.toLowerCase(), value);
  }

  const artist = tags.get('artist')?.trim() || null;
  // FFmpeg joins repeated tags (such as several ARTISTS entries) with ";".
  const artists = (tags.get('artists') ?? '')
    .split(';')
    .map((name) => name.trim())
    .filter(Boolean);
  return { artist, artists: artists.length > 0 ? artists : artist ? [artist] : [] };
};
