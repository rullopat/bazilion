// Which daemon the CLI talks to. The daemon of its home says beside its pidfile which port it was
// started on (`daemon.port`), so the CLI finds it there on any port, without BAZILION_SERVER.

import { realpathSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { makeHome, runCli, type TestHome } from './helpers.ts'

let h: TestHome
beforeEach(() => {
  h = makeHome()
})
afterEach(() => h.cleanup())

test('the CLI talks to the daemon of its home on the port it says', async () => {
  const asked: string[] = []
  const daemon = createServer((request, response) => {
    asked.push(`${request.method} ${request.url} ${request.headers.authorization}`)
    response.writeHead(500, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'a stand-in' }))
  })
  await new Promise<void>((resolve) => daemon.listen(0, '127.0.0.1', resolve))
  try {
    const port = (daemon.address() as AddressInfo).port
    writeFileSync(join(h.home, 'auth.json'), `${JSON.stringify({ token: 'the-token' })}\n`)
    // This test's process stands for the daemon: the pidfile must name a live process.
    writeFileSync(join(h.home, 'daemon.pid'), `${process.pid}\n`)
    writeFileSync(join(h.home, 'daemon.port'), `${process.pid} ${port}\n`)
    await runCli(['agent', 'list'], h.home, { BAZILION_SERVER: '', BAZILION_TOKEN: '' })
    expect(asked).toContain('GET /api/agents Bearer the-token')
  } finally {
    await new Promise((resolve) => daemon.close(resolve))
  }
})

test('without a daemon of its home, the CLI says so and sends its token nowhere', async () => {
  const asked: string[] = []
  const standIn = createServer((request, response) => {
    asked.push(`${request.url} ${request.headers.authorization}`)
    response.end('{}')
  })
  await new Promise<void>((resolve) => standIn.listen(0, '127.0.0.1', resolve))
  try {
    const port = (standIn.address() as AddressInfo).port
    writeFileSync(join(h.home, 'auth.json'), `${JSON.stringify({ token: 'the-token' })}\n`)
    // What a daemon that died leaves: its files, naming a port another program now answers on.
    writeFileSync(join(h.home, 'daemon.pid'), '2147483646\n')
    writeFileSync(join(h.home, 'daemon.port'), `2147483646 ${port}\n`)
    const listed = await runCli(['agent', 'list'], h.home, {
      BAZILION_SERVER: '',
      BAZILION_TOKEN: '',
    })
    expect(listed.exitCode).not.toBe(0)
    expect(listed.stderr).toContain(`Bazilion is not running on ${realpathSync(h.home)}`)
    expect(asked).toEqual([])
  } finally {
    await new Promise((resolve) => standIn.close(resolve))
  }
})
