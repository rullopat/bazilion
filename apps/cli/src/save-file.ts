import { closeSync, createWriteStream, fsyncSync, openSync, unlinkSync } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/**
 * Write a file as it arrives into a new file at `path`, never over an existing one (EEXIST), and
 * say how many bytes it holds. A download that breaks off leaves nothing behind.
 */
export async function saveNewFile(
  path: string,
  body: ReadableStream<Uint8Array>,
  mode?: number,
): Promise<number> {
  let fd: number
  try {
    fd = openSync(path, 'wx', mode)
  } catch (error) {
    // Not written, so not read: the answer is let go.
    await body.cancel().catch(() => {})
    throw error
  }
  const out = createWriteStream('', { fd, autoClose: false })
  let written = 0
  try {
    await pipeline(
      Readable.fromWeb(body as import('node:stream/web').ReadableStream<Uint8Array>),
      async function* (pieces: AsyncIterable<Uint8Array>) {
        for await (const piece of pieces) {
          written += piece.byteLength
          yield piece
        }
      },
      out,
    )
    fsyncSync(fd)
  } catch (error) {
    closeSync(fd)
    unlinkSync(path)
    throw error
  }
  closeSync(fd)
  return written
}
