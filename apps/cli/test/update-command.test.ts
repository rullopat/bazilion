// `bazilion update` against a real daemon and a stand-in registry: what it says about a newer
// release, and that it leaves an install that cannot replace itself alone. The update itself is
// carried out in the installer's run in CI (scripts/install-check.sh).

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { UpdateStatus } from '@bazilion/api-types'
import { afterAll, beforeAll, expect, test } from 'vitest'
import pkg from '../package.json' with { type: 'json' }
import { startTestServer, type TestServer } from './server-fixture.ts'

const [major = 0, minor = 0, patch = 0] = pkg.version.split('.').map(Number)
const NEWER = `${major}.${minor}.${patch + 1}`

let latest = pkg.version
/** The Node.js the latest release asks for. */
let node = '^26.12.1'
let registry: Server
let server: TestServer
beforeAll(async () => {
  registry = createServer((request, response) => {
    if (request.url !== '/bazilion/latest') {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ version: latest, engines: { node } }))
  })
  await new Promise<void>((resolve) => registry.listen(0, '127.0.0.1', resolve))
  server = await startTestServer({
    BAZILION_SCHEDULER: 'off',
    BAZILION_BROWSER_ENABLED: 'false',
    BAZILION_UPDATE_CHECK: undefined,
    BAZILION_UPDATER: undefined,
    npm_config_registry: `http://127.0.0.1:${(registry.address() as AddressInfo).port}`,
  })
})
afterAll(async () => {
  await server?.stop()
  await new Promise((resolve) => registry?.close(resolve))
})

test('it says when the release that runs is the newest', async () => {
  latest = pkg.version
  for (const args of [['update', '--check'], ['update'], ['update', '--yes']]) {
    const result = await server.cli(args)
    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim()).toBe(`Bazilion ${pkg.version} is the newest release.`)
  }
})

test('it says which release is out, and how this install is updated', async () => {
  latest = NEWER
  const checked = await server.cli(['update', '--check'])
  expect(checked.exitCode).toBe(0)
  expect(checked.stdout).toContain(`Bazilion ${NEWER} is out; this is ${pkg.version}.`)
  expect(checked.stdout).toContain("What's new: https://bazilion.com/docs/whats-new/")
  // This daemon was started by the test, not by `bazilion dashboard`.
  expect(checked.stdout).toContain('was not started by `bazilion dashboard`')
  expect(checked.stdout).not.toContain('Update with:  bazilion update')

  const refused = await server.cli(['update', '--yes'])
  expect(refused.exitCode).toBe(1)
  expect(refused.stderr).toContain('This install cannot update itself.')
  expect(refused.stderr).toContain('was not started by `bazilion dashboard`')

  const json = await server.cli(['update', '--check', '--json'])
  const status = JSON.parse(json.stdout) as UpdateStatus
  expect(status).toMatchObject({
    current: pkg.version,
    latest: NEWER,
    available: true,
    phase: 'idle',
    updater: { inPlace: false },
  })
})

test('a release that needs another Node.js is said before how to update', async () => {
  latest = NEWER
  node = '^99.0.0'
  try {
    const checked = await server.cli(['update', '--check'])
    expect(checked.exitCode).toBe(0)
    expect(checked.stdout).toContain(
      `Bazilion ${NEWER} needs Node.js ^99.0.0, which this install does not have.`,
    )
    expect(checked.stdout).not.toContain('Update with:  bazilion update')
    const refused = await server.cli(['update', '--yes'])
    expect(refused.exitCode).toBe(1)
    expect(refused.stderr).toContain(`Bazilion ${NEWER} needs Node.js ^99.0.0`)
  } finally {
    node = '^26.12.1'
    await server.cli(['update', '--check'])
  }
})

test('nothing waits, so there is nothing to give up; and the look is a setting', async () => {
  const cancelled = await server.cli(['update', '--cancel'])
  expect(cancelled.exitCode).toBe(0)
  expect(cancelled.stdout.trim()).toBe('no update was waiting')

  const listed = await server.cli(['config', 'list'])
  expect(listed.stdout).toMatch(/updates\s+BAZILION_UPDATE_CHECK\s+config\s+true \(default\)/)
  expect((await server.cli(['config', 'set', 'BAZILION_UPDATE_CHECK', 'false'])).exitCode).toBe(0)
  const status = JSON.parse(
    (await server.cli(['update', '--check', '--json'])).stdout,
  ) as UpdateStatus
  expect(status.checks).toBe(false)
  // Asked by hand, the registry was asked all the same.
  expect(status.latest).toBe(latest)
})

test('a registry that cannot be asked is said', async () => {
  await new Promise((resolve) => registry.close(resolve))
  const result = await server.cli(['update', '--check'])
  // What the last look found is still known: the newer release is still said.
  expect(result.stdout).toContain(`Bazilion ${NEWER} is out`)
})
