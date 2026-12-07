// Forwards every same-origin /api/* request to the loopback daemon and streams the response back
// (chat NDJSON included). The middleware in src/start.ts has already checked the authority,
// Origin and CSRF; the daemon authenticates the request.

import { ADDRESS_HEADER, ADDRESS_PUBLIC, type ApiError } from '@bazilion/api-types'
import { createFileRoute } from '@tanstack/react-router'
import { admittedAddress } from '../../lib/address'
import { readCookie } from '../../lib/cookies'
import { DAEMON_BASE_URL } from '../../lib/daemon-client'

const HOP_BY_HOP = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]
// The client's forwarding identity never reaches the daemon; cookies are rebuilt below, and which
// address the request came by is this server's to say.
const STRIP_REQUEST = new Set([
  ...HOP_BY_HOP,
  'host',
  'cookie',
  'content-length',
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  ADDRESS_HEADER,
])
const STRIP_RESPONSE = new Set([...HOP_BY_HOP, 'set-cookie'])

/**
 * Fits a 25 MB chat attachment sent as base64 JSON and a 50 MB skill ZIP; the daemon applies its
 * own per-route limits. Only a request whose credential the daemon knows gets it: the gateway
 * buffers bodies before the daemon authenticates, and an anonymous request can only log in.
 */
const MAX_BODY = 64 * 1024 * 1024
const MAX_ANONYMOUS_BODY = 64 * 1024

const tooLarge = () => new Response('request body too large', { status: 413 })

/**
 * The request body, buffered (an upstream 401 on a one-shot stream body surfaced as a gateway
 * 500), or the answer that refuses it. A body grows past an anonymous one only once `larger`
 * lets it: it answers with a refusal, or with nothing when the body may be as large as a
 * credentialed one.
 */
async function readBody(
  request: Request,
  larger: (() => Promise<Response | null>) | null,
): Promise<Blob | Response> {
  let limit = MAX_ANONYMOUS_BODY
  const grow = async (): Promise<Response | null> => {
    if (!larger || limit === MAX_BODY) return tooLarge()
    const refusal = await larger()
    if (!refusal) limit = MAX_BODY
    return refusal
  }
  const declared = Number(request.headers.get('content-length') ?? 0)
  if (declared > MAX_BODY) return tooLarge()
  // A body that says how large it is is asked about before any of it is read.
  if (declared > limit) {
    const refusal = await grow()
    if (refusal) return refusal
  }
  const chunks: Uint8Array<ArrayBuffer>[] = []
  if (!request.body) return new Blob(chunks)
  const reader = request.body.getReader()
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return new Blob(chunks)
      size += value.byteLength
      while (size > limit) {
        const refusal = await grow()
        if (!refusal) continue
        await reader.cancel('request body refused by the gateway')
        return refusal
      }
      chunks.push(value as Uint8Array<ArrayBuffer>)
    }
  } catch (error) {
    // Whatever ends the reading (the daemon is away when asked) leaves no body half read.
    await reader.cancel(error).catch(() => {})
    throw error
  }
}

/**
 * The daemon's answer as it arrives. Once the browser has left, reading it fails with the reason
 * the request was cut for; the body then ends instead of failing: nobody is left to be told, and
 * the packaged server prints a body that fails as an error, a line for every stream a closed tab
 * held (the live feed, the answer of a turn). An answer the daemon breaks off still fails.
 */
function untilTheBrowserLeaves(
  body: ReadableStream<Uint8Array>,
  left: AbortSignal,
): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (done) controller.close()
        else controller.enqueue(value)
      } catch (error) {
        if (left.aborted) controller.close()
        else controller.error(error)
      }
    },
    cancel: (reason) => reader.cancel(reason),
  })
}

/** What a page is told while the daemon cannot be asked. */
const DAEMON_AWAY = 'Bazilion is starting, or its daemon does not answer. Try again in a moment.'

/**
 * Whether asking the daemon failed because it is not there: nothing listens at its address, or
 * it closed the connection before it answered (it stopped). Any other failure is this server's.
 */
function daemonIsAway(error: unknown): boolean {
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code
  return (
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'UND_ERR_SOCKET'
  )
}

/**
 * The answer to a request that found no daemon, in the daemon's own kind of error so that a page
 * shows its words. Left to fail, it is a 500 that says nothing, and the server prints the failure
 * with its stack: once for every request of every open page until the daemon is back, and for
 * the one that arrives as the daemon stops for an update.
 */
function daemonAway(): Response {
  const body: ApiError = { error: DAEMON_AWAY }
  return Response.json(body, { status: 502, headers: { 'cache-control': 'no-store' } })
}

/** The daemon's answer as this server passes it on. */
function passedOn(upstream: Response, left: AbortSignal): Response {
  const headers = new Headers()
  for (const [name, value] of upstream.headers) {
    if (!STRIP_RESPONSE.has(name)) headers.set(name, value)
  }
  for (const value of upstream.headers.getSetCookie()) headers.append('set-cookie', value)
  const body = upstream.body && untilTheBrowserLeaves(upstream.body, left)
  return new Response(body, { status: upstream.status, statusText: upstream.statusText, headers })
}

/**
 * Nothing when the daemon knows the credential a request carries; otherwise the daemon's own
 * answer to it, which the request gets (a refusal, or whatever keeps it from saying). Asked
 * before a body larger than an anonymous one is taken. The daemon authenticates a request once
 * its body is here; were a credential's presence enough, whoever reaches this server could have
 * it hold 64 MiB for every request by naming any.
 */
async function credentialRefused(forwarded: Headers, left: AbortSignal): Promise<Response | null> {
  const headers = new Headers()
  for (const name of ['authorization', 'cookie', ADDRESS_HEADER]) {
    const value = forwarded.get(name)
    if (value) headers.set(name, value)
  }
  const answer = await fetch(`${DAEMON_BASE_URL}/api/auth/whoami`, {
    headers,
    redirect: 'manual',
    signal: left,
  })
  if (!answer.ok) return passedOn(answer, left)
  await answer.body?.cancel()
  return null
}

async function forward(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const headers = new Headers()
  for (const [name, value] of request.headers) {
    if (!STRIP_REQUEST.has(name)) headers.set(name, value)
  }
  // The cookies of the address the request came by, and no others: a `__Host-` one is the only
  // kind the public address takes.
  const origin = admittedAddress(request.headers.get('host'))
  if (origin.production) headers.set(ADDRESS_HEADER, ADDRESS_PUBLIC)
  const cookies = request.headers.get('cookie')
  const session = readCookie(cookies, origin.sessionCookie)
  const forwarded = [origin.sessionCookie, origin.csrfCookie]
    .map((name) => [name, readCookie(cookies, name)])
    .filter(([, value]) => value)
    .map(([name, value]) => `${name}=${value}`)
  if (forwarded.length > 0) headers.set('cookie', forwarded.join('; '))

  const init: RequestInit = {
    method: request.method,
    headers,
    redirect: 'manual',
    // A closed browser connection cancels the daemon request, so long chat and OAuth requests
    // release their work instead of waiting for a timeout.
    signal: request.signal,
  }
  let upstream: Response
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const credentialed = Boolean(session) || request.headers.has('authorization')
      const body = await readBody(
        request,
        credentialed ? () => credentialRefused(headers, request.signal) : null,
      )
      if (body instanceof Response) return body
      init.body = body
    }
    upstream = await fetch(`${DAEMON_BASE_URL}${url.pathname}${url.search}`, init)
  } catch (error) {
    // A browser that left before the daemon answered has nobody to tell: that fails as it did.
    if (request.signal.aborted || !daemonIsAway(error)) throw error
    return daemonAway()
  }
  return passedOn(upstream, request.signal)
}

export const Route = createFileRoute('/api/$')({
  server: {
    handlers: {
      GET: ({ request }) => forward(request),
      POST: ({ request }) => forward(request),
      PUT: ({ request }) => forward(request),
      PATCH: ({ request }) => forward(request),
      DELETE: ({ request }) => forward(request),
    },
  },
})
