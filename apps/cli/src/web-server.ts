import { existsSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DEFAULT_WEB_PORT } from '@bazilion/api-types'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { onAskedToStop } from '../../daemon/src/lib/process-tree.ts'

const host = process.env.BAZILION_HOST ?? '127.0.0.1'
const port = Number.parseInt(process.env.BAZILION_PORT ?? String(DEFAULT_WEB_PORT), 10)
const webDist = process.env.BAZILION_WEB_DIST ?? join(import.meta.dirname, 'web')
const clientDir = join(webDist, 'client')
const serverEntry = join(webDist, 'server', 'server.js')

if (process.env.BAZILION_PUBLIC_ORIGIN && !['127.0.0.1', 'localhost', '::1'].includes(host)) {
  console.error('BAZILION_PUBLIC_ORIGIN requires the web server to bind loopback only')
  process.exit(1)
}

if (!existsSync(clientDir) || !existsSync(serverEntry)) {
  console.error('error: bundled bazilion web UI not found')
  console.error(`  expected client assets at ${clientDir}`)
  console.error(`  expected server entry at ${serverEntry}`)
  process.exit(1)
}

const serverModule = (await import(pathToFileURL(serverEntry).href)) as {
  default: { fetch: (request: Request) => Promise<Response> }
}

/**
 * Whether reading a forwarded answer failed because the daemon closed the connection in the
 * middle of it, which it does when it stops. Any other failure (a read that timed out) is one.
 */
function closedByTheDaemon(error: unknown): boolean {
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code
  return code === 'UND_ERR_SOCKET' || code === 'ECONNRESET'
}

/**
 * A forwarded answer, as it comes. One the daemon broke off (it stopped, as for an update) is cut
 * for the browser too, which must not take it for a whole one. That is all there is to do: the
 * daemon's stop is said where it happens, and a body that fails is printed by this server with
 * its stack, once for every page that held the live feed.
 */
function cutWithTheDaemon(
  body: ReadableStream<Uint8Array>,
  outgoing: ServerResponse,
): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (done) controller.close()
        else controller.enqueue(value)
      } catch (error) {
        if (!closedByTheDaemon(error)) {
          controller.error(error)
          return
        }
        outgoing.destroy()
        controller.close()
      }
    },
    cancel: (reason) => reader.cancel(reason),
  })
}

const app = new Hono<{ Bindings: { outgoing: ServerResponse } }>()

// TanStack Start emits browser assets under dist/client. Serve those directly,
// then hand every app/API route to the bundled Start fetch handler.
app.use('/assets/*', serveStatic({ root: clientDir }))
// The files of apps/web/public, each by name: the logo, and what puts Bazilion on a home screen
// and notifies there (the manifest, its icons, the service worker).
for (const file of [
  '/baziu.svg',
  '/manifest.webmanifest',
  '/sw.js',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
])
  app.use(file, serveStatic({ root: clientDir }))
// What the web UI forwards to the daemon, then every page and server function.
app.all('/api/*', async (c) => {
  const answer = await serverModule.default.fetch(c.req.raw)
  if (!answer.body) return answer
  return new Response(cutWithTheDaemon(answer.body, c.env.outgoing), {
    status: answer.status,
    statusText: answer.statusText,
    headers: answer.headers,
  })
})
app.all('*', (c) => serverModule.default.fetch(c.req.raw))

const server = serve({ fetch: app.fetch, hostname: host, port }, (info) => {
  console.log(`bazilion web UI listening at http://${info.address}:${info.port}`)
})

let stopping = false
const shutdown = (signal: NodeJS.Signals): void => {
  if (stopping) return
  stopping = true
  console.log(`\nbazilion web UI caught ${signal}, shutting down...`)
  server.close((err) => {
    if (err) {
      console.error('web UI shutdown error:', err)
      process.exit(1)
    }
    process.exit(0)
  })
  // An open tab holds the live event stream, which never ends by itself: close it, and any other
  // open request, so the server can stop.
  if ('closeAllConnections' in server) server.closeAllConnections()
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGHUP', () => shutdown('SIGHUP'))
// On Windows, where there is no SIGTERM, the dashboard asks the same through the IPC channel.
onAskedToStop(() => shutdown('SIGTERM'))
