// The models memory search asks: an embedding model, which turns a text into a vector, and a
// reranker, which says how well a text answers a question. Both are a provider's, reached over
// HTTP: `POST <url>/embeddings` as OpenAI defines it, and `POST <url>/rerank` as llama.cpp's
// server and llama-swap answer it. Bazilion loads no model itself.

/** What a text given to an embedding model is: a model words the two differently. */
export type TextKind = 'question' | 'note'

export interface Embedder {
  /** What the settings call the model (`provider:model`). */
  readonly name: string
  /**
   * Names the space its vectors are in: the model the provider answers with under that name
   * (a name may be one the server gives to whichever model it chooses), and how it is told
   * what a text is. Vectors made under another are not compared with these: the notes are
   * embedded again. The provider is asked, once.
   */
  identity(signal?: AbortSignal): Promise<string>
  /**
   * A vector for each text, in the order given. Throws `ModelChanged` when the provider
   * answers with another model than its identity names.
   */
  embed(texts: readonly string[], kind: TextKind, signal?: AbortSignal): Promise<Float32Array[]>
}

export interface Reranker {
  /** What the settings call the model (`provider:model`). */
  readonly name: string
  /** How well each text answers the question, in the order given: higher is better. */
  rerank(question: string, texts: readonly string[], signal?: AbortSignal): Promise<number[]>
}

/**
 * The provider refused what it was sent (the texts, their number, a field), where asking again
 * for less may work; not its key, its address or a model it does not have.
 */
export class ModelRefusal extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ModelRefusal'
  }
}

/** The provider answers with another model under the name asked: its vectors are another's. */
export class ModelChanged extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ModelChanged'
  }
}

type Headers = Readonly<Record<string, string>>

export interface ModelEndpoint {
  /** What the settings call the model (`provider:model`). */
  name: string
  /** The provider's OpenAI-compatible address, ending in `/v1` or what stands for it. */
  url: string
  model: string
  /** Read for each request, so that a key replaced meanwhile is the one sent. */
  headers?: Headers | (() => Headers)
  /** A test's stand-in for the network. */
  fetch?: typeof fetch
}

export interface EmbeddingEndpoint extends ModelEndpoint {
  /**
   * The server adds a model's own words for a question and for what answers one when a request
   * names them (`prompt_name`, as sentence-transformers calls it): Gufo's, behind llama-swap, do.
   */
  promptNames?: boolean
}

/** The words a model was trained with before each text, which it finds less without. */
type Prefixes = Readonly<Record<TextKind, string>>

/**
 * Models whose own words are added here, for the servers that cannot be asked to: by what the
 * model's name says it is (the one in the setting, or the one the provider answers with, which
 * is the model's own where the setting names another name for it). EmbeddingGemma's are its
 * model card's: on the evaluation's notes
 * (`pnpm eval:memory`) the right note came first for 64% of the questions without them and for
 * 69% with them. Gemini Embedding 2 takes the same, as Google's guide to it says (it has no
 * other way to be told). Any other model is sent the text as it is.
 */
const KNOWN_PREFIXES: readonly { model: RegExp; prefixes: Prefixes }[] = [
  {
    model: /embedding-?gemma|gemini-embedding-2/i,
    prefixes: { question: 'task: search result | query: ', note: 'title: none | text: ' },
  },
]

const PROMPT_NAME: Record<TextKind, string> = { question: 'query', note: 'document' }

/** How an embedding model is told what a text is. */
type Wording = 'prompt_name' | Prefixes | 'plain'

/** What a provider said when it refused, short enough for a log line. */
async function refusal(response: Response, what: string): Promise<Error> {
  const text = (await response.text().catch(() => '')).replace(/\s+/g, ' ').trim()
  const said = text ? `: ${text.length > 300 ? `${text.slice(0, 300)}…` : text}` : ''
  const message = `${what} answered ${response.status}${said}`
  // What a provider answers to a request it cannot take as it is: too long, too many, a field.
  return [400, 413, 422].includes(response.status) ? new ModelRefusal(message) : new Error(message)
}

async function post(
  endpoint: ModelEndpoint,
  path: string,
  body: unknown,
  what: string,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  const headers = typeof endpoint.headers === 'function' ? endpoint.headers() : endpoint.headers
  let response: Response
  try {
    response = await (endpoint.fetch ?? fetch)(`${endpoint.url.replace(/\/+$/, '')}${path}`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    })
  } catch (error) {
    if (signal?.aborted) throw error
    // fetch says "fetch failed", and why in its cause.
    const cause = (error as { cause?: { message?: string } }).cause?.message
    throw new Error(`${what} could not be reached: ${cause ?? (error as Error).message}`)
  }
  if (!response.ok) throw await refusal(response, what)
  return response.json().catch(() => {
    throw new Error(`${what} answered with something that is not JSON`)
  })
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Whether two vectors point the same way: the same text, read the same way. */
function same(a: Float32Array, b: Float32Array): boolean {
  if (a.length !== b.length) return false
  let product = 0
  let first = 0
  let second = 0
  for (let at = 0; at < a.length; at += 1) {
    const x = a[at] as number
    const y = b[at] as number
    product += x * y
    first += x * x
    second += y * y
  }
  return product / (Math.sqrt(first * second) || 1) > 0.9999
}

/** A provider's embedding model. */
export function providerEmbedder(endpoint: EmbeddingEndpoint): Embedder {
  const what = `the embedding model ${endpoint.name}`

  /** The vectors of some texts, and the model the provider says made them. */
  async function ask(
    texts: readonly string[],
    extra: Record<string, unknown>,
    signal: AbortSignal | undefined,
  ): Promise<{ vectors: Float32Array[]; model: string }> {
    const body = await post(
      endpoint,
      '/embeddings',
      { model: endpoint.model, input: [...texts], encoding_format: 'float', ...extra },
      what,
      signal,
    )
    const data = isRecord(body) ? body.data : undefined
    if (!Array.isArray(data) || data.length !== texts.length) {
      throw new Error(`${what} gave no vector for each of the ${texts.length} texts it was sent`)
    }
    // Each vector says which text it is of. Where one does not (Gemini leaves out the first
    // one's 0), they are in the order the texts were sent.
    const numbered = data.every(
      (item) => isRecord(item) && Number.isInteger(item.index) && (item.index as number) >= 0,
    )
    const vectors = new Array<Float32Array | undefined>(texts.length).fill(undefined)
    data.forEach((item, position) => {
      const values = isRecord(item) ? item.embedding : undefined
      const at = numbered ? (item as { index: number }).index : position
      if (
        !Array.isArray(values) ||
        values.length === 0 ||
        !values.every((value) => typeof value === 'number' && Number.isFinite(value)) ||
        at >= texts.length ||
        vectors[at] !== undefined
      ) {
        throw new Error(`${what} gave something that is not a vector for each text`)
      }
      vectors[at] = Float32Array.from(values as number[])
    })
    const length = vectors[0]?.length
    if (vectors.some((vector) => vector?.length !== length)) {
      throw new Error(`${what} gave vectors of different sizes`)
    }
    const model = isRecord(body) && typeof body.model === 'string' ? body.model : ''
    return { vectors: vectors as Float32Array[], model: model || endpoint.model }
  }

  /** By the name it was asked under, or the one the provider says answers under that name. */
  const known = (answered: string): Wording =>
    KNOWN_PREFIXES.find((each) => each.model.test(endpoint.model) || each.model.test(answered))
      ?.prefixes ?? 'plain'

  /**
   * What the provider is asked once: which model answers under the name, and, of a server that
   * adds a model's own words by name, whether it does for this one. It does when a question
   * comes back as another vector than the same text sent plainly; a server that refuses the
   * field, ignores it, or whose model has no such words gives the same vector, or none.
   */
  async function learn(signal: AbortSignal | undefined): Promise<{ model: string; how: Wording }> {
    const probe = ['what is written down']
    let named: Float32Array | undefined
    if (endpoint.promptNames) {
      try {
        named = (await ask(probe, { prompt_name: PROMPT_NAME.question }, signal)).vectors[0]
      } catch (error) {
        if (!(error instanceof ModelRefusal)) throw error
      }
    }
    const plain = await ask(probe, {}, signal)
    const [vector] = plain.vectors
    const byName = named !== undefined && vector !== undefined && !same(named, vector)
    return { model: plain.model, how: byName ? 'prompt_name' : known(plain.model) }
  }

  let learned: ReturnType<typeof learn> | undefined
  function once(signal: AbortSignal | undefined): ReturnType<typeof learn> {
    if (!learned) {
      const asked = learn(signal)
      learned = asked
      // What could not be found out now is asked again at the next use.
      asked.catch(() => {
        if (learned === asked) learned = undefined
      })
    }
    return learned
  }

  return {
    name: endpoint.name,
    async identity(signal) {
      const { model, how } = await once(signal)
      const worded = typeof how === 'string' ? how : JSON.stringify([how.question, how.note])
      return `${endpoint.name}: ${model} (${worded})`
    },
    async embed(texts, kind, signal) {
      if (texts.length === 0) return []
      const { model, how } = await once(signal)
      const answer =
        how === 'prompt_name'
          ? await ask(texts, { prompt_name: PROMPT_NAME[kind] }, signal)
          : await ask(
              how === 'plain' ? texts : texts.map((text) => `${how[kind]}${text}`),
              {},
              signal,
            )
      if (answer.model !== model) {
        learned = undefined
        throw new ModelChanged(`${what} is ${answer.model} now, and was ${model}`)
      }
      return answer.vectors
    },
  }
}

/** A provider's reranker. */
export function providerReranker(endpoint: ModelEndpoint): Reranker {
  const what = `the reranker ${endpoint.name}`
  return {
    name: endpoint.name,
    async rerank(question, texts, signal) {
      if (texts.length === 0) return []
      const body = await post(
        endpoint,
        '/rerank',
        { model: endpoint.model, query: question, documents: [...texts] },
        what,
        signal,
      )
      const results = isRecord(body) ? body.results : undefined
      if (!Array.isArray(results)) throw new Error(`${what} gave no scores`)
      // Filled, since what looks at each place skips one that was never set.
      const scores = new Array<number | undefined>(texts.length).fill(undefined)
      for (const result of results) {
        const at = isRecord(result) ? result.index : undefined
        const score = isRecord(result) ? result.relevance_score : undefined
        if (
          typeof at !== 'number' ||
          !Number.isInteger(at) ||
          at < 0 ||
          at >= texts.length ||
          typeof score !== 'number' ||
          !Number.isFinite(score)
        ) {
          throw new Error(`${what} gave something that is not a score for each text`)
        }
        scores[at] = score
      }
      if (scores.some((score) => score === undefined)) {
        throw new Error(`${what} gave no score for each of the ${texts.length} texts it was sent`)
      }
      return scores as number[]
    },
  }
}
