// A provider's embedding model and reranker as memory search asks them, against a stand-in for
// the network: what is sent, how a reply is read, and how a model is told what a text is.

import { expect, test } from 'vitest'
import {
  type EmbeddingEndpoint,
  ModelChanged,
  ModelRefusal,
  providerEmbedder,
  providerReranker,
} from '../../src/runtime/memory/models.ts'

interface Asked {
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

/** A stand-in for `fetch`: `answer` says what the provider replies to each request. */
function provider(answer: (asked: Asked) => { status?: number; body: unknown } | Error) {
  const requests: Asked[] = []
  const stand: typeof fetch = async (input, init) => {
    const asked = {
      url: String(input),
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    }
    requests.push(asked)
    init?.signal?.throwIfAborted()
    const reply = answer(asked)
    if (reply instanceof Error) throw reply
    const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body)
    return new Response(text, { status: reply.status ?? 200 })
  }
  return { requests, fetch: stand }
}

/** A vector that is the text's own: two texts differ, the same text is the same. */
function vectorOf(text: string): number[] {
  const out = [0.01, 0, 0, 0, 0, 0, 0, 0]
  for (const char of text) {
    const at = char.charCodeAt(0) % out.length
    out[at] = (out[at] ?? 0) + 1
  }
  return out
}

/** What an OpenAI-compatible server answers: a vector for each text, under the model's name. */
const embeddings = (asked: Asked, wording: (text: string) => string = (text) => text) => ({
  body: {
    model: asked.body.model,
    data: (asked.body.input as string[]).map((text, index) => ({
      index,
      embedding: vectorOf(wording(text)),
    })),
  },
})

const endpoint = (
  stand: { fetch: typeof fetch },
  more: Partial<EmbeddingEndpoint> = {},
): EmbeddingEndpoint => ({
  name: 'stand-in:the-model',
  url: 'http://provider.test/v1/',
  model: 'the-model',
  fetch: stand.fetch,
  ...more,
})

test('texts are sent as OpenAI defines it, with the key the provider has at that moment', async () => {
  const stand = provider((asked) => embeddings(asked))
  let key = 'first'
  const embedder = providerEmbedder(
    endpoint(stand, { headers: () => ({ authorization: `Bearer ${key}` }) }),
  )
  const vectors = await embedder.embed(['one', 'two'], 'note')
  expect(vectors.map((vector) => [...vector])).toEqual(
    ['one', 'two'].map((text) => [...Float32Array.from(vectorOf(text))]),
  )
  const sent = stand.requests.at(-1) as Asked
  expect(sent.url).toBe('http://provider.test/v1/embeddings')
  expect(sent.body).toEqual({ model: 'the-model', input: ['one', 'two'], encoding_format: 'float' })
  expect(sent.headers).toMatchObject({
    authorization: 'Bearer first',
    'content-type': 'application/json',
  })
  // A key replaced meanwhile is the one sent next.
  key = 'second'
  await embedder.embed(['three'], 'question')
  expect(stand.requests.at(-1)?.headers.authorization).toBe('Bearer second')
  // Nothing to embed asks nothing.
  const before = stand.requests.length
  expect(await embedder.embed([], 'note')).toEqual([])
  expect(stand.requests).toHaveLength(before)
})

test('vectors are taken by the place each says it has, or in the order sent when one does not', async () => {
  const numbered = provider((asked) => {
    const { body } = embeddings(asked)
    return { body: { ...body, data: [...body.data].reverse() } }
  })
  const texts = ['one', 'two', 'three']
  const expected = texts.map((text) => [...Float32Array.from(vectorOf(text))])
  const plain = async (stand: { fetch: typeof fetch }) =>
    (await providerEmbedder(endpoint(stand)).embed(texts, 'note')).map((vector) => [...vector])
  expect(await plain(numbered)).toEqual(expected)
  // As Gemini answers: the first vector's 0 is left out.
  const unnumbered = provider((asked) => {
    const { body } = embeddings(asked)
    return {
      body: {
        ...body,
        data: body.data.map(({ index, embedding }) =>
          index === 0 ? { embedding } : { index, embedding },
        ),
      },
    }
  })
  expect(await plain(unnumbered)).toEqual(expected)
})

test('a reply that is not a vector for each text is refused, whatever is wrong with it', async () => {
  const replies: [unknown, string][] = [
    [{ data: [] }, 'gave no vector for each of the 2 texts'],
    [{ nothing: true }, 'gave no vector for each of the 2 texts'],
    [
      {
        data: [
          { index: 0, embedding: [1, 2] },
          { index: 0, embedding: [3, 4] },
        ],
      },
      'not a vector',
    ],
    [
      {
        data: [
          { index: 0, embedding: [1, 2] },
          { index: 5, embedding: [3, 4] },
        ],
      },
      'not a vector',
    ],
    [
      {
        data: [
          { index: 0, embedding: [1, 'x'] },
          { index: 1, embedding: [3, 4] },
        ],
      },
      'not a vector',
    ],
    [
      {
        data: [
          { index: 0, embedding: [] },
          { index: 1, embedding: [3, 4] },
        ],
      },
      'not a vector',
    ],
    [
      {
        data: [
          { index: 0, embedding: [1] },
          { index: 1, embedding: [3, 4] },
        ],
      },
      'different sizes',
    ],
    ['<html>a proxy</html>', 'not JSON'],
  ]
  for (const [body, said] of replies) {
    // The first request finds out what the model is: it has one text, and is answered well.
    const stand = provider((asked) =>
      (asked.body.input as string[]).length === 1 ? embeddings(asked) : { body },
    )
    await expect(
      providerEmbedder(endpoint(stand)).embed(['one', 'two'], 'note'),
      JSON.stringify(body),
    ).rejects.toThrow(said)
  }
})

test('a server that adds a model’s own words by name is asked to, where it does for the model', async () => {
  // As llama-swap answers a model that has such words: another vector under a name.
  const stand = provider((asked) =>
    embeddings(asked, (text) => `${asked.body.prompt_name ?? ''}|${text}`),
  )
  const embedder = providerEmbedder(endpoint(stand, { promptNames: true }))
  expect(await embedder.identity()).toBe('stand-in:the-model: the-model (prompt_name)')
  // Found out with two requests, and not again.
  expect(stand.requests.map((asked) => asked.body.prompt_name)).toEqual(['query', undefined])
  await embedder.embed(['a note'], 'note')
  expect(stand.requests.at(-1)?.body).toMatchObject({ input: ['a note'], prompt_name: 'document' })
  await embedder.embed(['a question'], 'question')
  expect(stand.requests.at(-1)?.body).toMatchObject({ input: ['a question'], prompt_name: 'query' })
  expect(stand.requests).toHaveLength(4)
})

test('a model the server has no such words for is sent the text as it is', async () => {
  // Refused by name (the model defines none), or answered the same (the server ignores it).
  const refusing = provider((asked) =>
    asked.body.prompt_name
      ? { status: 400, body: { error: { code: 'invalid_prompt_name' } } }
      : embeddings(asked),
  )
  const ignoring = provider((asked) => embeddings(asked))
  for (const stand of [refusing, ignoring]) {
    const embedder = providerEmbedder(endpoint(stand, { promptNames: true }))
    expect(await embedder.identity()).toBe('stand-in:the-model: the-model (plain)')
    await embedder.embed(['a note'], 'note')
    expect(stand.requests.at(-1)?.body).toEqual({
      model: 'the-model',
      input: ['a note'],
      encoding_format: 'float',
    })
  }
})

test('the words known for a model are put before its texts where the server adds none', async () => {
  for (const model of ['embeddinggemma-300m', 'EmbeddingGemma-2', 'gemini-embedding-2']) {
    const stand = provider((asked) => embeddings(asked))
    const embedder = providerEmbedder(endpoint(stand, { model }))
    expect(await embedder.identity(), model).toBe(
      `stand-in:the-model: ${model} (["task: search result | query: ","title: none | text: "])`,
    )
    // A server never asked by name is asked once what the model is.
    expect(stand.requests).toHaveLength(1)
    await embedder.embed(['where is the key'], 'question')
    expect(stand.requests.at(-1)?.body.input).toEqual([
      'task: search result | query: where is the key',
    ])
    await embedder.embed(['The key is under the mat.'], 'note')
    expect(stand.requests.at(-1)?.body.input).toEqual([
      'title: none | text: The key is under the mat.',
    ])
  }
  // Any other model, the older Gemini one included, is sent the text.
  const stand = provider((asked) => embeddings(asked))
  const embedder = providerEmbedder(endpoint(stand, { model: 'gemini-embedding-001' }))
  await embedder.embed(['where is the key'], 'question')
  expect(stand.requests.at(-1)?.body.input).toEqual(['where is the key'])
})

test('a name the server gives to a model of its choice is known by the model that answers', async () => {
  let serving = 'embeddinggemma-2'
  const stand = provider((asked) => ({
    ...embeddings(asked),
    body: { ...embeddings(asked).body, model: serving },
  }))
  const embedder = providerEmbedder(endpoint(stand, { name: 'stand-in:embed', model: 'embed' }))
  // The words known for the model that answers are added, whatever name it was asked under.
  expect(await embedder.identity()).toBe(
    'stand-in:embed: embeddinggemma-2 (["task: search result | query: ","title: none | text: "])',
  )
  await expect(embedder.embed(['a note'], 'note')).resolves.toHaveLength(1)
  expect(stand.requests.at(-1)?.body).toMatchObject({
    model: 'embed',
    input: ['title: none | text: a note'],
  })
  // The name is given to another model: its vectors are not the first one's.
  serving = 'another-embedder'
  const changed = await embedder.embed(['a note'], 'note').catch((error: unknown) => error)
  expect(changed).toBeInstanceOf(ModelChanged)
  expect((changed as Error).message).toBe(
    'the embedding model stand-in:embed is another-embedder now, and was embeddinggemma-2',
  )
  // Asked again, it says what it is now, and embeds as that.
  expect(await embedder.identity()).toBe('stand-in:embed: another-embedder (plain)')
  await expect(embedder.embed(['a note'], 'note')).resolves.toHaveLength(1)
  expect(stand.requests.at(-1)?.body.input).toEqual(['a note'])
})

test('what a provider refuses says its status and its words, and which refusals may pass with less', async () => {
  for (const [status, refusal] of [
    [400, true],
    [413, true],
    [422, true],
    [401, false],
    [404, false],
    [429, false],
    [503, false],
  ] as const) {
    let down = false
    const stand = provider((asked) =>
      down ? { status, body: { error: { message: 'no,\n  not this' } } } : embeddings(asked),
    )
    const embedder = providerEmbedder(endpoint(stand))
    await embedder.identity()
    down = true
    const error = await embedder.embed(['a note'], 'note').catch((caught: unknown) => caught)
    expect(error instanceof ModelRefusal, String(status)).toBe(refusal)
    expect((error as Error).message).toBe(
      `the embedding model stand-in:the-model answered ${status}: {"error":{"message":"no,\\n not this"}}`,
    )
  }
  // A long page of a proxy is cut short.
  const stand = provider(() => ({ status: 502, body: 'x'.repeat(5000) }))
  const error = await providerEmbedder(endpoint(stand))
    .identity()
    .catch((caught: unknown) => caught)
  expect((error as Error).message).toHaveLength(
    'the embedding model stand-in:the-model answered 502: '.length + 301,
  )
})

test('a provider that cannot be reached says why, and is asked again at the next use', async () => {
  let away = true
  const stand = provider((asked) =>
    away
      ? new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 127.0.0.1:9') })
      : embeddings(asked),
  )
  const embedder = providerEmbedder(endpoint(stand))
  await expect(embedder.embed(['a note'], 'note')).rejects.toThrow(
    'the embedding model stand-in:the-model could not be reached: connect ECONNREFUSED 127.0.0.1:9',
  )
  away = false
  await expect(embedder.embed(['a note'], 'note')).resolves.toHaveLength(1)
})

test('a request that is stopped ends as stopped, not as a provider out of reach', async () => {
  const stand = provider((asked) => embeddings(asked))
  const embedder = providerEmbedder(endpoint(stand))
  await embedder.identity()
  const stop = new AbortController()
  stop.abort(new Error('stopped by the caller'))
  await expect(embedder.embed(['a note'], 'note', stop.signal)).rejects.toThrow(
    'stopped by the caller',
  )
})

test('a reranker is sent the question and the texts, and its scores are taken by place', async () => {
  const stand = provider(() => ({
    body: {
      model: 'the-reranker',
      results: [
        { index: 2, relevance_score: 0.9 },
        { index: 0, relevance_score: 0.1 },
        { index: 1, relevance_score: -3.5 },
      ],
    },
  }))
  const reranker = providerReranker({
    name: 'stand-in:the-reranker',
    url: 'http://provider.test/v1',
    model: 'the-reranker',
    headers: { authorization: 'Bearer key' },
    fetch: stand.fetch,
  })
  expect(await reranker.rerank('where is the key', ['a', 'b', 'c'])).toEqual([0.1, -3.5, 0.9])
  expect(stand.requests).toHaveLength(1)
  expect(stand.requests[0]).toMatchObject({
    url: 'http://provider.test/v1/rerank',
    headers: { authorization: 'Bearer key' },
    body: { model: 'the-reranker', query: 'where is the key', documents: ['a', 'b', 'c'] },
  })
  expect(await reranker.rerank('anything', [])).toEqual([])
  expect(stand.requests).toHaveLength(1)
})

test('a reranker that scores not every text, or something else, is refused', async () => {
  const replies: [unknown, string][] = [
    [{ results: [{ index: 0, relevance_score: 1 }] }, 'gave no score for each of the 2 texts'],
    [{ scores: [1, 2] }, 'gave no scores'],
    [
      {
        results: [
          { index: 0, relevance_score: 1 },
          { index: 2, relevance_score: 1 },
        ],
      },
      'gave something that is not a score',
    ],
    [
      {
        results: [
          { index: 0, relevance_score: 1 },
          { index: 1, relevance_score: 'high' },
        ],
      },
      'gave something that is not a score',
    ],
  ]
  for (const [body, said] of replies) {
    const stand = provider(() => ({ body }))
    const reranker = providerReranker({
      name: 'stand-in:the-reranker',
      url: 'http://provider.test/v1',
      model: 'the-reranker',
      fetch: stand.fetch,
    })
    await expect(reranker.rerank('q', ['a', 'b']), JSON.stringify(body)).rejects.toThrow(
      `the reranker stand-in:the-reranker ${said}`,
    )
  }
})
