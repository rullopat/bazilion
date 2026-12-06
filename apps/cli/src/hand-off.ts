// The hand-off of a one-time sign-in link to a browser that is started with its address as an
// argument (see sign-in.ts): a server of this process, on a port of its own, that answers once
// with the link, and only a connection of this user's. The kernel says whose a connection is
// (/proc/net/tcp); where it does not, the hand-off answers whoever asks. It answers a visit to
// its own address, not what a page in the browser asks for: a page could not read the link, but
// it could use it up.

import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { isIPv6, type Socket } from 'node:net'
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
 * (/proc/net/tcp, or tcp6 for IPv6 addresses); undefined when the table does not have it.
 */
export function socketOwner(
  table: string,
  from: Endpoint,
  to: Endpoint,
  order: 'BE' | 'LE' = endianness(),
): number | undefined {
  const local = procEndpoint(from, order)
  const remote = procEndpoint(to, order)
  for (const line of table.split('\n')) {
    // sl, local, remote, st, tx:rx, tr:when, retrnsmt, uid, …
    const fields = line.trim().split(/\s+/)
    if (fields[1]?.toUpperCase() !== local || fields[2]?.toUpperCase() !== remote) continue
    const uid = Number(fields[7])
    return Number.isInteger(uid) ? uid : undefined
  }
  return undefined
}

/** The user at the other end of a connection this process accepted, where the kernel says. */
function peerOwner(socket: Socket): number | undefined {
  const { remoteAddress, remotePort, localAddress, localPort } = socket
  if (!remoteAddress || !remotePort || !localAddress || !localPort) return undefined
  let table: string
  try {
    table = readFileSync(isIPv6(remoteAddress) ? '/proc/net/tcp6' : '/proc/net/tcp', 'utf8')
  } catch {
    return undefined
  }
  return socketOwner(
    table,
    { address: remoteAddress, port: remotePort },
    { address: localAddress, port: localPort },
  )
}

/** How a hand-off ended: the browser was given the link, or nobody of this user asked in time. */
export type HandOffEnd = 'given' | 'expired'

export interface HandOff {
  /** What the browser is started with: it says nothing about the link. */
  address: string
  ended: Promise<HandOffEnd>
  /** End it now, as if it had expired. */
  close: () => void
}

/**
 * Serve `link` once at an address of its own, on the host the link names, until `expiresAt`. A
 * connection of another user's is refused, and the link stays for the browser it is meant for.
 */
export function handOff(
  link: string,
  expiresAt: number,
  options: { ownerOf?: (socket: Socket) => number | undefined; background?: boolean } = {},
): Promise<HandOff> {
  const ownerOf = options.ownerOf ?? peerOwner
  const { hostname } = new URL(link)
  const host = hostname.replace(/^\[|\]$/g, '')
  return new Promise((resolve, reject) => {
    let end: (how: HandOffEnd) => void = () => {}
    const ended = new Promise<HandOffEnd>((done) => {
      end = done
    })
    let authority = ''
    const server = createServer((request, response) => {
      const plain = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }
      const owner = ownerOf(request.socket)
      if (owner !== undefined && owner !== process.getuid?.()) {
        response.writeHead(403, plain)
        response.end('This sign-in was started by another user of this computer.\n')
        return
      }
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
    const timer = setTimeout(() => finish('expired'), Math.max(0, expiresAt - Date.now()))
    function finish(how: HandOffEnd): void {
      clearTimeout(timer)
      server.close()
      server.closeAllConnections()
      end(how)
    }
    // A caller that goes on running is not kept running for a browser that never asks.
    if (options.background) {
      server.unref()
      timer.unref()
    }
    server.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    server.listen(0, host, () => {
      const address = server.address()
      authority = `${hostname}:${typeof address === 'object' && address ? address.port : 0}`
      resolve({ address: `http://${authority}/`, ended, close: () => finish('expired') })
    })
  })
}
