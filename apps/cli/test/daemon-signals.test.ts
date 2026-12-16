// The terminal that runs Bazilion closes: the daemon stops as cleanly as for SIGTERM, and leaves
// no pidfile that a later start would have to judge.
import { existsSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { DAEMON_PID_FILE } from '../../daemon/src/lib/daemon-liveness.ts'
import { startTestServer } from './server-fixture.ts'

// Windows has no SIGHUP to send: its console's close is what Node raises as one.
test.skipIf(process.platform === 'win32')(
  'a daemon whose terminal hangs up stops cleanly and releases its home',
  async () => {
    const server = await startTestServer()
    expect(existsSync(join(server.home, DAEMON_PID_FILE))).toBe(true)
    await server.stop({ keepHome: true, signal: 'SIGHUP' })
    expect(existsSync(join(server.home, DAEMON_PID_FILE))).toBe(false)
    rmSync(server.home, { recursive: true, force: true })
  },
)

// Bazilion's extension in Chrome connects again within a second of being let go, and answers
// nothing a stopping daemon needs: a connection on its path that stays open must not keep the
// daemon from ending (0.75.1 waited for it forever, and an update with it).
test('a daemon stops cleanly while a connection on the extension path stays open', async () => {
  const server = await startTestServer()
  const { hostname, port } = new URL(server.url)
  const socket = connect(Number(port), hostname)
  socket.on('error', () => {})
  const upgraded = new Promise<string>((resolve) =>
    socket.once('data', (data) => resolve(String(data))),
  )
  socket.write(
    [
      'GET /chrome-extension HTTP/1.1',
      `Host: ${hostname}:${port}`,
      'Origin: chrome-extension://standin',
      'Connection: Upgrade',
      'Upgrade: websocket',
      'Sec-WebSocket-Version: 13',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      '',
      '',
    ].join('\r\n'),
  )
  // It is let in, then says nothing and answers nothing, not even the daemon's goodbye.
  expect(await upgraded).toMatch(/^HTTP\/1\.1 101 /)
  await server.stop({ keepHome: true })
  // The fixture kills a daemon that has not ended within seconds, which leaves its pidfile.
  expect(existsSync(join(server.home, DAEMON_PID_FILE))).toBe(false)
  socket.destroy()
  rmSync(server.home, { recursive: true, force: true })
})
