import type { TranscodePreset } from '@musicmash/shared';

export interface PresetDefinition extends TranscodePreset {
  /** Fixed FFmpeg encoder options; never built from client input. */
  encode: readonly string[];
  /** Muxer options needed whenever the container is written. */
  muxer: readonly string[];
  /** Whether the container can carry embedded cover art. */
  coverArt: boolean;
}

// Lossy encoders get 44.1 or 48 kHz so hi-res sources are not encoded at 96 kHz or more.
const LOSSY_RATES = ['-af', 'aformat=sample_rates=48000|44100'];
const CD_QUALITY = [
  '-af',
  'aresample=resampler=soxr:precision=28:dither_method=triangular:osr=44100:osf=s16',
];
const DITHER_16 = ['-af', 'aresample=dither_method=triangular:osf=s16'];
const ID3V23 = ['-id3v2_version', '3'];
const AIFF_TAGS = ['-write_id3v2', '1'];

interface Definition {
  id: string;
  label: string;
  encode: string[];
  muxer?: string[];
}

const family =
  (group: string, extension: string, lossless: boolean, coverArt: boolean) =>
  ({ id, label, encode, muxer = [] }: Definition): PresetDefinition => ({
    id,
    group,
    label,
    extension,
    lossless,
    coverArt,
    encode,
    muxer,
  });

const mp3 = family('MP3', 'mp3', false, true);
const aac = family('AAC', 'm4a', false, true);
const opus = family('Opus', 'opus', false, false);
const vorbis = family('Vorbis', 'ogg', false, false);
const flac = family('FLAC', 'flac', true, true);
const alac = family('ALAC', 'm4a', true, true);
const wav = family('WAV', 'wav', true, false);
const aiff = family('AIFF', 'aiff', true, true);
const wavpack = family('WavPack', 'wv', true, false);

const lame = (id: string, label: string, ...quality: string[]) =>
  mp3({ id, label, encode: ['-c:a', 'libmp3lame', ...quality, ...LOSSY_RATES], muxer: ID3V23 });

const PRESETS: readonly PresetDefinition[] = [
  lame('mp3-320', 'MP3 320 kbps CBR', '-b:a', '320k'),
  lame('mp3-v0', 'MP3 V0 VBR (~245 kbps)', '-q:a', '0'),
  lame('mp3-v2', 'MP3 V2 VBR (~190 kbps)', '-q:a', '2'),
  lame('mp3-192', 'MP3 192 kbps CBR', '-b:a', '192k'),
  lame('mp3-128', 'MP3 128 kbps CBR', '-b:a', '128k'),
  ...['256', '192', '128'].map((rate) =>
    aac({
      id: `aac-${rate}`,
      label: `AAC ${rate} kbps`,
      encode: ['-c:a', 'aac', '-b:a', `${rate}k`, ...LOSSY_RATES],
    }),
  ),
  ...['192', '128', '96'].map((rate) =>
    opus({
      id: `opus-${rate}`,
      label: `Opus ${rate} kbps`,
      encode: ['-c:a', 'libopus', '-b:a', `${rate}k`, '-vbr', 'on', ...LOSSY_RATES],
    }),
  ),
  ...[
    ['8', '256'],
    ['6', '192'],
    ['4', '128'],
  ].map(([quality, rate]) =>
    vorbis({
      id: `vorbis-q${quality}`,
      label: `Vorbis q${quality} (~${rate} kbps)`,
      encode: ['-c:a', 'libvorbis', '-q:a', quality!, ...LOSSY_RATES],
    }),
  ),
  flac({ id: 'flac', label: 'FLAC', encode: ['-c:a', 'flac', '-compression_level', '8'] }),
  flac({
    id: 'flac-cd',
    label: 'FLAC 16-bit / 44.1 kHz',
    encode: ['-c:a', 'flac', '-compression_level', '8', ...CD_QUALITY],
  }),
  alac({ id: 'alac', label: 'ALAC', encode: ['-c:a', 'alac'] }),
  alac({ id: 'alac-cd', label: 'ALAC 16-bit / 44.1 kHz', encode: ['-c:a', 'alac', ...CD_QUALITY] }),
  wav({ id: 'wav-16', label: 'WAV 16-bit', encode: ['-c:a', 'pcm_s16le', ...DITHER_16] }),
  wav({ id: 'wav-24', label: 'WAV 24-bit', encode: ['-c:a', 'pcm_s24le'] }),
  aiff({
    id: 'aiff-16',
    label: 'AIFF 16-bit',
    encode: ['-c:a', 'pcm_s16be', ...DITHER_16],
    muxer: AIFF_TAGS,
  }),
  aiff({ id: 'aiff-24', label: 'AIFF 24-bit', encode: ['-c:a', 'pcm_s24be'], muxer: AIFF_TAGS }),
  wavpack({ id: 'wavpack', label: 'WavPack', encode: ['-c:a', 'wavpack'] }),
];

const byId = new Map(PRESETS.map((preset) => [preset.id, preset]));

export const PRESET_IDS = PRESETS.map((preset) => preset.id) as [string, ...string[]];

export function getPreset(id: string): PresetDefinition | undefined {
  return byId.get(id);
}

export function publicPreset({
  id,
  group,
  label,
  extension,
  lossless,
}: PresetDefinition): TranscodePreset {
  return { id, group, label, extension, lossless };
}

export const listPresets = (): TranscodePreset[] => PRESETS.map(publicPreset);

// The `file:` prefix stops FFmpeg treating any part of a path as a protocol.
function fileUrl(path: string) {
  if (!path.startsWith('/')) throw new Error('FFmpeg paths must be absolute');
  return `file:${path}`;
}

const COMMON = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-nostats'];

/**
 * Encodes the first audio stream with tags. Cover art is added by a separate remux,
 * because an attached picture stream makes FFmpeg report `out_time` as N/A.
 */
export function encodeArgs(preset: PresetDefinition, input: string, output: string): string[] {
  return [
    ...COMMON,
    '-progress',
    'pipe:1',
    '-i',
    fileUrl(input),
    '-map',
    '0:a:0',
    '-map_metadata',
    '0',
    ...preset.encode,
    ...preset.muxer,
    '-y',
    fileUrl(output),
  ];
}

/** Copies the encoded audio and the source's first picture stream, if any, into `output`. */
export function coverArtArgs(
  preset: PresetDefinition,
  audio: string,
  source: string,
  output: string,
): string[] {
  return [
    ...COMMON,
    '-i',
    fileUrl(audio),
    '-i',
    fileUrl(source),
    '-map',
    '0:a',
    '-map',
    '1:v:0?',
    '-c',
    'copy',
    '-disposition:v:0',
    'attached_pic',
    '-map_metadata',
    '0',
    ...preset.muxer,
    '-y',
    fileUrl(output),
  ];
}
