import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, rename, rm } from 'node:fs/promises';
import { join, posix } from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import type { JobInfo, JobKind, JobStatus } from '@musicmash/shared';
import { HttpError } from './errors';
import { runFfmpeg, type FfmpegRunner, type RunFfmpegOptions } from './ffmpeg';
import { statFile, type LocalFile } from './files';
import { coverArtArgs, encodeArgs, publicPreset, type PresetDefinition } from './presets';

/** Runs tasks with bounded concurrency; queued tasks leave the queue when aborted. */
export class WorkerPool {
  #active = 0;
  readonly #waiting: (() => void)[] = [];

  constructor(readonly concurrency: number) {}

  get active() {
    return this.#active;
  }

  get queued() {
    return this.#waiting.length;
  }

  async run<T>(task: () => Promise<T>, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    if (this.#active < this.concurrency) {
      this.#active++;
    } else {
      // A finishing task hands its slot straight to the next waiter.
      await new Promise<void>((resolve, reject) => {
        const start = () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        };
        const onAbort = () => {
          this.#waiting.splice(this.#waiting.indexOf(start), 1);
          reject(signal.reason);
        };
        this.#waiting.push(start);
        signal.addEventListener('abort', onAbort, { once: true });
      });
    }
    try {
      signal.throwIfAborted();
      return await task();
    } finally {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#active--;
    }
  }
}

/** Encodes `source` to `output`, then remuxes the source's cover art in when supported. */
export async function transcodeFile(
  run: FfmpegRunner,
  preset: PresetDefinition,
  source: string,
  output: string,
  options: RunFfmpegOptions,
): Promise<{ coverArtError?: unknown }> {
  if (!preset.coverArt) {
    await run(encodeArgs(preset, source, output), options);
    return {};
  }
  const audio = `${output}.audio.${preset.extension}`;
  await run(encodeArgs(preset, source, audio), options);
  try {
    await run(coverArtArgs(preset, audio, source, output), { signal: options.signal });
    await rm(audio);
    return {};
  } catch (error) {
    if (options.signal.aborted) throw error;
    await rename(audio, output);
    return { coverArtError: error };
  }
}

export interface JobSource {
  path: string;
  /** Name in the download, such as `Album/01 Track.flac`; the extension is replaced. */
  name: string;
  durationMs: number;
}

export interface JobOutput extends LocalFile {
  name: string;
}

export interface CreateJobOptions {
  kind: JobKind;
  albumId: number;
  title: string;
  /** Album download file name without extension; track jobs use the output name. */
  downloadName: string;
  preset: PresetDefinition;
  sources: JobSource[];
}

const TERMINAL: ReadonlySet<JobStatus> = new Set(['done', 'failed', 'cancelled']);
const EMIT_INTERVAL_MS = 250;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

const replaceExtension = (name: string, extension: string) =>
  posix.join(posix.dirname(name), `${posix.basename(name, posix.extname(name))}.${extension}`);

export class Job extends EventEmitter<{ update: [] }> {
  readonly id = randomUUID();
  readonly dir: string;
  readonly controller = new AbortController();
  readonly createdAt = new Date();
  status: JobStatus = 'queued';
  outputs: JobOutput[] = [];
  error: string | null = null;
  finishedAt: Date | null = null;
  cancelRequested = false;
  readonly #positions: number[];
  #filesDone = 0;
  #lastEmit = 0;
  #pendingEmit: NodeJS.Timeout | undefined;

  constructor(
    readonly options: CreateJobOptions,
    root: string,
  ) {
    super();
    this.dir = join(root, this.id);
    this.#positions = options.sources.map(() => 0);
  }

  get terminal() {
    return TERMINAL.has(this.status);
  }

  get progress() {
    if (this.status === 'done') return 1;
    const { sources } = this.options;
    const total = sources.reduce((sum, source) => sum + source.durationMs, 0);
    if (total <= 0) return this.#filesDone / sources.length;
    const done = sources.reduce(
      (sum, source, index) => sum + Math.min(this.#positions[index]! * 1000, source.durationMs),
      0,
    );
    return Math.min(done / total, 1);
  }

  info(): JobInfo {
    const { kind, albumId, title, preset, sources } = this.options;
    return {
      id: this.id,
      kind,
      albumId,
      title,
      preset: publicPreset(preset),
      status: this.status,
      progress: this.progress,
      filesDone: this.#filesDone,
      filesTotal: sources.length,
      outputSize:
        this.status === 'done' ? this.outputs.reduce((sum, output) => sum + output.size, 0) : null,
      error: this.error,
      createdAt: this.createdAt.toISOString(),
      finishedAt: this.finishedAt?.toISOString() ?? null,
      downloadUrl: this.status === 'done' ? `/api/jobs/${this.id}/download` : null,
    };
  }

  get downloadFilename() {
    const { kind, downloadName, preset } = this.options;
    return kind === 'track' && this.outputs[0]
      ? posix.basename(this.outputs[0].name)
      : `${downloadName} [${preset.label.replace(/[/\\:*?"<>|]/g, '_')}].zip`;
  }

  setPosition(index: number, seconds: number) {
    this.#positions[index] = seconds;
    this.#emit(false);
  }

  fileDone(index: number) {
    this.#positions[index] = Infinity;
    this.#filesDone++;
    this.#emit(true);
  }

  setStatus(status: JobStatus) {
    this.status = status;
    if (this.terminal) this.finishedAt = new Date();
    this.#emit(true);
  }

  #emit(immediate: boolean) {
    const wait = this.#lastEmit + EMIT_INTERVAL_MS - Date.now();
    if (immediate || wait <= 0) {
      clearTimeout(this.#pendingEmit);
      this.#pendingEmit = undefined;
      this.#lastEmit = Date.now();
      this.emit('update');
    } else {
      this.#pendingEmit ??= setTimeout(() => this.#emit(true), wait);
    }
  }
}

export interface JobManagerOptions {
  cacheDir: string;
  concurrency: number;
  ttlMs: number;
  log: FastifyBaseLogger;
  maxActiveJobs?: number;
  run?: FfmpegRunner;
}

export class JobManager extends EventEmitter<{ update: [JobInfo]; remove: [string] }> {
  readonly #jobs = new Map<string, Job>();
  readonly #running = new Set<Promise<void>>();
  readonly #expiry = new Map<string, NodeJS.Timeout>();
  readonly #pool: WorkerPool;
  readonly #root: string;

  private constructor(readonly options: JobManagerOptions) {
    super();
    // Every open event stream subscribes.
    this.setMaxListeners(0);
    this.#pool = new WorkerPool(options.concurrency);
    this.#root = join(options.cacheDir, 'jobs');
  }

  /** Jobs live in memory, so output left by a previous process is removed. */
  static async create(options: JobManagerOptions) {
    const manager = new JobManager(options);
    await rm(manager.#root, { recursive: true, force: true });
    return manager;
  }

  get(id: string) {
    return this.#jobs.get(id);
  }

  list() {
    return [...this.#jobs.values()].reverse();
  }

  create(options: CreateJobOptions): Job {
    const active = [...this.#jobs.values()].filter((job) => !job.terminal).length;
    if (active >= (this.options.maxActiveJobs ?? 50)) {
      throw new HttpError(429, 'Too many active jobs; wait for some to finish');
    }
    const job = new Job(options, this.#root);
    this.#jobs.set(job.id, job);
    job.on('update', () => this.emit('update', job.info()));
    this.emit('update', job.info());

    const running = this.#run(job).finally(() => this.#running.delete(running));
    this.#running.add(running);
    return job;
  }

  cancel(job: Job) {
    if (job.terminal) return;
    job.cancelRequested = true;
    job.controller.abort(new Error('Cancelled'));
  }

  /** Forgets a finished job and deletes its output. */
  dismiss(job: Job) {
    if (!job.terminal || !this.#jobs.has(job.id)) return;
    clearTimeout(this.#expiry.get(job.id));
    this.#expiry.delete(job.id);
    this.#jobs.delete(job.id);
    this.emit('remove', job.id);
    void rm(job.dir, { recursive: true, force: true });
  }

  async close() {
    for (const job of this.#jobs.values()) this.cancel(job);
    await Promise.allSettled(this.#running);
    for (const timer of this.#expiry.values()) clearTimeout(timer);
  }

  async #run(job: Job) {
    const { preset, sources } = job.options;
    const { signal } = job.controller;
    const run = this.options.run ?? runFfmpeg;
    let failed: { source: JobSource; error: unknown } | undefined;

    try {
      await mkdir(job.dir, { recursive: true });
      const results = await Promise.allSettled(
        sources.map((source, index) =>
          this.#pool
            .run(async () => {
              if (job.status === 'queued') job.setStatus('running');
              const output = join(
                job.dir,
                `${String(index + 1).padStart(3, '0')}.${preset.extension}`,
              );
              const { coverArtError } = await transcodeFile(run, preset, source.path, output, {
                signal,
                onProgress: (seconds) => job.setPosition(index, seconds),
              });
              if (coverArtError) {
                this.options.log.warn(
                  { err: coverArtError, job: job.id, file: source.name },
                  'Cover art could not be copied; keeping audio only',
                );
              }
              job.fileDone(index);
              return {
                ...(await statFile(output)),
                name: replaceExtension(source.name, preset.extension),
              };
            }, signal)
            .catch((error: unknown) => {
              if (!signal.aborted) {
                failed = { source, error };
                job.controller.abort(error);
              }
              throw error;
            }),
        ),
      );
      if (!signal.aborted) {
        job.outputs = results.map((result) => (result as PromiseFulfilledResult<JobOutput>).value);
      }
    } catch (error) {
      failed ??= { source: sources[0]!, error };
    }

    const status: JobStatus = job.cancelRequested
      ? 'cancelled'
      : failed || signal.aborted
        ? 'failed'
        : 'done';
    if (status === 'failed') {
      this.options.log.error(
        { err: failed?.error, job: job.id, file: failed?.source.name },
        'Transcode failed',
      );
      job.error = failed
        ? `Transcoding failed for "${posix.basename(failed.source.name)}"`
        : 'Failed';
    }
    if (status !== 'done') await rm(job.dir, { recursive: true, force: true });
    job.setStatus(status);

    const timer = setTimeout(() => this.dismiss(job), Math.min(this.options.ttlMs, MAX_TIMEOUT_MS));
    timer.unref();
    this.#expiry.set(job.id, timer);
  }
}
