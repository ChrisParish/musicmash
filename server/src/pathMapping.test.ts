import { describe, expect, it } from 'vitest';
import { createPathResolver, parsePathMappings } from './pathMapping';

describe('parsePathMappings', () => {
  it('parses and normalizes pairs', () => {
    expect(parsePathMappings(' /mnt/media/music/ = /music , /a=/b/c ')).toEqual([
      { from: '/mnt/media/music', to: '/music' },
      { from: '/a', to: '/b/c' },
    ]);
    expect(parsePathMappings('')).toEqual([]);
  });

  it.each(['/a', 'relative=/music', '/a=relative', '/a=/b=/c'])('rejects %s', (value) => {
    expect(() => parsePathMappings(value)).toThrow(/Invalid path mapping/);
  });
});

describe('createPathResolver', () => {
  const resolve = createPathResolver(
    parsePathMappings('/mnt/media=/elsewhere,/mnt/media/music=/music'),
    '/music',
  );

  it('applies the longest matching prefix', () => {
    expect(resolve('/mnt/media/music/Artist/Album/01.flac')).toBe('/music/Artist/Album/01.flac');
  });

  it('does not match partial directory names', () => {
    expect(resolve('/mnt/media/musicals/x.flac')).toBeNull();
  });

  it('passes unmapped paths through when they are inside the music root', () => {
    expect(resolve('/music/Artist/01.flac')).toBe('/music/Artist/01.flac');
  });

  it('rejects paths that escape the music root', () => {
    expect(resolve('/mnt/media/music/../../../etc/passwd')).toBeNull();
    expect(resolve('/music/../etc/passwd')).toBeNull();
    expect(resolve('/etc/passwd')).toBeNull();
    expect(resolve('relative/file.flac')).toBeNull();
    expect(resolve('/music/a\0b')).toBeNull();
  });
});
