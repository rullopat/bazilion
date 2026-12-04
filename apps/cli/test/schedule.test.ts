import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { type MockLlm, startLmStudioMock } from './fixtures/mock-lmstudio.ts'
import { extractAgentId } from './helpers.ts'
import { startTestServer, type TestServer } from './server-fixture.ts'

let mock: MockLlm
let server: TestServer

beforeAll(async () => {
  mock = await startLmStudioMock()
  server = await startTestServer({
    LMSTUDIO_URL: mock.url,
    BAZILION_BASH_SANDBOX: 'off',
    // Drive the scheduler fast so the test doesn't wait 5s per tick.
    BAZILION_SCHEDULER_TICK_MS: '200',
  })
})
afterAll(async () => {
  await server.stop()
  await mock.stop()
})
// Reset order matters: wipe DB (kills any active triggers) *before* zeroing
// the mock's call counter, so a tick mid-reset can't increment `calls` after
// we've cleared it. The scheduler has nothing to fire after the DB wipe.
beforeEach(() => {
  server.reset()
  mock.reset()
  // The scheduler may fire more turns than a test expects; answer every one of them.
  mock.setFallback({ choices: [{ message: { role: 'assistant', content: 'default-pong' } }] })
})

async function spawnAgent(): Promise<string> {
  await server.cli(['agent-template', 'create', 'p', '--model', 'lmstudio:test-model'])
  const r = await server.cli(['agent', 'spawn', '--template', 'p'])
  return extractAgentId(r.stdout)
}

test('schedule add/list round-trip', async () => {
  const agentId = await spawnAgent()
  const add = await server.cli([
    'schedule',
    'add',
    agentId,
    '--every',
    '60',
    '--message',
    'tick',
    '--disabled',
  ])
  expect(add.exitCode).toBe(0)
  expect(add.stdout).toMatch(/every 60s\tdisabled/)

  const list = await server.cli(['schedule', 'list', agentId])
  expect(list.exitCode).toBe(0)
  expect(list.stdout).toMatch(/every 60s/)
  expect(list.stdout).toMatch(/last: \(never\)/)
})

test('schedule enable/disable toggles state', async () => {
  const agentId = await spawnAgent()
  const add = await server.cli([
    'schedule',
    'add',
    agentId,
    '--every',
    '60',
    '--message',
    'tick',
    '--disabled',
  ])
  const [id] = add.stdout.trim().split('\t') as [string]
  expect(id).toBeTruthy()

  await server.cli(['schedule', 'enable', id])
  let list = await server.cli(['schedule', 'list', agentId])
  expect(list.stdout).toMatch(/enabled/)

  await server.cli(['schedule', 'disable', id])
  list = await server.cli(['schedule', 'list', agentId])
  expect(list.stdout).toMatch(/disabled/)
})

test('schedule notify says whether a run is told to your devices, and changes it', async () => {
  const agentId = await spawnAgent()
  const add = await server.cli([
    'schedule',
    'add',
    agentId,
    '--cron',
    '30 9 * * *',
    '--message',
    'scan',
  ])
  const [id] = add.stdout.trim().split('\t') as [string]
  const quiet = await server.cli([
    'schedule',
    'add',
    agentId,
    '--cron',
    '0 10 * * *',
    '--message',
    'poll',
    '--no-notify',
  ])
  const [quietId] = quiet.stdout.trim().split('\t') as [string]

  expect((await server.cli(['schedule', 'notify', id])).stdout).toContain(
    `schedule ${id} notifies your devices when each run ends`,
  )
  expect((await server.cli(['schedule', 'notify', quietId])).stdout).toContain(
    `schedule ${quietId} is quiet`,
  )
  const list = await server.cli(['schedule', 'list', agentId])
  expect(list.stdout).toMatch(new RegExp(`${id}.*notifies`))
  expect(list.stdout).toMatch(new RegExp(`${quietId}.*quiet`))

  expect((await server.cli(['schedule', 'notify', id, 'off'])).stdout).toContain('is quiet')
  expect((await server.cli(['schedule', 'notify', quietId, 'on'])).stdout).toContain('notifies')
  const wrong = await server.cli(['schedule', 'notify', id, 'maybe'])
  expect(wrong.exitCode).not.toBe(0)
  expect(wrong.stderr).toContain('say on or off')
})

test('schedule rm deletes the schedule', async () => {
  const agentId = await spawnAgent()
  const add = await server.cli([
    'schedule',
    'add',
    agentId,
    '--every',
    '60',
    '--message',
    'tick',
    '--disabled',
  ])
  const [id] = add.stdout.trim().split('\t') as [string]
  await server.cli(['schedule', 'rm', id, '--yes'])
  const list = await server.cli(['schedule', 'list', agentId])
  expect(list.stdout).toContain('(no schedules)')
})

test('an interval schedule runs its Agent turn on the host when the sandbox is off', async () => {
  const agentId = await spawnAgent()

  // intervalSec=1 → first fire happens ~1s after creation, scheduler ticks every 200ms.
  const add = await server.cli([
    'schedule',
    'add',
    agentId,
    '--every',
    '1',
    '--message',
    'hello from cron',
  ])
  expect(add.exitCode).toBe(0)
  const [triggerId] = add.stdout.trim().split('\t') as [string]

  // Wait up to 15s for `last_fired_at` to flip from never to a timestamp —
  // the scheduler bumps it before it kicks the worker.
  let fired = false
  for (let i = 0; i < 150; i++) {
    const list = await server.cli(['schedule', 'list', agentId])
    if (!/last: \(never\)/.test(list.stdout)) {
      fired = true
      break
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  expect(fired).toBe(true)
  // Unattended turns follow BAZILION_BASH_SANDBOX like chat: no Docker is needed when it is off.
  let history = await server.cli(['schedule', 'history', triggerId])
  for (let i = 0; i < 150 && !history.stdout.includes('succeeded'); i++) {
    await new Promise((r) => setTimeout(r, 100))
    history = await server.cli(['schedule', 'history', triggerId])
  }
  expect(history.exitCode).toBe(0)
  expect(history.stdout).toContain('succeeded')
  expect(mock.callCount()).toBeGreaterThan(0)
})

test('a cron schedule with an invalid expression is rejected', async () => {
  const agentId = await spawnAgent()
  const r = await server.cli([
    'schedule',
    'add',
    agentId,
    '--cron',
    'not-a-cron',
    '--message',
    'nope',
  ])
  expect(r.exitCode).not.toBe(0)
  expect(r.stderr + r.stdout).toMatch(/invalid cron/i)
})

test('schedule add rejects both --every and --cron', async () => {
  const agentId = await spawnAgent()
  const r = await server.cli([
    'schedule',
    'add',
    agentId,
    '--every',
    '60',
    '--cron',
    '* * * * *',
    '--message',
    'hi',
  ])
  expect(r.exitCode).not.toBe(0)
  expect(r.stderr + r.stdout).toMatch(/only one of --every, --cron and --at/)
})

test('a one-time schedule, changed with schedule edit, shows who set it', async () => {
  const agentId = await spawnAgent()
  const add = await server.cli([
    'schedule',
    'add',
    agentId,
    '--at',
    '2099-01-02 09:30',
    '--message',
    'renew the domain',
  ])
  expect(add.exitCode, add.stderr).toBe(0)
  expect(add.stdout).toMatch(/once 2099-01-02 09:30\tenabled/)
  const [id] = add.stdout.trim().split('\t') as [string]

  const edit = await server.cli([
    'schedule',
    'edit',
    id,
    '--cron',
    '0 9 * * 1-5',
    '--message',
    'weekday check',
  ])
  expect(edit.exitCode, edit.stderr).toBe(0)
  expect(edit.stdout).toMatch(/cron "0 9 \* \* 1-5"/)
  const list = await server.cli(['schedule', 'list', agentId])
  expect(list.stdout).toMatch(/set by you/)
  expect(list.stdout).toContain('"weekday check"')

  const past = await server.cli(['schedule', 'edit', id, '--at', '2001-01-01 09:00'])
  expect(past.exitCode).not.toBe(0)
  expect(past.stderr + past.stdout).toMatch(/runAt is in the past/)
  const nothing = await server.cli(['schedule', 'edit', id])
  expect(nothing.exitCode).not.toBe(0)
  expect(nothing.stderr + nothing.stdout).toMatch(/give a new --message/)
})
