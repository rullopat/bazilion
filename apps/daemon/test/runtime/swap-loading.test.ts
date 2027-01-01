import type { ModelStep } from '@bazilion/api-types'
import { expect, test } from 'vitest'
import type { SortedModel } from '../../src/core/llama-swap.ts'
import {
  answerers,
  listingOnce,
  loadingOf,
  watchLoading,
} from '../../src/runtime/pi/swap-loading.ts'

const model = (id: string, rest: Partial<SortedModel> = {}): SortedModel => ({
  id,
  aliases: [],
  also: [],
  voices: [],
  ...rest,
})

const listed = [
  model('small-q4', { aliases: ['small'] }),
  model('large-q4'),
  model('fast', { selector: true, oneOf: ['small-q4', 'large-q4'], strategy: 'fit' }),
]

test('a request is answered by the model it names, or by one a selector stands for', () => {
  expect(answerers(listed, 'small-q4')).toEqual(['small-q4'])
  expect(answerers(listed, 'small')).toEqual(['small-q4'])
  expect(answerers(listed, 'fast')).toEqual(['small-q4', 'large-q4'])
  expect(answerers(listed, 'unknown')).toBeNull()
  expect(answerers(undefined, 'small-q4')).toBeNull()
})

test('a waiting request waits for a load only while a model that answers it is starting', () => {
  const states = (small: string, large: string, rest: object = {}) => [
    { id: 'small-q4', state: small, aliases: ['small'], ...rest },
    { id: 'large-q4', state: large },
    { id: 'embedder', state: 'starting' },
  ]
  // Its own model starts: with the stage and the share its server gives.
  expect(
    loadingOf(
      states('starting', 'stopped', { loadingMessage: ' Loading weights ', loadingProgress: 0.05 }),
      'small-q4',
      ['small-q4'],
    ),
  ).toEqual({ at: 'loading', model: 'small-q4', stage: 'Loading weights', share: 0.05 })
  expect(loadingOf(states('starting', 'stopped'), 'small-q4', ['small-q4'])).toEqual({
    at: 'loading',
    model: 'small-q4',
  })
  // Another model starting is not what it waits for; neither is one being put away.
  expect(loadingOf(states('stopped', 'stopped'), 'small-q4', ['small-q4'])).toBeNull()
  expect(loadingOf(states('stopped', 'stopping'), 'small-q4', ['small-q4'])).toBeNull()
  expect(loadingOf(states('ready', 'starting'), 'small-q4', ['small-q4'])).toBe('ready')
  // A selector is answered by whichever of its models is ready, else by the one that starts.
  expect(loadingOf(states('stopped', 'ready'), 'fast', ['small-q4', 'large-q4'])).toBe('ready')
  expect(loadingOf(states('stopped', 'starting'), 'fast', ['small-q4', 'large-q4'])).toEqual({
    at: 'loading',
    model: 'large-q4',
  })
  // Without the server's list: the model of that name, or of that alias.
  expect(loadingOf(states('starting', 'stopped'), 'small', null)).toEqual({
    at: 'loading',
    model: 'small-q4',
  })
  expect(loadingOf(states('starting', 'stopped'), 'fast', null)).toBeNull()
  expect(loadingOf([{ id: 7, state: 'starting' }, {}], 'small', null)).toBeNull()
})

type Loading = Extract<ModelStep, { at: 'loading' }>

/** A status stream the test feeds piece by piece, and whether its reader has let go of it. */
function statusStream() {
  const encoder = new TextEncoder()
  let feed: ReadableStreamDefaultController<Uint8Array> | undefined
  let released = false
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      feed = controller
    },
    cancel() {
      released = true
    },
  })
  const status = (models: unknown[]) =>
    `event:message\ndata:${JSON.stringify({ type: 'modelStatus', data: JSON.stringify(models) })}\n\n`
  return {
    body,
    send: (text: string) => feed?.enqueue(encoder.encode(text)),
    status,
    released: () => released,
  }
}

const server = {
  url: 'http://swap.test/v1',
  root: 'http://swap.test',
  headers: { authorization: 'Bearer k' },
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 20))

test('a watch says each change of the load, and ends when the model is ready', async () => {
  const stream = statusStream()
  const asked: { url: string; headers: unknown }[] = []
  const said: (Loading | null)[] = []
  watchLoading({
    server,
    name: 'small',
    listing: async () => listed,
    say: (loading) => said.push(loading),
    fetch: (async (url: string, init: RequestInit) => {
      asked.push({ url, headers: init.headers })
      init.signal?.addEventListener('abort', () => stream.released() || stream.send(''))
      return new Response(stream.body, { headers: { 'content-type': 'text/event-stream' } })
    }) as never,
  })
  await settled()
  expect(asked).toEqual([
    {
      url: 'http://swap.test/api/events',
      headers: { authorization: 'Bearer k', accept: 'text/event-stream' },
    },
  ])
  // Another model is put away first: nothing to say yet.
  stream.send(
    stream.status([
      { id: 'large-q4', state: 'stopping' },
      { id: 'small-q4', state: 'stopped' },
    ]),
  )
  await settled()
  expect(said).toEqual([])
  // What else the stream carries is passed over, and a status may come in pieces.
  stream.send('event:message\ndata:{"type":"inflight","data":"{}"}\n\n')
  const starting = stream.status([
    { id: 'small-q4', state: 'starting', loadingMessage: 'Opening model', loadingProgress: 0 },
  ])
  stream.send(starting.slice(0, 40))
  stream.send(starting.slice(40))
  stream.send(
    stream.status([
      {
        id: 'small-q4',
        state: 'starting',
        loadingMessage: 'Loading weights',
        loadingProgress: 0.05,
      },
    ]),
  )
  await settled()
  expect(said).toEqual([
    { at: 'loading', model: 'small-q4', stage: 'Opening model', share: 0 },
    { at: 'loading', model: 'small-q4', stage: 'Loading weights', share: 0.05 },
  ])
  stream.send(stream.status([{ id: 'small-q4', state: 'ready' }]))
  await settled()
  // Loaded: the request is waited for as before, and the stream is let go.
  expect(said.at(-1)).toBeNull()
  expect(stream.released()).toBe(true)
})

test('a watch that is stopped says nothing more, and a server that does not say is left alone', async () => {
  const stream = statusStream()
  const said: (Loading | null)[] = []
  const stop = watchLoading({
    server,
    name: 'small-q4',
    listing: async () => undefined,
    say: (loading) => said.push(loading),
    fetch: (async (_url: string, init: RequestInit) => {
      init.signal?.addEventListener('abort', () => stream.body.cancel().catch(() => {}))
      return new Response(stream.body)
    }) as never,
  })
  await settled()
  stop()
  await settled()
  expect(said).toEqual([])

  const refused: (Loading | null)[] = []
  watchLoading({
    server,
    name: 'small-q4',
    listing: async () => listed,
    say: (loading) => refused.push(loading),
    fetch: (async () => new Response('no', { status: 404 })) as never,
  })
  watchLoading({
    server,
    name: 'small-q4',
    listing: async () => listed,
    say: (loading) => refused.push(loading),
    fetch: (async () => {
      throw new Error('connection refused')
    }) as never,
  })
  await settled()
  expect(refused).toEqual([])
})

test('the server’s list is asked once for a turn, and its silence kept too', async () => {
  let asks = 0
  const listing = listingOnce(server, (async (url: string) => {
    asks++
    expect(url).toBe('http://swap.test/v1/models')
    return Response.json({ data: [{ id: 'small-q4' }] })
  }) as never)
  expect((await listing())?.map((entry) => entry.id)).toEqual(['small-q4'])
  await listing()
  expect(asks).toBe(1)
  const silent = listingOnce(server, (async () => {
    asks++
    throw new Error('down')
  }) as never)
  expect(await silent()).toBeUndefined()
  expect(await silent()).toBeUndefined()
  expect(asks).toBe(2)
})
