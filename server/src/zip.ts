import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { crc32 } from 'node:zlib';
import type { ByteRange } from './httpRange';

export interface ZipSource {
  /** Entry name inside the archive, using forward slashes. */
  name: string;
  path: string;
  size: number;
  mtime: Date;
}

/** Remembers CRCs of files already read so ranged requests can skip re-reading them. */
export class CrcCache {
  readonly #values = new Map<string, number>();

  constructor(private readonly limit = 10_000) {}

  static key({ path, size, mtime }: ZipSource) {
    return `${path}\0${size}\0${mtime.getTime()}`;
  }

  get(key: string) {
    const value = this.#values.get(key);
    if (value !== undefined) {
      this.#values.delete(key);
      this.#values.set(key, value);
    }
    return value;
  }

  set(key: string, value: number) {
    this.#values.delete(key);
    this.#values.set(key, value);
    if (this.#values.size > this.limit) {
      this.#values.delete(this.#values.keys().next().value!);
    }
  }
}

const MAX_U16 = 0xffff;
const MAX_U32 = 0xffffffff;
// Bit 3: sizes and CRC follow the data; bit 11: names are UTF-8.
const FLAGS = 0x0808;

interface Entry extends ZipSource {
  key: string;
  nameBytes: Buffer;
  offset: number;
  zip64: boolean;
  localHeader: Buffer;
  descriptorLength: number;
  centralLength: number;
  time: number;
  date: number;
}

interface Part {
  start: number;
  length: number;
  /** Yields bytes `[from, to)` relative to the part start. */
  read: (from: number, to: number) => AsyncGenerator<Buffer>;
}

function dosDateTime(date: Date) {
  const year = Math.min(Math.max(date.getFullYear(), 1980), 2107);
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

function localHeader(entry: Omit<Entry, 'localHeader' | 'descriptorLength' | 'centralLength'>) {
  const extra = entry.zip64 ? Buffer.alloc(20) : Buffer.alloc(0);
  if (entry.zip64) {
    extra.writeUInt16LE(0x0001, 0);
    extra.writeUInt16LE(16, 2);
  }
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(entry.zip64 ? 45 : 20, 4);
  header.writeUInt16LE(FLAGS, 6);
  header.writeUInt16LE(0, 8);
  header.writeUInt16LE(entry.time, 10);
  header.writeUInt16LE(entry.date, 12);
  header.writeUInt32LE(0, 14);
  header.writeUInt32LE(entry.zip64 ? MAX_U32 : 0, 18);
  header.writeUInt32LE(entry.zip64 ? MAX_U32 : 0, 22);
  header.writeUInt16LE(entry.nameBytes.length, 26);
  header.writeUInt16LE(extra.length, 28);
  return Buffer.concat([header, entry.nameBytes, extra]);
}

function descriptor(entry: Entry, crc: number) {
  const buffer = Buffer.alloc(entry.descriptorLength);
  buffer.writeUInt32LE(0x08074b50, 0);
  buffer.writeUInt32LE(crc, 4);
  if (entry.zip64) {
    buffer.writeBigUInt64LE(BigInt(entry.size), 8);
    buffer.writeBigUInt64LE(BigInt(entry.size), 16);
  } else {
    buffer.writeUInt32LE(entry.size, 8);
    buffer.writeUInt32LE(entry.size, 12);
  }
  return buffer;
}

function zip64Fields(entry: Pick<Entry, 'size' | 'offset'>) {
  const fields: number[] = [];
  if (entry.size >= MAX_U32) fields.push(entry.size, entry.size);
  if (entry.offset >= MAX_U32) fields.push(entry.offset);
  return fields;
}

function centralHeader(entry: Entry, crc: number) {
  const fields = zip64Fields(entry);
  const header = Buffer.alloc(46);
  header.writeUInt32LE(0x02014b50, 0);
  const version = fields.length > 0 ? 45 : 20;
  // Made by Unix, so the external attributes carry file permissions.
  header.writeUInt16LE((3 << 8) | version, 4);
  header.writeUInt16LE(version, 6);
  header.writeUInt16LE(FLAGS, 8);
  header.writeUInt16LE(0, 10);
  header.writeUInt16LE(entry.time, 12);
  header.writeUInt16LE(entry.date, 14);
  header.writeUInt32LE(crc, 16);
  header.writeUInt32LE(Math.min(entry.size, MAX_U32), 20);
  header.writeUInt32LE(Math.min(entry.size, MAX_U32), 24);
  header.writeUInt16LE(entry.nameBytes.length, 28);
  header.writeUInt16LE(fields.length > 0 ? 4 + fields.length * 8 : 0, 30);
  header.writeUInt32LE((0o100644 << 16) >>> 0, 38);
  header.writeUInt32LE(Math.min(entry.offset, MAX_U32), 42);

  const extra = Buffer.alloc(fields.length > 0 ? 4 + fields.length * 8 : 0);
  if (fields.length > 0) {
    extra.writeUInt16LE(0x0001, 0);
    extra.writeUInt16LE(fields.length * 8, 2);
    fields.forEach((value, index) => extra.writeBigUInt64LE(BigInt(value), 4 + index * 8));
  }
  return Buffer.concat([header, entry.nameBytes, extra]);
}

function endOfCentralDirectory(count: number, cdOffset: number, cdSize: number) {
  const zip64 = count >= MAX_U16 || cdOffset >= MAX_U32 || cdSize >= MAX_U32;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Math.min(count, MAX_U16), 8);
  end.writeUInt16LE(Math.min(count, MAX_U16), 10);
  end.writeUInt32LE(Math.min(cdSize, MAX_U32), 12);
  end.writeUInt32LE(Math.min(cdOffset, MAX_U32), 16);
  if (!zip64) return end;

  const record = Buffer.alloc(56);
  record.writeUInt32LE(0x06064b50, 0);
  record.writeBigUInt64LE(44n, 4);
  record.writeUInt16LE((3 << 8) | 45, 12);
  record.writeUInt16LE(45, 14);
  record.writeBigUInt64LE(BigInt(count), 24);
  record.writeBigUInt64LE(BigInt(count), 32);
  record.writeBigUInt64LE(BigInt(cdSize), 40);
  record.writeBigUInt64LE(BigInt(cdOffset), 48);

  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(cdOffset + cdSize), 8);
  locator.writeUInt32LE(1, 16);
  return Buffer.concat([record, locator, end]);
}

const endLength = (count: number, cdOffset: number, cdSize: number) =>
  count >= MAX_U16 || cdOffset >= MAX_U32 || cdSize >= MAX_U32 ? 98 : 22;

/**
 * Lays out an uncompressed ZIP archive whose exact size is known up front, so it
 * can be served with Content-Length and byte ranges while files are streamed.
 */
export function createZip(sources: ZipSource[], crcCache: CrcCache) {
  let offset = 0;
  const entries: Entry[] = sources.map((source) => {
    const zip64 = source.size >= MAX_U32;
    const base = {
      ...source,
      key: CrcCache.key(source),
      nameBytes: Buffer.from(source.name, 'utf8'),
      offset,
      zip64,
      ...dosDateTime(source.mtime),
    };
    const fields = zip64Fields(base).length;
    const entry: Entry = {
      ...base,
      localHeader: localHeader(base),
      descriptorLength: zip64 ? 24 : 16,
      centralLength: 46 + base.nameBytes.length + (fields > 0 ? 4 + fields * 8 : 0),
    };
    offset += entry.localHeader.length + entry.size + entry.descriptorLength;
    return entry;
  });

  const cdOffset = offset;
  const cdSize = entries.reduce((sum, entry) => sum + entry.centralLength, 0);
  const tailLength = cdSize + endLength(entries.length, cdOffset, cdSize);
  const crcs = new Map<Entry, number>();

  const knownCrc = (entry: Entry) => crcs.get(entry) ?? crcCache.get(entry.key);
  const storeCrc = (entry: Entry, crc: number) => {
    crcs.set(entry, crc);
    crcCache.set(entry.key, crc);
  };

  async function* readData(entry: Entry, from: number, to: number): AsyncGenerator<Buffer> {
    const computeCrc = knownCrc(entry) === undefined;
    if (computeCrc && entry.size === 0) storeCrc(entry, 0);
    // Without a known CRC the file is read from the start so the descriptor can be written.
    const readFrom = computeCrc ? 0 : from;
    if (to <= readFrom) return;

    let crc = 0;
    let position = readFrom;
    for await (const chunk of createReadStream(entry.path, { start: readFrom, end: to - 1 })) {
      const buffer = chunk as Buffer;
      if (computeCrc) crc = crc32(buffer, crc);
      const skip = Math.max(0, from - position);
      if (skip < buffer.length) yield skip > 0 ? buffer.subarray(skip) : buffer;
      position += buffer.length;
    }
    if (position !== to) throw new Error(`${entry.path} is shorter than expected`);
    if (computeCrc && to === entry.size) storeCrc(entry, crc);
  }

  async function ensureCrc(entry: Entry) {
    if (knownCrc(entry) === undefined) {
      for await (const chunk of readData(entry, entry.size, entry.size)) void chunk;
    }
    return knownCrc(entry)!;
  }

  async function* once(build: () => Promise<Buffer>, from: number, to: number) {
    yield (await build()).subarray(from, to);
  }

  const parts: Part[] = entries.flatMap((entry) => {
    const dataStart = entry.offset + entry.localHeader.length;
    return [
      {
        start: entry.offset,
        length: entry.localHeader.length,
        read: (from, to) => once(async () => entry.localHeader, from, to),
      },
      { start: dataStart, length: entry.size, read: (from, to) => readData(entry, from, to) },
      {
        start: dataStart + entry.size,
        length: entry.descriptorLength,
        read: (from, to) => once(async () => descriptor(entry, await ensureCrc(entry)), from, to),
      },
    ] satisfies Part[];
  });
  parts.push({
    start: cdOffset,
    length: tailLength,
    read: (from, to) =>
      once(
        async () => {
          const headers: Buffer[] = [];
          for (const entry of entries) headers.push(centralHeader(entry, await ensureCrc(entry)));
          return Buffer.concat([
            ...headers,
            endOfCentralDirectory(entries.length, cdOffset, cdSize),
          ]);
        },
        from,
        to,
      ),
  });

  const etag = createHash('sha256')
    .update(JSON.stringify(sources.map(({ name, size, mtime }) => [name, size, mtime.getTime()])))
    .digest('base64url')
    .slice(0, 27);

  return {
    size: cdOffset + tailLength,
    etag: `"zip-${etag}"`,
    lastModified: new Date(Math.max(0, ...sources.map((source) => source.mtime.getTime()))),
    /** Streams the inclusive byte range. */
    stream({ start, end }: ByteRange): Readable {
      async function* generate() {
        for (const part of parts) {
          const from = Math.max(start - part.start, 0);
          const to = Math.min(end + 1 - part.start, part.length);
          if (from < to) yield* part.read(from, to);
        }
      }
      return Readable.from(generate(), { objectMode: false });
    },
  };
}
