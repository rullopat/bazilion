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

/** A stand-in model server that answers every review with `said`, and counts what it was asked. */
async function reviewer(said: string) {
  const asked: string[] = []
  const server = await startMockServer(async (request) => {
    if (request.method === 'GET') return Response.json({ data: [{ id: 'reviewer' }] })
    asked.push(await request.text())
    return new Response(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: said }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    )
  })
  return { server, asked }
}

const COMMAND = {
  command: 'rm -rf build',
  risks: [],
  agentName: 'Dev',
  workspace: '/w',
  sandbox: 'host',
} as const

test('the fallback answers when the review model cannot be reached, and is not asked when it can', async () => {
  const env = makeTestEnv()
  const first = await reviewer('{"decision":"deny","reason":"The first says no."}')
  const second = await reviewer('{"decision":"allow","reason":"A build folder."}')
  const options = { db: env.db, authToken: 'token', fallback: 'ollama:second' }
  try {
    // The review model answers: its verdict stands, and the fallback is left alone.
    expect(
      await reviewCommand(COMMAND, {
        ...options,
        model: 'lmstudio:reviewer',
        env: { LMSTUDIO_URL: `${first.server.url}/v1`, OLLAMA_URL: `${second.server.url}/v1` },
      }),
    ).toEqual({ decision: 'deny', reason: 'The first says no.', model: 'lmstudio:reviewer' })
    expect(second.asked).toEqual([])

    // It cannot be reached: the fallback's verdict, under the fallback's name.
    expect(
      await reviewCommand(COMMAND, {
        ...options,
        model: 'lmstudio:reviewer',
        env: { LMSTUDIO_URL: 'http://127.0.0.1:9/v1', OLLAMA_URL: `${second.server.url}/v1` },
      }),
    ).toEqual({ decision: 'allow', reason: 'A build folder.', model: 'ollama:second' })
    expect(second.asked).toHaveLength(1)
  } finally {
    await first.server.stop()
    await second.server.stop()
    env.cleanup()
  }
})

test('an answer that cannot be read is an answer: the fallback is not asked', async () => {
  const env = makeTestEnv()
  const first = await reviewer('I think it is fine')
  const second = await reviewer('{"decision":"allow","reason":"A build folder."}')
  try {
    const verdict = await reviewCommand(COMMAND, {
      model: 'lmstudio:reviewer',
      fallback: 'ollama:second',
      db: env.db,
      authToken: 'token',
      env: { LMSTUDIO_URL: `${first.server.url}/v1`, OLLAMA_URL: `${second.server.url}/v1` },
    })
    expect(verdict).toMatchObject({ decision: 'ask', model: 'lmstudio:reviewer' })
    expect(second.asked).toEqual([])
  } finally {
    await first.server.stop()
    await second.server.stop()
    env.cleanup()
  }
})

test('with the review model and its fallback both away, the command is passed on and both are named', async () => {
  const env = makeTestEnv()
  try {
    const verdict = await reviewCommand(COMMAND, {
      model: 'lmstudio:reviewer',
      fallback: 'ollama:second',
      db: env.db,
      authToken: 'token',
      env: { LMSTUDIO_URL: 'http://127.0.0.1:9/v1', OLLAMA_URL: 'http://127.0.0.1:9/v1' },
    })
    expect(verdict).toMatchObject({ decision: 'ask', model: 'ollama:second' })
    expect(verdict.reason).toMatch(
      /^The review model could not answer: .+\. Its fallback could not either: /,
    )
  } finally {
    env.cleanup()
  }
})
