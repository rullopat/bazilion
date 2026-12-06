import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test, vi } from 'vitest'
import { handOff, socketOwner } from '../src/hand-off.ts'
import { openBrowser } from '../src/sign-in.ts'

const root = mkdtempSync(join(tmpdir(), 'baz-sign-in-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const LINK = 'http://127.0.0.1:22945/api/login/link?code=the-one-time-code'
const me = process.getuid?.() ?? 0
const soon = () => Date.now() + 60_000

/** A command that writes down what it was started with and what it was told. */
function recorder(
  name: string,
  exit = 0,
): { command: string; args: () => string; told: () => string } {
  const out = join(root, name)
  const command = `${out}.sh`
  writeFileSync(
    command,
    `#!/bin/sh\nprintf '%s\\n' "$@" > ${out}.args\ncat > ${out}.told\nexit ${exit}\n`,
  )
  chmodSync(command, 0o755)
  const read = (file: string) => () => readFileSync(file, 'utf8')
  return { command, args: read(`${out}.args`), told: read(`${out}.told`) }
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

test('the hand-off gives the link once, to a connection of this user’s', async () => {
  let owner: number | undefined = me + 1
  const serving = await handOff(LINK, soon(), { ownerOf: () => owner })
  expect(serving.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
  expect(serving.address).not.toContain('code')

  // Another user of the computer read the address in the list of processes, and asks first.
  const other = await ask(serving.address)
  expect(other.status).toBe(403)
  expect(other.location).toBeUndefined()
  expect(other.body).not.toContain('code')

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

test('where the kernel does not say whose a connection is, the hand-off answers', async () => {
  const serving = await handOff(LINK, soon(), { ownerOf: () => undefined })
  expect(await ask(serving.address)).toMatchObject({ status: 302, location: LINK })
})

test('a hand-off nobody asks ends when its link does', async () => {
  const serving = await handOff(LINK, Date.now() + 150, { ownerOf: () => me })
  expect(await serving.ended).toBe('expired')
  await expect(ask(serving.address)).rejects.toThrow(/ECONNREFUSED/)
})

test.skipIf(process.platform !== 'linux')(
  'on Linux the kernel says that a connection of this process is this user’s',
  async () => {
    const serving = await handOff(LINK, soon())
    expect(await ask(serving.address)).toMatchObject({ status: 302, location: LINK })
  },
)

test('on a Mac the link is told to osascript, and is no argument of any command', async () => {
  const osascript = recorder('osascript')
  expect(
    await openBrowser(
      { url: LINK, expiresAt: soon() },
      { platform: 'darwin', osascript: osascript.command },
    ),
  ).toBe('opened')
  expect(osascript.args().trim()).toBe('')
  expect(osascript.told()).toBe(`open location "${LINK}"\n`)

  const failing = recorder('osascript-failing', 1)
  await expect(
    openBrowser(
      { url: LINK, expiresAt: soon() },
      { platform: 'darwin', osascript: failing.command },
    ),
  ).rejects.toThrow(/could not open the browser/)
})

test('elsewhere the browser is started with the hand-off’s address, never the link', async () => {
  const opener = recorder('opener')
  const opening = openBrowser(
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
  expect(await opening).toBe('opened')
})

test('the plain address is opened as it is', async () => {
  const opener = recorder('opener-plain')
  const url = 'http://127.0.0.1:22945'
  expect(await openBrowser({ url }, { platform: 'linux', opener: opener.command })).toBe('opened')
  await vi.waitFor(() => expect(opener.args().trim()).toBe(url))
})

test('a browser that cannot be started is said, and one that fails leaves the link unclaimed', async () => {
  await expect(
    openBrowser(
      { url: LINK, expiresAt: soon() },
      { platform: 'linux', opener: join(root, 'no-such-opener') },
    ),
  ).rejects.toThrow(/no-such-opener: .*ENOENT/)

  const failing = recorder('opener-failing', 3)
  expect(
    await openBrowser(
      { url: LINK, expiresAt: soon() },
      { platform: 'linux', opener: failing.command },
    ),
  ).toBe('unclaimed')

  // A caller that goes on running is told at once, and is not kept waiting for a browser.
  const opener = recorder('opener-background')
  expect(
    await openBrowser(
      { url: LINK, expiresAt: soon() },
      { platform: 'linux', opener: opener.command, background: true },
    ),
  ).toBe('opened')
})
