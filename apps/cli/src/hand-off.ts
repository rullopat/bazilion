// The hand-off of a one-time sign-in link to a browser that is started with its address as an
// argument (see sign-in.ts): a server of this process, on a port of its own, that answers once
// with the link, and only a connection the kernel says is this user's (/proc/net/tcp and tcp6).
// Whose a connection is is settled before a byte of it is read, and every other one is closed
// unanswered: one the tables do not list, one whose program has closed it, one that cannot be
// looked up. It answers a visit to its own address, not what a page in the browser asks for: a
// page could not read the link, but it could use it up.
//
// It is at 127.0.0.1, which a browser reaches also where this computer's ports are forwarded
// to it (the terminal of a remote editor). Its port is anyone's once it has ended, and a
// browser that comes later, or again, meets whoever listens there then (docs/security.md): so
// nothing but its own user's visit, its link's end or its caller ends it.

import { readFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer, isIPv6, type Socket } from 'node:net'
import { endianness } from 'node:os'

/** A host and a port, as `net.Socket` names them. */
interface Endpoint {
  address: string
  port: number
}

/** The sixteen bytes of an IPv6 address, or the four of an IPv4 one. */
function addressBytes(address: string): number[] {
  if (!isIPv6(address)) return address.split('.').map(Number)
  // An IPv4 address may end an IPv6 one (`::ffff:127.0.0.1`): it stands for its last two groups.
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(address)
  const [a = 0, b = 0, c = 0, d = 0] = dotted ? addressBytes(dotted[2] as string) : []
  const text = dotted
    ? `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
    : address
  const [head = '', tail] = text.split('::')
  const groups = (part: string) => (part ? part.split(':') : [])
  const left = groups(head)
  const right = tail === undefined ? [] : groups(tail)
  const zeros = new Array<string>(8 - left.length - right.length).fill('0')
  return [...left, ...zeros, ...right].flatMap((group) => {
    const value = Number.parseInt(group, 16)
    return [value >> 8, value & 0xff]
  })
}

/** An endpoint as /proc/net/tcp writes it: each four bytes of the address as one number of this machine. */
function procEndpoint({ address, port }: Endpoint, order: 'BE' | 'LE'): string {
  const bytes = addressBytes(address)
  let hex = ''
  for (let at = 0; at < bytes.length; at += 4) {
    const word = bytes.slice(at, at + 4)
    if (order === 'LE') word.reverse()
    hex += word.map((byte) => byte.toString(16).padStart(2, '0')).join('')
  }
  return `${hex}:${port.toString(16).padStart(4, '0')}`.toUpperCase()
}

/**
 * The user whose socket goes from `from` to `to`, read in a table of the kernel's
 * (/proc/net/tcp, or tcp6 for IPv6 addresses): `undefined` when the table does not have it,
 * `null` when it has it as nobody's. A socket its program has closed stays listed for a while,
 * as root's and without an inode: that one is nobody's, or whoever closes a connection at once
 * would pass for root.
 */
export function socketOwner(
  table: string,
  from: Endpoint,
  to: Endpoint,
  order: 'BE' | 'LE' = endianness(),
): number | null | undefined {
  // A row: `  12: <local> <remote> <st> <tx>:<rx> <tr>:<when> <retrnsmt> <uid> <timeout> <inode> …`.
  // Looked for as text, in the capitals the kernel writes: the table has a row for every
  // socket of the computer, and is read for every connection anyone makes.
  const ends = `: ${procEndpoint(from, order)} ${procEndpoint(to, order)} `
  const at = table.indexOf(ends)
  if (at < 0) return undefined
  const until = table.indexOf('\n', at)
  const fields = table
    .slice(at + ends.length, until < 0 ? undefined : until)
    .trim()
    .split(/\s+/)
  const uid = Number(fields[4] ?? Number.NaN)
  const inode = Number(fields[6] ?? Number.NaN)
  return Number.isInteger(uid) && Number.isInteger(inode) && inode !== 0 ? uid : null
}

/** The IPv4 address `address` is or stands for (`::ffff:127.0.0.1`), if any. */
function asIPv4(address: string): string | undefined {
  if (!isIPv6(address)) return address
  return /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1]
}

/**
 * The user at the other end of a connection this process accepted, or `null` when the kernel
 * does not say: nobody's that could be trusted. A program reaches an IPv4 address through an
 * IPv4 socket, listed in /proc/net/tcp, or through an IPv6 one, listed in tcp6 under the
 * address written as IPv6 (`::ffff:…`): both are read, each for its form.
 */
export function peerOwner(
  socket: Pick<Socket, 'remoteAddress' | 'remotePort' | 'localAddress' | 'localPort'>,
  read: (file: string) => string = (file) => readFileSync(file, 'utf8'),
): number | null {
  const { remoteAddress, remotePort, localAddress, localPort } = socket
  // A connection that has ended names no ends any more.
  if (!remoteAddress || !remotePort || !localAddress || !localPort) return null
  const four = [asIPv4(remoteAddress), asIPv4(localAddress)] as const
  const six = (address: string, v4: string | undefined) =>
    isIPv6(address) ? address : v4 && `::ffff:${v4}`
  const lookUp = (file: string, from: string | undefined, to: string | undefined) =>
    from && to
      ? socketOwner(
          read(file),
          { address: from, port: remotePort },
          { address: to, port: localPort },
        )
      : undefined
  try {
    const owner =
      lookUp('/proc/net/tcp', four[0], four[1]) ??
      lookUp('/proc/net/tcp6', six(remoteAddress, four[0]), six(localAddress, four[1]))
    return owner ?? null
  } catch {
    // A table that is not there, or that cannot be read just now, says nothing.
    return null
  }
}

/** How a hand-off ended: the browser was given the link, or nobody of this user asked for it. */
export type HandOffEnd = 'given' | 'expired'

export interface HandOff {
  /** What the browser is started with: it says nothing about the link. */
  address: string
  ended: Promise<HandOffEnd>
  /** End it now, as if it had expired. */
  close: () => void
}

export interface HandOffOptions {
  /** Whose a connection is, for a test to say. */
  ownerOf?: (socket: Socket) => number | null
  /** The caller goes on running, and is not kept running for a browser that never asks. */
  background?: boolean
  /** Ends it, as if it had expired. */
  signal?: AbortSignal
}

/**
 * Serve `link` once at an address of its own until `expiresAt`. A connection that is not this
 * user's is closed, and the link stays for the browser it is meant for. An address that signs
 * nobody in has no such time: it is served until a browser asks, or until it is closed.
 */
export function handOff(
  link: string,
  expiresAt: number | undefined,
  options: HandOffOptions = {},
): Promise<HandOff> {
  const ownerOf = options.ownerOf ?? peerOwner
  const host = '127.0.0.1'
  return new Promise((resolve, reject) => {
    let end: (how: HandOffEnd) => void = () => {}
    const ended = new Promise<HandOffEnd>((done) => {
      end = done
    })
    let authority = ''
    // It never listens: it is handed the connections that were let in.
    const http = createHttpServer((request, response) => {
      const plain = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }
      // A browser says where a request comes from (`none`: the address was opened, not asked
      // for by a page), and under which name it reached this server.
      const from = request.headers['sec-fetch-site']
      if (request.headers.host !== authority || (from !== undefined && from !== 'none')) {
        response.writeHead(403, plain)
        response.end('This address signs in the browser it is opened in, and nothing else.\n')
        return
      }
      if (request.method !== 'GET' || request.url !== '/') {
        response.writeHead(404, plain)
        response.end()
        return
      }
      response.writeHead(302, {
        location: link,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        connection: 'close',
      })
      response.end(() => finish('given'))
    })
    const letIn = new Set<Socket>()
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      // Closed before anything of it is read: it holds nothing here, however many are made.
      if (ownerOf(socket) !== process.getuid?.()) {
        socket.destroy()
        return
      }
      letIn.add(socket)
      socket.once('close', () => letIn.delete(socket))
      http.emit('connection', socket)
    })
    const timer =
      expiresAt === undefined
        ? undefined
        : setTimeout(() => finish('expired'), Math.max(0, expiresAt - Date.now()))
    const stop = (): void => finish('expired')
    function finish(how: HandOffEnd): void {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', stop)
      server.close()
      for (const socket of letIn) socket.destroy()
      end(how)
    }
    if (options.background) {
      server.unref()
      timer?.unref()
    }
    let listening = false
    server.on('error', (error) => {
      // Once it listens, an error is one connection that could not be taken (a computer out
      // of files): the next may be.
      if (listening) return
      clearTimeout(timer)
      reject(error)
    })
    server.listen(0, host, () => {
      listening = true
      const address = server.address()
      authority = `${host}:${typeof address === 'object' && address ? address.port : 0}`
      resolve({ address: `http://${authority}/`, ended, close: stop })
      if (options.signal?.aborted) stop()
      else options.signal?.addEventListener('abort', stop, { once: true })
    })
  })
}
