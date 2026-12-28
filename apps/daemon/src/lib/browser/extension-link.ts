// The daemon's end of Bazilion's extension for Chrome (chrome-extension/background.js). The
// extension connects to `/chrome-extension` on the daemon's own port, and each side proves that it
// holds the home's key (extension-files.ts) before anything else is said: the extension says
// hello with a nonce, the daemon answers with its own and its proof for both, the extension
// answers with its proof. A page cannot connect (its Origin is refused), and a program on this
// computer without the key gets nothing. One Chrome is connected at a time: another one waits for
// its turn. Once connected, the daemon calls the extension's commands (tabs, and DevTools commands
// for its tabs) and hears its events; extension-relay.ts turns them into a browser for Playwright.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { ChromeExtensionStatus } from '@bazilion/api-types'
import { type RawData, type WebSocket, WebSocketServer } from 'ws'
import { chromeExtensionDir } from './extension-files.ts'

/** Where the extension connects on the daemon's port. */
export const EXTENSION_PATH = '/chrome-extension'
/** What the extension speaks (PROTOCOL in background.js). */
export const EXTENSION_PROTOCOL = 1
/** The longest the extension waits between tries: Chrome's shortest alarm (background.js). */
export const EXTENSION_RETRY_LIMIT_MS = 30_000
/** How long a connection has to prove itself. */
const HANDSHAKE_MS = 10_000
/**
 * How often the daemon makes itself heard. Chrome stops an extension's worker after 30 quiet
 * seconds, and a message received keeps it running; one unanswered for two rounds is gone.
 */
const PING_MS = 20_000

/**
 * The largest message the extension may send: what Playwright takes from a browser. Chrome's
 * answers (a page's tree, a screenshot) are large, and this keeps one from filling memory.
 */
const MAX_MESSAGE_BYTES = 256 * 1024 * 1024
/** The largest message before the handshake is done: a hello or a proof is a few hundred bytes. */
const MAX_HANDSHAKE_BYTES = 4096
/** A nonce as the extension makes one: 32 random bytes, base64url. */
const NONCE = /^[A-Za-z0-9_-]{43}$/
/** Close codes the extension knows (background.js waits for its alarm after these). */
const WRONG_PROOF = 4401
const ANOTHER_CHROME = 4409
const OTHER_PROTOCOL = 4426

export interface ExtensionEvent {
  method: string
  params: Record<string, unknown>
}

export interface ExtensionLink {
  /** The browser, as its user agent names it: "Chrome 158". */
  readonly browser: string
  readonly userAgent: string
  call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>
  /** Hear the extension's events; returns the way to stop. */
  onEvent(listener: (event: ExtensionEvent) => void): () => void
  /** Settles once the connection has ended. */
  readonly closed: Promise<void>
  close(): void
}

export interface ExtensionState {
  connected: boolean
  /** The connected browser: "Chrome 158". */
  browser?: string
  /** An extension from another release proved itself and was turned away: reload it in Chrome. */
  otherRelease?: boolean
}

/** What the home remembers of the extension: whether one has ever proved itself to it. */
export interface ExtensionMemory {
  seen(): boolean
  remember(): void
}

let current: ExtensionLink | null = null
let otherRelease = false
/** When this daemon started, or its last link to Chrome ended: the extension comes back after. */
let lostAt = Date.now()
/** An extension proved itself to this daemon. */
let provedHere = false
let memory: ExtensionMemory = { seen: () => false, remember: () => {} }
const waiting = new Set<(link: ExtensionLink) => void>()

/** Proof that the sender holds `key`, for this pair of nonces and this side. */
export function extensionProof(
  key: string,
  side: 'daemon' | 'extension',
  extensionNonce: string,
  daemonNonce: string,
): string {
  return createHmac('sha256', Buffer.from(key, 'base64url'))
    .update(`bazilion-chrome-extension\n${side}\n${extensionNonce}\n${daemonNonce}`)
    .digest('base64url')
}

function sameProof(given: unknown, expected: string): boolean {
  if (typeof given !== 'string') return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** "Chrome 158" from a user agent; the user agent itself when it names no Chrome. */
export function browserName(userAgent: string): string {
  const version = /(?:Chrome|Chromium)\/(\d+)/.exec(userAgent)?.[1]
  return version ? `Chrome ${version}` : 'Chrome'
}

export function extensionState(): ExtensionState {
  return current
    ? { connected: true, browser: current.browser }
    : { connected: false, ...(otherRelease ? { otherRelease } : {}) }
}

/** Whether an extension has connected to this home before: then it is added, and comes back. */
function seenBefore(): boolean {
  if (provedHere) return true
  try {
    return memory.seen()
  } catch {
    return false
  }
}

/**
 * Why Agents cannot work in the operator's Chrome now, and what makes them able to: told to the
 * Agent, which passes it on, so the operator gets the steps in the conversation.
 */
export function extensionMissing(home: string): string {
  if (otherRelease) {
    return "Bazilion's extension in Chrome is from another release of Bazilion: reload it at chrome://extensions, or restart Chrome."
  }
  if (seenBefore()) {
    return "Bazilion's extension in the user's Chrome is not connected right now: Chrome is not open, or the extension is reconnecting. Ask the user to open Chrome, then try again in a moment. If they removed the extension, Setup → What Agents can do in Bazilion shows how to add it again."
  }
  return [
    "Bazilion's extension is not connected to Chrome, so you cannot work in the user's Chrome yet. Tell the user how to add it to Chrome, once:",
    '1. In Chrome, open chrome://extensions.',
    '2. Turn on Developer mode, at the top right, and leave it on.',
    `3. Choose Load unpacked and pick the folder ${chromeExtensionDir(home)}.`,
    'Setup → What Agents can do in Bazilion shows the same steps, with a button to copy the folder, and so does `bazilion chrome-extension`. Once added, it connects by itself whenever Chrome is open: then try again.',
  ].join('\n')
}

/** The same, said to the owner: in the browser status of the web UI and the CLI. */
export function extensionMissingForOwner(): string {
  if (otherRelease) {
    return "Bazilion's extension in Chrome is from another release of Bazilion: reload it at chrome://extensions, or restart Chrome."
  }
  if (seenBefore()) return "Chrome is not open, or Bazilion's extension in it is reconnecting."
  return "Bazilion's extension is not in Chrome yet: add it once, as Browser under Setup → What Agents can do shows (or `bazilion chrome-extension`)."
}

/** Agents cannot work in the owner's Chrome: no extension is connected. */
export class ExtensionMissingError extends Error {
  constructor(home: string) {
    super(extensionMissing(home))
    this.name = 'ExtensionMissingError'
  }
}

/** What the Setup page, `bazilion chrome-extension` and `bazilion doctor` say of it. */
export function chromeExtensionStatus(home: string): ChromeExtensionStatus {
  return { folder: chromeExtensionDir(home), ...extensionState() }
}

/**
 * The connected extension. While the daemon has just started, or its link to Chrome has just
 * ended, the extension may still be on its way (it tries again on its own), so a call then waits
 * for it until it would have come.
 */
export async function connectedExtension(now = Date.now()): Promise<ExtensionLink | null> {
  if (current) return current
  const left = lostAt + EXTENSION_RETRY_LIMIT_MS + HANDSHAKE_MS - now
  if (left <= 0) return current
  return new Promise((resolve) => {
    const done = (link: ExtensionLink | null) => {
      clearTimeout(timer)
      waiting.delete(done)
      resolve(link)
    }
    const timer = setTimeout(() => done(current), left)
    waiting.add(done)
  })
}

/** Every connection to the extension's path, linked or still proving itself. */
const sockets = new Set<WebSocket>()
/** The upgrade handlers that still take connections. */
const acceptors = new Set<{ open: boolean }>()

/**
 * End every connection to Chrome, at shutdown, and take no other. The extension tries again
 * within a second, while the daemon may still be listening (Telegram can hold it for half a
 * minute): a connection taken then would stay open, and keep the daemon from ending.
 */
export function closeExtensionLink(): void {
  for (const acceptor of acceptors) acceptor.open = false
  acceptors.clear()
  for (const socket of sockets) socket.close(1000, 'Bazilion stopped')
}

const rawLength = (data: RawData): number =>
  Array.isArray(data)
    ? data.reduce((total, part) => total + part.length, 0)
    : data instanceof ArrayBuffer
      ? data.byteLength
      : data.length

const parse = (data: RawData): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(data.toString())
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function startLink(socket: WebSocket, userAgent: string): ExtensionLink {
  let nextId = 1
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  const listeners = new Set<(event: ExtensionEvent) => void>()
  let heard = true
  let settleClosed: () => void
  const closed = new Promise<void>((resolve) => {
    settleClosed = resolve
  })

  const ping = setInterval(() => {
    if (!heard) return socket.terminate()
    heard = false
    socket.send(JSON.stringify({ method: 'ping' }))
  }, PING_MS)
  ping.unref()

  socket.on('message', (data) => {
    heard = true
    const message = parse(data)
    if (!message) return
    if (typeof message.id === 'number') {
      const call = pending.get(message.id)
      if (!call) return
      pending.delete(message.id)
      if (typeof message.error === 'string') call.reject(new Error(message.error))
      else call.resolve(message.result)
      return
    }
    if (typeof message.method !== 'string' || message.method === 'pong') return
    const params = (message.params ?? {}) as Record<string, unknown>
    for (const listener of listeners) listener({ method: message.method, params })
  })
  socket.once('close', () => {
    clearInterval(ping)
    const gone = new Error('Bazilion’s extension in Chrome went away (Chrome closed or restarted).')
    for (const call of pending.values()) call.reject(gone)
    pending.clear()
    if (current === link) {
      current = null
      lostAt = Date.now()
    }
    settleClosed()
  })

  const link: ExtensionLink = {
    browser: browserName(userAgent),
    userAgent,
    call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      if (socket.readyState !== socket.OPEN) {
        return Promise.reject(new Error('Bazilion’s extension in Chrome is not connected.'))
      }
      const id = nextId++
      socket.send(JSON.stringify({ id, method, params }))
      return new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      })
    },
    onEvent(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    closed,
    close: () => socket.close(1000, 'Bazilion stopped'),
  }
  return link
}

/** A connection that says hello, proves itself, and becomes the link to Chrome. */
function handshake(socket: WebSocket, key: string): void {
  const daemonNonce = randomBytes(32).toString('base64url')
  let hello: { nonce: string; protocol: unknown; agent: string } | null = null
  const timer = setTimeout(() => socket.terminate(), HANDSHAKE_MS)
  socket.once('close', () => clearTimeout(timer))

  const onMessage = (data: RawData) => {
    if (rawLength(data) > MAX_HANDSHAKE_BYTES) return socket.close(4400, 'too long')
    const message = parse(data)
    if (!message) return socket.close(4400, 'not JSON')
    if (!hello) {
      if (
        message.type !== 'hello' ||
        typeof message.nonce !== 'string' ||
        !NONCE.test(message.nonce)
      ) {
        return socket.close(4400, 'hello first')
      }
      hello = {
        nonce: message.nonce,
        protocol: message.protocol,
        agent: typeof message.agent === 'string' ? message.agent : '',
      }
      socket.send(
        JSON.stringify({
          type: 'challenge',
          nonce: daemonNonce,
          proof: extensionProof(key, 'daemon', hello.nonce, daemonNonce),
        }),
      )
      return
    }
    socket.off('message', onMessage)
    clearTimeout(timer)
    if (
      message.type !== 'proof' ||
      !sameProof(message.proof, extensionProof(key, 'extension', hello.nonce, daemonNonce))
    ) {
      return socket.close(WRONG_PROOF, 'wrong proof')
    }
    // Proved: what it says from here is the extension's.
    if (hello.protocol !== EXTENSION_PROTOCOL) {
      otherRelease = true
      return socket.close(OTHER_PROTOCOL, 'another release of the extension')
    }
    if (current) return socket.close(ANOTHER_CHROME, 'another Chrome is connected')
    otherRelease = false
    provedHere = true
    try {
      memory.remember()
    } catch {
      // Remembered for as long as this daemon runs all the same.
    }
    const link = startLink(socket, hello.agent)
    current = link
    socket.send(JSON.stringify({ type: 'ready' }))
    for (const resolve of [...waiting]) resolve(link)
  }
  socket.on('message', onMessage)
}

/**
 * The daemon server's handler of upgrades: the extension's connection, and nothing else.
 * `key` is read at each connection, so that it is the home's as it is then. `remembered` is
 * where the home keeps that an extension has connected to it (`chromeExtensionMemory`).
 */
export function acceptChromeExtension(
  key: () => string,
  remembered?: ExtensionMemory,
): (req: IncomingMessage, socket: Duplex, head: Buffer) => void {
  if (remembered) memory = remembered
  const upgrades = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MESSAGE_BYTES,
    perMessageDeflate: false,
  })
  const acceptor = { open: true }
  acceptors.add(acceptor)
  return (req, socket, head) => {
    socket.on('error', () => {}) // a reset peer must not crash the daemon
    const refuse = (status: string) =>
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () =>
        socket.destroy(),
      )
    // Whatever anyone sends here, before anything is known of them: nothing may throw out of it,
    // since an upgrade listener that throws ends the daemon.
    try {
      // The daemon is stopping (closeExtensionLink).
      if (!acceptor.open) return refuse('503 Service Unavailable')
      // The path as sent, without parsing it as an address: a request may name any target.
      if ((req.url ?? '').split('?', 1)[0] !== EXTENSION_PATH) return refuse('404 Not Found')
      // An extension's connection carries its own origin; a web page's carries the page's.
      if (!req.headers.origin?.startsWith('chrome-extension://')) return refuse('403 Forbidden')
      const secret = key()
      upgrades.handleUpgrade(req, socket, head, (ws) => {
        ws.on('error', () => {})
        sockets.add(ws)
        ws.once('close', () => sockets.delete(ws))
        handshake(ws, secret)
      })
    } catch {
      socket.destroy()
    }
  }
}
