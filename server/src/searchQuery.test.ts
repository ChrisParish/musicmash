import { describe, expect, it } from 'vitest';
import { normalize, parseQuery } from './searchQuery';

describe('parseQuery', () => {
  it('splits free text into clauses for any field', () => {
    expect(parseQuery('  fairytale  pogues ')).toEqual([
      { field: null, text: 'fairytale', phrase: false },
      { field: null, text: 'pogues', phrase: false },
    ]);
  });

  it('reads field filters, quoted phrases and quoted filters', () => {
    expect(parseQuery('artist:"the pogues" Title:fairytale "new york" album:now')).toEqual([
      { field: 'artist', text: 'the pogues', phrase: true },
      { field: 'title', text: 'fairytale', phrase: false },
      { field: null, text: 'new york', phrase: true },
      { field: 'album', text: 'now', phrase: false },
    ]);
  });

  it('keeps unknown prefixes and stray punctuation as plain text', () => {
    expect(parseQuery('genre:rock AC/DC')).toEqual([
      { field: null, text: 'genre:rock', phrase: false },
      { field: null, text: 'AC/DC', phrase: false },
    ]);
  });

  it('treats an unterminated quote as a phrase to the end', () => {
    expect(parseQuery('"last christmas')).toEqual([
      { field: null, text: 'last christmas', phrase: true },
    ]);
  });

  it('ignores empty clauses', () => {
    expect(parseQuery('"" artist:""')).toEqual([]);
  });
});

describe('normalize', () => {
  it('folds case, accents and typographic punctuation', () => {
    expect(normalize('Michael Bublé – Taylor’s Version ‐ Ü')).toBe(
      "michael buble - taylor's version - u",
    );
  });
});
