// `bazilion conversation requests list`, `show` and `rm` (BAZ-120): the requests to the model of a
// conversation, as Developer tools recorded them.

import { existsSync } from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { spawnAgent } from '../../daemon/src/core/agent/spawn.ts'
import { openDb } from '../../daemon/src/core/db/client.ts'
import { resolvePaths } from '../../daemon/src/core/paths.ts'
import { createProfile } from '../../daemon/src/core/profile/create.ts'
import {
  appendRequestLine,
  makePrivateDir,
  requestsDir,
  storeBody,
} from '../../daemon/src/runtime/pi/request-store.ts'
import { startTestServer, type TestServer } from './server-fixture.ts'

let server: TestServer
beforeAll(async () => {
  server = await startTestServer()
})
afterAll(() => server?.stop())

const picture = Buffer.from('a picture').toString('base64')

const tool = (description: string) => ({
  name: 'schedule_add',
  description,
  input_schema: { type: 'object' },
})

/** Three requests: the first, one that adds to it, one whose tool changed. */
function record(dir: string): void {
  makePrivateDir(dir)
  const known = new Set<string>()
  const bodies = [
    { description: 'Add a schedule.', messages: ['hello'] },
    { description: 'Add a schedule.', messages: ['hello', 'hi', 'go on'] },
    { description: 'Add a schedule. It is 10:02.', messages: ['hello', 'hi', 'go on', 'ok'] },
  ]
  for (const [index, { description, messages }] of bodies.entries()) {
    const n = index + 1
    appendRequestLine(dir, {
      event: 'sent',
      n,
      at: Date.parse('2026-12-04T10:00:00Z') + n * 1000,
      provider: 'anthropic',
      model: 'claude-test',
      api: 'anthropic-messages',
      body: storeBody(
        dir,
        {
          model: 'claude-test',
          system: 'You are an Agent.',
          tools: [tool(description)],
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'image',
                  source: { type: 'base64', media_type: 'image/png', data: picture },
                },
              ],
            },
            ...messages.map((text, at) => ({ role: at % 2 ? 'user' : 'assistant', content: text })),
          ],
        },
        known,
      ),
    })
    if (n < 3)
      appendRequestLine(dir, {
        event: 'answered',
        n,
        at: Date.parse('2026-12-04T10:00:00Z') + n * 1000 + 2_500,
        firstTokenMs: 800,
        usage: {
          input: 100,
          output: 20,
          cacheRead: n === 1 ? 0 : 900,
          cacheWrite: n === 1 ? 900 : 0,
        },
        stopReason: 'stop',
        error: null,
        status: 200,
      })
  }
}

test('the CLI lists, reads and deletes the requests of a conversation', async () => {
  const paths = resolvePaths(server.home)
  const db = openDb(paths.db)
  let agentId: string
  try {
    createProfile(db, paths, { id: 'requests-test', defaultModel: 'lmstudio:test' })
    agentId = spawnAgent(db, paths, { profileId: 'requests-test', teamId: 'default' }).id
  } finally {
    db.close()
  }
  const created = await server.cli(['conversation', 'new', agentId, '--json'])
  expect(created.exitCode, created.stderr).toBe(0)
  const conversationId = (JSON.parse(created.stdout) as { id: string }).id

  // Nothing yet, and recording is off: the command says how to turn it on.
  const empty = await server.cli(['conversation', 'requests', 'list', agentId, conversationId])
  expect(empty.exitCode, empty.stderr).toBe(0)
  expect(empty.stdout).toContain('Developer tools are off')
  expect(empty.stdout).toContain('bazilion config set BAZILION_RECORD_REQUESTS true')

  const dir = requestsDir(paths.agentDir(agentId), conversationId)
  record(dir)
  const listed = await server.cli(['conversation', 'requests', 'list', agentId, conversationId])
  expect(listed.exitCode, listed.stderr).toBe(0)
  const lines = listed.stdout.trimEnd().split('\n')
  expect(lines[0]).toMatch(/^n\s+time\s+model\s+prompt\s+output\s+duration\s+start$/)
  expect(lines[1]).toMatch(
    /^1\s+2026-12-04 10:00:01\s+claude-test\s+1,000 \(0% cached\)\s+20\s+2\.5 s\s+first$/,
  )
  expect(lines[2]).toMatch(/1,000 \(90% cached\)\s+20\s+2\.5 s\s+same start$/)
  expect(lines[3]).toMatch(/no answer\s+changed at tools › schedule_add › description$/)
  expect(lines[4]).toBe('Developer tools are off: no new requests are recorded.')

  const json = await server.cli([
    'conversation',
    'requests',
    'list',
    agentId,
    conversationId,
    '--json',
  ])
  expect(JSON.parse(json.stdout)).toMatchObject({
    recording: false,
    requests: [{ n: 1 }, { n: 2 }, { n: 3, reply: null }],
  })

  const show = (...rest: string[]) =>
    server.cli(['conversation', 'requests', 'show', agentId, conversationId, ...rest])
  const one = await show('3')
  expect(one.exitCode, one.stderr).toBe(0)
  expect(one.stdout).toContain('Request 3')
  expect(one.stdout).toContain('none: the turn ended before it came')
  expect(one.stdout).toMatch(
    /start\s+changed at tools › schedule_add › description \(\d+% of the prompt before it\)/,
  )
  expect(one.stdout).toMatch(/tools · 1 · [\d,]+ chars\n\s+changed\s+[\d,]+\s+schedule_add/)
  expect(one.stdout).toMatch(/messages · 5 · [\d,]+ chars/)
  expect(one.stdout).toMatch(/added\s+[\d,]+\s+5 · user/)
  expect(one.stdout).toContain(
    'Before, at tools › schedule_add › description:\n"Add a schedule."\n\nNow:\n"Add a schedule. It is 10:02."',
  )
  const answered = await show('2')
  expect(answered.stdout).toMatch(
    /answer\s+200 · stop · first token after 0\.8 s · ended after 2\.5 s/,
  )
  expect(answered.stdout).toContain('1,000 in the prompt, 900 read from the cache')

  const whole = await show('1', '--json')
  expect(JSON.parse(whole.stdout).payload.messages[0].content[0].source.data).toBe(
    '[image/png, 9 bytes, left out]',
  )
  const body = await show('1', '--body')
  expect(JSON.parse(body.stdout).messages[0].content[0].source.data).toBe(picture)
  // The body is JSON already: asking for both is a mistake, said as one.
  const both = await show('1', '--body', '--json')
  expect(both.exitCode).toBe(2)
  expect(both.stderr).toContain('--body prints JSON already')

  const missing = await show('9')
  expect(missing.exitCode).toBe(1)
  expect(missing.stderr).toContain('Request not found')
  const invalid = await show('one')
  expect(invalid.exitCode).toBe(2)

  // Deleting asks first: without a terminal to ask, it wants --yes.
  const unasked = await server.cli(['conversation', 'requests', 'rm', agentId, conversationId])
  expect(unasked.exitCode).toBe(2)
  expect(existsSync(dir)).toBe(true)
  const deleted = await server.cli([
    'conversation',
    'requests',
    'rm',
    agentId,
    conversationId,
    '--yes',
  ])
  expect(deleted.exitCode, deleted.stderr).toBe(0)
  expect(deleted.stdout).toContain('Deleted 3 recorded requests.')
  expect(existsSync(dir)).toBe(false)

  const on = await server.cli(['config', 'set', 'BAZILION_RECORD_REQUESTS', 'true'])
  expect(on.exitCode, on.stderr).toBe(0)
  const waiting = await server.cli(['conversation', 'requests', 'list', agentId, conversationId])
  expect(waiting.stdout).toContain('No requests are recorded for this conversation yet')
})
