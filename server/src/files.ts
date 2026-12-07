import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { posix } from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { FileUnavailableError } from './errors';
import { sendDownload } from './httpRange';
import type { LidarrAlbum, LidarrTrackFile } from './lidarr';

const AUDIO_TYPES = new Map([
  ['aac', 'audio/aac'],
  ['aif', 'audio/aiff'],
  ['aiff', 'audio/aiff'],
  ['ape', 'audio/x-ape'],
  ['dff', 'audio/x-dff'],
  ['dsf', 'audio/x-dsf'],
  ['flac', 'audio/flac'],
  ['m4a', 'audio/mp4'],
  ['m4b', 'audio/mp4'],
  ['mp3', 'audio/mpeg'],
  ['mp4', 'audio/mp4'],
  ['oga', 'audio/ogg'],
  ['ogg', 'audio/ogg'],
  ['opus', 'audio/ogg'],
  ['wav', 'audio/wav'],
  ['wma', 'audio/x-ms-wma'],
  ['wv', 'audio/x-wavpack'],
]);

export interface LocalFile {
  path: string;
  size: number;
  mtime: Date;
}

export type PathResolver = (lidarrPath: string) => string | null;

export const naturalOrder = new Intl.Collator('en', { numeric: true }).compare;

/** Names archive entries relative to the parent of the files' common directory. */
export function archiveNames(paths: string[]): string[] {
  let common = posix.dirname(paths[0] ?? '/').split('/');
  for (const path of paths) {
    const parts = posix.dirname(path).split('/');
    let index = 0;
    while (index < common.length && common[index] === parts[index]) index++;
    common = common.slice(0, index);
  }
  const root = common.join('/') || '/';
  const folder = posix.basename(root);
  return paths.map((path) => posix.join(folder, posix.relative(root, path)));
}

export const safeFilename = (name: string) => name.replace(/[/\\:*?"<>|]/g, '_').trim();

/** `Artist - Album (Year)`, safe to use as a file name. */
export function albumFilename(album: LidarrAlbum) {
  const year = /^\d{4}/.exec(album.releaseDate ?? '')?.[0];
  const title = [album.artist?.artistName, album.title].filter(Boolean).join(' - ');
  return safeFilename(year ? `${title} (${year})` : title);
}

export async function statFile(path: string): Promise<LocalFile> {
  const stats = await stat(path);
  if (!stats.isFile()) throw new Error(`${path} is not a regular file`);
  return { path, size: stats.size, mtime: stats.mtime };
}

/** Resolves a Lidarr track file to a regular file inside the music root. */
export async function localTrackFile(
  resolvePath: PathResolver,
  file: LidarrTrackFile,
): Promise<LocalFile> {
  const path = resolvePath(file.path);
  if (!path) throw new FileUnavailableError(`Track file ${file.id} maps outside MUSIC_ROOT`);
  return statFile(path).catch((error: Error) => {
    throw new FileUnavailableError(`Track file ${file.id}: ${error.message}`);
  });
}

export function sendLocalFile(
  request: FastifyRequest,
  reply: FastifyReply,
  file: LocalFile,
  filename: string,
  disposition: 'attachment' | 'inline' = 'attachment',
) {
  const extension = posix.extname(filename).slice(1).toLowerCase();
  return sendDownload(request, reply, {
    size: file.size,
    etag: `"${file.size.toString(36)}-${file.mtime.getTime().toString(36)}"`,
    lastModified: file.mtime,
    contentType: AUDIO_TYPES.get(extension) ?? 'application/octet-stream',
    filename,
    disposition,
    open: ({ start, end }) => createReadStream(file.path, { start, end }),
  });
}
