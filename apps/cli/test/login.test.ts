// `bazilion login` and the daemon both write auth.json. The daemon may replace the bootstrap
// token while login waits for the remote server's answer: what login read before the wait must
// not go back into the file (BAZ-115).

import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { makeHome, runCli, type TestHome } from './helpers.ts'

let h: TestHome
beforeEach(() => {
  h = makeHome()
})
afterEach(() => h.cleanup())

const authFile = () => join(h.home, 'auth.json')
const readAuth = () => JSON.parse(readFileSync(authFile(), 'utf8')) as Record<string, unknown>
const cli = (args: string[]) => runCli(args, h.home, { BAZILION_SERVER: '', BAZILION_TOKEN: '' })

test('a token replaced while login checks the remote is not put back', async () => {
  writeFileSync(authFile(), `${JSON.stringify({ token: 'the-old-token' })}\n`, { mode: 0o600 })
  // The remote server takes its time; meanwhile the local daemon replaces the token.
  const remote = createServer((_request, response) => {
    writeFileSync(authFile(), `${JSON.stringify({ token: 'the-new-token' })}\n`)
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ authenticated: true, publicOrigin: null }))
  })
  await new Promise<void>((resolve) => remote.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(remote.address() as AddressInfo).port}`
  try {
    const login = await cli(['login', '--server', url, '--token', 'a-device-token'])
    expect(login.stderr).toBe('')
    expect(login.exitCode).toBe(0)
    expect(readAuth()).toEqual({
      token: 'the-new-token',
      remote: { server: url, token: 'a-device-token' },
    })
    expect(readdirSync(h.home)).toEqual(['auth.json'])

    expect((await cli(['logout'])).stdout).toContain('forgot the remote')
    expect(readAuth()).toEqual({ token: 'the-new-token' })
    expect((await cli(['logout'])).stdout).toContain('nothing to forget')
  } finally {
    await new Promise((resolve) => remote.close(resolve))
  }
})

// Not on Windows: Windows does not resolve *.localhost names to this computer.
test.skipIf(process.platform === 'win32')(
  'a server with an address for other devices is logged in to at that address, or on its own computer',
  async () => {
    writeFileSync(authFile(), `${JSON.stringify({ token: 'the-token' })}\n`, { mode: 0o600 })
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({ authenticated: true, publicOrigin: 'https://bazilion.example.ts.net' }),
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    try {
      // On its own computer it keeps its own address.
      const here = await cli([
        'login',
        '--server',
        `http://127.0.0.1:${port}`,
        '--token',
        'a-token',
      ])
      expect(here.stderr).toBe('')
      expect(here.exitCode).toBe(0)
      // Any other name is not that Bazilion's address (this one resolves to this computer).
      const elsewhere = await cli([
        'login',
        '--server',
        `http://bazilion.localhost:${port}`,
        '--token',
        'a-token',
      ])
      expect(elsewhere.exitCode).not.toBe(0)
      expect(elsewhere.stderr).toContain(
        'not the address this Bazilion has for other devices (https://bazilion.example.ts.net)',
      )
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  },
)

test('an auth.json that is a link stays one', async () => {
  const elsewhere = mkdtempSync(join(tmpdir(), 'bazilion-login-dotfiles-'))
  try {
    const target = join(elsewhere, 'auth.json')
    writeFileSync(target, `${JSON.stringify({ token: 'the-token' })}\n`, { mode: 0o600 })
    symlinkSync(target, authFile())
    const login = await cli([
      'login',
      '--server',
      'https://bazilion.example.ts.net',
      '--token',
      'a-device-token',
      '--skip-verify',
    ])
    expect(login.exitCode).toBe(0)
    expect(lstatSync(authFile()).isSymbolicLink()).toBe(true)
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
      token: 'the-token',
      remote: { server: 'https://bazilion.example.ts.net', token: 'a-device-token' },
    })
  } finally {
    rmSync(elsewhere, { recursive: true, force: true })
  }
})
