import { posix } from 'node:path';

export interface PathMapping {
  from: string;
  to: string;
}

const trimSlashes = (path: string) => (path === '/' ? path : path.replace(/\/+$/, ''));

function normalizeAbsolute(path: string): string | null {
  if (!path.startsWith('/') || path.includes('\0')) return null;
  return trimSlashes(posix.normalize(path));
}

/** Parses `lidarrPath=localPath` pairs separated by commas. */
export function parsePathMappings(value: string): PathMapping[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [from, to, ...rest] = entry.split('=').map((part) => part.trim());
      const mapping = { from: normalizeAbsolute(from ?? ''), to: normalizeAbsolute(to ?? '') };
      if (rest.length > 0 || !mapping.from || !mapping.to) {
        throw new Error(`Invalid path mapping "${entry}"; expected /lidarr/path=/local/path`);
      }
      return mapping as PathMapping;
    });
}

const isWithin = (path: string, root: string) =>
  root === '/' || path === root || path.startsWith(`${root}/`);

/**
 * Translates a path reported by Lidarr into a local path, or null when the
 * result would fall outside the music root.
 */
export function createPathResolver(mappings: PathMapping[], musicRoot: string) {
  const root = normalizeAbsolute(musicRoot);
  if (!root) throw new Error(`MUSIC_ROOT must be an absolute path, got "${musicRoot}"`);
  const ordered = [...mappings].sort((a, b) => b.from.length - a.from.length);

  return (lidarrPath: string): string | null => {
    const path = normalizeAbsolute(lidarrPath);
    if (!path) return null;
    const mapping = ordered.find(({ from }) => isWithin(path, from));
    const local = mapping
      ? posix.join(mapping.to, path.slice(mapping.from === '/' ? 0 : mapping.from.length))
      : path;
    return isWithin(local, root) ? trimSlashes(local) : null;
  };
}
