// `bazilion token replace` (BAZ-115) against a real daemon: the old token ends, the CLI goes on
// with the one in auth.json, a saved secret still opens, and the next daemon starts on the pair.

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { restartTestServer, startTestServer, type TestServer } from './server-fixture.ts'

let server: TestServer

beforeAll(async () => {
  server = await startTestServer()
})
afterAll(async () => {
  await server.stop()
})

const authToken = () =>
  (JSON.parse(readFileSync(join(server.home, 'auth.json'), 'utf8')) as { token: string }).token
/** The CLI as it runs on the daemon's own computer: it reads the token from auth.json. */
const cli = (args: string[]) => server.cli(args, { BAZILION_TOKEN: '' })
const status = async (token: string) =>
  (await fetch(`${server.url}/api/tokens`, { headers: { authorization: `Bearer ${token}` } }))
    .status

test('token replace asks first, replaces the token, and the CLI goes on with the new one', async () => {
  const old = authToken()
  expect((await cli(['config', 'set', 'BRAVE_API_KEY', 'brave-secret-value'])).exitCode).toBe(0)

  // Not from a terminal: it does not guess the answer.
  const unasked = await cli(['token', 'replace'])
  expect(unasked.exitCode).toBe(2)
  expect(unasked.stderr).toContain('pass --yes')
  expect(authToken()).toBe(old)

  const replaced = await cli(['token', 'replace', '--yes'])
  expect(replaced.stderr).toBe('')
  expect(replaced.exitCode).toBe(0)
  const now = authToken()
  expect(now).not.toBe(old)
  expect(replaced.stdout).toContain(`the new one is in ${join(server.home, 'auth.json')}`)
  // The key set here, and the key of Bazilion's extension for Chrome, made at every start.
  expect(replaced.stdout).toContain('encrypted 2 saved secrets again with it')
  expect(replaced.stdout).not.toContain('browser session')
  // Neither token is printed.
  expect(replaced.stdout).not.toContain(old)
  expect(replaced.stdout).not.toContain(now)
  const kept = /kept at (\S+)/.exec(replaced.stdout)?.[1] ?? ''
  expect(JSON.parse(readFileSync(kept, 'utf8')).token).toBe(old)

  expect(await status(old)).toBe(401)
  expect(await status(now)).toBe(200)
  expect((await cli(['token', 'show-local'])).stdout.trim()).toBe(now)
  const list = await cli(['token', 'list', '--all'])
  expect(list.stdout.match(/bootstrap\s+active/g)).toHaveLength(1)
  expect(list.stdout.match(/bootstrap\s+revoked/g)).toHaveLength(1)
  // The secret opens with the new token.
  expect((await cli(['config', 'list'])).stdout).toMatch(/BRAVE_API_KEY.*brave-…/)

  // A daemon that starts on these files finds a pair, and the secret.
  await server.stop({ keepHome: true })
  server = await restartTestServer({ home: server.home, token: now })
  expect(await status(now)).toBe(200)
  expect(await status(old)).toBe(401)
  expect((await cli(['config', 'list'])).stdout).toMatch(/BRAVE_API_KEY.*brave-…/)
  expect(existsSync(kept)).toBe(true)
}, 60_000)
