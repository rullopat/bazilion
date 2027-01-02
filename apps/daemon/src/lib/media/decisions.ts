// What a small model decides or checks for an Agent (BAZ-167), asked of a llama-swap server's
// decision models at the route their listing names (Gufo's `/v1/systemone`, its guide of
// 2027-01-01, tried that day). One kind answers questions about a text or pictures, each answer
// with its probability; the other says whether a text is safe.

import type { ChosenRoute, MediaRouteDef } from '../../core/media-routes.ts'
import { routeOf, swapFetch, swapModel } from '../llama-swap.ts'
import { failure } from './fallback.ts'
import { type Fetch, okJson } from './http.ts'

type Ready = Extract<ChosenRoute<MediaRouteDef>, { ready: true }>

export interface DecisionOptions {
  fetch?: Fetch
  signal?: AbortSignal
}

/** One question an Agent asks, as the `decide` tool takes it. */
export interface Question {
  /** The name its answer comes back under. */
  id: string
  /** What kind of answer: `noul` (yes or no), `choice`, `score`, or another the model takes. */
  type: string
  question: string
  /** A choice's options (`name: what it means`), or a score's levels from low to high. */
  options?: string[]
}

export interface DecisionRequest {
  /** What the questions are about. */
  about: string
  questions: Question[]
  pictures: { bytes: Buffer; mimeType: string }[]
}

/** A choice's options as the servers take them: each name with what it means. */
function meanings(options: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    options.map((option) => {
      const at = option.indexOf(': ')
      const name = (at < 0 ? option : option.slice(0, at)).trim()
      // An option that says nothing more of itself means what it is called.
      return [name, at < 0 ? name : option.slice(at + 2).trim() || name]
    }),
  )
}

/** The questions as the servers take them: by id, each with its instructions and criteria. */
function asked(questions: readonly Question[]): Record<string, unknown> {
  return Object.fromEntries(
    questions.map(({ id, type, question, options }) => [
      id,
      {
        type,
        instructions: question,
        ...(options?.length ? { criteria: type === 'choice' ? meanings(options) : options } : {}),
      },
    ]),
  )
}

/** The chosen model as the server lists it, with how to ask it. */
async function decisionModel(
  chosen: Ready,
  kind: 'decisions' | 'moderation',
  options: DecisionOptions,
) {
  const { server } = chosen
  if (!server) throw new Error(`${chosen.route.model} is not a model of a llama-swap server`)
  const ask = options.fetch ?? swapFetch
  const withSignal = options.signal ? { signal: options.signal } : {}
  const listed = await swapModel(server, chosen.modelId, kind, { fetch: ask, ...withSignal })
  const who = `llama-swap's ${listed.id}`
  return {
    listed,
    who,
    post: async <T>(body: Record<string, unknown>): Promise<T> =>
      okJson<T>(
        await ask(routeOf(server, listed.route ?? '/v1/systemone'), {
          method: 'POST',
          headers: { ...server.headers, 'content-type': 'application/json' },
          body: JSON.stringify({ model: listed.id, ...body }),
          ...withSignal,
        }),
        who,
        // Its answer is its verdict: an error is its server's, whatever words it comes in.
        failure,
      ),
  }
}

/**
 * The model's answers, by question id, as it gives them. A type of question the model's listing
 * does not name is refused here, with the ones it does, before the model is loaded for it.
 */
export async function decide(
  chosen: Ready,
  request: DecisionRequest,
  options: DecisionOptions = {},
): Promise<Record<string, unknown>> {
  const { listed, who, post } = await decisionModel(chosen, 'decisions', options)
  const types = listed.questions
  const unknown = types && request.questions.find(({ type }) => !types.includes(type))
  if (types && unknown)
    throw new Error(
      `${who} answers ${types.join(', ')} questions, not ${unknown.type} (question "${unknown.id}")`,
    )
  const body = await post<{ answers?: unknown }>({
    state: request.about,
    questions: asked(request.questions),
    ...(request.pictures.length > 0
      ? {
          images: request.pictures.map(
            ({ bytes, mimeType }) => `data:${mimeType};base64,${bytes.toString('base64')}`,
          ),
        }
      : {}),
  })
  const { answers } = body
  if (!answers || typeof answers !== 'object' || Array.isArray(answers))
    throw new Error(`${who} gave no answers`)
  return answers as Record<string, unknown>
}

/** What a safety model says of a text. */
export interface Verdict {
  /** Its word for it: `Safe`, `Unsafe`, or one of its own in between (`Controversial`). */
  label: string
  /** Whether the model counts it as unsafe. */
  flagged: boolean
  /** What is wrong with it, in the model's own categories. */
  categories: string[]
  /** How likely each label is, where the model says. */
  scores?: Record<string, number>
  /** For a reply: whether it refuses what it was asked (`Yes`, `No`). */
  refusal?: string
}

/**
 * Whether `text` is safe. With `replyTo`, the message it answers, the text is rated as a reply
 * to it; alone, as something a person wrote or asks.
 */
export async function moderate(
  chosen: Ready,
  request: { text: string; replyTo?: string },
  options: DecisionOptions = {},
): Promise<Verdict> {
  const { who, post } = await decisionModel(chosen, 'moderation', options)
  const body = await post<{ results?: unknown }>(
    request.replyTo
      ? {
          messages: [
            { role: 'user', content: request.replyTo },
            { role: 'assistant', content: request.text },
          ],
        }
      : { input: [request.text] },
  )
  const [result] = Array.isArray(body.results) ? body.results : []
  const said = result as {
    label?: unknown
    flagged?: unknown
    categories?: unknown
    label_scores?: unknown
    refusal?: unknown
  } | null
  if (!said || typeof said.label !== 'string' || !said.label)
    throw new Error(`${who} gave no verdict`)
  const scores =
    said.label_scores && typeof said.label_scores === 'object'
      ? Object.fromEntries(
          Object.entries(said.label_scores).filter(
            (entry): entry is [string, number] => typeof entry[1] === 'number',
          ),
        )
      : undefined
  return {
    label: said.label,
    flagged: said.flagged === true,
    categories: Array.isArray(said.categories)
      ? said.categories.filter((each): each is string => typeof each === 'string')
      : [],
    ...(scores && Object.keys(scores).length > 0 ? { scores } : {}),
    ...(typeof said.refusal === 'string' && said.refusal ? { refusal: said.refusal } : {}),
  }
}
