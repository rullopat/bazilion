// An Agent's browser is driven over a pipe (`--remote-debugging-pipe`), so it listens on no port:
// a debugging port answers anyone on the computer, and hands out the pages and logins of the
// browser with it. Playwright attaches only to a WebSocket address, so the daemon stands between
// the two: one WebSocket server on this computer per browser, alive as long as that browser,
// which answers nothing but an upgrade on a path that is a secret of this process.

import { isUtf8 } from 'node:buffer'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import type { Duplex, Readable, Writable } from 'node:stream'
import { type WebSocket, WebSocketServer } from 'ws'

export interface CdpBridge {
  /**
   * Where Playwright attaches. It carries the secret, which exists in the daemon's memory only:
   * never put it in an argument, an environment variable, a file, a log or an error.
   */
  readonly endpoint: string
  /** Settles once the browser has answered over the pipe; rejects when the pipe closes first. */
  readonly ready: Promise<void>
  /** Settles when the bridge is gone: the browser closed its pipe, its client left, or close(). */
  readonly closed: Promise<void>
  /** End the pipe, drop the client and stop listening. Never throws. */
  close(): Promise<void>
}

/** On the pipe every message is JSON followed by one NUL byte. */
const NUL = Buffer.from([0])
/** The bridge's own first message: a browser that answers it is up. Sent before any client. */
const PROBE_ID = 1
const PROBE = JSON.stringify({ id: PROBE_ID, method: 'Browser.getVersion' })

const digest = (value: string) => createHash('sha256').update(value).digest()

function answersProbe(message: Buffer): boolean {
  try {
    return (JSON.parse(message.toString('utf8')) as { id?: unknown }).id === PROBE_ID
  } catch {
    return false
  }
}

/**
 * Bridge the browser's debugging pipe (`toBrowser` is what it reads, `fromBrowser` what it
 * writes) to one WebSocket client. The first client that names the secret path is the only one
 * the bridge ever has: when it leaves, the pipe ends, and a browser whose pipe ended quits.
 */
export async function startCdpBridge(
  toBrowser: Writable,
  fromBrowser: Readable,
): Promise<CdpBridge> {
  const path = `/${randomBytes(32).toString('hex')}`
  const pathDigest = digest(path)
  // Hashed first, so that the comparison takes the same time whatever was asked for.
  const namesSecret = (url: string | undefined) => timingSafeEqual(digest(url ?? ''), pathDigest)

  let client: WebSocket | null = null
  /** A client was let in: there is never a second one, not even after the first has left. */
  let taken = false
  let answered = false
  let closing: Promise<void> | undefined
  const sockets = new Set<Socket>()

  let settleReady: { resolve(): void; reject(error: Error): void }
  const ready = new Promise<void>((resolve, reject) => {
    settleReady = { resolve, reject }
  })
  // A pipe that closes before anyone waits for the answer is no unhandled rejection.
  ready.catch(() => {})
  let settleClosed: () => void
  const closed = new Promise<void>((resolve) => {
    settleClosed = resolve
  })

  // No page, no /json/version, no /json/list: nothing here says where a browser is.
  const server = createServer((_req, res) => {
    res.writeHead(404, { connection: 'close', 'content-length': '0' }).end()
  })
  // The one client is the daemon's own Playwright, so a message is as large as it makes it.
  const upgrades = new WebSocketServer({ noServer: true, maxPayload: 0, perMessageDeflate: false })
  let port = 0
  const listening = new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      server.on('error', () => {})
      server.unref() // the bridge alone does not keep the daemon alive
      port = (server.address() as AddressInfo).port
      resolve()
    })
  })
  listening.catch(() => {})

  const close = (): Promise<void> =>
    (closing ??= (async () => {
      settleReady.reject(new Error('the browser closed its debugging pipe'))
      // Both ends of the pipe: the browser reads the end of its commands and quits.
      toBrowser.destroy()
      fromBrowser.destroy()
      // The client's connection is one of these.
      for (const socket of sockets) socket.destroy()
      // A server told to close while it is still starting would start listening afterwards.
      await listening.catch(() => {})
      await new Promise<void>((resolve) => server.close(() => resolve()))
      settleClosed()
    })())
  const gone = () => void close()

  function deliver(message: Buffer): void {
    if (!answered) {
      if (!answersProbe(message)) return
      answered = true
      settleReady.resolve()
      return
    }
    if (!client || client.readyState !== client.OPEN) return
    // A JSON text as the browser wrote it, sent as a text message without copying it. A text
    // message that is not UTF-8 makes its reader drop the connection, and the browser with it:
    // such bytes are replaced, as they are when the pipe is read into a string.
    client.send(isUtf8(message) ? message : message.toString('utf8'), { binary: false })
  }

  // A message can arrive in pieces, and several in one piece. The pieces are kept apart until
  // the NUL shows, so that a screenshot of megabytes is joined once and not at every chunk.
  let pieces: Buffer[] = []
  fromBrowser.on('data', (chunk: Buffer) => {
    let start = 0
    for (let end = chunk.indexOf(0, start); end !== -1; end = chunk.indexOf(0, start)) {
      pieces.push(chunk.subarray(start, end))
      const message = pieces.length === 1 ? (pieces[0] as Buffer) : Buffer.concat(pieces)
      pieces = []
      start = end + 1
      deliver(message)
    }
    if (start < chunk.length) pieces.push(chunk.subarray(start))
  })
  // The browser quit, crashed or closed its pipe: nothing is left to bridge. A write into a pipe
  // nobody reads any more is an error on `toBrowser`, which must not crash the daemon.
  for (const stream of [fromBrowser, toBrowser]) {
    stream.on('error', gone)
    stream.once('close', gone)
  }

  function attach(socket: WebSocket): void {
    client = socket
    socket.on('error', () => {})
    // Neither direction waits for the other to drain: the client is in this process, and each
    // side holds at most what the other has already made.
    socket.on('message', (data: Buffer) => {
      if (closing) return
      toBrowser.write(data)
      toBrowser.write(NUL)
    })
    socket.once('close', gone)
  }

  server.on('connection', (socket: Socket) => {
    sockets.add(socket)
    socket.on('error', () => {}) // a reset peer must not crash the daemon
    socket.once('close', () => sockets.delete(socket))
  })
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const refuse = (status: string) =>
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () =>
        socket.destroy(),
      )
    // The path first: without the secret, every answer is the one a plain request gets.
    if (!namesSecret(req.url)) return refuse('404 Not Found')
    // A page in some browser sends its Origin; the daemon's own client sends none.
    if (req.headers.origin !== undefined) return refuse('403 Forbidden')
    if (closing || !answered) return refuse('503 Service Unavailable')
    if (taken) return refuse('409 Conflict')
    taken = true
    upgrades.handleUpgrade(req, socket, head, attach)
  })

  try {
    await listening
  } catch (error) {
    await close()
    throw error
  }
  const endpoint = `ws://127.0.0.1:${port}${path}`
  // The pipe may have closed meanwhile: then the bridge is gone already, and says so.
  if (closing) await closing
  else {
    toBrowser.write(PROBE)
    toBrowser.write(NUL)
  }
  return { endpoint, ready, closed, close }
}
