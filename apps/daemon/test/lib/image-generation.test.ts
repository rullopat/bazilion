import { existsSync, readdirSync } from 'node:fs'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { imageRoute } from '../../src/core/image-generation-config.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as results from '../../src/core/repos/results.ts'
import { resolveConversationTarget } from '../../src/lib/conversation-target.ts'
import { createImageGenerationHost } from '../../src/lib/image-generation.ts'
import { ourToolToPiTool } from '../../src/runtime/pi/tools.ts'
import { imageGenerateTool } from '../../src/runtime/tools/image-generate.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jhK0AAAAASUVORK5CYII=',
  'base64',
)
const b64 = png.toString('base64')
let env: TestEnv
let agentId: string
let conversationId: string
let config: NodeJS.ProcessEnv
let turn: AbortController
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>
beforeEach(() => {
  env = makeTestEnv()
  createProfile(env.db, env.paths, { id: 'producer', defaultModel: 'lmstudio:test' })
  agentId = spawnAgent(env.db, env.paths, { profileId: 'producer', teamId: env.teamId }).id
  conversationId = resolveConversationTarget(env.db, env.paths, agentId).id
  config = { BAZILION_IMAGE_MODEL: 'openai:gpt-image-2', OPENAI_API_KEY: 'sk-test' }
  turn = new AbortController()
  fetcher = vi.fn<typeof fetch>(async () => Response.json({ data: [{ b64_json: b64 }] }))
})
afterEach(() => env.cleanup())

function host() {
  return createImageGenerationHost({
    db: env.db,
    paths: env.paths,
    agentId,
    teamId: env.teamId,
    conversationId,
    signal: turn.signal,
    env: () => config,
    codex: { connected: () => true, accessToken: async () => 'codex-token' },
    fetch: fetcher,
  })
}
function sse(events: unknown[]): Response {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })
}

test('the selected route is one setting: off, or a model whose account is ready', () => {
  expect(imageRoute({}, true)).toMatchObject({ ready: false, reason: 'Image generation is off.' })
  expect(imageRoute({ BAZILION_IMAGE_MODEL: 'dall-e' }, true).ready).toBe(false)
  expect(imageRoute({ BAZILION_IMAGE_MODEL: 'openai:gpt-image-2' }, true)).toMatchObject({
    ready: false,
    reason: expect.stringContaining('OPENAI_API_KEY'),
  })
  expect(imageRoute({ BAZILION_IMAGE_MODEL: 'openai-codex:gpt-image-2' }, false).ready).toBe(false)
  expect(imageRoute({ BAZILION_IMAGE_MODEL: 'openai-codex:gpt-image-2' }, true)).toMatchObject({
    ready: true,
    provider: 'openai-codex',
    modelId: 'gpt-image-2',
  })
  expect(
    imageRoute(
      { BAZILION_IMAGE_MODEL: 'openrouter:openai/gpt-image-2', OPENROUTER_API_KEY: 'k' },
      false,
    ),
  ).toMatchObject({ ready: true, provider: 'openrouter', modelId: 'openai/gpt-image-2' })
})

test('an OpenAI image is saved as a result of the turn; the tool returns references, not bytes', async () => {
  const tool = ourToolToPiTool(imageGenerateTool(host()))
  const output = await tool.execute(
    'call-1',
    { prompt: 'A little bird', name: 'bird' },
    undefined,
    undefined,
    {} as Parameters<typeof tool.execute>[4],
  )
  const [url, init] = fetcher.mock.calls[0] ?? []
  expect(url).toBe('https://api.openai.com/v1/images/generations')
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-test')
  expect(JSON.parse(String(init?.body))).toMatchObject({
    model: 'gpt-image-2',
    prompt: 'A little bird',
  })
  const saved = results.list(env.db).results
  expect(saved).toMatchObject([
    {
      name: 'bird.png',
      mimeType: 'image/png',
      model: 'openai:gpt-image-2',
      conversationId: conversationId,
      toolCallId: 'call-1',
    },
  ])
  expect(results.read(env.db, saved[0]?.id ?? '')).toEqual(png)
  expect(output.details).toEqual({ results: [{ resultId: saved[0]?.id }] })
  expect(JSON.stringify(output)).not.toContain(b64)
  // The picture is on the user's screen already: the Agent is told, so that it shows it once.
  expect(output.content).toEqual([
    {
      type: 'text',
      text: `Generated with openai:gpt-image-2: saved "bird.png" as result ${saved[0]?.id}. The user sees it in the conversation.`,
    },
  ])
})

test('the ChatGPT route reads the image from the stream when the completed output is empty', async () => {
  config = { BAZILION_IMAGE_MODEL: 'openai-codex:gpt-image-2' }
  const image = { type: 'image_generation_call', id: 'ig_1', status: 'completed', result: b64 }
  fetcher.mockResolvedValueOnce(
    sse([
      { type: 'response.output_item.done', output_index: 0, item: image },
      { type: 'response.completed', response: { id: 'r1', status: 'completed', output: [] } },
    ]),
  )
  fetcher.mockResolvedValueOnce(
    sse([{ type: 'response.completed', response: { id: 'r2', output: [image] } }]),
  )
  const generator = host()
  for (const call of ['call-1', 'call-2'])
    expect(await generator.generate({ toolCallId: call, prompt: 'A bird' })).toMatchObject({
      model: 'openai-codex:gpt-image-2',
      files: [{ name: 'generated-image.png', mimeType: 'image/png' }],
    })
  const [url, init] = fetcher.mock.calls[0] ?? []
  expect(url).toBe('https://chatgpt.com/backend-api/codex/responses')
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer codex-token')
  expect(JSON.parse(String(init?.body))).toMatchObject({
    stream: true,
    store: false,
    tools: [{ type: 'image_generation', model: 'gpt-image-2' }],
  })
  expect(results.list(env.db).total).toBe(2)
})

test('Gemini on OpenRouter goes through Pi to the chat API and saves each returned image', async () => {
  config = {
    BAZILION_IMAGE_MODEL: 'openrouter:google/gemini-3.1-flash-image',
    OPENROUTER_API_KEY: 'or-key',
  }
  fetcher.mockImplementation(async () =>
    Response.json({
      id: 'gen-1',
      choices: [
        {
          message: {
            images: [
              { image_url: { url: `data:image/png;base64,${b64}` } },
              { image_url: { url: `data:image/png;base64,${b64}` } },
            ],
          },
        },
      ],
    }),
  )
  const output = await host().generate({ toolCallId: 'call-1', prompt: 'Two birds', name: 'birds' })
  expect(output.files.map((file) => file.name)).toEqual(['birds-1.png', 'birds-2.png'])
  const [url, init] = fetcher.mock.calls[0] ?? []
  expect(String(url)).toBe('https://openrouter.ai/api/v1/chat/completions')
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer or-key')
  expect(JSON.parse(String(init?.body))).toMatchObject({
    model: 'google/gemini-3.1-flash-image',
    modalities: ['image', 'text'],
  })
  expect(
    results
      .list(env.db)
      .results.map((result) => result.sourceIndex)
      .sort(),
  ).toEqual([0, 1])
})

test('GPT Image 2 on OpenRouter goes through Pi to OpenRouter’s images API, references too', async () => {
  config = { BAZILION_IMAGE_MODEL: 'openrouter:openai/gpt-image-2', OPENROUTER_API_KEY: 'or-key' }
  fetcher.mockImplementation(async () =>
    Response.json({ data: [{ b64_json: b64, media_type: 'image/png' }] }),
  )
  const output = await hostWith(() => png).generate({
    toolCallId: 'call-1',
    prompt: 'A bird like this one',
    name: 'bird',
    references: ['logo.png'],
  })
  expect(output.files).toMatchObject([{ name: 'bird.png', mimeType: 'image/png' }])
  const [url, init] = fetcher.mock.calls[0] ?? []
  expect(String(url)).toBe('https://openrouter.ai/api/v1/images')
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer or-key')
  expect(JSON.parse(String(init?.body))).toEqual({
    model: 'openai/gpt-image-2',
    prompt: 'A bird like this one',
    response_format: 'b64_json',
    input_references: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } }],
  })
  expect(results.list(env.db).total).toBe(1)
})

test('an OpenRouter response is read up to 40 MiB', async () => {
  config = { BAZILION_IMAGE_MODEL: 'openrouter:openai/gpt-image-2', OPENROUTER_API_KEY: 'or-key' }
  // An endless body: reading stops shortly after 40 MiB.
  const chunk = new Uint8Array(1024 * 1024)
  let sent = 0
  fetcher.mockImplementation(
    async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            sent++
            controller.enqueue(chunk)
          },
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
  )
  await expect(host().generate({ toolCallId: 'call-1', prompt: 'A bird' })).rejects.toThrow(
    'larger than 40 MiB',
  )
  expect(sent).toBeLessThan(50)
  expect(results.list(env.db).total).toBe(0)
})

test('the images of one call are saved together or not at all', async () => {
  fetcher.mockResolvedValueOnce(Response.json({ data: [{ b64_json: b64 }, { b64_json: b64 }] }))
  // The second image's row cannot be written (a disk that filled up meanwhile).
  const run = env.db.raw.run.bind(env.db.raw)
  let inserts = 0
  vi.spyOn(env.db.raw, 'run').mockImplementation((sql: string, params?: unknown[]) => {
    if (sql.includes('INSERT INTO agent_results') && ++inserts === 2) throw new Error('disk full')
    return run(sql, params)
  })
  await expect(host().generate({ toolCallId: 'call-1', prompt: 'Two birds' })).rejects.toThrow(
    'disk full',
  )
  expect(results.list(env.db).total).toBe(0)
  expect(existsSync(env.paths.resultsDir) ? readdirSync(env.paths.resultsDir) : []).toEqual([])
})

test('the provider’s own error is shown; nothing is saved', async () => {
  fetcher.mockResolvedValueOnce(
    new Response('{"error":{"message":"Your request was rejected by the safety system."}}', {
      status: 400,
    }),
  )
  await expect(host().generate({ toolCallId: 'call-1', prompt: 'x' })).rejects.toThrow(
    /HTTP 400: .*rejected by the safety system/,
  )
  config = { BAZILION_IMAGE_MODEL: 'openai-codex:gpt-image-2' }
  fetcher.mockResolvedValueOnce(
    sse([{ type: 'response.failed', response: { error: { message: 'Image quota exhausted' } } }]),
  )
  await expect(host().generate({ toolCallId: 'call-2', prompt: 'x' })).rejects.toThrow(
    'Image quota exhausted',
  )
  fetcher.mockResolvedValueOnce(Response.json({ data: [{ b64_json: 'bm90IGFuIGltYWdl' }] }))
  config = { BAZILION_IMAGE_MODEL: 'openai:gpt-image-2', OPENAI_API_KEY: 'sk-test' }
  await expect(host().generate({ toolCallId: 'call-3', prompt: 'x' })).rejects.toThrow(
    'not a PNG, JPEG or WebP',
  )
  expect(results.list(env.db).total).toBe(0)
})

test('a turn makes at most four calls; bad input is refused before any request', async () => {
  const generator = host()
  await expect(generator.generate({ toolCallId: 'c', prompt: '  ' })).rejects.toThrow('prompt')
  await expect(
    generator.generate({ toolCallId: 'c', prompt: 'ok', name: '../escape' }),
  ).rejects.toThrow('file name')
  for (const call of ['c1', 'c2', 'c3', 'c4'])
    await generator.generate({ toolCallId: call, prompt: 'A bird' })
  await expect(generator.generate({ toolCallId: 'c5', prompt: 'A bird' })).rejects.toThrow('four')
  expect(fetcher).toHaveBeenCalledTimes(4)
  // A new turn has its own allowance.
  await host().generate({ toolCallId: 'c6', prompt: 'A bird' })
  expect(results.list(env.db).total).toBe(5)
})

test('stopping the turn aborts the request', async () => {
  fetcher.mockImplementationOnce(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      }),
  )
  const pending = host().generate({ toolCallId: 'call-1', prompt: 'A bird' })
  turn.abort()
  await expect(pending).rejects.toThrow()
  expect(results.list(env.db).total).toBe(0)
})

function hostWith(readReference: (path: string) => Buffer) {
  return createImageGenerationHost({
    db: env.db,
    paths: env.paths,
    agentId,
    teamId: env.teamId,
    conversationId,
    signal: turn.signal,
    env: () => config,
    codex: { connected: () => true, accessToken: async () => 'codex-token' },
    readReference,
    fetch: fetcher,
  })
}

test('pictures to start from go to OpenAI as files of an edit, and to ChatGPT as input images', async () => {
  const read = vi.fn((path: string) => {
    if (path !== 'logo.png') throw new Error(`no ${path}`)
    return png
  })
  await hostWith(read).generate({
    toolCallId: 'edit',
    prompt: 'Make it blue',
    references: ['logo.png'],
  })
  const [url, init] = fetcher.mock.calls[0] ?? []
  expect(String(url)).toBe('https://api.openai.com/v1/images/edits')
  const form = init?.body as FormData
  expect(form.get('prompt')).toBe('Make it blue')
  expect((form.get('image[]') as Blob).size).toBe(png.length)

  config = { BAZILION_IMAGE_MODEL: 'openai-codex:gpt-image-2' }
  fetcher.mockResolvedValueOnce(
    sse([
      { type: 'response.output_item.done', item: { type: 'image_generation_call', result: b64 } },
      { type: 'response.completed', response: { status: 'completed' } },
    ]),
  )
  await hostWith(read).generate({
    toolCallId: 'codex',
    prompt: 'Vary it',
    references: ['logo.png'],
  })
  const body = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))
  expect(body.input[0].content[1]).toEqual({
    type: 'input_image',
    image_url: `data:image/png;base64,${b64}`,
  })

  // A reference that is not a picture, or not readable, is refused before anything is asked.
  const notPng = vi.fn(() => Buffer.from('plain text'))
  await expect(
    hostWith(notPng).generate({ toolCallId: 'bad', prompt: 'x', references: ['notes.txt'] }),
  ).rejects.toThrow(/not a PNG, JPEG or WebP/)
  await expect(
    hostWith(read).generate({ toolCallId: 'gone', prompt: 'x', references: ['missing.png'] }),
  ).rejects.toThrow(/no missing.png/)
  expect(fetcher).toHaveBeenCalledTimes(2)
})

test('a picture made in the background answers at once and wakes the Agent when saved', async () => {
  const { _resetWakesForTest, takeWakes } = await import('../../src/lib/wakes.ts')
  _resetWakesForTest()
  let release: () => void = () => {}
  fetcher.mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        release = () => resolve(Response.json({ data: [{ b64_json: b64 }] }))
      }),
  )
  const output = await host().generate({ toolCallId: 'later', prompt: 'A boat', background: true })
  expect(output).toEqual({ model: 'openai:gpt-image-2', files: [], pending: true })
  // The turn ends; the picture is still made.
  turn.abort()
  release()
  let taken: ReturnType<typeof takeWakes> = []
  await vi.waitFor(
    () => {
      taken = takeWakes(agentId)
      expect(taken.length).toBe(1)
    },
    { timeout: 2_000 },
  )
  // Nobody said the turn that asked for it was the owner's: its end tells no device.
  expect(taken[0]?.forOwner).toBe(false)
  const saved = results.list(env.db, { teamId: env.teamId }).results
  expect(saved.map((result) => result.name)).toEqual(['generated-image.png'])
})

test('a picture made in the background is waited for by an update, ends when Bazilion stops, and is told of at the next start', async () => {
  const { _resetWakesForTest, takeWakes } = await import('../../src/lib/wakes.ts')
  const { recoverMedia, runningMediaTotal, stopAllMedia } = await import(
    '../../src/lib/media/background.ts'
  )
  _resetWakesForTest()
  // A multi-gufo model being loaded: no deadline of Bazilion's, only the stop.
  config = { BAZILION_IMAGE_MODEL: 'multi-gufo:image', MULTI_GUFO_URL: 'http://gufo.test/v1' }
  fetcher.mockImplementation(
    (_input, init) =>
      new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
      ),
  )
  await host().generate({ toolCallId: 'slow', prompt: 'A boat', background: true })
  turn.abort()
  expect(runningMediaTotal()).toBe(1)
  stopAllMedia()
  await vi.waitFor(() => expect(runningMediaTotal()).toBe(0), { timeout: 2_000 })
  expect(takeWakes(agentId)).toEqual([])
  recoverMedia(env.paths)
  expect(takeWakes(agentId)).toMatchObject([
    { id: 'image:slow', summary: 'The picture you asked for was not made' },
  ])
})

test('a picture asked for in a turn of a conversation with the owner says so when it is there, or failed', async () => {
  const { _resetWakesForTest, takeWakes } = await import('../../src/lib/wakes.ts')
  _resetWakesForTest()
  const theirs = () =>
    createImageGenerationHost({
      db: env.db,
      paths: env.paths,
      agentId,
      teamId: env.teamId,
      conversationId,
      forOwner: true,
      signal: turn.signal,
      env: () => config,
      codex: { connected: () => true, accessToken: async () => 'codex-token' },
      fetch: fetcher,
    })
  const woken = async () => {
    let taken: ReturnType<typeof takeWakes> = []
    await vi.waitFor(
      () => {
        taken = takeWakes(agentId)
        expect(taken.length).toBe(1)
      },
      { timeout: 2_000 },
    )
    return taken[0]
  }
  fetcher.mockResolvedValueOnce(Response.json({ data: [{ b64_json: b64 }] }))
  await theirs().generate({ toolCallId: 'made', prompt: 'A boat', background: true })
  expect(await woken()).toMatchObject({
    summary: 'A picture you asked for is ready',
    forOwner: true,
  })
  fetcher.mockResolvedValueOnce(new Response('no', { status: 500 }))
  await theirs().generate({ toolCallId: 'failed', prompt: 'A boat', background: true })
  expect(await woken()).toMatchObject({
    summary: 'A picture you asked for could not be made',
    forOwner: true,
  })
})

test('deliver_file shows a saved result again, only the Agent’s own', async () => {
  const { createResultHost } = await import('../../src/lib/result-host.ts')
  const { resolveAgent } = await import('../../src/core/agent/resolve.ts')
  const agent = resolveAgent(env.db, env.paths, agentId)
  const saved = results.publish(env.db, {
    teamId: env.teamId,
    agentId,
    conversationId: conversationId,
    toolCallId: 'made',
    name: 'boat.png',
    mimeType: 'image/png',
    bytes: png,
  })
  const resultHost = createResultHost(
    env.db,
    agent,
    conversationId,
    turn.signal,
    env.paths.resultsIncomingDir,
  )
  expect(await resultHost.show(saved.id)).toEqual({
    result: { resultId: saved.id },
    name: 'boat.png',
    mimeType: 'image/png',
  })
  const other = spawnAgent(env.db, env.paths, { profileId: 'producer', teamId: env.teamId }).id
  const otherHost = createResultHost(
    env.db,
    (await import('../../src/core/agent/resolve.ts')).resolveAgent(env.db, env.paths, other),
    conversationId,
    turn.signal,
    env.paths.resultsIncomingDir,
  )
  await expect(otherHost.show(saved.id)).rejects.toThrow(/no saved result/)
})
