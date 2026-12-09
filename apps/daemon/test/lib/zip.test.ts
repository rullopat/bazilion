import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { expect, test } from 'vitest'
import { uniqueNames, zipSize, zipStream } from '../../src/lib/zip.ts'
import { readStoredZip } from '../fixtures/zip.ts'

async function collect(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const chunks: Uint8Array[] = []
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return Buffer.concat(chunks)
    chunks.push(value)
  }
}

test('an archive holds every file under its name, bytes intact, read only when reached', async () => {
  const read: string[] = []
  const files = [
    { name: 'report.md', bytes: Buffer.from('# Report\n') },
    { name: 'copertina è.png', bytes: Buffer.from([137, 80, 78, 71, 0, 255]) },
    { name: 'empty.txt', bytes: Buffer.alloc(0) },
  ]
  const stream = zipStream(
    files.map((file) => ({
      name: file.name,
      modifiedAt: Date.UTC(2026, 10, 19, 12, 0, 0),
      byteLength: file.bytes.byteLength,
      read: () => {
        read.push(file.name)
        return pieces(file.bytes)
      },
    })),
  )
  expect(read).toEqual([])
  const zip = await collect(stream)
  // Each read twice: for its checksum, then to send.
  expect(read).toEqual(files.flatMap((file) => [file.name, file.name]))
  expect(zip.byteLength).toBe(
    zipSize(files.map((file) => ({ ...file, byteLength: file.bytes.byteLength }))),
  )
  const stored = readStoredZip(zip)
  expect(stored.map((file) => file.name)).toEqual(files.map((file) => file.name))
  for (const [index, file] of stored.entries()) {
    expect(file.bytes.equals(files[index]?.bytes ?? Buffer.alloc(1))).toBe(true)
    expect(file.crc).toBe(crc32(file.bytes))
  }
})

/** The bytes two at a time, as a file is read in pieces. */
async function* pieces(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < bytes.byteLength; at += 2) yield bytes.subarray(at, at + 2)
}

test('a file that is not as it was saved, or changes while it is sent, breaks the archive off', async () => {
  const bytes = Buffer.from('the report')
  const digest = createHash('sha256').update(bytes).digest('hex')
  const entry = { name: 'report.md', modifiedAt: 0, byteLength: bytes.byteLength }
  await expect(
    collect(zipStream([{ ...entry, sha256: '0'.repeat(64), read: () => pieces(bytes) }])),
  ).rejects.toThrow('failed its integrity check')
  await expect(
    collect(zipStream([{ ...entry, byteLength: 3, read: () => pieces(bytes) }])),
  ).rejects.toThrow('not the size')
  let reads = 0
  const changing = () => pieces(reads++ === 0 ? bytes : Buffer.from('the rep0rt'))
  await expect(collect(zipStream([{ ...entry, sha256: digest, read: changing }]))).rejects.toThrow(
    'changed while it was sent',
  )
})

test('an empty archive is still a valid zip', async () => {
  expect(readStoredZip(await collect(zipStream([])))).toEqual([])
})

test('files that share a name are numbered before the extension', () => {
  expect(uniqueNames(['cover.png', 'notes', 'cover.png', 'cover.png', 'notes'])).toEqual([
    'cover.png',
    'notes',
    'cover (2).png',
    'cover (3).png',
    'notes (2)',
  ])
})
