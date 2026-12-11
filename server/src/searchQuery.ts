export type SearchField = 'title' | 'artist' | 'album';

export interface SearchClause {
  /** Restricts the clause to one field; null matches any field. */
  field: SearchField | null;
  text: string;
  /** Quoted text must appear as written (ignoring case and accents). */
  phrase: boolean;
}

const FIELDS: ReadonlySet<string> = new Set(['title', 'artist', 'album']);
const TOKEN = /(?:(\w+):)?(?:"([^"]*)"?|(\S+))/g;

/** Lower-cases and strips accents and typographic punctuation, so "Bublé" matches "buble". */
export function normalize(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[\u2018\u2019\u02BC`]/g, "'")
    .replace(/[\u2010-\u2015]/g, '-')
    .toLowerCase();
}

/**
 * Parses free text with optional `artist:`, `album:` and `title:` filters and "quoted phrases",
 * e.g. `artist:pogues "new york"`. Unknown prefixes such as `foo:bar` are kept as plain text.
 */
export function parseQuery(query: string): SearchClause[] {
  const clauses: SearchClause[] = [];
  for (const match of query.matchAll(TOKEN)) {
    const [whole, prefix, quoted, bare] = match;
    const field = prefix?.toLowerCase();
    if (prefix && !FIELDS.has(field!)) {
      clauses.push({ field: null, text: whole, phrase: false });
      continue;
    }
    const text = (quoted ?? bare ?? '').trim();
    if (!text) continue;
    clauses.push({
      field: prefix ? (field as SearchField) : null,
      text,
      phrase: quoted !== undefined,
    });
  }
  return clauses;
}
