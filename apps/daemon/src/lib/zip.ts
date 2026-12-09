// A zip archive written without compression ("stored"), streamed one file at a time and each
// file a piece at a time, so that none is held whole. Enough for handing saved results over as
// one download: no dependency, and the files (mostly images) would not shrink anyway. The whole
// archive stays below 4 GiB (`ZIP_MAX_BYTES`), so no ZIP64 records.
//
// A file is read twice: once for its checksum, which its header carries ahead of its bytes, and
// once to send. A file that is not the same both times breaks the archive off.

import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'

/** What a zip without ZIP64 records can hold: its sizes and offsets are 32-bit. */
export const ZIP_MAX_BYTES = 0xffffffff

export interface ZipEntry {
  name: string
  /** Epoch milliseconds, kept as the file's modification time. */
  modifiedAt: number
  byteLength: number
  /** The file's bytes, a piece at a time, from its start: called once for each read. */
  read: () => AsyncIterable<Uint8Array>
  /** The digest the bytes must have; a file that differs breaks the archive off. */
  sha256?: string
}

const UTF8_NAMES = 0x0800

/** MS-DOS time and date, the format a zip header carries. */
function dosDateTime(epochMs: number): { time: number; date: number } {
  const d = new Date(epochMs)
  const year = Math.max(1980, d.getFullYear())
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  }
}

/** Give repeated names a number before their extension: `cover.png`, `cover (2).png`. */
export function uniqueNames(names: readonly string[]): string[] {
  const seen = new Map<string, number>()
  return names.map((name) => {
    const count = (seen.get(name) ?? 0) + 1
    seen.set(name, count)
    if (count === 1) return name
    const dot = name.lastIndexOf('.')
    return dot > 0 ? `${name.slice(0, dot)} (${count})${name.slice(dot)}` : `${name} (${count})`
  })
}

function localHeader(name: Buffer, size: number, crc: number, epochMs: number): Buffer {
  const { time, date } = dosDateTime(epochMs)
  const header = Buffer.alloc(30)
  header.writeUInt32LE(0x04034b50, 0)
  header.writeUInt16LE(20, 4)
  header.writeUInt16LE(UTF8_NAMES, 6)
  header.writeUInt16LE(0, 8)
  header.writeUInt16LE(time, 10)
  header.writeUInt16LE(date, 12)
  header.writeUInt32LE(crc, 14)
  header.writeUInt32LE(size, 18)
  header.writeUInt32LE(size, 22)
  header.writeUInt16LE(name.byteLength, 26)
  header.writeUInt16LE(0, 28)
  return Buffer.concat([header, name])
}

function centralHeader(
  name: Buffer,
  size: number,
  crc: number,
  epochMs: number,
  offset: number,
): Buffer {
  const { time, date } = dosDateTime(epochMs)
  const header = Buffer.alloc(46)
  header.writeUInt32LE(0x02014b50, 0)
  header.writeUInt16LE(20, 4)
  header.writeUInt16LE(20, 6)
  header.writeUInt16LE(UTF8_NAMES, 8)
  header.writeUInt16LE(0, 10)
  header.writeUInt16LE(time, 12)
  header.writeUInt16LE(date, 14)
  header.writeUInt32LE(crc, 16)
  header.writeUInt32LE(size, 20)
  header.writeUInt32LE(size, 24)
  header.writeUInt16LE(name.byteLength, 28)
  header.writeUInt32LE(offset, 42)
  return Buffer.concat([header, name])
}

/** How many bytes the archive of these files is, headers and directory included. */
export function zipSize(entries: readonly { name: string; byteLength: number }[]): number {
  const names = uniqueNames(entries.map((entry) => entry.name))
  let size = 22
  for (const [index, entry] of entries.entries()) {
    size += 30 + 46 + 2 * Buffer.byteLength(names[index] ?? entry.name, 'utf8') + entry.byteLength
  }
  return size
}

/** A file's checksum and size as it is read now, checked against its digest. */
async function measure(entry: ZipEntry): Promise<{ crc: number; size: number }> {
  const hash = entry.sha256 ? createHash('sha256') : null
  let crc = 0
  let size = 0
  for await (const piece of entry.read()) {
    crc = crc32(piece, crc)
    size += piece.byteLength
    hash?.update(piece)
  }
  if (size !== entry.byteLength) throw new Error(`${entry.name} is not the size it was saved at`)
  if (hash && hash.digest('hex') !== entry.sha256)
    throw new Error(`${entry.name} failed its integrity check`)
  return { crc, size }
}

async function* pieces(entries: readonly ZipEntry[]): AsyncGenerator<Uint8Array> {
  const names = uniqueNames(entries.map((entry) => entry.name))
  const directory: Buffer[] = []
  let offset = 0
  for (const [index, entry] of entries.entries()) {
    const name = Buffer.from(names[index] ?? entry.name, 'utf8')
    const { crc, size } = await measure(entry)
    const header = localHeader(name, size, crc, entry.modifiedAt)
    directory.push(centralHeader(name, size, crc, entry.modifiedAt, offset))
    yield header
    let sent = 0
    let again = 0
    for await (const piece of entry.read()) {
      sent += piece.byteLength
      if (sent > size) break
      again = crc32(piece, again)
      yield piece
    }
    if (sent !== size || again !== crc) throw new Error(`${entry.name} changed while it was sent`)
    offset += header.byteLength + size
  }
  const central = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(central.byteLength, 12)
  end.writeUInt32LE(offset, 16)
  yield central
  yield end
}

/** The archive as a stream: each file's header and bytes, then the directory. */
export function zipStream(entries: readonly ZipEntry[]): ReadableStream<Uint8Array> {
  // Pulled a piece at a time: a reader that reads slowly holds no more than a piece.
  return ReadableStream.from(pieces(entries))
}
