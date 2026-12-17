import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { parseVerdict, reviewCommand } from '../../src/lib/command-review.ts'
import { makeTestEnv } from '../core/helpers.ts'
import { ownerHome } from '../fixtures/owner-home.ts'
import { startMockServer } from '../runtime/mock-server.ts'

test('the review model answers in one line of JSON; anything else is passed on', () => {
  expect(parseVerdict('{"decision":"allow","reason":"A normal build step."}', 'm')).toEqual({
    decision: 'allow',
    reason: 'A normal build step.',
    model: 'm',
  })
  expect(
    parseVerdict('Sure! {"decision": "deny", "reason": "Deletes your home."} Hope that helps', 'm'),
  ).toMatchObject({ decision: 'deny', reason: 'Deletes your home.' })
  expect(parseVerdict('{"decision":"yes"}', 'm')).toMatchObject({ decision: 'ask' })
  expect(parseVerdict('I think it is fine', 'm')).toMatchObject({
    decision: 'ask',
    reason: 'The review model’s answer could not be read.',
  })
})

test('the review model is told the folder as the Agent’s commands name it', async () => {
  const env = makeTestEnv()
  ownerHome(env.home)
  let asked = ''
  const server = await startMockServer(async (request) => {
    if (request.method === 'GET') return Response.json({ data: [{ id: 'reviewer' }] })
    asked = await request.text()
    const said = { content: '{"decision":"allow","reason":"Its own folder."}' }
    return new Response(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: said, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    )
  })
  try {
    const verdict = await reviewCommand(
      {
        command: 'rm -r ~/teams/shop/old',
        risks: [],
        agentName: 'Dev',
        workspace: join(env.home, 'teams', 'shop'),
        sandbox: 'host',
      },
      {
        model: 'lmstudio:reviewer',
        db: env.db,
        authToken: 'token',
        env: { LMSTUDIO_URL: `${server.url}/v1` },
      },
    )
    expect(verdict).toMatchObject({ decision: 'allow', reason: 'Its own folder.' })
    expect(asked).toContain("Commands run on the owner's computer, in ~/teams/shop.")
    expect(asked).not.toContain(env.home)
  } finally {
    await server.stop()
    vi.unstubAllEnvs()
    env.cleanup()
  }
})

test('a review model that cannot be reached passes the command on', async () => {
  const env = makeTestEnv()
  try {
    const verdict = await reviewCommand(
      { command: 'rm -rf build', risks: [], agentName: 'Dev', workspace: '/w', sandbox: 'host' },
      {
        model: 'lmstudio:reviewer',
        db: env.db,
        authToken: 'token',
        env: { LMSTUDIO_URL: 'http://127.0.0.1:9/v1' },
      },
    )
    expect(verdict).toMatchObject({ decision: 'ask', model: 'lmstudio:reviewer' })
    expect(verdict.reason).toMatch(/could not answer/)
  } finally {
    env.cleanup()
  }
})
