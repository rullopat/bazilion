// The fallback model (BAZ-128): a reply the provider refuses for good is answered by another
// model, once in a turn. LM Studio's stand-in is the Agent's model, a second stand-in plays Ollama
// as the fallback.

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ProviderMessage } from '@bazilion/api-types'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import {
  FIXTURE_WINDOW,
  type MockLlm,
  reply,
  sseFromCanned,
  startLmStudioMock,
} from './fixtures/mock-lmstudio.ts'
import { extractAgentId } from './helpers.ts'
import { startTestServer, type TestServer } from './server-fixture.ts'

let lmstudio: MockLlm
let ollama: MockLlm
let server: TestServer

beforeAll(async () => {
  lmstudio = await startLmStudioMock()
  ollama = await startLmStudioMock()
  server = await startTestServer({
    LMSTUDIO_URL: lmstudio.url,
    LMSTUDIO_API_KEY: 'synthetic-lmstudio-fixture-key',
    OLLAMA_URL: ollama.url,
  })
})
afterAll(async () => {
  await server.stop()
  await lmstudio.stop()
  await ollama.stop()
})
beforeEach(async () => {
  lmstudio.reset()
  ollama.reset()
  server.reset()
  await server.cli(['config', 'set', 'BAZILION_FALLBACK_MODEL', 'ollama:test-model'])
})

async function spawnAgent(): Promise<string> {
  await server.cli(['agent-template', 'create', 'p', '--model', 'lmstudio:test-model'])
  return extractAgentId((await server.cli(['agent', 'spawn', '--template', 'p'])).stdout)
}

/** A refusal no retry gets past. */
function refuse(message: string) {
  return (_req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(400, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { code: 'invalid_request', message } }))
  }
}

/** A reply, keeping the request's body for the test to read. */
function replyKeeping(text: string, bodies: string[]) {
  return (req: IncomingMessage, res: ServerResponse) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      bodies.push(body)
      sseFromCanned(res, reply(text))
    })
  }
}

async function shown(
  agentId: string,
): Promise<{ messages: ProviderMessage[]; context: { window: number | null } }> {
  const response = await fetch(`${server.url}/api/agents/${agentId}/sessions/messages`, {
    headers: { authorization: `Bearer ${server.token}`, origin: server.url },
  })
  expect(response.status).toBe(200)
  return (await response.json()) as {
    messages: ProviderMessage[]
    context: { window: number | null }
  }
}

async function shownMessages(agentId: string): Promise<ProviderMessage[]> {
  return (await shown(agentId)).messages
}

test('a refused reply is answered by the fallback, and the next turn is back on the own model', async () => {
  const agentId = await spawnAgent()
  const bodies: string[] = []
  lmstudio.push([refuse('weekly limit reached')])
  ollama.push([replyKeeping('the fallback answers', bodies)])
  // The fallback reads more than the Agent's model: the meter keeps the Agent's.
  ollama.setModelWindow(FIXTURE_WINDOW * 2)

  const r = await server.cli(['agent', 'chat', agentId, '--message', 'hello'])
  expect(r.exitCode).toBe(0)
  expect(r.stdout).toMatch(
    /\[fallback: LM Studio \(test-model\) did not reply: .*weekly limit reached.* Ollama \(test-model\) answers instead\.\]/,
  )
  expect(r.stdout).toContain('the fallback answers')
  expect(r.stdout).not.toContain('[error:')
  // The fallback is told what happened, in the request alone.
  expect(bodies[0]).toContain('answer in its place')

  const after = await shown(agentId)
  expect(after.context.window).toBe(FIXTURE_WINDOW)
  const [, refused, answered] = after.messages
  expect(refused).toMatchObject({
    role: 'assistant',
    failure: { provider: 'LM Studio', model: 'test-model' },
    takenOverBy: { provider: 'Ollama', model: 'test-model' },
  })
  expect(refused?.stopped).toBeUndefined()
  expect(answered).toMatchObject({
    role: 'assistant',
    content: 'the fallback answers',
    writtenBy: { provider: 'Ollama', model: 'test-model' },
  })

  lmstudio.push([reply('own model again')])
  const next = await server.cli(['agent', 'chat', agentId, '--message', 'and now?'])
  expect(next.stdout).toContain('own model again')
  expect(ollama.callCount()).toBe(1)
  const last = (await shownMessages(agentId)).at(-1)
  expect(last?.content).toBe('own model again')
  expect(last?.writtenBy).toBeUndefined()
})

test('when the fallback refuses too, the turn fails naming both', async () => {
  const agentId = await spawnAgent()
  lmstudio.push([refuse('weekly limit reached')])
  ollama.push([refuse('model not loaded')])

  const r = await server.cli(['agent', 'chat', agentId, '--message', 'hello'])
  expect(r.exitCode).toBe(1)
  expect(r.stdout).toMatch(/\[fallback: LM Studio \(test-model\) did not reply: .*weekly limit/)
  expect(r.stdout).toMatch(/\[error: Ollama \(test-model\) did not reply: .*model not loaded/)
  // Once in a turn: never back to the first model, never a chain.
  expect(lmstudio.callCount()).toBe(1)
  expect(ollama.callCount()).toBe(1)
  const [, first, second] = await shownMessages(agentId)
  expect(first?.takenOverBy).toMatchObject({ provider: 'Ollama' })
  expect(second).toMatchObject({
    stopped: 'failed',
    failure: { provider: 'Ollama', reason: expect.stringMatching(/model not loaded/) },
  })
})

test('an Agent with no fallback fails as before, and its own choice wins over Setup', async () => {
  const agentId = await spawnAgent()
  expect((await server.cli(['agent', 'edit', agentId, '--fallback-model', 'off'])).exitCode).toBe(0)
  expect((await server.cli(['agent', 'show', agentId])).stdout).toContain('fallback: none')
  lmstudio.push([refuse('weekly limit reached')])
  const off = await server.cli(['agent', 'chat', agentId, '--message', 'hello'])
  expect(off.exitCode).toBe(1)
  expect(off.stdout).toMatch(/\[error: LM Studio \(test-model\) did not reply/)
  expect(off.stdout).not.toContain('[fallback:')
  expect(ollama.callCount()).toBe(0)

  // Setup's fallback is the Agent's own model, which never stands in for itself; the Agent's
  // own choice is another.
  await server.cli(['config', 'set', 'BAZILION_FALLBACK_MODEL', 'lmstudio:test-model'])
  await server.cli(['agent', 'edit', agentId, '--fallback-model', 'ollama:test-model'])
  expect((await server.cli(['agent', 'show', agentId])).stdout).toContain(
    'fallback: ollama:test-model',
  )
  lmstudio.push([refuse('weekly limit reached')])
  ollama.push([reply('its own fallback')])
  const own = await server.cli(['agent', 'chat', agentId, '--message', 'again'])
  expect(own.exitCode).toBe(0)
  expect(own.stdout).toContain('its own fallback')

  // Back to Setup's, which is the model that refused: no fallback.
  await server.cli(['agent', 'edit', agentId, '--fallback-model', ''])
  expect((await server.cli(['agent', 'show', agentId])).stdout).toContain("fallback: Setup's")
  lmstudio.push([refuse('weekly limit reached')])
  const same = await server.cli(['agent', 'chat', agentId, '--message', 'once more'])
  expect(same.exitCode).toBe(1)
  expect(same.stdout).not.toContain('[fallback:')
})

test('a fallback that is not a model is refused, and nothing is saved', async () => {
  const agentId = await spawnAgent()
  const bad = await server.cli(['agent', 'edit', agentId, '--fallback-model', 'not a model'])
  expect(bad.exitCode).not.toBe(0)
  expect(bad.stdout + bad.stderr).toContain('fallbackModel must be a model as provider:model')
  expect((await server.cli(['agent', 'show', agentId])).stdout).toContain("fallback: Setup's")
})
