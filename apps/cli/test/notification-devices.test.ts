// `bazilion notification devices|remove-device|test`: the devices notified while Bazilion is
// closed, from a terminal. A device subscribes from its own browser, so the test puts one there.
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { openDb, resolvePaths, webSessionRepo, webTokenRepo } from '../../daemon/src/core/index.ts'
import * as subscriptions from '../../daemon/src/core/repos/pushSubscriptions.ts'
import { makeDevice } from '../../daemon/test/lib/push-device.ts'
import { startTestServer, type TestServer } from './server-fixture.ts'

let server: TestServer

beforeAll(async () => {
  server = await startTestServer()
})

afterAll(async () => {
  await server.stop()
})
beforeEach(() => server.reset())

/** A browser that signed in and asked for notifications, at an address nothing answers at. */
function addDevice(label: string): string {
  const db = openDb(resolvePaths(server.home).db)
  try {
    const token = webTokenRepo.findActiveByToken(db, server.token)
    if (!token) throw new Error('no bootstrap token')
    const session = webSessionRepo.create(db, token.id)
    const device = makeDevice('https://127.0.0.1/push')
    return subscriptions.save(db, {
      ...device.keys,
      endpoint: device.endpoint,
      sessionId: session.session.id,
      label,
    }).id
  } finally {
    db.close()
  }
}

test('no device yet: the list says how one is added, and a test reaches none', async () => {
  const listed = await server.cli(['notification', 'device', 'list'])
  expect(listed.exitCode).toBe(0)
  expect(listed.stdout).toMatch(/no device is notified/)
  const tested = await server.cli(['notification', 'test'])
  expect(tested.exitCode).toBe(1)
  expect(tested.stdout).toMatch(/sent to 0 devices/)
})

test('a device is listed with what its browser called it, tested and removed', async () => {
  // A label is a text from outside: what would drive the terminal is shown, not sent.
  const id = addDevice('Chrome on \u001b[31mAndroid')
  const listed = await server.cli(['notification', 'device', 'list'])
  expect(listed.exitCode).toBe(0)
  expect(listed.stdout).toContain(id)
  expect(listed.stdout).toMatch(/Chrome on .*Android/)
  expect(listed.stdout).not.toContain('\u001b')
  expect(listed.stdout).toMatch(/last notified never/)

  const json = await server.cli(['notification', 'device', 'list', '--json'])
  expect(JSON.parse(json.stdout)).toMatchObject([{ id, current: false, lastSentAt: null }])
  // Nothing a device is sent with leaves the daemon.
  expect(json.stdout).not.toMatch(/127\.0\.0\.1|p256dh/)

  // Its address is on this computer, which a push service never is: the daemon does not send.
  const tested = await server.cli(['notification', 'test', '--device', id])
  expect(tested.exitCode).toBe(1)
  expect(tested.stdout).toMatch(/not reached: Chrome on .*Android/)
  expect((await server.cli(['notification', 'device', 'list'])).stdout).toMatch(/not reached: /)

  const removed = await server.cli(['notification', 'device', 'rm', id])
  expect(removed.exitCode).toBe(0)
  expect((await server.cli(['notification', 'device', 'list'])).stdout).toMatch(
    /no device is notified/,
  )
  const again = await server.cli(['notification', 'device', 'rm', id])
  expect(again.exitCode).not.toBe(0)
  expect(again.stderr).toMatch(/no such device/)
  const unknown = await server.cli(['notification', 'test', '--device', 'nope'])
  expect(unknown.exitCode).not.toBe(0)
  expect(unknown.stderr).toMatch(/no such device/)
})
