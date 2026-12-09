// BAZ-140 from the command line: an Agent saved as a template, a template's schedules, and a Team
// saved with a new Agent template only for the Agents it names.

import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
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
    // No schedule runs while the test looks at them.
    BAZILION_SCHEDULER: 'off',
  })
})
afterAll(async () => {
  await server.stop()
  await mock.stop()
})
beforeEach(() => {
  server.reset()
  mock.reset()
})

async function ok(args: string[]): Promise<string> {
  const result = await server.cli(args)
  expect(result.exitCode, `${args.join(' ')}\n${result.stderr}`).toBe(0)
  return result.stdout
}

async function spawn(name: string): Promise<string> {
  return extractAgentId(await ok(['agent', 'spawn', '--template', 'p', '--name', name]))
}

/** A time a day from now, as `--at` takes it. */
function tomorrow(): string {
  const date = new Date(Date.now() + 86_400_000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} 09:00`
}

test('an Agent saved as a template takes its reasoning, fallback and repeating schedules', async () => {
  await ok(['agent-template', 'create', 'p', '--model', 'lmstudio:test-model'])
  const markus = await spawn('Markus')
  await ok(['agent', 'edit', markus, '--reasoning', 'high', '--fallback-model', 'off'])
  await ok([
    'schedule',
    'add',
    markus,
    '--cron',
    '0 9 * * 1-5',
    '--message',
    'Morning check',
    '--no-notify',
  ])
  await ok(['schedule', 'add', markus, '--at', tomorrow(), '--message', 'Once'])
  // One it set for itself, as its schedule tools do.
  await ok(['schedule', 'add', markus, '--every', '600', '--message', 'Look again'])
  const db = new DatabaseSync(join(server.home, 'bazilion.db'), { timeout: 5_000 })
  try {
    db.exec(
      "BEGIN IMMEDIATE; UPDATE agent_triggers SET set_by = 'agent' WHERE message = 'Look again'; COMMIT",
    )
  } finally {
    db.close()
  }

  const saved = await ok(['agent-template', 'save', markus, 'seller', '--name', 'Seller'])
  expect(saved).toContain('saved Markus as Agent template seller')
  expect(saved).toContain(
    'left out 1 schedule(s) Markus set for itself: add one with `bazilion agent-template schedule add seller`',
  )
  expect(saved).toContain("left out 1 one-time schedule(s): a template's schedules repeat")

  const shown = await ok(['agent-template', 'show', 'seller'])
  expect(shown).toMatch(/name:\s+Seller/)
  expect(shown).toMatch(/fallback model: off/)
  expect(shown).toMatch(/reasoning:\s+high/)
  expect(shown).toMatch(/bootstrap: no/)
  expect(shown).toContain('schedules: cron "0 9 * * 1-5"')

  // An Agent spawned from it starts with the schedule, quiet as it was.
  const nina = extractAgentId(
    await ok(['agent', 'spawn', '--template', 'seller', '--name', 'Nina']),
  )
  expect(await ok(['schedule', 'list', nina])).toMatch(/cron "0 9 \* \* 1-5"\s+set by you\s+quiet/)

  // Without its schedules, and with the built-in BOOTSTRAP.md.
  await ok(['agent-template', 'save', markus, 'bare', '--no-schedules', '--bootstrap'])
  const bare = await ok(['agent-template', 'show', 'bare'])
  expect(bare).toMatch(/name:\s+Markus/)
  expect(bare).toMatch(/bootstrap: yes/)
  expect(bare).toContain('schedules: (none)')
})

test("a template's schedules are added, changed, paused and deleted, and none is one-time", async () => {
  await ok([
    'agent-template',
    'create',
    'p',
    '--model',
    'lmstudio:test-model',
    '--reasoning',
    'low',
  ])
  expect(await ok(['agent-template', 'show', 'p'])).toMatch(/reasoning:\s+low/)
  const added = await ok([
    'agent-template',
    'schedule',
    'add',
    'p',
    '--every',
    '900',
    '--message',
    'Inbox',
  ])
  expect(added).toMatch(/every 900s\tenabled/)
  const id = added.split('\t')[0] as string

  expect(await ok(['agent-template', 'schedule', 'edit', id, '--cron', '30 8 * * *'])).toMatch(
    /cron "30 8 \* \* \*"/,
  )
  await ok(['agent-template', 'schedule', 'disable', id])
  expect(await ok(['agent-template', 'schedule', 'notify', id, 'off'])).toContain('is quiet')
  expect(await ok(['agent-template', 'schedule', 'notify', id])).toContain('is quiet')
  expect(await ok(['agent-template', 'schedule', 'list', 'p'])).toMatch(
    new RegExp(`${id}\\s+disabled\\s+cron "30 8 \\* \\* \\*"\\s+quiet\\s+"Inbox"`),
  )

  const once = await server.cli([
    'agent-template',
    'schedule',
    'add',
    'p',
    '--at',
    tomorrow(),
    '--message',
    'x',
  ])
  expect(once.exitCode).not.toBe(0)
  expect(once.stderr).toContain('has no --at flag')

  await ok(['agent-template', 'schedule', 'rm', id, '--yes'])
  expect(await ok(['agent-template', 'schedule', 'list', 'p'])).toContain('(no schedules)')
})

test('a Team saved as a template makes a new Agent template only for the Agents it names', async () => {
  await ok(['agent-template', 'create', 'p', '--model', 'lmstudio:test-model'])
  await spawn('Lead')
  await spawn('Helper')

  const stranger = await server.cli(['team-template', 'save', 'default', 'desk', '--new', 'Nobody'])
  expect(stranger.exitCode).not.toBe(0)
  expect(stranger.stderr).toContain('--new: Nobody is not Agent of default')

  // As it is: nothing new is made.
  const plain = await ok(['team-template', 'save', 'default', 'plain'])
  expect(plain).toMatch(/Lead\tfrom Agent template p\n/)
  expect(plain).toMatch(/Helper\tfrom Agent template p\n/)
  expect(await ok(['agent-template', 'list'])).not.toContain('plain-')

  const saved = await ok([
    'team-template',
    'save',
    'default',
    'desk',
    '--new',
    'lead,Helper=desk-helper',
  ])
  expect(saved).toContain('saved Team default as template desk (2 slots)')
  expect(saved).toMatch(/Lead\tnew Agent template desk-lead\n/)
  expect(saved).toMatch(/Helper\tnew Agent template desk-helper\n/)
  expect(await ok(['agent-template', 'show', 'desk-lead'])).toMatch(/name:\s+Lead/)
  expect(await ok(['agent-template', 'show', 'desk-helper'])).toMatch(/bootstrap: no/)
})
