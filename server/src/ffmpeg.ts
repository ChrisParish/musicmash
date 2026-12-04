import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

let versionPromise: Promise<string | null> | undefined;

export function getFfmpegVersion(): Promise<string | null> {
  versionPromise ??= execFileAsync('ffmpeg', ['-hide_banner', '-version'], { timeout: 5000 })
    .then(({ stdout }) => /^ffmpeg version (\S+)/.exec(stdout)?.[1] ?? null)
    .catch(() => null);
  return versionPromise;
}

export class FfmpegError extends Error {
  constructor(
    message: string,
    readonly stderr: string,
  ) {
    super(message);
    this.name = 'FfmpegError';
  }
}

export interface RunFfmpegOptions {
  signal: AbortSignal;
  /** Called with the output position in seconds, from `-progress pipe:1`. */
  onProgress?: (seconds: number) => void;
}

export type FfmpegRunner = (args: string[], options: RunFfmpegOptions) => Promise<void>;

/** Spawns FFmpeg without a shell; args must come from `ffmpegArgs`. */
export const runFfmpeg: FfmpegRunner = (args, { signal, onProgress }) =>
  new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      signal,
      killSignal: 'SIGKILL',
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    createInterface({ input: child.stdout }).on('line', (line) => {
      const match = /^out_time_us=(\d+)$/.exec(line);
      if (match) onProgress?.(Number(match[1]) / 1e6);
    });
    child.once('error', reject);
    child.once('close', (code, killedBy) => {
      if (signal.aborted) reject(signal.reason);
      else if (code === 0) resolve();
      else {
        const reason = code === null ? `signal ${killedBy}` : `code ${code}`;
        reject(new FfmpegError(`FFmpeg exited with ${reason}`, stderr.trim()));
      }
    });
  });
