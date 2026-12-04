import { describe, expect, it } from 'vitest';
import { contentDisposition, parseRange } from './httpRange';

describe('parseRange', () => {
  it.each([
    ['bytes=0-99', { start: 0, end: 99 }],
    ['bytes=900-', { start: 900, end: 999 }],
    ['bytes=900-5000', { start: 900, end: 999 }],
    ['bytes=-100', { start: 900, end: 999 }],
    ['bytes=-5000', { start: 0, end: 999 }],
    [' bytes=5-5 ', { start: 5, end: 5 }],
  ])('parses %s', (header, expected) => {
    expect(parseRange(header, 1000)).toEqual(expected);
  });

  it.each([
    undefined,
    '',
    'bytes=',
    'bytes=-',
    'items=0-1',
    'bytes=0-1,5-6',
    'bytes=10-5',
    'bytes=a-b',
  ])('ignores %s', (header) => {
    expect(parseRange(header, 1000)).toBeNull();
  });

  it.each([
    ['bytes=1000-', 1000],
    ['bytes=-0', 1000],
    ['bytes=0-', 0],
    ['bytes=-1', 0],
  ])('rejects %s for size %d', (header, size) => {
    expect(parseRange(header, size)).toBe('unsatisfiable');
  });
});

describe('contentDisposition', () => {
  it('adds an ASCII fallback and an RFC 5987 name', () => {
    expect(contentDisposition('01 Café "Live" (100%).flac')).toBe(
      `attachment; filename="01 Caf_ _Live_ (100_).flac"; filename*=UTF-8''01%20Caf%C3%A9%20%22Live%22%20%28100%25%29.flac`,
    );
  });

  it('strips control characters', () => {
    expect(contentDisposition('a\r\nb.mp3')).toBe(
      `attachment; filename="ab.mp3"; filename*=UTF-8''ab.mp3`,
    );
  });
});
