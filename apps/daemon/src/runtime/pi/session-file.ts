import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { join } from 'node:path'
import type { FileEntry } from '@earendil-works/pi-coding-agent'

// Reads of an Agent's Pi session files: one append-only JSONL transcript per conversation, named
// `<conversation id>.jsonl`, whose first line is a header naming that id. A transcript keeps the
// bytes of every picture of its conversation (screenshots, photos), so it grows without bound:
// it is read a line at a time, and the pictures' bytes are left out of what is read. Each picture
// says where it is instead (`ref`), and `readSessionImage` reads that one.

const MAX_HEADER_BYTES = 64 * 1024
/** How much of a transcript is read at once. */
const CHUNK_BYTES = 1024 * 1024

/** A session file, opened for reading: a regular file, never a symlink. */
function openSession(directory: string, id: string): { fd: number; size: number; ino: number } {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Invalid conversation id')
  const fd = openSync(
    join(directory, `${id}.jsonl`),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw new Error('Session file is not a regular file')
    return { fd, size: stat.size, ino: stat.ino }
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

/** Which file a conversation's transcript is now (Pi rewrites one into a new file now and then), and its size. */
export function sessionFileState(directory: string, id: string): { ino: number; size: number } {
  const { fd, size, ino } = openSession(directory, id)
  closeSync(fd)
  return { ino, size }
}

/** The first `limit` bytes of a session file, and its size. */
function readStart(directory: string, id: string, limit: number): { bytes: Buffer; size: number } {
  const { fd, size } = openSession(directory, id)
  try {
    const bytes = Buffer.alloc(Math.min(size, limit))
    let count = 0
    while (count < bytes.length) {
      const n = readSync(fd, bytes, count, bytes.length - count, count)
      if (n === 0) break
      count += n
    }
    return { bytes: bytes.subarray(0, count), size }
  } finally {
    closeSync(fd)
  }
}

/**
 * Each complete line of a session file as it was when opened, with where it starts; a line still
 * being appended is left out. Lines are read a chunk at a time, so a transcript is never held
 * whole, whatever its size.
 */
export function* sessionLines(
  directory: string,
  id: string,
  from = 0,
): Generator<{ line: string; start: number; end: number }> {
  const { fd, size } = openSession(directory, id)
  try {
    const chunk = Buffer.alloc(CHUNK_BYTES)
    let pending: Buffer[] = []
    let lineStart = from
    let position = from
    while (position < size) {
      const n = readSync(fd, chunk, 0, Math.min(CHUNK_BYTES, size - position), position)
      if (n === 0) break
      let at = 0
      for (let newline = chunk.indexOf(10, at); newline >= 0 && newline < n; ) {
        pending.push(chunk.subarray(at, newline))
        const end = position + newline + 1
        yield { line: Buffer.concat(pending).toString('utf8'), start: lineStart, end }
        pending = []
        lineStart = end
        at = newline + 1
        newline = chunk.indexOf(10, at)
      }
      if (at < n) pending.push(Buffer.from(chunk.subarray(at, n)))
      position += n
    }
  } finally {
    closeSync(fd)
  }
}

/** A picture in a transcript: its bytes, or, once read, where they are (`<entry id>.<n>`). */
interface ImageBlock {
  type: 'image'
  data: string
  mimeType: string
  ref?: string
}

const isImage = (block: unknown): block is ImageBlock =>
  typeof block === 'object' && block !== null && (block as { type?: unknown }).type === 'image'

/**
 * An entry with its pictures' bytes left out: each picture of its message keeps its type and
 * says where it is, `<entry id>.<n>` for the message's n-th picture, which `readSessionImage`
 * reads. What a conversation shows needs no more; a model's context is built by Pi, from the file.
 */
export function withImageRefs<T extends FileEntry>(entry: T): T {
  if (entry.type !== 'message') return entry
  const content = (entry.message as { content?: unknown }).content
  if (!Array.isArray(content) || !content.some(isImage)) return entry
  let n = 0
  return {
    ...entry,
    message: {
      ...entry.message,
      content: content.map((block) =>
        isImage(block)
          ? { type: 'image', mimeType: block.mimeType, data: '', ref: `${entry.id}.${n++}` }
          : block,
      ),
    },
  }
}

/** A line of a transcript as `readSessionText` gives it: its pictures' bytes left out. */
export function lineWithoutImages(line: string): string {
  if (!line.includes('"type":"image"')) return line
  try {
    return JSON.stringify(withImageRefs(JSON.parse(line) as FileEntry))
  } catch {
    // Not JSON: parsing the text says so.
    return line
  }
}

export function checkHeader(entry: FileEntry | undefined, id: string): void {
  if (entry?.type !== 'session' || entry.id !== id)
    throw new Error('Session file does not belong to this conversation')
}

/**
 * A transcript's complete lines as text, its pictures' bytes left out (`withImageRefs`); a line
 * still being appended is left out.
 */
export function readSessionText(directory: string, id: string): string {
  const lines: string[] = []
  for (const { line } of sessionLines(directory, id)) lines.push(`${lineWithoutImages(line)}\n`)
  return lines.join('')
}

/** Where each entry with pictures is in a transcript, read so far: kept between reads. */
interface PictureIndex {
  /** The file it was read from: Pi rewrites a transcript into a new file now and then. */
  ino: number
  size: number
  entries: Map<string, { start: number; end: number }>
}
const pictureIndexes = new Map<string, PictureIndex>()
/** Transcripts whose index is kept; the ones read longest ago go first. */
const KEPT_INDEXES = 16

/**
 * One picture of a transcript, by the `ref` that `withImageRefs` gave it: its bytes and type, or
 * null when the transcript has no such picture. Where each entry with pictures starts is kept
 * between reads, and only what was appended since is read again.
 */
export function readSessionImage(
  directory: string,
  id: string,
  ref: string,
): { mimeType: string; bytes: Buffer } | null {
  const named = /^(.+)\.(\d+)$/.exec(ref)
  if (!named) return null
  const [, entryId = '', nth = '0'] = named
  const key = join(directory, `${id}.jsonl`)
  const opened = openSession(directory, id)
  closeSync(opened.fd)
  let index = pictureIndexes.get(key)
  // A transcript only grows; one rewritten or replaced is read again from its start.
  if (!index || opened.ino !== index.ino || opened.size < index.size) {
    index = { ino: opened.ino, size: 0, entries: new Map() }
  }
  let read = index.size
  for (const { line, start, end } of sessionLines(directory, id, index.size)) {
    read = end
    if (!line.includes('"type":"image"')) continue
    const entry = /^\{"type":"message","id":"([^"]+)"/.exec(line)?.[1] ?? parsedId(line)
    if (entry) index.entries.set(entry, { start, end })
  }
  index.size = read
  pictureIndexes.delete(key)
  pictureIndexes.set(key, index)
  while (pictureIndexes.size > KEPT_INDEXES) {
    const oldest = pictureIndexes.keys().next().value
    if (oldest === undefined) break
    pictureIndexes.delete(oldest)
  }
  const where = index.entries.get(entryId)
  if (!where) return null
  const { fd } = openSession(directory, id)
  let line: string
  try {
    const bytes = Buffer.alloc(where.end - where.start)
    readSync(fd, bytes, 0, bytes.length, where.start)
    line = bytes.toString('utf8')
  } finally {
    closeSync(fd)
  }
  let entry: FileEntry
  try {
    entry = JSON.parse(line) as FileEntry
  } catch {
    return null
  }
  if (entry.type !== 'message' || entry.id !== entryId) return null
  const content = (entry.message as { content?: unknown }).content
  const image = Array.isArray(content) ? content.filter(isImage)[Number(nth)] : undefined
  if (!image || typeof image.data !== 'string' || typeof image.mimeType !== 'string') return null
  return { mimeType: image.mimeType, bytes: Buffer.from(image.data, 'base64') }
}

/** The id of the entry a line holds, when the line does not start the usual way. */
function parsedId(line: string): string | null {
  try {
    const entry = JSON.parse(line) as { type?: unknown; id?: unknown }
    return entry.type === 'message' && typeof entry.id === 'string' ? entry.id : null
  } catch {
    return null
  }
}

/** The entries of a transcript's text, its header checked against the conversation's id. */
export function parseSessionText(text: string, id: string): FileEntry[] {
  const entries = text
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as FileEntry)
  checkHeader(entries[0], id)
  return entries
}

/** Every entry of a conversation's transcript. A line still being appended is left out. */
export function readSessionFile(directory: string, id: string): FileEntry[] {
  return parseSessionText(readSessionText(directory, id), id)
}

/** Whether anything follows the header: false for a conversation no turn has written to. */
export function sessionHasEntries(directory: string, id: string): boolean {
  const { bytes, size } = readStart(directory, id, MAX_HEADER_BYTES)
  if (size > bytes.length) return true
  const text = bytes.toString('utf8')
  const end = text.indexOf('\n')
  return end >= 0 && text.slice(end + 1).trim().length > 0
}

/** Check that a conversation's transcript exists, reading only its header line. */
export function readSessionHeader(directory: string, id: string): void {
  const text = readStart(directory, id, MAX_HEADER_BYTES).bytes.toString('utf8')
  const end = text.indexOf('\n')
  if (end < 0) throw new Error('Session file has no header')
  checkHeader(JSON.parse(text.slice(0, end)) as FileEntry, id)
}
