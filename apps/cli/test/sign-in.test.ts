import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, expect, test, vi } from 'vitest'
import { type ConnectionOwner, handOff, peerOwner, socketOwner } from '../src/hand-off.ts'
import { openBrowser } from '../src/sign-in.ts'

const root = mkdtempSync(join(tmpdir(), 'baz-sign-in-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const LINK = 'http://127.0.0.1:22945/api/login/link?code=the-one-time-code'
const me = process.getuid?.() ?? 0
const soon = () => Date.now() + 60_000

/** A command that writes down what it was started with and what it was told, then takes `seconds`. */
function recorder(
  name: string,
  exit = 0,
  seconds = 0,
): { command: string; args: () => string; told: () => string } {
  const out = join(root, name)
  const command = `${out}.sh`
  writeFileSync(
    command,
    `#!/bin/sh\nprintf '%s\\n' "$@" > ${out}.args\ncat > ${out}.told\nsleep ${seconds}\nexit ${exit}\n`,
  )
  chmodSync(command, 0o755)
  const read = (file: string) => () => readFileSync(file, 'utf8')
  return { command, args: read(`${out}.args`), told: read(`${out}.told`) }
}

/**
 * A process of its own that opens a browser and says how that went: what `bazilion open` is,
 * without the test runner to keep it running. Resolves with what it printed and how it ended.
 */
function inAProcessOfItsOwn(
  options: string,
  waits = true,
): Promise<{ said: string; code: number | null; ms: number }> {
  const script = join(root, `open-${Math.random().toString(36).slice(2)}.mjs`)
  const source = pathToFileURL(join(import.meta.dirname, '..', 'src', 'sign-in.ts')).href
  writeFileSync(
    script,
    `import { openBrowser } from ${JSON.stringify(source)}
const opening = await openBrowser({ url: ${JSON.stringify(LINK)}, expiresAt: Date.now() + 60_000 }, ${options})
console.log('started')
${waits ? 'console.log(await opening.ended)' : 'void opening'}
`,
  )
  const began = Date.now()
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'pipe'] })
  let said = ''
  child.stdout.on('data', (text) => {
    said += text
  })
  child.stderr.on('data', (text) => {
    said += text
  })
  return new Promise((resolve) =>
    child.once('close', (code) => resolve({ said, code, ms: Date.now() - began })),
  )
}

/** One request, without following where it is sent. */
function ask(
  address: string,
  {
    method = 'GET',
    path = '/',
    headers = {},
  }: { method?: string; path?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; location?: string; body: string }> {
  const { hostname, port } = new URL(address)
  return new Promise((resolve, reject) => {
    const request = httpRequest({ hostname, port, path, method, headers }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (text) => {
        body += text
      })
      response.on('end', () =>
        resolve({ status: response.statusCode ?? 0, location: response.headers.location, body }),
      )
    })
    request.on('error', reject)
    request.end()
  })
}

test('the kernel’s table says whose a connection is', () => {
  // As Linux writes them on the usual processors: each four bytes of an address as one number.
  const tcp = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 31017 1 0000000000000000 100 0 0 10 0
   1: 0100007F:9C4A 0100007F:1F90 01 00000000:00000000 02:000003E8 00000000  1001        0 31021 2 0000000000000000 20 4 30 10 -1
   2: 0100007F:1F90 0100007F:9C4A 01 00000000:00000000 02:000003E8 00000000  1000        0 31022 2 0000000000000000 20 4 30 10 -1
`
  const client = { address: '127.0.0.1', port: 0x9c4a }
  const server = { address: '127.0.0.1', port: 0x1f90 }
  expect(socketOwner(tcp, client, server, 'LE')).toBe(1001)
  expect(socketOwner(tcp, server, client, 'LE')).toBe(1000)
  expect(socketOwner(tcp, { ...client, port: 1 }, server, 'LE')).toBeUndefined()
  expect(socketOwner('', client, server, 'LE')).toBeUndefined()
  // The same connection as a processor that keeps the first byte first writes it.
  expect(socketOwner(tcp.replaceAll('0100007F', '7F000001'), client, server, 'BE')).toBe(1001)

  const tcp6 = `   0: 00000000000000000000000001000000:9C4A 00000000000000000000000001000000:1F90 01 00000000:00000000 00:00000000 00000000  1001        0 31030 1 0000000000000000 20 4 30 10 -1
   1: 0000000000000000FFFF00000100007F:9C4B 0000000000000000FFFF00000100007F:1F90 01 00000000:00000000 00:00000000 00000000  1002        0 31031 1 0000000000000000 20 4 30 10 -1
`
  expect(
    socketOwner(tcp6, { address: '::1', port: 0x9c4a }, { address: '::1', port: 0x1f90 }, 'LE'),
  ).toBe(1001)
  expect(
    socketOwner(
      tcp6,
      { address: '::ffff:127.0.0.1', port: 0x9c4b },
      { address: '::ffff:127.0.0.1', port: 0x1f90 },
      'LE',
    ),
  ).toBe(1002)
})

test('a connection is looked for in both of the kernel’s tables, and one in neither is nobody’s', () => {
  // On this machine's processor, whichever it is: the tables are written as it writes them.
  const word = (bytes: number[]) =>
    (new Uint8Array(new Uint32Array([1]).buffer)[0] === 1 ? [...bytes].reverse() : bytes)
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  const four = word([127, 0, 0, 1])
  const mapped = `0000000000000000${word([0, 0, 0xff, 0xff])}${four}`
  const row = (local: string, remote: string, uid: number) =>
    `   1: ${local} ${remote} 01 00000000:00000000 00:00000000 00000000  ${uid}        0 31031 1 0000000000000000 20 4 30 10 -1\n`
  // The hand-off listens at an IPv4 address: whoever connects reads as 127.0.0.1 there.
  const socket = {
    remoteAddress: '127.0.0.1',
    remotePort: 0x9c4b,
    localAddress: '127.0.0.1',
    localPort: 0x1f90,
  }
  const tables = (files: Record<string, string>) => (file: string) => {
    const table = files[file]
    if (table === undefined) throw new Error(`ENOENT: ${file}`)
    return table
  }

  // A program that connected through an IPv4 socket.
  expect(
    peerOwner(socket, tables({ '/proc/net/tcp': row(`${four}:9C4B`, `${four}:1F90`, 1000) })),
  ).toBe(1000)
  // One that connected through an IPv6 socket to the same address is listed in the other
  // table alone, under the address written as IPv6: it is found there, and is not let in for
  // being absent from the first.
  expect(
    peerOwner(
      socket,
      tables({
        '/proc/net/tcp': row(`${four}:1F90`, `${four}:9C4B`, 1000),
        '/proc/net/tcp6': row(`${mapped}:9C4B`, `${mapped}:1F90`, 1001),
      }),
    ),
  ).toBe(1001)
  // Listed in neither table the kernel keeps: nobody's.
  expect(peerOwner(socket, tables({ '/proc/net/tcp': '', '/proc/net/tcp6': '' }))).toBeNull()
  expect(peerOwner(socket, tables({ '/proc/net/tcp': '' }))).toBeNull()
  expect(peerOwner({ ...socket, remotePort: undefined }, tables({ '/proc/net/tcp': '' }))).toBe(
    undefined,
  )
  // No table at all (not Linux): the kernel does not say.
  expect(peerOwner(socket, tables({}))).toBeUndefined()

  // A hand-off at an IPv6 address has its connections in the IPv6 table.
  const one = `000000000000000000000000${word([0, 0, 0, 1])}`
  expect(
    peerOwner(
      { remoteAddress: '::1', remotePort: 0x9c4b, localAddress: '::1', localPort: 0x1f90 },
      tables({ '/proc/net/tcp': '', '/proc/net/tcp6': row(`${one}:9C4B`, `${one}:1F90`, 1000) }),
    ),
  ).toBe(1000)
})

test('the hand-off gives the link once, to a connection of this user’s', async () => {
  let owner: ConnectionOwner = me + 1
  const serving = await handOff(LINK, soon(), { ownerOf: () => owner })
  expect(serving.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
  expect(serving.address).not.toContain('code')

  // Another user of the computer read the address in the list of processes, and asks first.
  const other = await ask(serving.address)
  expect(other.status).toBe(403)
  expect(other.location).toBeUndefined()
  expect(other.body).not.toContain('code')
  // So does a connection the kernel's tables do not list.
  owner = null
  expect(await ask(serving.address)).toMatchObject({ status: 403, location: undefined })

  // What a browser asks beside the page, and anything that is not a visit, takes nothing.
  owner = me
  expect((await ask(serving.address, { path: '/favicon.ico' })).status).toBe(404)
  expect((await ask(serving.address, { method: 'HEAD' })).status).toBe(404)
  // Nor does a page in the owner's browser that asks for the address, or for it under a name
  // of its own: it could not read the link, but would use it up.
  const asked: Record<string, string>[] = [
    { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'same-site' },
    { host: `another.example:${new URL(serving.address).port}` },
  ]
  for (const headers of asked) {
    const page = await ask(serving.address, { headers })
    expect(page.status).toBe(403)
    expect(page.location).toBeUndefined()
  }

  // The browser it was started for: the address was opened, not asked for by a page.
  const mine = await ask(serving.address, { headers: { 'sec-fetch-site': 'none' } })
  expect(mine).toMatchObject({ status: 302, location: LINK })
  expect(await serving.ended).toBe('given')
  // Once.
  await expect(ask(serving.address)).rejects.toThrow(/ECONNREFUSED/)
})

test('where the kernel keeps no table of connections, the hand-off answers', async () => {
  const serving = await handOff(LINK, soon(), { ownerOf: () => undefined })
  expect(await ask(serving.address)).toMatchObject({ status: 302, location: LINK })
})

test('a hand-off nobody asks ends when its link does', async () => {
  const serving = await handOff(LINK, Date.now() + 150, { ownerOf: () => me })
  expect(await serving.ended).toBe('expired')
  await expect(ask(serving.address)).rejects.toThrow(/ECONNREFUSED/)
})

test.skipIf(process.platform !== 'linux')(
  'on Linux the kernel says that a connection of this process is this user’s, through either kind of socket',
  async () => {
    const serving = await handOff(LINK, soon())
    // Through an IPv6 socket to the same address: listed in the IPv6 table alone, and found.
    const { port } = new URL(serving.address)
    const answer = await new Promise<string>((resolve, reject) => {
      const socket = connect({ host: '::ffff:127.0.0.1', port: Number(port), family: 6 })
      let text = ''
      socket.setEncoding('utf8')
      socket.on('data', (part) => {
        text += part
      })
      socket.on('end', () => resolve(text))
      socket.on('error', reject)
      socket.write(
        `GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`,
      )
    })
    // Not refused as another user's or nobody's (403): it is this user's, asking for no page.
    expect(answer).toMatch(/^HTTP\/1\.1 404 /)
    // Through an IPv4 socket, as a browser does.
    expect(await ask(serving.address)).toMatchObject({ status: 302, location: LINK })
  },
)

test('on a Mac the link is told to osascript, and is no argument of any command', async () => {
  const osascript = recorder('osascript')
  const opening = await openBrowser(
    { url: LINK, expiresAt: soon() },
    { platform: 'darwin', osascript: osascript.command },
  )
  expect(await opening.ended).toBe('opened')
  expect(osascript.args().trim()).toBe('')
  expect(osascript.told()).toBe(`open location "${LINK}"\n`)

  const failing = recorder('osascript-failing', 1)
  const failed = await openBrowser(
    { url: LINK, expiresAt: soon() },
    { platform: 'darwin', osascript: failing.command },
  )
  expect(await failed.ended).toBe('unopened')
})

test('elsewhere the browser is started with the hand-off’s address, never the link', async () => {
  const opener = recorder('opener')
  const opening = await openBrowser(
    { url: LINK, expiresAt: soon() },
    { platform: 'linux', opener: opener.command, ownerOf: () => me },
  )
  const address = await vi.waitFor(() => {
    const given = opener.args().trim()
    expect(given).toMatch(/^http:/)
    return given
  })
  expect(address).not.toContain('code')
  // The browser it started asks.
  expect(await ask(address)).toMatchObject({ status: 302, location: LINK })
  expect(await opening.ended).toBe('opened')
})

test('the plain address, and a web UI at another address than this computer’s, are opened as they are', async () => {
  const plain = recorder('opener-plain')
  const url = 'http://127.0.0.1:22945'
  const opening = await openBrowser({ url }, { platform: 'linux', opener: plain.command })
  expect(await opening.ended).toBe('opened')
  await vi.waitFor(() => expect(plain.args().trim()).toBe(url))

  // The one case in which the link is still an argument (see openBrowser).
  const elsewhere = recorder('opener-elsewhere')
  const link = 'http://192.168.1.20:22945/api/login/link?code=the-one-time-code'
  await openBrowser(
    { url: link, expiresAt: soon() },
    { platform: 'linux', opener: elsewhere.command },
  )
  await vi.waitFor(() => expect(elsewhere.args().trim()).toBe(link))
})

test('a browser that cannot be started is said, and one that fails or is not waited for opens nothing', async () => {
  await expect(
    openBrowser(
      { url: LINK, expiresAt: soon() },
      { platform: 'linux', opener: join(root, 'no-such-opener') },
    ),
  ).rejects.toThrow(/no-such-opener: .*ENOENT/)

  const failing = recorder('opener-failing', 3)
  const failed = await openBrowser(
    { url: LINK, expiresAt: soon() },
    { platform: 'linux', opener: failing.command },
  )
  expect(await failed.ended).toBe('unopened')

  // Whoever stops waiting (a dashboard that is stopped) ends the hand-off.
  const waiting = await openBrowser(
    { url: LINK, expiresAt: soon() },
    { platform: 'linux', opener: recorder('opener-stopped').command, ownerOf: () => me },
  )
  waiting.close()
  expect(await waiting.ended).toBe('unopened')
})

// The tests above run inside the test runner, which keeps their process running whatever they
// wait for. `bazilion open` is a process of its own, and must live until it knows.
test('a process that opens the browser lives until it knows how that went', {
  timeout: 30_000,
}, async () => {
  // On a Mac: until osascript has ended, well or not.
  const slow = recorder('osascript-slow', 0, 1)
  const mac = await inAProcessOfItsOwn(
    `{ platform: 'darwin', osascript: ${JSON.stringify(slow.command)} }`,
  )
  expect(mac).toMatchObject({ said: 'started\nopened\n', code: 0 })
  const broken = recorder('osascript-broken', 1, 1)
  expect(
    await inAProcessOfItsOwn(
      `{ platform: 'darwin', osascript: ${JSON.stringify(broken.command)} }`,
    ),
  ).toMatchObject({ said: 'started\nunopened\n', code: 0 })

  // Elsewhere: until the browser it started has asked for the link, which this one does after
  // a second, like a browser that takes its time to start.
  const browser = join(root, 'browser-slow.sh')
  writeFileSync(
    browser,
    `#!/bin/sh\nsleep 1\nexec ${JSON.stringify(process.execPath)} -e 'fetch(process.argv[1], { redirect: "manual" }).then(() => {})' "$1"\n`,
  )
  chmodSync(browser, 0o755)
  expect(
    await inAProcessOfItsOwn(`{ platform: 'linux', opener: ${JSON.stringify(browser)} }`),
  ).toMatchObject({ said: 'started\nopened\n', code: 0 })
})

test('a process that goes on with other work is not kept running for the browser it opened', {
  timeout: 30_000,
}, async () => {
  // A dashboard that keeps running opens the browser and goes on: here nothing else is left
  // to do, so the process ends, long before the commands it started (five seconds each).
  const slow = recorder('osascript-background', 0, 5)
  const mac = await inAProcessOfItsOwn(
    `{ platform: 'darwin', background: true, osascript: ${JSON.stringify(slow.command)} }`,
    false,
  )
  expect(mac.said).toBe('started\n')
  expect(mac.ms).toBeLessThan(4_000)
  const opener = recorder('opener-background', 0, 5)
  const linux = await inAProcessOfItsOwn(
    `{ platform: 'linux', background: true, opener: ${JSON.stringify(opener.command)} }`,
    false,
  )
  expect(linux.said).toBe('started\n')
  expect(linux.ms).toBeLessThan(4_000)
})
