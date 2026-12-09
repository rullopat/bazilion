import { createHash } from 'node:crypto'
import { closeSync, createReadStream } from 'node:fs'
import { pipeline, Readable, Transform } from 'node:stream'
import type { Context } from 'hono'

// A file sent to the web UI, whole or in the parts a viewer asks for (`Range`): a video as it is
// played, a PDF a page at a time, the start of a text for a tile. No size decides whether a file
// is sent: it is read from its descriptor a piece at a time, never held whole.

/** An open file to send: the caller opened it as it may (contained, no-follow); it is closed here. */
export interface OpenedFile {
  fd: number
  size: number
}

export interface FileAnswer {
  /** The type it is sent as (`inlineType`); a download is always `application/octet-stream`. */
  type: string
  /** Its name, for the browser's Save and the viewer's title. */
  name: string
  disposition: 'inline' | 'attachment'
  /** The digest recorded when it was saved: a whole read is checked against it. */
  sha256?: string
  /** A saved result never changes under its id; an Agent's file may at any time. */
  cache: 'immutable' | 'none'
}

/** The part a `Range` header asks for, `null` for the whole file, `'unsatisfiable'` past its end. */
export function requestedRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | null | 'unsatisfiable' {
  // Several ranges in one request are answered with the whole file, as HTTP allows.
  const range = /^bytes=(\d*)-(\d*)$/.exec(header ?? '')
  if (!range || size === 0) return null
  const [, from, to] = range
  if (!from && !to) return null
  // "bytes=-500" is the last 500 bytes; "bytes=100-" is from 100 to the end.
  const start = from ? Number(from) : Math.max(0, size - Number(to))
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1
  if (!(start <= end && start < size)) return 'unsatisfiable'
  return { start, end }
}

/**
 * The whole file, checked against its digest as it goes: its last piece is held back until the
 * digest is known, so that a file changed on disk ends the answer short, which the browser takes
 * as a failed download, instead of handing over bytes that are not what was saved.
 */
function checked(source: Readable, sha256: string): Readable {
  const hash = createHash('sha256')
  let held: Buffer | null = null
  const check = new Transform({
    transform(piece: Buffer, _encoding, done) {
      hash.update(piece)
      if (held) this.push(held)
      held = piece
      done()
    },
    flush(done) {
      if (hash.digest('hex') !== sha256) {
        done(new Error('the saved file failed its integrity check'))
        return
      }
      if (held) this.push(held)
      done()
    },
  })
  // A reader that leaves ends both, and the file is closed.
  return pipeline(source, check, () => {})
}

/**
 * The bytes from `start` to `end`, which the answer promised: a file that ends sooner (an Agent's
 * file written over while it is sent) breaks the answer off, rather than leave the reader
 * waiting for the rest.
 */
function promised(source: Readable, length: number): Readable {
  let sent = 0
  const count = new Transform({
    transform(piece: Buffer, _encoding, done) {
      sent += piece.byteLength
      done(null, piece)
    },
    flush(done) {
      done(sent === length ? null : new Error('the file changed while it was sent'))
    },
  })
  return pipeline(source, count, () => {})
}

/** Answer with `file`, whole or the part the request's `Range` asks for. */
export function fileAnswer(c: Context, file: OpenedFile, answer: FileAnswer): Response {
  const range = requestedRange(c.req.header('range'), file.size)
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Content-Security-Policy', "default-src 'none'; sandbox")
  c.header('Accept-Ranges', 'bytes')
  c.header('Cache-Control', answer.cache === 'immutable' ? 'private, max-age=3600' : 'no-store')
  // A file that never changes is named by its digest: a strong validator, without which a
  // browser keeps no part of a file it was sent in parts.
  if (answer.cache === 'immutable' && answer.sha256) c.header('ETag', `"${answer.sha256}"`)
  const encoded = encodeURIComponent(answer.name).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  c.header(
    'Content-Disposition',
    `${answer.disposition}; filename="${answer.disposition === 'attachment' ? 'download' : 'file'}"; filename*=UTF-8''${encoded}`,
  )
  c.header(
    'Content-Type',
    answer.disposition === 'attachment' ? 'application/octet-stream' : answer.type,
  )
  if (range === 'unsatisfiable') {
    closeSync(file.fd)
    c.header('Content-Range', `bytes */${file.size}`)
    return c.body(null, 416)
  }
  if (file.size === 0) {
    closeSync(file.fd)
    c.header('Content-Length', '0')
    return c.body(null, 200)
  }
  const start = range ? range.start : 0
  const end = range ? range.end : file.size - 1
  const status = range ? 206 : 200
  c.header('Content-Length', String(end - start + 1))
  if (range) c.header('Content-Range', `bytes ${start}-${end}/${file.size}`)
  // A HEAD's body is never read: nothing is opened for it.
  if (c.req.method === 'HEAD') {
    closeSync(file.fd)
    return c.body(null, status)
  }
  const read = createReadStream('', { fd: file.fd, start, end, autoClose: true })
  // A part is sent as it is read; the whole file is checked against its digest when it has one.
  const body = promised(
    !range && answer.sha256 ? checked(read, answer.sha256) : read,
    end - start + 1,
  )
  return c.body(Readable.toWeb(body) as ReadableStream<Uint8Array>, status)
}
