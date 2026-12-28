import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { findFreePort, startTestServer, type TestServer } from '../../cli/test/server-fixture.ts'
import { askToStop, WINDOWS } from '../../daemon/src/lib/process-tree.ts'

const root = join(import.meta.dirname, '..', '..', '..')
const webDist = join(root, 'apps', 'web', 'dist')
interface RunningWeb {
  process: ChildProcess
  url: string
  origin: string
  /** What it has printed so far, on either stream. */
  said(): string
  stop(): Promise<void>
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      if (await check()) return
    } catch (error) {
      if ((error as Error).message.startsWith('web gateway exited:')) throw error
      // Listener is not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('timed out waiting for the production web gateway')
}

/**
 * `origin: null` names no public address in the web server's environment; `host` is where it
 * listens (this computer only, unless said). An origin that does not name the port leaves the
 * port to the system (`BAZILION_PORT=0`), read from what the server prints: a port found free
 * beforehand can be taken by a parallel test meanwhile, and on macOS a `0.0.0.0` listener still
 * starts beside one on 127.0.0.1, so probes would reach the other process.
 */
async function startWeb(
  daemonUrl: string,
  options: { port?: number; origin?: string | null; host?: string } = {},
): Promise<RunningWeb> {
  const portNamed = options.port !== undefined || options.origin === undefined
  const asked = options.port ?? (portNamed ? await findFreePort() : 0)
  let diagnostics = ''
  const process = spawn(
    'node',
    ['--import', 'tsx/esm', join(root, 'apps', 'cli', 'src', 'web-server.ts')],
    {
      env: {
        ...globalThis.process.env,
        BAZILION_DAEMON: daemonUrl,
        ...(options.origin === null
          ? {}
          : { BAZILION_PUBLIC_ORIGIN: options.origin ?? `https://127.0.0.1:${asked}` }),
        BAZILION_WEB_DIST: webDist,
        BAZILION_HOST: options.host ?? '127.0.0.1',
        BAZILION_PORT: String(asked),
      },
      // On Windows it is asked to stop over an IPC channel, as the dashboard asks it.
      stdio: WINDOWS ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
    },
  )
  process.stdout?.on('data', (chunk) => {
    diagnostics += String(chunk)
  })
  process.stderr?.on('data', (chunk) => {
    diagnostics += String(chunk)
  })
  /** The port it listens on: the one asked for, or the one it says it got. */
  const listening = () =>
    asked || Number(/web UI listening at http:\/\/\S+:(\d+)/.exec(diagnostics)?.[1] ?? 0)
  try {
    await waitFor(async () => {
      if (process.exitCode !== null) throw new Error(`web gateway exited: ${diagnostics}`)
      const port = listening()
      if (!port) return false
      const response = await fetch(`http://127.0.0.1:${port}/api/health`)
      if (response.status !== 200) {
        diagnostics += `probe ${response.status}: ${await response.text()}\n`
      }
      return response.status === 200
    })
  } catch (error) {
    process.kill('SIGKILL')
    throw new Error(`${(error as Error).message}\n${diagnostics}`)
  }
  const url = `http://127.0.0.1:${listening()}`
  const origin = options.origin === null ? url : (options.origin ?? `https://127.0.0.1:${asked}`)
  return {
    process,
    url,
    origin,
    said: () => diagnostics,
    stop: () =>
      new Promise((resolve) => {
        // Ended: by itself, or by a signal, which Windows carries out by ending it at once.
        const ended = () => process.exitCode !== null || process.signalCode !== null
        if (ended()) return resolve()
        process.once('close', () => resolve())
        askToStop(process)
        setTimeout(() => !ended() && process.kill('SIGKILL'), 5_000).unref()
      }),
  }
}

function request(
  web: RunningWeb,
  path: string,
  init: RequestInit = {},
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${web.url}${path}`, {
    ...init,
    headers: { ...headers, ...(init.headers ?? {}) },
  })
}

function rawRequest(
  web: RunningWeb,
  path: string,
  options: { method: string; headers: Record<string, string>; body?: string },
): Promise<Response> {
  const target = new URL(web.url)
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        path,
        method: options.method,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          const headers = new Headers()
          for (const [name, value] of Object.entries(res.headers)) {
            for (const item of Array.isArray(value) ? value : value ? [value] : []) {
              headers.append(name, String(item))
            }
          }
          resolve(
            new Response(Buffer.concat(chunks), {
              status: res.statusCode ?? 500,
              headers,
            }),
          )
        })
      },
    )
    req.on('error', reject)
    req.end(options.body)
  })
}

function cookieValue(setCookies: string[], name: string): string {
  const value = new RegExp(`(?:^|\\s)${name}=([^;]+)`).exec(setCookies.join('\n'))?.[1]
  if (!value) throw new Error(`missing ${name} cookie`)
  return value
}

let daemon: TestServer
let web: RunningWeb

beforeAll(async () => {
  execFileSync('pnpm', ['--filter', '@bazilion/web', 'build'], {
    cwd: root,
    stdio: 'inherit',
    // pnpm is a .cmd script on Windows, which only a shell runs.
    shell: process.platform === 'win32',
  })
  const port = await findFreePort()
  const origin = `https://127.0.0.1:${port}`
  daemon = await startTestServer({ BAZILION_PUBLIC_ORIGIN: origin })
  web = await startWeb(daemon.url, { port, origin })
  // The setup builds the web UI, which is slow on a loaded machine; the timeout exists to stop a
  // hung setup, not to bound a legitimate build.
}, 240_000)

afterAll(async () => {
  await web?.stop()
  await daemon?.stop()
})

test('production gateway rejects hostile authority before side effects and enforces bound browser sessions', async () => {
  const created = await daemon.cli(['token', 'create', 'gateway-browser'])
  const deviceSecret = created.stdout.match(/token:\s+([0-9a-f]+)/)?.[1]
  expect(deviceSecret).toBeTruthy()

  const loginBody = JSON.stringify({ token: deviceSecret })
  const hostile = [
    rawRequest(web, '/api/login', {
      method: 'POST',
      body: loginBody,
      headers: {
        host: 'attacker.invalid',
        origin: web.origin,
        'content-type': 'application/json',
      },
    }),
    request(
      web,
      '/api/login',
      { method: 'POST', body: loginBody },
      {
        origin: 'https://attacker.invalid',
        'content-type': 'application/json',
      },
    ),
    request(
      web,
      '/api/login',
      { method: 'POST', body: loginBody },
      {
        origin: 'null',
        'content-type': 'application/json',
      },
    ),
    request(
      web,
      '/api/login',
      { method: 'POST', body: loginBody },
      {
        origin: web.origin,
        forwarded: 'host=attacker.invalid;proto=https',
        'content-type': 'application/json',
      },
    ),
    request(
      web,
      '/api/login',
      { method: 'POST', body: loginBody },
      {
        origin: web.origin,
        'x-forwarded-host': 'attacker.invalid',
        'content-type': 'application/json',
      },
    ),
    request(
      web,
      '/api/login',
      { method: 'POST', body: loginBody },
      {
        origin: web.origin,
        'x-forwarded-proto': 'http',
        'content-type': 'application/json',
      },
    ),
  ]
  // A host that is neither of Bazilion's addresses is told so, and how to make it one.
  expect((await Promise.all(hostile)).map((response) => response.status)).toEqual([
    403, 403, 403, 400, 400, 400,
  ])
  const noSessions = await fetch(`${daemon.url}/api/sessions`, {
    headers: { authorization: `Bearer ${daemon.token}` },
  })
  expect(await noSessions.json()).toEqual({ sessions: [] })

  const login = await request(
    web,
    '/api/login',
    { method: 'POST', body: loginBody },
    {
      origin: web.origin,
      'content-type': 'application/json',
    },
  )
  expect(login.status).toBe(200)
  const setCookies = login.headers.getSetCookie()
  const serializedCookies = setCookies.join('\n')
  expect(serializedCookies).not.toContain(deviceSecret)
  const sessionCookie = setCookies.find((value) => value.startsWith('__Host-bz_session=')) ?? ''
  const csrfCookie = setCookies.find((value) => value.startsWith('__Host-bz_csrf=')) ?? ''
  for (const attribute of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Strict']) {
    expect(sessionCookie).toContain(attribute)
  }
  for (const attribute of ['Path=/', 'Secure', 'SameSite=Strict']) {
    expect(csrfCookie).toContain(attribute)
  }
  expect(csrfCookie).not.toContain('HttpOnly')
  const session = cookieValue(setCookies, '__Host-bz_session')
  const csrf = cookieValue(setCookies, '__Host-bz_csrf')
  const cookies = `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`
  const duplicate = await rawRequest(web, '/api/auth/whoami', {
    method: 'GET',
    headers: {
      host: new URL(web.url).host,
      cookie: `__Host-bz_session=attacker-fixed; __Host-bz_session=${session}; __Host-bz_csrf=${csrf}`,
    },
  })
  expect(duplicate.status).toBe(400)

  // Server functions pass the same Origin and CSRF boundary as /api/*.
  const serverFunction = (headers: Record<string, string>) =>
    request(
      web,
      '/_serverFn/gateway-probe',
      { method: 'POST', body: '{}' },
      { cookie: cookies, 'content-type': 'application/json', ...headers },
    )
  const foreignServerFn = await serverFunction({
    origin: 'https://attacker.invalid',
    'x-bazilion-csrf': csrf,
  })
  expect(foreignServerFn.status).toBe(403)
  expect(await foreignServerFn.text()).toBe('origin validation failed')
  const unprovenServerFn = await serverFunction({ origin: web.origin })
  expect(unprovenServerFn.status).toBe(403)
  expect(await unprovenServerFn.text()).toBe('csrf validation failed')
  const forgedServerFn = await serverFunction({ origin: web.origin, 'x-bazilion-csrf': 'forged' })
  expect(forgedServerFn.status).toBe(403)
  expect(await forgedServerFn.text()).toBe('csrf validation failed')
  const provenServerFn = await serverFunction({ origin: web.origin, 'x-bazilion-csrf': csrf })
  expect(await provenServerFn.text()).not.toMatch(/validation failed/)

  const missingCsrf = await request(
    web,
    '/api/logout',
    { method: 'POST' },
    {
      origin: web.origin,
      cookie: cookies,
    },
  )
  expect(missingCsrf.status).toBe(403)
  const stillActive = await request(web, '/api/auth/whoami', {}, { cookie: cookies })
  expect(stillActive.status).toBe(200)

  const secondLogin = await request(
    web,
    '/api/login',
    { method: 'POST', body: loginBody },
    {
      origin: web.origin,
      'content-type': 'application/json',
    },
  )
  const secondCsrf = cookieValue(secondLogin.headers.getSetCookie(), '__Host-bz_csrf')
  const crossSession = await request(
    web,
    '/api/logout',
    { method: 'POST' },
    {
      origin: web.origin,
      cookie: `__Host-bz_session=${session}; __Host-bz_csrf=${secondCsrf}`,
      'x-bazilion-csrf': secondCsrf,
    },
  )
  expect(crossSession.status).toBe(403)
  expect((await request(web, '/api/auth/whoami', {}, { cookie: cookies })).status).toBe(200)

  const logout = await request(
    web,
    '/api/logout',
    { method: 'POST' },
    {
      origin: web.origin,
      cookie: cookies,
      'x-bazilion-csrf': csrf,
    },
  )
  expect(logout.status).toBe(200)
  expect((await request(web, '/api/auth/whoami', {}, { cookie: cookies })).status).toBe(401)

  const bearer = await request(
    web,
    '/api/auth/whoami',
    {},
    {
      authorization: `Bearer ${deviceSecret}`,
    },
  )
  expect(bearer.status).toBe(200)
  expect(await bearer.json()).toMatchObject({ principal: { kind: 'device' } })
  expect(bearer.headers.getSetCookie()).toEqual([])
})

test('production gateway enforces token revocation and session expiry without cross-token fallout', async () => {
  async function login(label: string) {
    const created = await daemon.cli(['token', 'create', label])
    const token = created.stdout.match(/token:\s+([0-9a-f]+)/)?.[1] as string
    const response = await request(
      web,
      '/api/login',
      { method: 'POST', body: JSON.stringify({ token }) },
      { origin: web.origin, 'content-type': 'application/json' },
    )
    const setCookies = response.headers.getSetCookie()
    return {
      token,
      cookie: `__Host-bz_session=${cookieValue(setCookies, '__Host-bz_session')}; __Host-bz_csrf=${cookieValue(setCookies, '__Host-bz_csrf')}`,
    }
  }

  const revoked = await login('revoked-device')
  const unaffected = await login('unrelated-device')
  const tokenList = (await (
    await fetch(`${daemon.url}/api/tokens`, {
      headers: { authorization: `Bearer ${daemon.token}` },
    })
  ).json()) as { tokens: Array<{ id: string; label: string }> }
  const revokedId = tokenList.tokens.find((token) => token.label === 'revoked-device')?.id
  expect(revokedId).toBeTruthy()
  expect((await daemon.cli(['token', 'revoke', revokedId as string])).exitCode).toBe(0)
  expect((await request(web, '/api/auth/whoami', {}, { cookie: revoked.cookie })).status).toBe(401)
  expect((await request(web, '/api/auth/whoami', {}, { cookie: unaffected.cookie })).status).toBe(
    200,
  )

  const expired = await login('expired-session')
  const paths = (await import('../../daemon/src/core/paths.ts')).resolvePaths(daemon.home)
  const { openDb } = await import('../../daemon/src/core/db/client.ts')
  const db = openDb(paths.db)
  db.raw.run(
    `UPDATE web_sessions SET expires_at = 0
     WHERE token_id = (SELECT id FROM web_tokens WHERE label = 'expired-session')`,
  )
  db.close()
  expect((await request(web, '/api/auth/whoami', {}, { cookie: expired.cookie })).status).toBe(401)
  expect((await request(web, '/api/auth/whoami', {}, { cookie: unaffected.cookie })).status).toBe(
    200,
  )

  // A browser still holding the ended session's cookies signs in again with the login form, which
  // cannot send the CSRF header; the Origin check still applies.
  const formLogin = (origin: string) =>
    request(
      web,
      '/api/login',
      { method: 'POST', body: new URLSearchParams({ token: expired.token }), redirect: 'manual' },
      { accept: 'text/html', origin, cookie: expired.cookie },
    )
  const foreign = await formLogin('https://attacker.invalid')
  expect(foreign.status).toBe(303)
  expect(foreign.headers.get('location')).toBe('/login?error=origin')
  const relogin = await formLogin(web.origin)
  expect(relogin.status).toBe(302)
  expect(relogin.headers.get('location')).toBe('/')
  const renewed = relogin.headers.getSetCookie()
  const renewedCookie = `__Host-bz_session=${cookieValue(renewed, '__Host-bz_session')}; __Host-bz_csrf=${cookieValue(renewed, '__Host-bz_csrf')}`
  expect(renewedCookie).not.toBe(expired.cookie)
  expect((await request(web, '/api/auth/whoami', {}, { cookie: renewedCookie })).status).toBe(200)
})

test('production gateway applies security headers and bounds request bodies', async () => {
  const health = await request(web, '/api/health')
  expect(health.status).toBe(200)
  expect(health.headers.get('strict-transport-security')).toContain('max-age=31536000')
  expect(health.headers.get('x-content-type-options')).toBe('nosniff')
  expect(health.headers.get('x-frame-options')).toBe('DENY')
  expect(health.headers.get('referrer-policy')).toBe('same-origin')
  expect(health.headers.get('content-security-policy')).toContain("font-src 'self'")
  expect(health.headers.get('content-security-policy')).not.toMatch(/https?:\/\/(?!security)/)

  const html = await request(web, '/')
  expect(html.status).toBe(200)
  expect(html.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
  expect(html.headers.get('referrer-policy')).toBe('same-origin')
  const body = await html.text()
  expect(body).not.toContain('fonts.googleapis.com')
  expect(body).not.toContain('fonts.gstatic.com')

  // An anonymous request can only log in, so its body is capped at 64 KiB. A credentialed one may
  // carry up to 64 MiB (a 25 MB attachment as base64 JSON fits under it).
  const oversizedLogin = await request(
    web,
    '/api/login',
    { method: 'POST', body: new Uint8Array(64 * 1024 + 1) },
    { origin: web.origin, 'content-type': 'application/json' },
  )
  expect(oversizedLogin.status).toBe(413)
  const oversized = await request(
    web,
    '/api/providers/test',
    { method: 'POST', body: new Uint8Array(64 * 1024 * 1024 + 1) },
    { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' },
  )
  expect(oversized.status).toBe(413)

  const backup = await request(
    web,
    '/api/backup',
    {},
    {
      authorization: `Bearer ${daemon.token}`,
    },
  )
  expect(backup.status).toBe(200)
  expect(backup.headers.get('content-type')).toContain('application/gzip')
  expect((await backup.arrayBuffer()).byteLength).toBeGreaterThan(100)
})

interface FakeUpstream {
  url: string
  seen: Array<{ path: string; headers: IncomingMessage['headers']; bytes: number }>
  abortObserved: Promise<void>
  releaseStream(): void
  stop(): Promise<void>
}

async function startFakeUpstream(): Promise<FakeUpstream> {
  const seen: FakeUpstream['seen'] = []
  let release = () => {}
  const streamBarrier = new Promise<void>((resolve) => {
    release = resolve
  })
  let observeAbort = () => {}
  const abortObserved = new Promise<void>((resolve) => {
    observeAbort = resolve
  })
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', async () => {
      seen.push({
        path: req.url ?? '',
        headers: req.headers,
        bytes: Buffer.concat(chunks).byteLength,
      })
      if (req.url === '/api/abort') {
        res.on('close', () => {
          if (!res.writableEnded) observeAbort()
        })
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.write('waiting for client cancellation')
        return
      }
      if (req.url === '/api/stream') {
        res.writeHead(200, { 'content-type': 'application/x-ndjson' })
        res.write(`${JSON.stringify({ kind: 'event', value: 1 })}\n`)
        await streamBarrier
        res.end(`${JSON.stringify({ kind: 'done' })}\n`)
        return
      }
      if (req.url === '/api/broken') {
        res.writeHead(200, { 'content-type': 'application/x-ndjson' })
        res.write(`${JSON.stringify({ kind: 'event', value: 1 })}\n`)
        await streamBarrier
        res.destroy()
        return
      }
      if (req.url === '/api/auth/whoami' && req.headers.authorization === 'Bearer made-up') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'unauthorized' }))
        return
      }
      // A daemon that cannot say whether it knows a credential.
      if (req.url === '/api/auth/whoami' && req.headers.authorization === 'Bearer unsure') {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'the database is locked' }))
        return
      }
      if (req.url === '/api/download') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        res.end('download-proof')
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ bytes: Buffer.concat(chunks).byteLength }))
    })
  })
  const port = await findFreePort()
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    abortObserved,
    releaseStream: release,
    stop: () => new Promise((resolve) => server.close(() => resolve())),
  }
}

test('production gateway preserves streaming, downloads, and uploads while stripping client forwarding identity', async () => {
  const upstream = await startFakeUpstream()
  const proxy = await startWeb(upstream.url)
  try {
    const streamed = await request(
      proxy,
      '/api/stream',
      {},
      {
        authorization: 'Bearer native-fixture',
        'x-forwarded-host': new URL(proxy.origin).host,
        'x-forwarded-proto': 'https',
        'x-real-ip': '203.0.113.9',
      },
    )
    expect(streamed.status).toBe(200)
    const reader = streamed.body?.getReader()
    if (!reader) throw new Error('the streamed response has no body')
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toContain('"kind":"event"')
    upstream.releaseStream()
    const second = await reader.read()
    expect(new TextDecoder().decode(second.value)).toContain('"kind":"done"')

    const download = await request(
      proxy,
      '/api/download',
      {},
      {
        authorization: 'Bearer native-fixture',
      },
    )
    expect(await download.text()).toBe('download-proof')

    const form = new FormData()
    form.set('attachment', new Blob(['upload-proof']), 'proof.txt')
    const upload = await request(
      proxy,
      '/api/upload',
      { method: 'POST', body: form },
      {
        authorization: 'Bearer native-fixture',
      },
    )
    expect(upload.status).toBe(200)
    expect((await upload.json()) as { bytes: number }).toMatchObject({ bytes: expect.any(Number) })

    // A chat message carrying a 5 MB attachment (base64 JSON) reaches the daemon whole.
    const attachment = JSON.stringify({
      message: 'see attached',
      attachments: [{ name: 'photo.png', mimeType: 'image/png', data: 'A'.repeat(7_000_000) }],
    })
    const largeJson = await request(
      proxy,
      '/api/large-json',
      { method: 'POST', body: attachment },
      { authorization: 'Bearer native-fixture', 'content-type': 'application/json' },
    )
    expect(largeJson.status).toBe(200)
    expect(await largeJson.json()).toEqual({ bytes: attachment.length })
    // The browser session cookie earns the same body limit as a bearer.
    const sessionJson = await request(
      proxy,
      '/api/large-json',
      { method: 'POST', body: attachment },
      {
        cookie: '__Host-bz_session=fixture-session; __Host-bz_csrf=fixture-csrf',
        origin: proxy.origin,
        'x-bazilion-csrf': 'fixture-csrf',
        'content-type': 'application/json',
      },
    )
    expect(sessionJson.status).toBe(200)
    expect(await sessionJson.json()).toEqual({ bytes: attachment.length })

    for (const observed of upstream.seen) {
      expect(observed.headers.forwarded).toBeUndefined()
      expect(observed.headers['x-forwarded-host']).toBeUndefined()
      expect(observed.headers['x-forwarded-proto']).toBeUndefined()
      expect(observed.headers['x-real-ip']).toBeUndefined()
      expect(observed.headers.host).toBe(new URL(upstream.url).host)
    }
    expect(upstream.seen.find((entry) => entry.path === '/api/upload')?.bytes).toBeGreaterThan(0)
  } finally {
    await proxy.stop()
    await upstream.stop()
  }
}, 30_000)

// A GET is the live feed a closed tab held, a POST the answer of a turn it was reading.
test.each(['GET', 'POST'])(
  'production gateway propagates a client disconnect to the upstream daemon request, and prints nothing (%s)',
  async (method) => {
    const upstream = await startFakeUpstream()
    const proxy = await startWeb(upstream.url)
    try {
      const target = new URL(proxy.url)
      await new Promise<void>((resolve, reject) => {
        const req = httpRequest(
          {
            hostname: target.hostname,
            port: target.port,
            path: '/api/abort',
            method,
            headers: { authorization: 'Bearer native-fixture', 'content-type': 'application/json' },
          },
          (res) => {
            res.once('data', () => {
              res.destroy()
              req.destroy()
              resolve()
            })
          },
        )
        req.once('error', (error) => {
          if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(error)
        })
        req.end(method === 'POST' ? '{}' : undefined)
      })

      let abortTimeout: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          upstream.abortObserved,
          new Promise<never>((_, reject) => {
            abortTimeout = setTimeout(
              () => reject(new Error('upstream request was not aborted')),
              5_000,
            )
          }),
        ])
      } finally {
        clearTimeout(abortTimeout)
      }
      expect(upstream.seen.find((entry) => entry.path === '/api/abort')).toMatchObject({
        headers: expect.objectContaining({ authorization: 'Bearer native-fixture' }),
      })
      // Nobody is left to be told, and the server prints a body that fails as an error: a line
      // for every stream a closed tab held. Stopped, it has said all it had to say.
      await proxy.stop()
      expect(proxy.said()).not.toMatch(/abort|closed|error/i)
    } finally {
      await proxy.stop()
      await upstream.stop()
    }
  },
  30_000,
)

test('production gateway passes an answer the daemon breaks off on as a broken one, and prints nothing', async () => {
  const upstream = await startFakeUpstream()
  const proxy = await startWeb(upstream.url)
  try {
    const response = await request(
      proxy,
      '/api/broken',
      {},
      { authorization: 'Bearer native-fixture' },
    )
    const reader = response.body?.getReader()
    if (!reader) throw new Error('the response has no body')
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toContain('"kind":"event"')
    upstream.releaseStream()
    // Ended whole, the answer of a turn would look complete to the page that reads it.
    const rest = async () => {
      while (!(await reader.read()).done);
    }
    await expect(rest()).rejects.toThrow()
    // The daemon stopped, as it does for an update: that is said where it happens. Printed here
    // too, it would be a stack for every page that held the live feed.
    await proxy.stop()
    expect(proxy.said()).not.toMatch(/terminated|error/i)
  } finally {
    await proxy.stop()
    await upstream.stop()
  }
}, 30_000)

test('production gateway takes a large body only for a credential the daemon knows', async () => {
  const upstream = await startFakeUpstream()
  const proxy = await startWeb(upstream.url)
  const large = new Uint8Array(64 * 1024 + 1)
  // The same bytes without a declared length, as a body that is made while it is sent.
  const inPieces = () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < large.byteLength; at += 16 * 1024) {
          controller.enqueue(large.subarray(at, at + 16 * 1024))
        }
        controller.close()
      },
    })
  const upload = (authorization: string, body: BodyInit) =>
    fetch(`${proxy.url}/api/upload`, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/octet-stream' },
      body,
      duplex: 'half',
    } as RequestInit)
  const taken = () => upstream.seen.filter((request) => request.path === '/api/upload')
  const asked = () => upstream.seen.filter((request) => request.path === '/api/auth/whoami')
  try {
    // Naming a credential is not enough: the daemon is asked, and what it refuses is not taken.
    for (const body of [large, inPieces()]) {
      const refused = await upload('Bearer made-up', body)
      expect(refused.status).toBe(401)
      expect(await refused.json()).toEqual({ error: 'unauthorized' })
    }
    expect(taken()).toEqual([])
    expect(asked()).toHaveLength(2)

    // One the daemon knows is asked about once, then its body goes to the daemon whole.
    for (const body of [large, inPieces()]) {
      const sent = await upload('Bearer native-fixture', body)
      expect(sent.status).toBe(200)
      expect(await sent.json()).toEqual({ bytes: large.byteLength })
    }
    expect(taken().map((request) => request.bytes)).toEqual([large.byteLength, large.byteLength])
    expect(asked()).toHaveLength(4)
    expect(asked().at(-1)?.headers.authorization).toBe('Bearer native-fixture')

    // A body an anonymous request may send costs no question, whatever credential it names.
    const small = await upload('Bearer made-up', new Uint8Array(64 * 1024))
    expect(small.status).toBe(200)
    expect(asked()).toHaveLength(4)

    // A daemon that cannot say whether it knows the credential has not said that it does:
    // its answer is the request's, and the body is not taken.
    const takenSoFar = taken().length
    const unsure = await upload('Bearer unsure', large)
    expect(unsure.status).toBe(500)
    expect(await unsure.json()).toEqual({ error: 'the database is locked' })
    expect(taken()).toHaveLength(takenSoFar)
  } finally {
    await proxy.stop()
    await upstream.stop()
  }
}, 30_000)

/** A body larger than an anonymous request may send, of a known length or made while it is sent. */
const LARGE = new Uint8Array(64 * 1024 + 1).fill(0x20)
function inPieces(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < LARGE.byteLength; at += 16 * 1024) {
        controller.enqueue(LARGE.subarray(at, at + 16 * 1024))
      }
      controller.close()
    },
  })
}

test.each<[string, string, () => BodyInit | undefined]>([
  ['GET', 'no body', () => undefined],
  ['POST', 'a small body', () => '{}'],
  // Large enough for the daemon to be asked about the credential first: away then too,
  // whether the body says its length or is read piece by piece until that question.
  ['POST', 'a large body', () => LARGE],
  ['POST', 'a large body in pieces', inPieces],
])(
  'production gateway says that the daemon is away, and prints nothing (%s, %s)',
  async (method, _what, body) => {
    const upstream = await startFakeUpstream()
    const proxy = await startWeb(upstream.url)
    try {
      // Nothing listens at the daemon's address any more: it stopped, or it is starting again.
      await upstream.stop()
      const response = await fetch(`${proxy.url}/api/agents`, {
        method,
        headers: { authorization: 'Bearer native-fixture', 'content-type': 'application/json' },
        body: body(),
        ...(method === 'POST' ? { duplex: 'half' } : {}),
      } as RequestInit)
      // The daemon's kind of error, in words a page can show; not this server's own failure.
      expect(response.status).toBe(502)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(await response.json()).toEqual({
        error: 'Bazilion is starting, or its daemon does not answer. Try again in a moment.',
      })
      // An open page asks again and again until the daemon is back: each time would be a stack.
      await proxy.stop()
      expect(proxy.said()).not.toMatch(/fetch failed|ECONNREFUSED|error/i)
    } finally {
      await proxy.stop()
    }
  },
  30_000,
)

test('fresh install exchanges the bootstrap credential for a session without a CLI prerequisite', async () => {
  const port = await findFreePort()
  const origin = `https://127.0.0.1:${port}`
  const freshDaemon = await startTestServer(
    { BAZILION_PUBLIC_ORIGIN: origin },
    { setupComplete: false },
  )
  const freshWeb = await startWeb(freshDaemon.url, { port, origin })
  try {
    const stillLocked = await fetch(`${freshDaemon.url}/api/agents`, {
      headers: { authorization: `Bearer ${freshDaemon.token}` },
    })
    expect(stillLocked.status).toBe(409)

    const missingOrigin = await request(
      freshWeb,
      '/api/login',
      {
        method: 'POST',
        body: new URLSearchParams({ token: freshDaemon.token }),
        redirect: 'manual',
      },
      { accept: 'text/html' },
    )
    expect(missingOrigin.status).toBe(303)
    expect(missingOrigin.headers.get('location')).toBe('/login?error=origin')

    const login = await request(
      freshWeb,
      '/api/login',
      {
        method: 'POST',
        body: new URLSearchParams({ token: freshDaemon.token }),
        redirect: 'manual',
      },
      { accept: 'text/html', origin },
    )
    expect(login.status).toBe(302)
    expect(login.headers.get('location')).toBe('/welcome')
    const setCookies = login.headers.getSetCookie()
    expect(setCookies.join('\n')).not.toContain(freshDaemon.token)
    const session = cookieValue(setCookies, '__Host-bz_session')
    const csrf = cookieValue(setCookies, '__Host-bz_csrf')
    const cookies = `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`

    const whoami = await request(freshWeb, '/api/auth/whoami', {}, { cookie: cookies })
    expect(whoami.status).toBe(200)
    expect(await whoami.json()).toMatchObject({
      authenticated: true,
      setupComplete: false,
      principal: {
        kind: 'session',
        label: 'bootstrap',
      },
    })
    expect((await request(freshWeb, '/api/config/providers', {}, { cookie: cookies })).status).toBe(
      200,
    )
    expect(
      (
        await request(
          freshWeb,
          '/api/providers/test',
          { method: 'POST', body: '{}' },
          {
            cookie: cookies,
            origin,
            'x-bazilion-csrf': csrf,
            'content-type': 'application/json',
          },
        )
      ).status,
    ).toBe(400)
    expect((await request(freshWeb, '/api/agents', {}, { cookie: cookies })).status).toBe(409)
    // Every Setup page works before the provider gate opens, and so does Log out.
    for (const path of ['/api/mcp-servers', '/api/notifications']) {
      expect((await request(freshWeb, path, {}, { cookie: cookies })).status).toBe(200)
    }
    const logout = await request(
      freshWeb,
      '/api/logout',
      { method: 'POST' },
      { cookie: cookies, origin, 'x-bazilion-csrf': csrf },
    )
    expect(logout.status).toBe(200)

    const cliMint = await freshDaemon.cli(['token', 'create', 'first-named-browser'])
    expect(cliMint.exitCode).toBe(0)
    expect(cliMint.stdout).toContain('first-named-browser')
    const tokens = await fetch(`${freshDaemon.url}/api/tokens`, {
      headers: { authorization: `Bearer ${freshDaemon.token}` },
    })
    expect(tokens.status).toBe(200)
    expect(await tokens.json()).toMatchObject({
      tokens: expect.arrayContaining([
        expect.objectContaining({ kind: 'bootstrap' }),
        expect.objectContaining({ kind: 'device', label: 'first-named-browser' }),
      ]),
    })
  } finally {
    await freshWeb.stop()
    await freshDaemon.stop()
  }
}, 60_000)

// ─── The two addresses ───────────────────────────────────────────────────

const PUBLIC_HOST = 'bazilion.example.ts.net'
const PUBLIC_ORIGIN = `https://${PUBLIC_HOST}`

/**
 * What Tailscale Serve adds to a request it passes on (ipn/ipnlocal/serve.go): the host the
 * device named, that it came over TLS, and the device's address.
 */
function throughTheGateway(host: string): Record<string, string> {
  return {
    host,
    'x-forwarded-host': host,
    'x-forwarded-proto': 'https',
    'x-forwarded-for': '100.64.0.7',
  }
}

function localHost(target: RunningWeb): string {
  return new URL(target.url).host
}

/** Sign in with a token, as the login page's script does, and return the cookies. */
async function signInAt(
  target: RunningWeb,
  token: string,
  headers: Record<string, string>,
  origin: string,
): Promise<{ status: number; cookies: string[] }> {
  const response = await rawRequest(target, '/api/login', {
    method: 'POST',
    headers: { ...headers, origin, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  })
  return { status: response.status, cookies: response.headers.getSetCookie() }
}

function sent(cookies: string[]): string {
  return cookies.map((cookie) => cookie.split(';')[0]).join('; ')
}

test.each([
  ['saved as a setting', false],
  ['named in the environment', true],
])(
  'with the address for other devices %s, that address and this computer both answer, each with its own session',
  async (_how, named) => {
    const env = named ? { BAZILION_PUBLIC_ORIGIN: PUBLIC_ORIGIN } : {}
    const own = await startTestServer(env)
    const site = await startWeb(own.url, { origin: named ? PUBLIC_ORIGIN : null })
    const local = { host: localHost(site) }
    const remote = throughTheGateway(PUBLIC_HOST)
    const page = (headers: Record<string, string>) =>
      rawRequest(site, '/login', { method: 'GET', headers })
    try {
      if (!named) {
        // A new home answers this computer only. The device is told why, in words.
        expect((await page(local)).status).toBe(200)
        const refused = await page(remote)
        expect(refused.status).toBe(403)
        expect(await refused.text()).toContain('not set to answer at this address')
        const saved = await own.cli([
          'config',
          'set',
          'BAZILION_PUBLIC_ORIGIN',
          `${PUBLIC_ORIGIN}/`,
        ])
        expect(saved.exitCode, saved.stderr).toBe(0)
      }

      // Both addresses answer, from the next request on. Only the public one is said to be HTTPS
      // for good.
      const there = await page(remote)
      expect(there.status).toBe(200)
      expect(there.headers.get('strict-transport-security')).toContain('max-age=')
      const here = await page(local)
      expect(here.status).toBe(200)
      expect(here.headers.get('strict-transport-security')).toBeNull()

      // A device signs in at the public address: `__Host-` cookies, over TLS only.
      const device = await signInAt(site, own.token, remote, PUBLIC_ORIGIN)
      expect(device.status).toBe(200)
      expect(device.cookies.join('\n')).toMatch(/__Host-bz_session=[^;]+;.*Secure/i)
      expect(device.cookies.join('\n')).not.toContain('bz_session_dev')
      // The computer itself signs in at its own, over plain HTTP.
      const computer = await signInAt(site, own.token, local, site.url)
      expect(computer.status).toBe(200)
      expect(computer.cookies.join('\n')).toContain('bz_session_dev=')
      expect(computer.cookies.join('\n')).not.toContain('__Host-')
      expect(computer.cookies.join('\n')).not.toMatch(/Secure/i)

      const whoami = (headers: Record<string, string>, cookies: string[]) =>
        rawRequest(site, '/api/auth/whoami', {
          method: 'GET',
          headers: { ...headers, cookie: sent(cookies) },
        })
      const owner = await whoami(remote, device.cookies)
      expect(owner.status).toBe(200)
      expect(((await owner.json()) as { publicOrigin: string }).publicOrigin).toBe(PUBLIC_ORIGIN)
      expect((await whoami(local, computer.cookies)).status).toBe(200)
      // A page rendered on the server reads the session of the address it was asked at.
      const rendered = (headers: Record<string, string>, cookies: string[]) =>
        rawRequest(site, '/config/you?open=other-devices', {
          method: 'GET',
          headers: { ...headers, cookie: sent(cookies) },
        })
      const onDevice = await rendered(remote, device.cookies)
      expect(onDevice.status).toBe(200)
      expect(await onDevice.text()).toContain('From other devices')
      expect((await rendered(local, computer.cookies)).status).toBe(200)
      expect((await rendered(remote, computer.cookies)).status).not.toBe(200)
      expect((await rendered(local, device.cookies)).status).not.toBe(200)
      // A session of one address is not read at the other.
      expect((await whoami(local, device.cookies)).status).toBe(401)
      expect((await whoami(remote, computer.cookies)).status).toBe(401)

      // A signed-in page sends a large body at either address: the daemon is asked about the
      // session with the cookies of the address the request came by, says it knows it, and the
      // body reaches it (which has no such route).
      const large = JSON.stringify({ pad: 'x'.repeat(64 * 1024) })
      const upload = (
        headers: Record<string, string>,
        origin: string,
        cookies: string[],
        csrfCookie: string,
      ) =>
        rawRequest(site, '/api/no-such-route', {
          method: 'POST',
          headers: {
            ...headers,
            origin,
            cookie: sent(cookies),
            'x-bazilion-csrf': cookieValue(cookies, csrfCookie),
            'content-type': 'application/json',
          },
          body: large,
        })
      expect((await upload(remote, PUBLIC_ORIGIN, device.cookies, '__Host-bz_csrf')).status).toBe(
        404,
      )
      expect((await upload(local, site.url, computer.cookies, 'bz_csrf_dev')).status).toBe(404)
      const other = await upload(remote, PUBLIC_ORIGIN, computer.cookies, 'bz_csrf_dev')
      // The cookies of the other address are not a credential here: an anonymous body's cap.
      expect([other.status, await other.text()]).toEqual([413, 'request body too large'])

      // A device of the tailnet that names this computer through the gateway is not this
      // computer: what the gateway passes on always says it was passed on.
      const posing = throughTheGateway(local.host)
      expect((await page(posing)).status).toBe(403)
      expect((await whoami(posing, computer.cookies)).status).toBe(403)
      for (const header of [
        'x-forwarded-for',
        'x-forwarded-host',
        'x-forwarded-proto',
        'forwarded',
      ])
        expect((await page({ ...local, [header]: 'x' })).status, header).toBe(403)
      // Nor does a client say for itself which address it came by.
      const claiming = await signInAt(
        site,
        own.token,
        { ...local, 'x-bazilion-address': 'public' },
        site.url,
      )
      expect(claiming.cookies.join('\n')).toContain('bz_session_dev=')
      expect(claiming.cookies.join('\n')).not.toContain('__Host-')

      // What came in through Tailscale Funnel, from the whole internet, is answered at no
      // address, with or without a session: Serve marks it, and takes that mark off whatever a
      // device sent.
      const funnelled = { 'tailscale-funnel-request': '?1' }
      const fromTheInternet = await page({ ...remote, ...funnelled })
      expect(fromTheInternet.status).toBe(403)
      expect(await fromTheInternet.text()).toContain('does not answer over Tailscale Funnel')
      expect((await whoami({ ...remote, ...funnelled }, device.cookies)).status).toBe(403)
      expect((await page({ ...local, ...funnelled })).status).toBe(403)
      const signedIn = await signInAt(site, own.token, { ...remote, ...funnelled }, PUBLIC_ORIGIN)
      expect(signedIn.status).toBe(403)
      expect(signedIn.cookies).toEqual([])

      // Any other name is neither address.
      expect((await page(throughTheGateway('other.example.ts.net'))).status).toBe(403)
      expect((await page(throughTheGateway(`${PUBLIC_HOST}:8443`))).status).toBe(403)
      expect((await page({ host: 'attacker.invalid' })).status).toBe(403)
      // A page elsewhere cannot write through a session of this computer, even with that
      // session's CSRF token: where the request comes from is what refuses it.
      const write = (origin: string) =>
        rawRequest(site, '/api/logout', {
          method: 'POST',
          headers: {
            ...local,
            origin,
            cookie: sent(computer.cookies),
            'x-bazilion-csrf': cookieValue(computer.cookies, 'bz_csrf_dev'),
          },
        })
      for (const elsewhere of [PUBLIC_ORIGIN, 'https://attacker.invalid', 'null']) {
        const crossSite = await write(elsewhere)
        expect(crossSite.status, elsewhere).toBe(403)
        expect(await crossSite.text(), elsewhere).toBe('origin validation failed')
      }
      // Nor at the public address from this computer's own, or over plain HTTP.
      for (const elsewhere of [site.url, `http://${PUBLIC_HOST}`]) {
        const crossSite = await rawRequest(site, '/api/logout', {
          method: 'POST',
          headers: {
            ...remote,
            origin: elsewhere,
            cookie: sent(device.cookies),
            'x-bazilion-csrf': cookieValue(device.cookies, '__Host-bz_csrf'),
          },
        })
        expect(crossSite.status, elsewhere).toBe(403)
        expect(await crossSite.text(), elsewhere).toBe('origin validation failed')
      }

      if (!named) {
        // Taken away again: this computer only, from the next request on.
        const cleared = await own.cli(['config', 'rm', 'BAZILION_PUBLIC_ORIGIN'])
        expect(cleared.exitCode, cleared.stderr).toBe(0)
        expect((await page(remote)).status).toBe(403)
        expect((await whoami(remote, device.cookies)).status).toBe(403)
        expect((await page(local)).status).toBe(200)
        expect((await whoami(local, computer.cookies)).status).toBe(200)
      }
    } finally {
      await site.stop()
      await own.stop()
    }
  },
)

test('while the daemon is away, the address it last confirmed goes on being let in', async () => {
  const own = await startTestServer()
  const site = await startWeb(own.url, { origin: null })
  const health = (host: string) =>
    rawRequest(site, '/api/health', { method: 'GET', headers: throughTheGateway(host) })
  try {
    const saved = await own.cli(['config', 'set', 'BAZILION_PUBLIC_ORIGIN', PUBLIC_ORIGIN])
    expect(saved.exitCode, saved.stderr).toBe(0)
    expect((await health(PUBLIC_HOST)).status).toBe(200)
    // As during an update: the daemon is gone for a while.
    await own.stop({ keepHome: true })
    // The page of a device is told that the daemon is away, not refused its address.
    const away = await health(PUBLIC_HOST)
    expect(away.status).toBe(502)
    // A name the daemon never said yes to stays out, and is not told that the address is not
    // set: nobody can say that now.
    const unknown = await health('other.example.ts.net')
    expect(unknown.status).toBe(503)
    expect(await unknown.text()).toContain('Try again in a moment')
    // This computer is let in as ever, to the same answer.
    const here = await rawRequest(site, '/api/health', {
      method: 'GET',
      headers: { host: localHost(site) },
    })
    expect(here.status).toBe(502)
  } finally {
    await site.stop()
    await own.stop().catch(() => {})
  }
})

test('an address that was taken away is not let in again while the daemon is away', async () => {
  const own = await startTestServer()
  const site = await startWeb(own.url, { origin: null })
  const health = (host: string) =>
    rawRequest(site, '/api/health', { method: 'GET', headers: throughTheGateway(host) })
  try {
    expect(
      (await own.cli(['config', 'set', 'BAZILION_PUBLIC_ORIGIN', PUBLIC_ORIGIN])).exitCode,
    ).toBe(0)
    expect((await health(PUBLIC_HOST)).status).toBe(200)
    expect((await own.cli(['config', 'rm', 'BAZILION_PUBLIC_ORIGIN'])).exitCode).toBe(0)
    // The web server hears that it is gone the next time that host is named.
    expect((await health(PUBLIC_HOST)).status).toBe(403)
    await own.stop({ keepHome: true })
    // Not let in, and not told a thing about the address either.
    const after = await health(PUBLIC_HOST)
    expect(after.status).toBe(503)
    expect(await after.text()).toContain('Try again in a moment')
  } finally {
    await site.stop()
    await own.stop().catch(() => {})
  }
})

test('a web server that listens beyond this computer leaves a saved address aside', async () => {
  const own = await startTestServer()
  // Reachable from the network, so what names the public host need not have come through the
  // gateway: only this computer's own name is answered.
  const site = await startWeb(own.url, { origin: null, host: '0.0.0.0' })
  try {
    const saved = await own.cli(['config', 'set', 'BAZILION_PUBLIC_ORIGIN', PUBLIC_ORIGIN])
    expect(saved.exitCode, saved.stderr).toBe(0)
    const page = (headers: Record<string, string>) =>
      rawRequest(site, '/login', { method: 'GET', headers })
    expect((await page(throughTheGateway(PUBLIC_HOST))).status).toBe(403)
    expect((await page({ host: PUBLIC_HOST })).status).toBe(403)
    expect((await page({ host: localHost(site) })).status).toBe(200)
  } finally {
    await site.stop()
    await own.stop()
  }
})

test('a web server started while the daemon is away says so, and lets the address in once the daemon answers', async () => {
  const own = await startTestServer()
  const saved = await own.cli(['config', 'set', 'BAZILION_PUBLIC_ORIGIN', PUBLIC_ORIGIN])
  expect(saved.exitCode, saved.stderr).toBe(0)
  const daemonUrl = own.url
  await own.stop({ keepHome: true })
  // The web server alone: its start does not wait for the daemon.
  const port = await findFreePort()
  const alone = spawn(
    'node',
    ['--import', 'tsx/esm', join(root, 'apps', 'cli', 'src', 'web-server.ts')],
    {
      env: {
        ...process.env,
        BAZILION_DAEMON: daemonUrl,
        BAZILION_WEB_DIST: webDist,
        BAZILION_HOST: '127.0.0.1',
        BAZILION_PORT: String(port),
      },
      stdio: 'ignore',
    },
  )
  const site = { url: `http://127.0.0.1:${port}` } as RunningWeb
  try {
    let answer: Response | undefined
    await waitFor(async () => {
      answer = await rawRequest(site, '/login', {
        method: 'GET',
        headers: throughTheGateway(PUBLIC_HOST),
      })
      return true
    })
    // Not "Bazilion is not set to answer at this address": it is, and nobody can say so yet.
    expect(answer?.status).toBe(503)
    expect(await answer?.text()).toContain('its daemon does not answer')
  } finally {
    alone.kill('SIGKILL')
  }
})
