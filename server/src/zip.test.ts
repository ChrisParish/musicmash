import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { crc32 } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CrcCache, createZip, type ZipSource } from './zip';

async function collect(stream: NodeJS.ReadableStream) {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** Reads a non-ZIP64 archive through its central directory, checking local headers too. */
function readZip(archive: Buffer) {
  const end = archive.length - 22;
  expect(archive.readUInt32LE(end)).toBe(0x06054b50);
  const count = archive.readUInt16LE(end + 10);
  let position = archive.readUInt32LE(end + 16);
  const entries: { name: string; data: Buffer; crc: number }[] = [];

  for (let index = 0; index < count; index++) {
    expect(archive.readUInt32LE(position)).toBe(0x02014b50);
    const crc = archive.readUInt32LE(position + 16);
    const size = archive.readUInt32LE(position + 24);
    const nameLength = archive.readUInt16LE(position + 28);
    const extraLength = archive.readUInt16LE(position + 30);
    const offset = archive.readUInt32LE(position + 42);
    const name = archive.toString('utf8', position + 46, position + 46 + nameLength);

    expect(archive.readUInt32LE(offset)).toBe(0x04034b50);
    const dataStart =
      offset + 30 + archive.readUInt16LE(offset + 26) + archive.readUInt16LE(offset + 28);
    const data = archive.subarray(dataStart, dataStart + size);
    expect(archive.readUInt32LE(dataStart + size)).toBe(0x08074b50);
    expect(archive.readUInt32LE(dataStart + size + 4)).toBe(crc);

    entries.push({ name, data, crc });
    position += 46 + nameLength + extraLength;
  }
  return entries;
}

describe('createZip', () => {
  let dir: string;
  let sources: ZipSource[];

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'musicmash-zip-'));
    const files = [
      ['a.flac', Buffer.alloc(200_000, 7)],
      ['empty.txt', Buffer.alloc(0)],
      ['ünïcødé.ogg', Buffer.from('opus data')],
    ] as const;
    const mtime = new Date(2021, 5, 15, 12, 30, 10);
    sources = await Promise.all(
      files.map(async ([name, data]) => {
        const path = join(dir, name);
        await writeFile(path, data);
        await utimes(path, mtime, mtime);
        return { name: `Album/${name}`, path, size: data.length, mtime };
      }),
    );
  });

  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('writes a readable archive of the declared size', async () => {
    const zip = createZip(sources, new CrcCache());
    const archive = await collect(zip.stream({ start: 0, end: zip.size - 1 }));
    expect(archive.length).toBe(zip.size);

    const entries = readZip(archive);
    expect(entries.map((entry) => entry.name)).toEqual(sources.map((source) => source.name));
    for (const entry of entries) expect(crc32(entry.data)).toBe(entry.crc);
    expect(entries[2]!.data.toString()).toBe('opus data');
    expect(entries[0]!.data.equals(Buffer.alloc(200_000, 7))).toBe(true);
  });

  it('serves every range identically to the full archive, with or without cached CRCs', async () => {
    const full = await collect(
      createZip(sources, new CrcCache()).stream({ start: 0, end: Infinity }),
    );
    const warm = new CrcCache();
    await collect(createZip(sources, warm).stream({ start: 0, end: full.length - 1 }));

    const ranges = [
      [0, 0],
      [10, 100_000],
      [150_000, full.length - 1],
      [full.length - 30, full.length - 1],
      [199_000, 200_200],
    ];
    for (const [start, end] of ranges) {
      const expected = full.subarray(start, end! + 1);
      for (const cache of [new CrcCache(), warm]) {
        const part = await collect(createZip(sources, cache).stream({ start: start!, end: end! }));
        expect(part.equals(expected)).toBe(true);
      }
    }
  });

  it('changes the ETag when a file changes', () => {
    const a = createZip(sources, new CrcCache());
    const b = createZip(
      sources.map((source, index) => (index === 0 ? { ...source, size: 1 } : source)),
      new CrcCache(),
    );
    expect(a.etag).toMatch(/^"zip-[\w-]+"$/);
    expect(a.etag).not.toBe(b.etag);
  });

  it('fails the stream when a file is shorter than declared', async () => {
    const zip = createZip([{ ...sources[2]!, size: 100 }], new CrcCache());
    await expect(text(zip.stream({ start: 0, end: zip.size - 1 }))).rejects.toThrow(/shorter/);
  });

  it('uses ZIP64 records for large files', async () => {
    const big = 5 * 2 ** 30;
    const fake = [
      { name: 'big.dsf', path: '/nonexistent/big.dsf', size: big, mtime: new Date(0) },
      { name: 'after.flac', path: '/nonexistent/after.flac', size: 10, mtime: new Date(0) },
    ];
    const cache = new CrcCache();
    fake.forEach((source) => cache.set(CrcCache.key(source), 0x12345678));
    const zip = createZip(fake, cache);

    const headerEnd = 30 + 'big.dsf'.length + 20;
    const head = await collect(zip.stream({ start: 0, end: headerEnd - 1 }));
    expect(head.readUInt32LE(18)).toBe(0xffffffff);
    expect(head.readUInt16LE(30 + 'big.dsf'.length)).toBe(0x0001);

    const tailStart = headerEnd + big + 24 + (30 + 'after.flac'.length) + 10 + 16;
    const tail = await collect(zip.stream({ start: tailStart, end: zip.size - 1 }));
    expect(tail.readUInt32LE(0)).toBe(0x02014b50);
    expect(tail.readUInt32LE(24)).toBe(0xffffffff);
    expect(tail.readBigUInt64LE(46 + 'big.dsf'.length + 4)).toBe(BigInt(big));

    const end = tail.subarray(tail.length - 98);
    expect(end.readUInt32LE(0)).toBe(0x06064b50);
    expect(end.readBigUInt64LE(48)).toBe(BigInt(tailStart));
    expect(end.readUInt32LE(56)).toBe(0x07064b50);
    expect(end.readUInt32LE(76)).toBe(0x06054b50);
    expect(end.readUInt32LE(76 + 16)).toBe(0xffffffff);
  });
});

describe('CrcCache', () => {
  it('evicts the least recently used entry', () => {
    const cache = new CrcCache(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.get('a');
    cache.set('c', 3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
  });
});
