import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SIGN_IN_LINK_MS } from '@bazilion/api-types'
import { afterAll, expect, test, vi } from 'vitest'
import { handOff, peerOwner, socketOwner } from '../src/hand-off.ts'
import { openBrowser } from '../src/sign-in.ts'

const root = mkdtempSync(join(tmpdir(), 'baz-sign-in-'))
// A command a test started may still be writing down what it was started with.
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

const LINK = 'http://127.0.0.1:22945/api/login/link?code=the-one-time-code'
const me = process.getuid?.() ?? 0
const soon = () => Date.now() + 60_000
// Linux says whose a connection is; on a Mac the hand-off is told.
const onLinux = process.platform === 'linux'
// The browsers these tests start are shell scripts, and Windows hands a link to its own opener
// (daemon lib/windows-opener.ts): what is tried here is Linux's and macOS's way.
const posix = test.skipIf(process.platform === 'win32')
const here = onLinux ? {} : { ownerOf: () => me }
const hereInSource = onLinux ? '' : 'ownerOf: () => process.getuid(),'
/** A command a test started writes its files a moment after it was started. */
const patient = { timeout: 15_000 }

/**
 * A command that writes down what it was started with and what it was told, then takes
 * `seconds`: as one process, so that whoever ends it leaves nothing of it behind.
 */
function recorder(
  name: string,
  exit = 0,
  seconds = 0,
): { command: string; args: () => string; told: () => string; end: () => void } {
  const out = join(root, name)
  const command = `${out}.sh`
  writeFileSync(
    command,
    `#!/bin/sh\necho $$ > ${out}.pid\nprintf '%s\\n' "$@" > ${out}.args\ncat > ${out}.told\n${
      exit === 0 ? `exec sleep ${seconds}` : `sleep ${seconds}\nexit ${exit}`
    }\n`,
  )
  chmodSync(command, 0o755)
  const read = (file: string) => () => readFileSync(file, 'utf8')
  /** End one that runs on, as a browser does, once the test is done with it. */
  const end = (): void => {
    try {
      process.kill(Number(read(`${out}.pid`)()), 'SIGKILL')
    } catch {}
  }
  return { command, args: read(`${out}.args`), told: read(`${out}.told`), end }
}

/**
 * A process of its own that opens a browser and says how that went: what `bazilion open` is,
 * without the test runner to keep it running. Resolves with what it printed and how it ended.
 */
function inAProcessOfItsOwn(
  options: string,
  waits = true,
): Promise<{ said: string; code: number | null }> {
  const script = join(root, `open-${Math.random().toString(36).slice(2)}.mjs`)
  const source = pathToFileURL(join(import.meta.dirname, '..', 'src', 'sign-in.ts')).href
  writeFileSync(
    script,
    `import { openBrowser } from ${JSON.stringify(source)}
try {
  const opening = await openBrowser({ url: ${JSON.stringify(LINK)}, expiresAt: Date.now() + 60_000 }, ${options})
  console.log('started')
  ${waits ? 'console.log(await opening.ended)' : 'void opening'}
} catch (error) {
  console.log('failed: ' + error.message)
}
`,
  )
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] })
  let said = ''
  child.stdout.on('data', (text) => {
    said += text
  })
  return new Promise((resolve) => child.once('close', (code) => resolve({ said, code })))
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
   3: 0100007F:9C4C 0100007F:1F90 04 00000000:00000000 00:00000000 00000000     0        0 0 1 0000000000000000 20 4 30 10 -1
   4: 0100007F:9C4D 0100007F:1F90 01 00000000:00000000 00:00000000 00000000
`
  const client = { address: '127.0.0.1', port: 0x9c4a }
  const server = { address: '127.0.0.1', port: 0x1f90 }
  expect(socketOwner(tcp, client, server, 'LE')).toBe(1001)
  expect(socketOwner(tcp, server, client, 'LE')).toBe(1000)
  expect(socketOwner(tcp, { ...client, port: 1 }, server, 'LE')).toBeUndefined()
  expect(socketOwner('', client, server, 'LE')).toBeUndefined()
  // A socket its program has closed is listed as root's, without an inode: nobody's, or
  // closing a connection at once would pass for root.
  expect(socketOwner(tcp, { ...client, port: 0x9c4c }, server, 'LE')).toBeNull()
  // So is a row that does not say.
  expect(socketOwner(tcp, { ...client, port: 0x9c4d }, server, 'LE')).toBeNull()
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

test('a connection is looked for in both of the kernel’s tables, and one the kernel does not say is nobody’s', () => {
  // On this machine's processor, whichever it is: the tables are written as it writes them.
  const word = (bytes: number[]) =>
    (new Uint8Array(new Uint32Array([1]).buffer)[0] === 1 ? [...bytes].reverse() : bytes)
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  const four = word([127, 0, 0, 1])
  const mapped = `0000000000000000${word([0, 0, 0xff, 0xff])}${four}`
  const row = (local: string, remote: string, uid: number, inode = 31031) =>
    `   1: ${local} ${remote} 01 00000000:00000000 00:00000000 00000000  ${uid}        0 ${inode} 1 0000000000000000 20 4 30 10 -1\n`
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
  const mine = row(`${four}:9C4B`, `${four}:1F90`, 1000)

  // A program that connected through an IPv4 socket.
  expect(peerOwner(socket, tables({ '/proc/net/tcp': mine }))).toBe(1000)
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
  // Listed in neither table: nobody's.
  expect(peerOwner(socket, tables({ '/proc/net/tcp': '', '/proc/net/tcp6': '' }))).toBeNull()
  expect(peerOwner(socket, tables({ '/proc/net/tcp': '' }))).toBeNull()
  // No table at all, or one that cannot be read just now (a program that holds every file
  // this process may open sees to that): the kernel has not said, and nobody is let in.
  expect(peerOwner(socket, tables({}))).toBeNull()
  expect(
    peerOwner(socket, () => {
      throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' })
    }),
  ).toBeNull()
  // A connection that was reset names no ends any more: not looked up, and nobody's, even
  // where a row would say otherwise.
  for (const gone of ['remoteAddress', 'remotePort', 'localAddress', 'localPort'] as const) {
    expect(
      peerOwner({ ...socket, [gone]: undefined }, tables({ '/proc/net/tcp': mine })),
    ).toBeNull()
  }
  // One its program closed at once is listed as root's, without an inode.
  expect(
    peerOwner(socket, tables({ '/proc/net/tcp': row(`${four}:9C4B`, `${four}:1F90`, 0, 0) })),
  ).toBeNull()

  // A server at an IPv6 address has its connections in the IPv6 table.
  const one = `000000000000000000000000${word([0, 0, 0, 1])}`
  expect(
    peerOwner(
      { remoteAddress: '::1', remotePort: 0x9c4b, localAddress: '::1', localPort: 0x1f90 },
      tables({ '/proc/net/tcp': '', '/proc/net/tcp6': row(`${one}:9C4B`, `${one}:1F90`, 1000) }),
    ),
  ).toBe(1000)
})

posix('the hand-off gives the link once, to a connection of this user’s', async () => {
  let owner: number | null = me + 1
  const serving = await handOff(LINK, soon(), { ...here, ownerOf: () => owner })
  expect(serving.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
  expect(serving.address).not.toContain('code')

  // Another user of the computer read the address in the list of processes, and asks first,
  // and again: closed unanswered each time, and nothing of it is kept.
  for (let times = 0; times < 20; times++) {
    await expect(ask(serving.address)).rejects.toThrow(/socket hang up|ECONNRESET/)
  }
  // So is a connection the kernel does not say whose it is.
  owner = null
  await expect(ask(serving.address)).rejects.toThrow(/socket hang up|ECONNRESET/)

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

test('a hand-off nobody asks ends when its link does, or when it is told to', async () => {
  const serving = await handOff(LINK, Date.now() + 150, here)
  expect(await serving.ended).toBe('expired')
  await expect(ask(serving.address)).rejects.toThrow(/ECONNREFUSED/)

  const stopping = new AbortController()
  const stopped = await handOff(LINK, soon(), { ...here, signal: stopping.signal })
  stopping.abort()
  expect(await stopped.ended).toBe('expired')
  await expect(ask(stopped.address)).rejects.toThrow(/ECONNREFUSED/)
  // Told before it began.
  const never = await handOff(LINK, soon(), { ...here, signal: stopping.signal })
  expect(await never.ended).toBe('expired')
})

test.skipIf(!onLinux)(
  'on Linux the kernel says that a connection of this process is this user’s, through either kind of socket',
  async () => {
    const serving = await handOff(LINK, soon())
    const { port } = new URL(serving.address)
    /** What a socket of this process is answered, after it sent `request` (nothing: it closes at once). */
    const through = (host: string, family: 4 | 6, request: string) =>
      new Promise<string>((resolve, reject) => {
        const socket = connect({ host, port: Number(port), family })
        let text = ''
        socket.setEncoding('utf8')
        socket.on('data', (part) => {
          text += part
        })
        socket.on('close', () => resolve(text))
        socket.on('error', reject)
        if (request) socket.write(request)
        else socket.on('connect', () => socket.destroy())
      })
    const favicon = `GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`
    // Through an IPv6 socket to the same address: listed in the IPv6 table alone, and found
    // there as this user's, so it is answered (there is no such page).
    expect(await through('::ffff:127.0.0.1', 6, favicon)).toMatch(/^HTTP\/1\.1 404 /)
    expect(await through('127.0.0.1', 4, favicon)).toMatch(/^HTTP\/1\.1 404 /)
    // Connections that are closed at once use nothing up.
    for (let times = 0; times < 20; times++) await through('127.0.0.1', 4, '')
    // Through an IPv4 socket, as a browser does.
    expect(await ask(serving.address)).toMatchObject({ status: 302, location: LINK })
    expect(await serving.ended).toBe('given')
  },
)

posix('on a Mac the link is told to osascript, and is no argument of any command', async () => {
  const osascript = recorder('osascript')
  const opening = await openBrowser(
    { url: LINK, expiresAt: soon() },
    { platform: 'darwin', osascript: osascript.command },
  )
  expect(await opening.ended).toBe('opened')
  expect(await opening.started).toBe('opened')
  expect(osascript.args().trim()).toBe('')
  expect(osascript.told()).toBe(`open location "${LINK}"\n`)

  // The system could not open it: said to whoever asked, waiting for it or not.
  for (const background of [false, true]) {
    const failing = recorder(`osascript-failing-${background}`, 1)
    const failed = await openBrowser(
      { url: LINK, expiresAt: soon() },
      { platform: 'darwin', osascript: failing.command, background },
    )
    expect(await failed.started).toBe('unopened')
    expect(await failed.ended).toBe('unopened')
  }
  // One that does not end is ended by whoever stops waiting: this one would take a minute.
  const stopping = new AbortController()
  const hanging = recorder('osascript-hanging', 0, 60)
  const hung = await openBrowser(
    { url: LINK, expiresAt: soon() },
    { platform: 'darwin', osascript: hanging.command, signal: stopping.signal },
  )
  await vi.waitFor(() => expect(hanging.told()).toContain('open location'), patient)
  stopping.abort()
  expect(await hung.ended).toBe('unopened')
  // Stopped before it began: osascript is not started, and the link is told to nobody.
  const unstarted = recorder('osascript-never')
  const never = await openBrowser(
    { url: LINK, expiresAt: soon() },
    { platform: 'darwin', osascript: unstarted.command, signal: stopping.signal },
  )
  expect(await never.ended).toBe('unopened')
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(() => unstarted.told()).toThrow(/ENOENT/)
})

posix('on Linux the browser is started with the hand-off’s address, never the link', async () => {
  // Wherever the web UI listens: the hand-off is at this computer's own address.
  for (const link of [LINK, 'http://192.168.1.20:22945/api/login/link?code=the-one-time-code']) {
    const opener = recorder(`opener-${new URL(link).hostname}`)
    const opening = await openBrowser(
      { url: link, expiresAt: soon() },
      { ...here, platform: 'linux', opener: opener.command, ownerOf: () => me },
    )
    const address = await vi.waitFor(() => {
      const given = opener.args().trim()
      expect(given).toMatch(/^http:/)
      return given
    }, patient)
    expect(address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
    // The command that opens it has ended well: that much is known, before a browser asks.
    expect(await opening.started).toBe('opened')
    const sooner = await Promise.race([opening.ended, Promise.resolve('not yet')])
    expect(sooner).toBe('not yet')
    // The browser it started asks.
    expect(await ask(address)).toMatchObject({ status: 302, location: link })
    expect(await opening.ended).toBe('opened')
  }
})

posix(
  'the plain address says how opening it went too, and a link on a system that is neither is opened as it is',
  async () => {
    const url = 'http://127.0.0.1:22945'
    // `xdg-open` on a computer without a browser, for a home that gave no sign-in link: nothing
    // was opened, and that is said.
    const failing = recorder('opener-plain-failing', 3)
    const failed = await openBrowser(
      { url },
      { ...here, platform: 'linux', opener: failing.command },
    )
    expect(await failed.started).toBe('unopened')
    expect(await failed.ended).toBe('unopened')

    // A command that opens it and is the browser itself, running on: it is not waited for, and
    // the browser that asks is what says it opened. It is sent on to the plain address.
    const browser = recorder('opener-plain-browser', 0, 60)
    const opening = await openBrowser(
      { url },
      { ...here, platform: 'linux', opener: browser.command },
    )
    const address = await vi.waitFor(() => {
      const given = browser.args().trim()
      expect(given).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
      return given
    }, patient)
    expect(address).not.toBe(`${url}/`)
    const sooner = await Promise.race([
      opening.started,
      new Promise((resolve) => setTimeout(() => resolve('not yet'), 300)),
    ])
    expect(sooner).toBe('not yet')
    expect(await ask(address)).toMatchObject({ status: 302, location: url })
    expect(await opening.started).toBe('opened')
    expect(await opening.ended).toBe('opened')
    browser.end()

    // One that ended well, with nobody asking: the system took the address, and a browser has as
    // long to ask for it as it has for a link. After that none opened it, and nothing waits on.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const unasked = await openBrowser(
        { url },
        { ...here, platform: 'linux', opener: recorder('opener-plain-unasked').command },
      )
      expect(await unasked.started).toBe('opened')
      let ended: string | undefined
      void unasked.ended.then((how) => {
        ended = how
      })
      await vi.advanceTimersByTimeAsync(SIGN_IN_LINK_MS - 1_000)
      expect(ended).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(await unasked.ended).toBe('unopened')
    } finally {
      vi.useRealTimers()
    }

    // Whoever waits for the browser is let go sooner by a stop.
    const stopping = new AbortController()
    const taken = recorder('opener-plain-taken')
    const waiting = await openBrowser(
      { url },
      { ...here, platform: 'linux', opener: taken.command, signal: stopping.signal },
    )
    expect(await waiting.started).toBe('opened')
    stopping.abort()
    expect(await waiting.ended).toBe('unopened')

    // Bazilion supports Linux and macOS: elsewhere nothing says whose a connection is.
    const elsewhere = recorder('opener-elsewhere')
    await openBrowser(
      { url: LINK, expiresAt: soon() },
      { platform: 'freebsd', opener: elsewhere.command },
    )
    await vi.waitFor(() => expect(elsewhere.args().trim()).toBe(LINK), patient)
  },
)

posix(
  'a browser that cannot be started is said, and one that fails or is not waited for opens nothing',
  async () => {
    await expect(
      openBrowser(
        { url: LINK, expiresAt: soon() },
        { ...here, platform: 'linux', opener: join(root, 'no-such-opener') },
      ),
    ).rejects.toThrow(/no-such-opener: .*ENOENT/)

    // As `xdg-open` on a computer without a browser: known as soon as it has ended.
    const failing = recorder('opener-failing', 3)
    const failed = await openBrowser(
      { url: LINK, expiresAt: soon() },
      { ...here, platform: 'linux', opener: failing.command },
    )
    expect(await failed.started).toBe('unopened')
    expect(await failed.ended).toBe('unopened')

    // Whoever stops waiting (a dashboard that is stopped) ends the hand-off.
    const stopping = new AbortController()
    const waiting = await openBrowser(
      { url: LINK, expiresAt: soon() },
      {
        ...here,
        platform: 'linux',
        opener: recorder('opener-stopped', 0, 3).command,
        signal: stopping.signal,
      },
    )
    stopping.abort()
    expect(await waiting.ended).toBe('unopened')
    expect(await waiting.started).toBe('unopened')
    // Stopped before it began: no browser is started for an address that answers nobody.
    const unstarted = recorder('opener-unstarted')
    const never = await openBrowser(
      { url: LINK, expiresAt: soon() },
      { ...here, platform: 'linux', opener: unstarted.command, signal: stopping.signal },
    )
    expect(await never.ended).toBe('unopened')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(() => unstarted.args()).toThrow(/ENOENT/)
  },
)

// The tests above run inside the test runner, which keeps their process running whatever they
// wait for. `bazilion open` is a process of its own, and must live until it knows.
posix(
  'a process that opens the browser lives until it knows how that went',
  {
    timeout: 30_000,
  },
  async () => {
    // On a Mac: until osascript has ended, well or not.
    const slow = recorder('osascript-slow', 0, 1)
    const mac = await inAProcessOfItsOwn(
      `{ platform: 'darwin', osascript: ${JSON.stringify(slow.command)} }`,
    )
    expect(mac).toEqual({ said: 'started\nopened\n', code: 0 })
    const broken = recorder('osascript-broken', 1, 1)
    expect(
      await inAProcessOfItsOwn(
        `{ platform: 'darwin', osascript: ${JSON.stringify(broken.command)} }`,
      ),
    ).toEqual({ said: 'started\nunopened\n', code: 0 })

    // On Linux: until the browser it started has asked for the link, which this one does after
    // a second, like a browser that takes its time to start.
    const browser = join(root, 'browser-slow.sh')
    writeFileSync(
      browser,
      `#!/bin/sh\nsleep 1\nexec ${JSON.stringify(process.execPath)} -e 'fetch(process.argv[1], { redirect: "manual" }).then(() => {})' "$1"\n`,
    )
    chmodSync(browser, 0o755)
    expect(
      await inAProcessOfItsOwn(
        `{ ${hereInSource} platform: 'linux', opener: ${JSON.stringify(browser)} }`,
      ),
    ).toEqual({ said: 'started\nopened\n', code: 0 })
    // And no longer than the browser command, when that fails.
    const none = recorder('opener-none', 3, 1)
    expect(
      await inAProcessOfItsOwn(
        `{ ${hereInSource} platform: 'linux', opener: ${JSON.stringify(none.command)} }`,
      ),
    ).toEqual({ said: 'started\nunopened\n', code: 0 })
  },
)

posix(
  'a process that goes on with other work is not kept running for the browser it opened',
  {
    timeout: 30_000,
  },
  async () => {
    // A dashboard that keeps running opens the browser and goes on. Here nothing else is left
    // to do, so the process ends, while the command it started runs on: a browser command is
    // often the browser itself, open for as long as its windows are; osascript may take long.
    const cases = [
      ['osascript', `{ platform: 'darwin', background: true, osascript: `],
      ['browser', `{ ${hereInSource} platform: 'linux', background: true, opener: `],
    ] as const
    for (const [name, options] of cases) {
      const noted = join(root, `${name}-staying.pid`)
      const staying = join(root, `${name}-staying.sh`)
      writeFileSync(
        staying,
        `#!/bin/sh\necho $$ > ${noted}.part && mv ${noted}.part ${noted}\nexec sleep 600\n`,
      )
      chmodSync(staying, 0o755)
      const ended = await inAProcessOfItsOwn(`${options}${JSON.stringify(staying)} }`, false)
      expect(ended, name).toEqual({ said: 'started\n', code: 0 })
      const command = await vi.waitFor(() => Number(readFileSync(noted, 'utf8')), patient)
      try {
        // Still there: signal 0 asks only whether it is.
        expect(process.kill(command, 0), name).toBe(true)
      } finally {
        process.kill(command)
      }
    }
  },
)
