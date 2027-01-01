// The model a tool call asks is said while the call waits for it (BAZ-164): a picture's, a
// voice's, a transcription's, with its load when a llama-swap server loads it first.
import type { CallModel } from '@bazilion/api-types'
import { expect, test } from 'vitest'
import { askedOf, askingModel } from '../../src/lib/call-model.ts'

type Said = [string, CallModel | null]

const server = { url: 'http://swap.test/v1', root: 'http://swap.test', headers: {} }
const settled = () => new Promise((resolve) => setTimeout(resolve, 20))

test('a call says the model it asks while it waits, and nothing once it has its answer', async () => {
  const said: Said[] = []
  const made = await askingModel(
    (id, asks) => said.push([id, asks]),
    'call-1',
    { name: 'tts' },
    async () => {
      expect(said).toEqual([['call-1', { model: 'tts' }]])
      return 'spoken'
    },
  )
  expect(made).toBe('spoken')
  expect(said).toEqual([
    ['call-1', { model: 'tts' }],
    ['call-1', null],
  ])
  // A call that fails has its answer too.
  said.length = 0
  await expect(
    askingModel(
      (id, asks) => said.push([id, asks]),
      'call-2',
      { name: 'tts' },
      async () => {
        throw new Error('no credit')
      },
    ),
  ).rejects.toThrow('no credit')
  expect(said.at(-1)).toEqual(['call-2', null])
})

test('nothing is said of a call nobody shows: a helper’s, or one made in the background', async () => {
  const asked: string[] = []
  const ask = (async (url: string) => {
    asked.push(url)
    return new Response('no', { status: 404 })
  }) as typeof fetch
  const image = { name: 'image', swap: { server, model: 'image' } }
  expect(await askingModel(undefined, 'call-1', image, async () => 1, ask)).toBe(1)
  const said: Said[] = []
  const says = (id: string, asks: CallModel | null) => said.push([id, asks])
  expect(await askingModel(says, undefined, image, async () => 2, ask)).toBe(2)
  expect(said).toEqual([])
  expect(asked).toEqual([])
})

test('a llama-swap model that is loaded first says its load, then the model as before', async () => {
  const encoder = new TextEncoder()
  let feed: ReadableStreamDefaultController<Uint8Array> | undefined
  let released = false
  const ask = (async (url: string, init?: RequestInit) => {
    if (url.endsWith('/v1/models'))
      return Response.json({
        data: [{ id: 'qwen-image-2', meta: { llamaswap: { type: 'model', aliases: ['image'] } } }],
      })
    expect(url).toBe('http://swap.test/api/events')
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        feed = controller
      },
      cancel() {
        released = true
      },
    })
    init?.signal?.addEventListener('abort', () => {
      released = true
    })
    return new Response(body)
  }) as typeof fetch
  const status = (models: unknown[]) =>
    feed?.enqueue(
      encoder.encode(
        `event:message\ndata:${JSON.stringify({ type: 'modelStatus', data: JSON.stringify(models) })}\n\n`,
      ),
    )
  const said: Said[] = []
  let drawn: (value: string) => void = () => {}
  const made = askingModel(
    (id, asks) => said.push([id, asks]),
    'call-1',
    { name: 'Image', swap: { server, model: 'image' } },
    () =>
      new Promise<string>((resolve) => {
        drawn = resolve
      }),
    ask,
  )
  await settled()
  status([{ id: 'qwen-image-2', state: 'starting', loadingMessage: 'Loading weights' }])
  await settled()
  status([{ id: 'qwen-image-2', state: 'starting', loadingProgress: 0.5 }])
  await settled()
  status([{ id: 'qwen-image-2', state: 'ready' }])
  await settled()
  expect(said).toEqual([
    ['call-1', { model: 'Image' }],
    ['call-1', { model: 'qwen-image-2', loading: { stage: 'Loading weights' } }],
    ['call-1', { model: 'qwen-image-2', loading: { share: 0.5 } }],
    ['call-1', { model: 'Image' }],
  ])
  drawn('picture')
  expect(await made).toBe('picture')
  expect(said.at(-1)).toEqual(['call-1', null])
  expect(released).toBe(true)
})

test('a route’s model is named as Setup shows it, and asked of llama-swap under its own name', () => {
  expect(askedOf('Grok Voice', { modelId: 'tts' })).toEqual({ name: 'Grok Voice' })
  expect(askedOf('speech', { modelId: 'speech', server })).toEqual({
    name: 'speech',
    swap: { server, model: 'speech' },
  })
})
