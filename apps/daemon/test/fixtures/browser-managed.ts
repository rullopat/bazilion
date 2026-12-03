// Fixtures for the real-browser tests: a loopback HTTP origin that records every
// request it gets, a lookup of the processes running on a browser profile, and of
// the ports a process listens on.

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface InstrumentedOrigin {
  origin: string
  /** Every request path the origin received. */
  hits: string[]
  close(): Promise<void>
}

const PAGES: Record<string, string> = {
  // The title follows the worker: SW-INSTALLING, SW-INSTALLED, SW-ACTIVATING, SW-ACTIVATED.
  '/sw-page': `<!doctype html><title>sw-probe</title><p>service worker probe</p><script>
navigator.serviceWorker.register('/sw.js', { scope: '/sw-scope/' }).then(
  (registration) => {
    const worker = registration.installing || registration.waiting || registration.active
    const report = () => { document.title = 'SW-' + worker.state.toUpperCase() }
    worker.addEventListener('statechange', report)
    report()
  },
  (e) => { document.title = 'SW-REJECTED:' + e.name },
)</script>`,
  '/download-page': `<!doctype html><title>download-probe</title><a id="dl" href="/file.bin" download>download</a>`,
  '/popup-page': `<!doctype html><title>popup-probe</title><button id="open" onclick="window.open('/agent-popup')">open</button>`,
}

// The worker answers every request in its scope itself, after trying one fetch
// of its own: that fetch must still go through the browser's proxy.
const SERVICE_WORKER = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  event.respondWith((async () => {
    let result = 'network-blocked';
    try { result = 'network-status:' + (await fetch('/worker-private-fetch')).status } catch {}
    return new Response('<body>persisted-worker-active ' + result + '</body>', { headers: { 'content-type': 'text/html' } });
  })());
});`

export async function createInstrumentedOrigin(): Promise<InstrumentedOrigin> {
  const hits: string[] = []
  const server = createServer((req, res) => {
    hits.push(req.url ?? '')
    if (req.url === '/sw.js') {
      res.writeHead(200, { 'content-type': 'application/javascript' }).end(SERVICE_WORKER)
    } else if (req.url === '/file.bin') {
      res
        .writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-disposition': 'attachment; filename="probe.bin"',
        })
        .end('probe-download-bytes')
    } else {
      const page = PAGES[req.url ?? '']
      res.writeHead(200, { 'content-type': page ? 'text/html' : 'text/plain' })
      res.end(page ?? 'instrumented origin')
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    hits,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

/** The processes started on a profile (the browser and its helpers), each with its command line. */
export function browserCommands(userDataDir: string): Array<{ pid: number; command: string }> {
  const flag = `--user-data-dir=${userDataDir}`
  if (!existsSync('/proc')) {
    // macOS: ps prints each process as "<pid> <command line>".
    return execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' })
      .split('\n')
      .filter((line) => line.includes(flag))
      .map((line) => ({
        pid: Number.parseInt(line, 10),
        command: line.trim().replace(/^\d+\s+/, ''),
      }))
  }
  return readdirSync('/proc')
    .filter((entry) => /^\d+$/.test(entry))
    .flatMap((pid) => {
      try {
        const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ')
        return command.includes(flag) ? [{ pid: Number(pid), command }] : []
      } catch {
        return []
      }
    })
}

/** Pids of the processes started on a profile (the browser and its helpers). */
export function browserProcesses(userDataDir: string): number[] {
  return browserCommands(userDataDir).map((entry) => entry.pid)
}

/**
 * The listening TCP sockets in a `/proc/net/tcp` table, as inode to port. A line reads
 * `sl local_address rem_address st tx:rx tr:when retrnsmt uid timeout inode …`, the address as
 * hexadecimal `ADDRESS:PORT`, and a listening socket has the state `0A`.
 */
export function parseListeningSockets(table: string): Map<string, number> {
  const sockets = new Map<string, number>()
  for (const line of table.split('\n').slice(1)) {
    const [, local, , state, , , , , , inode] = line.trim().split(/\s+/)
    if (state !== '0A' || !local || !inode) continue
    sockets.set(inode, Number.parseInt(local.slice(local.lastIndexOf(':') + 1), 16))
  }
  return sockets
}

/**
 * The TCP ports a process of this user listens on, on any address. It throws when the
 * process cannot be looked at, so that "none" always means none.
 */
export function listeningPorts(pid: number): number[] {
  if (!existsSync('/proc/net/tcp')) {
    // macOS: lsof prints one "n<address>:<port>" line per socket, and fails when it has none.
    let out: string
    try {
      out = execFileSync(
        'lsof',
        ['-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-P', '-n', '-Fn'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      )
    } catch (error) {
      const failed = error as { status?: number | null; stdout?: string; stderr?: string }
      if (failed.status === 1 && !failed.stdout?.trim() && !failed.stderr?.trim()) return []
      throw error
    }
    return [
      ...new Set(
        out
          .split('\n')
          .map((line) => /^n.*:(\d+)$/.exec(line)?.[1])
          .filter((port) => port !== undefined)
          .map(Number),
      ),
    ]
  }
  // Linux: the listening sockets by inode, then which of them this process holds.
  const sockets = new Map<string, number>()
  for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
    if (!existsSync(table)) continue
    for (const [inode, port] of parseListeningSockets(readFileSync(table, 'utf8'))) {
      sockets.set(inode, port)
    }
  }
  const ports = new Set<number>()
  for (const descriptor of readdirSync(`/proc/${pid}/fd`)) {
    let target: string
    try {
      target = readlinkSync(`/proc/${pid}/fd/${descriptor}`)
    } catch {
      continue // closed since it was listed
    }
    const port = sockets.get(/^socket:\[(\d+)\]$/.exec(target)?.[1] ?? '')
    if (port !== undefined) ports.add(port)
  }
  return [...ports]
}
