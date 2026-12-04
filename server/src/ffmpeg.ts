import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

let versionPromise: Promise<string | null> | undefined;

export function getFfmpegVersion(): Promise<string | null> {
  versionPromise ??= execFileAsync('ffmpeg', ['-hide_banner', '-version'], { timeout: 5000 })
    .then(({ stdout }) => /^ffmpeg version (\S+)/.exec(stdout)?.[1] ?? null)
    .catch(() => null);
  return versionPromise;
}
