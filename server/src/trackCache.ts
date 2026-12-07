import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import { type FfmpegRunner } from './ffmpeg';
import { statFile, type LocalFile } from './files';
import { transcodeFile, type WorkerPool } from './jobs';
import type { PresetDefinition } from './presets';

const ENCODE_TIMEOUT_MS = 10 * 60_000;
const SWEEP_INTERVAL_MS = 60 * 60_000;

export interface TrackCacheOptions {
  dir: string;
  ttlMs: number;
  pool: WorkerPool;
  run: FfmpegRunner;
  ffmpegVersion: () => Promise<string | null>;
  log: FastifyBaseLogger;
}

/**
 * Transcoded tracks keyed by a hash of the source identity (path, size, mtime), the
 * preset's FFmpeg options and the FFmpeg version, so a changed input never hits stale output.
 */
export class TrackCache {
  readonly #inFlight = new Map<string, Promise<LocalFile>>();
  readonly #controller = new AbortController();
  #sweeper: NodeJS.Timeout | undefined;

  constructor(readonly options: TrackCacheOptions) {}

  start() {
    void this.sweep();
    this.#sweeper = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS).unref();
  }

  close() {
    clearInterval(this.#sweeper);
    this.#controller.abort(new Error('Shutting down'));
  }

  async key(source: LocalFile, preset: PresetDefinition, coverArt: boolean) {
    const identity = [
      source.path,
      source.size,
      source.mtime.getTime(),
      preset.encode,
      preset.muxer,
      coverArt,
      await this.options.ffmpegVersion(),
    ];
    return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  }

  /** Returns the cached output, encoding it first if needed; concurrent callers share one encode. */
  async get(
    source: LocalFile,
    preset: PresetDefinition,
    { coverArt = preset.coverArt } = {},
  ): Promise<LocalFile> {
    const key = await this.key(source, preset, coverArt);
    const path = join(this.options.dir, `${key}.${preset.extension}`);

    const cached = await statFile(path).catch(() => null);
    if (cached) {
      // Only atime is touched, so ETag and Last-Modified stay stable for range requests.
      await utimes(path, new Date(), cached.mtime).catch(() => undefined);
      return cached;
    }

    let pending = this.#inFlight.get(key);
    if (!pending) {
      pending = this.#encode(source, { ...preset, coverArt }, path).finally(() =>
        this.#inFlight.delete(key),
      );
      this.#inFlight.set(key, pending);
    }
    return pending;
  }

  async #encode(source: LocalFile, preset: PresetDefinition, path: string) {
    const signal = AbortSignal.any([
      this.#controller.signal,
      AbortSignal.timeout(ENCODE_TIMEOUT_MS),
    ]);
    return this.options.pool.run(async () => {
      await mkdir(this.options.dir, { recursive: true });
      const partial = `${path}.${randomUUID()}.part.${preset.extension}`;
      try {
        const { coverArtError } = await transcodeFile(
          this.options.run,
          preset,
          source.path,
          partial,
          { signal },
        );
        if (coverArtError) {
          this.options.log.warn(
            { err: coverArtError, source: source.path },
            'Cover art could not be copied; keeping audio only',
          );
        }
        await rename(partial, path);
      } finally {
        await rm(partial, { force: true });
      }
      return statFile(path);
    }, signal);
  }

  /** Deletes files not read or written within the TTL, including abandoned partial files. */
  async sweep() {
    const now = Date.now();
    const names = await readdir(this.options.dir).catch(() => []);
    for (const name of names) {
      const path = join(this.options.dir, name);
      try {
        const stats = await stat(path);
        const lastUsed = Math.max(stats.atimeMs, stats.mtimeMs);
        if (now - lastUsed > this.options.ttlMs) await rm(path, { force: true });
      } catch (error) {
        this.options.log.warn({ err: error, path }, 'Cache sweep failed for file');
      }
    }
  }
}
