// A stand-in for Tailscale Serve: HTTPS under a name of its own in front of an instance's web
// server, passing each request on as Serve does (ipn/ipnlocal/serve.go in Tailscale's source).
// The host the device named is kept, and `X-Forwarded-Host`, `X-Forwarded-Proto` and
// `X-Forwarded-For` are set, whatever the device sent under those names. Its certificate is its
// own, so a page that opens it accepts any (`at` in browser.ts).

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** The name the stand-in is reached under; the browser is told it is this computer (browser.ts). */
export const GATEWAY_HOST = 'bazilion.example.ts.net'

// What Serve removes from a device's request before it sets its own.
const SERVES_OWN = [
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'tailscale-funnel-request',
]

export interface Gateway {
  /** The address a device opens, e.g. https://bazilion.example.ts.net:51234 */
  origin: string
  close(): Promise<void>
}

export async function startGateway(web: string): Promise<Gateway> {
  const target = new URL(web)
  const dir = mkdtempSync(join(tmpdir(), 'bazilion-e2e-gateway-'))
  const key = join(dir, 'key.pem')
  const certificate = join(dir, 'cert.pem')
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      `/CN=${GATEWAY_HOST}`,
      '-keyout',
      key,
      '-out',
      certificate,
    ],
    { stdio: 'ignore' },
  )
  const server = createServer(
    { key: readFileSync(key), cert: readFileSync(certificate) },
    (incoming, outgoing) => {
      const headers = { ...incoming.headers }
      for (const name of SERVES_OWN) delete headers[name]
      headers['x-forwarded-host'] = incoming.headers.host ?? ''
      headers['x-forwarded-proto'] = 'https'
      headers['x-forwarded-for'] = incoming.socket.remoteAddress ?? ''
      const upstream = request(
        {
          hostname: target.hostname,
          port: target.port,
          path: incoming.url,
          method: incoming.method,
          headers,
        },
        (response) => {
          outgoing.writeHead(response.statusCode ?? 502, response.headers)
          response.pipe(outgoing)
        },
      )
      upstream.on('error', () => {
        if (!outgoing.headersSent) outgoing.writeHead(502)
        outgoing.end()
      })
      // A closed page ends what it was reading, the live stream included.
      outgoing.on('close', () => upstream.destroy())
      incoming.pipe(upstream)
    },
  )
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  rmSync(dir, { recursive: true, force: true })
  return {
    origin: `https://${GATEWAY_HOST}:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}
