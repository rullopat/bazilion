// The models Setup offers for memory search: the ones the connected accounts have, hosted or on
// a local server, and nothing of an account that is not connected or does not answer.

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { providerStateRepo } from '../../src/core/index.ts'
import { offeredModels } from '../../src/lib/memory/service.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'
import { type MockServer, startMockServer } from '../runtime/mock-server.ts'

let env: TestEnv
const servers: MockServer[] = []
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: 'test-only' }),
}))

const SETTINGS = [
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'MISTRAL_API_KEY',
  'LMSTUDIO_URL',
  'OLLAMA_URL',
  'LLAMACPP_URL',
  'LLAMA_SWAP_URL',
]

beforeEach(() => {
  env = makeTestEnv()
  for (const name of SETTINGS) vi.stubEnv(name, undefined)
})
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop()
  env.cleanup()
  vi.unstubAllEnvs()
})

/** A local server that lists `models` as an OpenAI-compatible one does: their ids, nothing more. */
async function listing(models: string[]): Promise<string> {
  const server = await startMockServer(() =>
    Response.json({ object: 'list', data: models.map((id) => ({ id, object: 'model' })) }),
  )
  servers.push(server)
  return `${server.url}/v1`
}

const values = (models: { value: string }[]) => models.map((model) => model.value)

test('a hosted account with a key offers the embedding models its provider is known for', async () => {
  providerStateRepo.setEnabled(env.db, 'openai', true)
  providerStateRepo.setEnabled(env.db, 'mistral', true)
  vi.stubEnv('OPENAI_API_KEY', 'sk-test')
  // Mistral is switched on, and has no key: nothing of it.
  const offered = await offeredModels(env.db)
  expect(offered.embeddings).toEqual([
    {
      value: 'openai:text-embedding-3-small',
      model: 'text-embedding-3-small',
      providerName: 'OpenAI',
    },
    {
      value: 'openai:text-embedding-3-large',
      model: 'text-embedding-3-large',
      providerName: 'OpenAI',
    },
  ])
  // No hosted provider reranks.
  expect(offered.reranking).toEqual([])
})

test('a local server that does not say what its models are for offers every model it lists', async () => {
  providerStateRepo.setEnabled(env.db, 'lmstudio', true)
  providerStateRepo.setEnabled(env.db, 'llamacpp', true)
  vi.stubEnv('LMSTUDIO_URL', await listing(['nomic-embed-text-v1.5', 'qwen3-30b']))
  vi.stubEnv('LLAMACPP_URL', await listing(['bge-reranker-v2-m3']))
  const offered = await offeredModels(env.db)
  expect(values(offered.embeddings)).toEqual([
    'lmstudio:nomic-embed-text-v1.5',
    'lmstudio:qwen3-30b',
    'llamacpp:bge-reranker-v2-m3',
  ])
  // LM Studio serves no reranking; llama.cpp does.
  expect(values(offered.reranking)).toEqual(['llamacpp:bge-reranker-v2-m3'])
})

test('a llama-swap server that says nothing of its models offers every one of them too, and never a name for several', async () => {
  // llama-swap's own list (BAZ-158), of a stack whose configuration describes no model: its
  // models, another name it lists beside one of them, and a selector of two of them.
  const entry = (id: string, llamaswap: object) => ({
    id,
    object: 'model',
    owned_by: 'llama-swap',
    meta: { llamaswap },
  })
  const server = await startMockServer(() =>
    Response.json({
      object: 'list',
      data: [
        entry('bge-m3', { type: 'model', aliases: ['embed'] }),
        entry('bge-small', { type: 'model' }),
        entry('embed', { type: 'alias', modelID: 'bge-m3' }),
        entry('embed-any', {
          type: 'selector',
          strategy: 'warm',
          targets: ['bge-small', 'bge-m3'],
        }),
        entry('qwen3-30b', { type: 'model' }),
      ],
    }),
  )
  servers.push(server)
  providerStateRepo.setEnabled(env.db, 'llama-swap', true)
  vi.stubEnv('LLAMA_SWAP_URL', `${server.url}/v1`)
  const offered = await offeredModels(env.db)
  // Two models answer the selector by turns, and their vectors are not compared: it is left out.
  const models = [
    'llama-swap:bge-m3',
    'llama-swap:embed',
    'llama-swap:bge-small',
    'llama-swap:qwen3-30b',
  ]
  expect(values(offered.embeddings)).toEqual(models)
  expect(values(offered.reranking)).toEqual(models)
  // The other name says which model it is now.
  expect(offered.embeddings.find((model) => model.model === 'embed')?.note).toBe('now bge-m3')
})

test('an account that is not connected, or a server that does not answer, offers nothing', async () => {
  // Not switched on, though its address is known.
  vi.stubEnv('LMSTUDIO_URL', await listing(['nomic-embed-text-v1.5']))
  // Switched on, and nothing listens there.
  providerStateRepo.setEnabled(env.db, 'ollama', true)
  vi.stubEnv('OLLAMA_URL', 'http://127.0.0.1:9/v1')
  expect(await offeredModels(env.db)).toEqual({ embeddings: [], reranking: [] })
})
