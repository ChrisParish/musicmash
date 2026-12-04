import { execFile, execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runFfmpeg } from './ffmpeg';
import { transcodeFile } from './jobs';
import { coverArtArgs, encodeArgs, getPreset, listPresets } from './presets';

const exec = promisify(execFile);
const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

interface Probe {
  format: { tags?: Record<string, string> };
  streams: {
    codec_type: string;
    codec_name: string;
    sample_rate?: string;
    sample_fmt?: string;
    bits_per_raw_sample?: string;
    bits_per_sample?: number;
    tags?: Record<string, string>;
  }[];
}

async function probe(path: string): Promise<Probe> {
  const { stdout } = await exec('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format_tags:stream=codec_type,codec_name,sample_rate,sample_fmt,bits_per_raw_sample,bits_per_sample:stream_tags',
    '-of',
    'json',
    path,
  ]);
  return JSON.parse(stdout) as Probe;
}

const title = (info: Probe) =>
  Object.entries({ ...info.format.tags, ...info.streams[0]?.tags }).find(
    ([key]) => key.toLowerCase() === 'title',
  )?.[1];

describe('FFmpeg arguments', () => {
  it('rejects relative paths', () => {
    expect(() => encodeArgs(getPreset('flac')!, 'in.flac', '/out.flac')).toThrow();
    expect(() => encodeArgs(getPreset('flac')!, '/in.flac', '-y')).toThrow();
    expect(() => coverArtArgs(getPreset('flac')!, '/a.flac', 'b.flac', '/c.flac')).toThrow();
  });

  it('prefixes paths so FFmpeg never parses them as protocols', () => {
    const args = encodeArgs(getPreset('mp3-320')!, '/m/a:b.flac', '/c/out.mp3');
    expect(args).toContain('file:/m/a:b.flac');
    expect(args.at(-1)).toBe('file:/c/out.mp3');
  });

  it('has unique preset ids', () => {
    const ids = listPresets().map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe.skipIf(!hasFfmpeg)('presets with FFmpeg', () => {
  let dir: string;
  let input: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'musicmash-presets-'));
    input = join(dir, 'in.flac');
    const cover = join(dir, 'cover.jpg');
    await exec('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=64x64',
      '-frames:v',
      '1',
      cover,
    ]);
    // A 24-bit / 96 kHz source with tags and cover art exercises resampling and art copying.
    await exec('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1:sample_rate=96000',
      '-i',
      cover,
      '-map',
      '0:a',
      '-map',
      '1:v',
      '-c:a',
      'flac',
      '-sample_fmt',
      's32',
      '-bits_per_raw_sample',
      '24',
      '-c:v',
      'copy',
      '-disposition:v',
      'attached_pic',
      '-metadata',
      'title=Test Tone',
      input,
    ]);
  });

  afterAll(() => rm(dir, { recursive: true, force: true }));

  const expectations: Record<string, { codec: string; rate?: string; bits?: number }> = {
    'mp3-320': { codec: 'mp3', rate: '48000' },
    'mp3-v0': { codec: 'mp3', rate: '48000' },
    'mp3-v2': { codec: 'mp3', rate: '48000' },
    'mp3-192': { codec: 'mp3', rate: '48000' },
    'mp3-128': { codec: 'mp3', rate: '48000' },
    'aac-256': { codec: 'aac', rate: '48000' },
    'aac-192': { codec: 'aac', rate: '48000' },
    'aac-128': { codec: 'aac', rate: '48000' },
    'opus-192': { codec: 'opus', rate: '48000' },
    'opus-128': { codec: 'opus', rate: '48000' },
    'opus-96': { codec: 'opus', rate: '48000' },
    'vorbis-q8': { codec: 'vorbis', rate: '48000' },
    'vorbis-q6': { codec: 'vorbis', rate: '48000' },
    'vorbis-q4': { codec: 'vorbis', rate: '48000' },
    flac: { codec: 'flac', rate: '96000', bits: 24 },
    'flac-cd': { codec: 'flac', rate: '44100', bits: 16 },
    alac: { codec: 'alac', rate: '96000', bits: 24 },
    'alac-cd': { codec: 'alac', rate: '44100', bits: 16 },
    'wav-16': { codec: 'pcm_s16le', rate: '96000', bits: 16 },
    'wav-24': { codec: 'pcm_s24le', rate: '96000', bits: 24 },
    'aiff-16': { codec: 'pcm_s16be', rate: '96000', bits: 16 },
    'aiff-24': { codec: 'pcm_s24be', rate: '96000', bits: 24 },
    wavpack: { codec: 'wavpack', rate: '96000' },
  };

  it('covers every preset', () => {
    expect(Object.keys(expectations).sort()).toEqual(
      listPresets()
        .map((p) => p.id)
        .sort(),
    );
  });

  it.each(listPresets())('$id produces the expected stream', async ({ id, extension }) => {
    const preset = getPreset(id)!;
    const output = join(dir, `${id}.${extension}`);
    let lastProgress = 0;
    const { coverArtError } = await transcodeFile(runFfmpeg, preset, input, output, {
      signal: AbortSignal.timeout(20_000),
      onProgress: (seconds) => (lastProgress = seconds),
    });
    expect(coverArtError).toBeUndefined();

    const info = await probe(output);
    const audio = info.streams.find((stream) => stream.codec_type === 'audio')!;
    const expected = expectations[id]!;
    expect(audio.codec_name).toBe(expected.codec);
    if (expected.rate) expect(audio.sample_rate).toBe(expected.rate);
    if (expected.bits) {
      expect(Number(audio.bits_per_raw_sample) || audio.bits_per_sample).toBe(expected.bits);
    }
    expect(title(info)).toBe('Test Tone');
    expect(info.streams.some((stream) => stream.codec_type === 'video')).toBe(preset.coverArt);
    expect(lastProgress).toBeGreaterThan(0.9);
  });

  it('works without cover art in the source', async () => {
    const plain = join(dir, 'plain.flac');
    await exec('ffmpeg', ['-v', 'error', '-i', input, '-map', '0:a', '-c:a', 'copy', plain]);
    const output = join(dir, 'plain.mp3');
    await transcodeFile(runFfmpeg, getPreset('mp3-320')!, plain, output, {
      signal: AbortSignal.timeout(20_000),
    });
    expect((await probe(output)).streams).toHaveLength(1);
  });

  it('keeps the audio when cover art cannot be copied', async () => {
    // WavPack cannot hold pictures, so the remux into it fails.
    const preset = { ...getPreset('wavpack')!, coverArt: true };
    const output = join(dir, 'art.wv');
    const { coverArtError } = await transcodeFile(runFfmpeg, preset, input, output, {
      signal: AbortSignal.timeout(20_000),
    });
    expect(coverArtError).toBeDefined();
    expect((await probe(output)).streams[0]?.codec_name).toBe('wavpack');
  });

  it('reports FFmpeg failures with stderr', async () => {
    await expect(
      runFfmpeg(encodeArgs(getPreset('flac')!, join(dir, 'missing.flac'), join(dir, 'x.flac')), {
        signal: AbortSignal.timeout(20_000),
      }),
    ).rejects.toMatchObject({ name: 'FfmpegError', stderr: expect.stringContaining('missing') });
  });

  it('stops FFmpeg when aborted', async () => {
    const controller = new AbortController();
    const slow = runFfmpeg(
      ['-v', 'error', '-re', '-f', 'lavfi', '-i', 'sine=duration=30', '-f', 'null', '-'],
      { signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 100);
    await expect(slow).rejects.toMatchObject({ name: 'AbortError' });
  });
});
