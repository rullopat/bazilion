// Which daemon the CLI talks to. The daemon of its home says beside its pidfile which port it was
// started on (`daemon.port`), so the CLI finds it there on any port, without BAZILION_SERVER.

import { writeFileSync } from 'node:fs'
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
