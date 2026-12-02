// The bridge between a browser's debugging pipe and Playwright, against a stand-in pipe (two
// streams): what it lets in, what it carries, and what is left when either side goes. The real
// browser behind it is exercised by browser-live.test.ts.

import { request } from 'node:http'
import { connect } from 'node:net'
import { PassThrough } from 'node:stream'
import { afterEach, expect, test, vi } from 'vitest'
import { type ClientOptions, WebSocket } from 'ws'
import { type CdpBridge, startCdpBridge } from '../../src/lib/browser/cdp-bridge.ts'

interface StandIn {
  bridge: CdpBridge
  port: number
  /** What the browser would read. */
  toBrowser: PassThrough
  /** What the browser writes. */
  fromBrowser: PassThrough
  /** The messages the browser has been sent, each without its NUL. */
  sent: string[]
  /** The stand-in browser answers the bridge's first message: it is up. */
  answer(): Promise<void>
}

const open: Array<{ close(): Promise<void> }> = []
afterEach(async () => {
  await Promise.all(open.splice(0).map((bridge) => bridge.close()))
})

async function standIn(): Promise<StandIn> {
  const toBrowser = new PassThrough()
  const fromBrowser = new PassThrough()
  const sent: string[] = []
  let pending = ''
  toBrowser.on('data', (chunk: Buffer) => {
    const parts = (pending + chunk.toString('utf8')).split('\0')
    pending = parts.pop() ?? ''
    sent.push(...parts)
  })
  const bridge = await startCdpBridge(toBrowser, fromBrowser)
  open.push(bridge)
  return {
    bridge,
    port: Number(new URL(bridge.endpoint).port),
    toBrowser,
    fromBrowser,
    sent,
    async answer() {
      await vi.waitFor(() => expect(sent).toHaveLength(1))
      const { id } = JSON.parse(sent[0] as string) as { id: number }
      fromBrowser.write(`${JSON.stringify({ id, result: { product: 'Stand-in' } })}\0`)
      await bridge.ready
    },
  }
}

/** A stand-in that has answered, with the daemon's one client attached. */
async function attached(): Promise<StandIn & { client: WebSocket; received: string[] }> {
  const pipe = await standIn()
  await pipe.answer()
  const client = new WebSocket(pipe.bridge.endpoint)
  const received: string[] = []
  client.on('message', (data: Buffer, isBinary: boolean) => {
    received.push(isBinary ? '<binary>' : data.toString('utf8'))
  })
  client.on('error', () => {})
  await new Promise((resolve, reject) => {
    client.once('open', resolve)
    client.once('error', reject)
  })
  return { ...pipe, client, received }
}

/** The status an upgrade is answered with: 101 when it is let in. */
function upgradeStatus(url: string, options: ClientOptions = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, options)
    socket.once('unexpected-response', (req, res) => {
      req.destroy()
      resolve(res.statusCode ?? 0)
    })
    socket.once('open', () => {
      socket.terminate()
      resolve(101)
    })
    socket.once('error', reject)
  })
}

function get(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, agent: false }, (res) => {
      let body = ''
      res.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf8')
      })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.once('error', reject)
    req.end()
  })
}

function listens(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}

const closedOf = (socket: WebSocket) => new Promise((resolve) => socket.once('close', resolve))

test('the address is this computer alone, with a secret of its own for every browser', async () => {
  const [one, two] = [await standIn(), await standIn()]
  expect(one.bridge.endpoint).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{64}$/)
  expect(new URL(two.bridge.endpoint).pathname).not.toBe(new URL(one.bridge.endpoint).pathname)
})

test('the browser is up once it has answered the first message, and nobody is let in before', async () => {
  const pipe = await standIn()
  let ready = false
  void pipe.bridge.ready.then(() => {
    ready = true
  })
  await vi.waitFor(() => expect(pipe.sent).toEqual(['{"id":1,"method":"Browser.getVersion"}']))
  expect(await upgradeStatus(pipe.bridge.endpoint)).toBe(503)
  // Something else than the answer is not the answer.
  pipe.fromBrowser.write('{"method":"Target.targetCreated","params":{}}\0')
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(ready).toBe(false)
  await pipe.answer()
  expect(ready).toBe(true)
  // The answer was the bridge's own: the client that attaches now is not sent it.
  const client = new WebSocket(pipe.bridge.endpoint)
  const received: string[] = []
  client.on('message', (data: Buffer) => received.push(data.toString('utf8')))
  await new Promise((resolve) => client.once('open', resolve))
  pipe.fromBrowser.write('{"id":7,"result":{}}\0')
  await vi.waitFor(() => expect(received).toEqual(['{"id":7,"result":{}}']))
})

test('each message arrives whole, whatever the pieces it came in', async () => {
  const { client, fromBrowser, sent, received } = await attached()
  client.send('{"id":1,"method":"Target.getTargets"}')
  client.send('{"id":2,"method":"Browser.getVersion"}')
  await vi.waitFor(() =>
    // After the bridge's own first message.
    expect(sent.slice(1)).toEqual([
      '{"id":1,"method":"Target.getTargets"}',
      '{"id":2,"method":"Browser.getVersion"}',
    ]),
  )
  // One message in three pieces, the NUL alone in the last.
  fromBrowser.write('{"id":1,"res')
  fromBrowser.write('ult":{"a":"é"}}')
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(received).toEqual([])
  fromBrowser.write('\0')
  // Two messages and the start of a third in one piece, then its end with the start of a fourth.
  fromBrowser.write('{"id":2,"result":{}}\0{"method":"A.b"}\0{"id":3,')
  fromBrowser.write('"result":{}}\0{"id":4')
  fromBrowser.write(',"result":{}}\0')
  await vi.waitFor(() =>
    expect(received).toEqual([
      '{"id":1,"result":{"a":"é"}}',
      '{"id":2,"result":{}}',
      '{"method":"A.b"}',
      '{"id":3,"result":{}}',
      '{"id":4,"result":{}}',
    ]),
  )
})

test('bytes that are no text are replaced, and the client stays', async () => {
  const { client, fromBrowser, received } = await attached()
  fromBrowser.write(
    Buffer.concat([
      Buffer.from('{"id":1,"result":"a'),
      Buffer.from([0xff, 0xc3]),
      Buffer.from('b"}\0'),
    ]),
  )
  fromBrowser.write('{"id":2,"result":{}}\0')
  await vi.waitFor(() => expect(received).toHaveLength(2))
  expect(received).toEqual(['{"id":1,"result":"a\ufffd\ufffdb"}', '{"id":2,"result":{}}'])
  expect(client.readyState).toBe(client.OPEN)
})

test('a message of megabytes passes each way', async () => {
  const { client, fromBrowser, sent, received } = await attached()
  const megabytes = 5 * 1024 * 1024
  const screenshot = JSON.stringify({ id: 1, result: { data: 'A'.repeat(megabytes) } })
  // As a pipe hands it over: in pieces of 64 KiB.
  const bytes = Buffer.from(`${screenshot}\0`)
  for (let at = 0; at < bytes.length; at += 65_536)
    fromBrowser.write(bytes.subarray(at, at + 65_536))
  await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 10_000 })
  expect(received[0] === screenshot).toBe(true)

  const upload = JSON.stringify({ id: 2, method: 'X.y', params: { data: 'B'.repeat(megabytes) } })
  client.send(upload)
  await vi.waitFor(() => expect(sent).toHaveLength(2), { timeout: 10_000 })
  expect(sent[1] === upload).toBe(true)
})

test('a plain request is told nothing: no /json/version, no /json/list, not even on the secret path', async () => {
  const pipe = await standIn()
  await pipe.answer()
  for (const path of [
    '/',
    '/json/version',
    '/json/list',
    '/json',
    new URL(pipe.bridge.endpoint).pathname,
  ]) {
    expect(await get(pipe.port, path)).toEqual({ status: 404, body: '' })
  }
})

test('an upgrade is let in on the secret path alone, without an Origin, and only once', async () => {
  const pipe = await standIn()
  await pipe.answer()
  const { endpoint } = pipe.bridge
  const base = `ws://127.0.0.1:${pipe.port}`
  const secret = new URL(endpoint).pathname
  for (const path of [
    '/',
    '/devtools/browser/8a6f1a52-0f41-4a1c-9d0c-2f1c8f0d5b7e',
    secret.slice(0, -1),
    `${secret}0`,
    `${secret}/`,
    `${secret}?x=1`,
    secret.toUpperCase(),
  ]) {
    expect(await upgradeStatus(base + path), path).toBe(404)
  }
  // A page in some browser that learned the address still says where it comes from.
  expect(await upgradeStatus(endpoint, { origin: 'http://127.0.0.1:22945' })).toBe(403)
  expect(await upgradeStatus(endpoint, { headers: { origin: 'null' } })).toBe(403)
  // None of the refusals took the place of the one client.
  const client = new WebSocket(endpoint)
  await new Promise((resolve, reject) => {
    client.once('open', resolve)
    client.once('error', reject)
  })
  expect(await upgradeStatus(endpoint)).toBe(409)
  // The first one is still attached.
  pipe.fromBrowser.write('{"id":9,"result":{}}\0')
  expect(
    await new Promise((resolve) => client.once('message', (data: Buffer) => resolve(`${data}`))),
  ).toBe('{"id":9,"result":{}}')
})

test('when the browser closes its pipe, the client is dropped and nothing listens', async () => {
  const { bridge, port, client, toBrowser, fromBrowser } = await attached()
  const dropped = closedOf(client)
  fromBrowser.end()
  await dropped
  await bridge.closed
  expect(toBrowser.destroyed).toBe(true)
  expect(await listens(port)).toBe(false)
})

test('when the client leaves, the pipe ends and nothing listens: there is no second client', async () => {
  const { bridge, port, client, toBrowser, fromBrowser } = await attached()
  client.close()
  await bridge.closed
  // The end of its commands is what makes a browser quit.
  expect(toBrowser.destroyed).toBe(true)
  expect(fromBrowser.destroyed).toBe(true)
  expect(await listens(port)).toBe(false)
})

test('close() drops the client and every other connection, and may be called again', async () => {
  const { bridge, port, client, toBrowser, fromBrowser } = await attached()
  // Someone who connected and said nothing.
  const idle = connect({ host: '127.0.0.1', port })
  idle.on('error', () => {}) // it is cut off, which is the point
  await new Promise((resolve) => idle.once('connect', resolve))
  const idleClosed = new Promise((resolve) => idle.once('close', resolve))
  const dropped = closedOf(client)
  await bridge.close()
  await bridge.close()
  await Promise.all([dropped, idleClosed, bridge.closed])
  expect(toBrowser.destroyed).toBe(true)
  expect(fromBrowser.destroyed).toBe(true)
  expect(await listens(port)).toBe(false)
  // What the client still sends goes nowhere, and breaks nothing.
  client.send('{"id":3}', () => {})
})

test('a pipe that closes before the browser answers: not up, and nothing listens', async () => {
  const pipe = await standIn()
  pipe.fromBrowser.destroy()
  await expect(pipe.bridge.ready).rejects.toThrow(/closed its debugging pipe/)
  await pipe.bridge.closed
  expect(await listens(pipe.port)).toBe(false)
})

test('a pipe that is closed already: the bridge is gone at once', async () => {
  const toBrowser = new PassThrough()
  const fromBrowser = new PassThrough()
  toBrowser.destroy()
  fromBrowser.destroy()
  const bridge = await startCdpBridge(toBrowser, fromBrowser)
  await expect(bridge.ready).rejects.toThrow(/closed its debugging pipe/)
  await bridge.closed
  expect(await listens(Number(new URL(bridge.endpoint).port))).toBe(false)
})

test('a browser that stops reading does not crash the daemon', async () => {
  const { bridge, client, toBrowser } = await attached()
  // The write fails as it does into a pipe whose reader is gone.
  toBrowser.destroy(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
  await closedOf(client)
  await bridge.closed
})
