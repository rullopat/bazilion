// Apps that sign in, from the command line: said signed out, signed in with a code, and renamed.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startTestServer, type TestServer } from './server-fixture.ts'

const FIXTURE = fileURLToPath(
  new URL('../../daemon/test/fixtures/mcp-sign-in.mjs', import.meta.url),
)
let server: TestServer
let dir: string
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'baz-mcp-sign-in-'))
  server = await startTestServer()
})
afterAll(async () => {
  await server.stop()
  rmSync(dir, { recursive: true, force: true })
})

async function add(name: string, way: string): Promise<string> {
  const mark = join(dir, `signed-in-${way}`)
  const run = ['--command', process.execPath, '--arg', FIXTURE, '--arg', way, '--arg', mark]
  const added = await server.cli(['mcp', 'add', name, ...run])
  expect(added.exitCode, added.stderr).toBe(0)
  return mark
}

test('a signed-out app is said so, and signed in with its page and code', async () => {
  const mark = await add('mail', 'code')
  expect((await server.cli(['mcp', 'list'])).stdout).toContain('not used yet')
  const out = await server.cli(['mcp', 'test', 'mail'])
  expect(out.exitCode).toBe(1)
  expect(out.stdout).toContain('sign in with `bazilion mcp sign-in mail`')
  expect((await server.cli(['mcp', 'list'])).stdout).toContain('signed out')
  expect((await server.cli(['attention', 'list'])).stdout).toContain('app_signed_out')

  // Signed in on the page while the command waits.
  const signing = server.cli(['mcp', 'sign-in', 'mail'])
  setTimeout(() => writeFileSync(mark, ''), 1_500)
  const signedIn = await signing
  expect(signedIn.stdout).toContain('Open https://login.example.com/device')
  expect(signedIn.stdout).toContain('enter the code K7PQ4RTM')
  expect(signedIn.stdout).toContain('mail is signed in as you@example.com')
  expect((await server.cli(['attention', 'list'])).stdout).not.toContain('app_signed_out')

  // Signed in to with another account: the one it has is not taken for the new one.
  const again = await server.cli(['mcp', 'sign-in', 'mail'])
  expect(again.stdout).toContain('enter the code K7PQ4RTM')
  expect(again.stdout).not.toContain('is signed in as')
})

test('an app that asks for an address takes it, then the owner’s word', async () => {
  const mark = await add('calendar', 'email')
  const begun = await server.cli(['mcp', 'sign-in', 'calendar', '--email', 'you@example.com'])
  expect(begun.stdout).toContain('Open https://accounts.example.com/auth?login=you@example.com')
  expect(begun.stdout).toContain('bazilion mcp sign-in calendar --done')
  writeFileSync(mark, '')
  const done = await server.cli(['mcp', 'sign-in', 'calendar', '--done'])
  expect(done.stdout).toContain('calendar is signed in')
})

test('a shorter name keeps the tools a long one drops', async () => {
  const long = 'a_name_that_is_much_too_long_for_its_tools'
  writeFileSync(await add(long, 'code'), '')
  const before = await server.cli(['mcp', 'test', long])
  expect(before.stdout).toContain('1 tool(s) Agents do not get')
  const renamed = await server.cli(['mcp', 'set', long, '--name', 'ms'])
  expect(renamed.exitCode, renamed.stderr).toBe(0)
  const after = await server.cli(['mcp', 'test', 'ms'])
  expect(after.stdout).toContain('connected — 4 tool(s)')
  expect(after.stdout).not.toContain('do not get')
})
