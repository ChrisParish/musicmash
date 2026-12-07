import type { Readable } from 'node:stream';
import type { FastifyReply, FastifyRequest } from 'fastify';

/** Inclusive byte range. */
export interface ByteRange {
  start: number;
  end: number;
}

/**
 * Parses a single-range `Range` header. Returns null when the header should be
 * ignored (absent, malformed or multiple ranges), which means sending the full body.
 */
export function parseRange(
  header: string | undefined,
  size: number,
): ByteRange | 'unsatisfiable' | null {
  const match = header && /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, first = '', last = ''] = match;

  if (first === '') {
    if (last === '') return null;
    const suffix = Number(last);
    if (suffix === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }

  const start = Number(first);
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
  if (last !== '' && Number(last) < start) return null;
  if (start >= size) return 'unsatisfiable';
  return { start, end };
}

export function contentDisposition(
  filename: string,
  type: 'attachment' | 'inline' = 'attachment',
): string {
  // eslint-disable-next-line no-control-regex
  const clean = filename.replace(/[\u0000-\u001f\u007f]/g, '');
  const fallback = clean.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const encoded = encodeURIComponent(clean).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export interface DownloadBody {
  size: number;
  /** Strong validator, including quotes. */
  etag: string;
  lastModified: Date;
  contentType: string;
  filename: string;
  /** `inline` lets the browser play the response instead of saving it. */
  disposition?: 'attachment' | 'inline';
  open: (range: ByteRange) => Readable;
}

/** Sends a file body with single-range and HEAD support. */
export function sendDownload(request: FastifyRequest, reply: FastifyReply, body: DownloadBody) {
  reply
    .header('accept-ranges', 'bytes')
    .header('etag', body.etag)
    .header('last-modified', body.lastModified.toUTCString())
    .header('cache-control', 'private, no-cache');

  const ifRange = request.headers['if-range'];
  const range =
    ifRange === undefined || ifRange === body.etag
      ? parseRange(request.headers.range, body.size)
      : null;

  if (range === 'unsatisfiable') {
    return reply.code(416).header('content-range', `bytes */${body.size}`).send();
  }

  reply
    .type(body.contentType)
    .header('content-disposition', contentDisposition(body.filename, body.disposition));
  const { start, end } = range ?? { start: 0, end: body.size - 1 };
  if (range) reply.code(206).header('content-range', `bytes ${start}-${end}/${body.size}`);
  reply.header('content-length', end - start + 1);

  if (request.method === 'HEAD' || end < start) return reply.send();
  return reply.send(body.open({ start, end }));
}
