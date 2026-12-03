// The terminal that runs Bazilion closes: the daemon stops as cleanly as for SIGTERM, and leaves
// no pidfile that a later start would have to judge.
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { DAEMON_PID_FILE } from '../../daemon/src/lib/daemon-liveness.ts'
import { startTestServer } from './server-fixture.ts'

test('a daemon whose terminal hangs up stops cleanly and releases its home', async () => {
  const server = await startTestServer()
  expect(existsSync(join(server.home, DAEMON_PID_FILE))).toBe(true)
  await server.stop({ keepHome: true, signal: 'SIGHUP' })
  expect(existsSync(join(server.home, DAEMON_PID_FILE))).toBe(false)
  rmSync(server.home, { recursive: true, force: true })
})
