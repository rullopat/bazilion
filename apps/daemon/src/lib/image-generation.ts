import { createModels } from '@earendil-works/pi-ai'
import { openrouterProvider } from '@earendil-works/pi-ai/providers/openrouter'
import { agentAbility } from '../core/ability-models.ts'
import type { BazilionDb } from '../core/db/client.ts'
import { type ImageRoute, imageRoute } from '../core/image-generation-config.ts'
import { LLAMA_SWAP } from '../core/llama-swap.ts'
import type { Paths } from '../core/paths.ts'
import * as results from '../core/repos/results.ts'
import { MAX_PICTURE_BYTES, pictureType } from '../runtime/tools/pictures.ts'
import type {
  ImageGenerationHost,
  ImageGenerationInput,
  ImageGenerationOutput,
} from '../runtime/worker/ipc-protocol.ts'
import { askedOf, askingModel, type SaysCallModel } from './call-model.ts'
import { loadingNote, routeOf, swapFetch, swapModel } from './llama-swap.ts'
import { makeInBackground } from './media/background.ts'
import {
  CannotTake,
  cannotTake,
  insteadNote,
  inTurn,
  type Pair,
  refusal,
  routePair,
} from './media/fallback.ts'
import { requireOk } from './media/http.ts'
import {
  assertOk,
  CODEX_RESPONSES_URL,
  codexHeaders,
  readCapped,
  responsesStream,
} from './openai-responses.ts'

// image_generate: the daemon calls the selected image model and saves each image as a result.

const MAX_CALLS_PER_TURN = 4
const DEADLINE_MS = 180_000
const MAX_RESPONSE_BYTES = 40 * 1024 * 1024
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,119}$/

/** Pi reads OpenRouter's response itself: fail the read once it passes 40 MiB. */
function cappedFetch(fetchImpl: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await fetchImpl(input, init)
    if (!response.body) return response
    let size = 0
    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          size += chunk.byteLength
          if (size > MAX_RESPONSE_BYTES)
            controller.error(new Error('The image response is larger than 40 MiB'))
          else controller.enqueue(chunk)
        },
      }),
    )
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  }
}

export interface ImageHostOptions {
  db: BazilionDb
  /** The home: a picture made in the background is recorded in the Agent's folder until told. */
  paths: Paths
  agentId: string
  teamId: string
  /** The turn's conversation; saved images are delivered in it. */
  conversationId: string
  /** The turn is one of a conversation with the owner (`Wake.forOwner`). */
  forOwner?: boolean
  signal: AbortSignal
  env: () => NodeJS.ProcessEnv
  /** The ChatGPT token; a refresh is waited for until `signal` aborts. */
  codex: { connected: () => boolean; accessToken: (signal?: AbortSignal) => Promise<string> }
  /**
   * The bytes of a picture the Agent names as a reference (a path in its workspace or uploads, as
   * it sees them); throws when the path is not one it may read.
   */
  readReference?: (path: string) => Buffer
  /** Tests replace the network. */
  fetch?: typeof fetch
  /**
   * Says which model a call of the turn asks while it waits for it (BAZ-164); absent for a
   * helper, whose calls nothing shows.
   */
  asks?: SaysCallModel
}

/** A picture to start from, checked to be an image the models take. */
interface Reference {
  bytes: Buffer
  mimeType: string
  name: string
}

type Ready = Extract<ImageRoute, { ready: true }>

/**
 * A picture from a model of the llama-swap server (BAZ-148), at the route its listing gives: from
 * the prompt, or from the pictures to start from at its edits route, as OpenAI's API takes them.
 */
async function swapImages(
  route: Ready,
  prompt: string,
  references: readonly Reference[],
  signal: AbortSignal,
  opts: { fetch?: typeof fetch },
): Promise<string[]> {
  const { server } = route
  if (!server) throw new Error('llama-swap has no address')
  const fetchImpl = opts.fetch ?? swapFetch
  const model = await swapModel(server, route.modelId, 'images', { fetch: fetchImpl, signal })
  let response: Response
  if (references.length > 0) {
    const edits = model.also.find((path) => /\/images\/edits$/.test(path))
    if (!edits) throw new Error(`llama-swap's ${model.id} does not start from pictures`)
    const form = new FormData()
    form.append('model', model.id)
    form.append('prompt', prompt)
    form.append('n', '1')
    for (const reference of references)
      form.append(
        'image[]',
        new Blob([new Uint8Array(reference.bytes)], { type: reference.mimeType }),
        reference.name,
      )
    response = await fetchImpl(routeOf(server, edits), {
      method: 'POST',
      headers: server.headers,
      body: form,
      signal,
    })
  } else {
    response = await fetchImpl(routeOf(server, model.route ?? '/v1/images/generations'), {
      method: 'POST',
      headers: { ...server.headers, 'content-type': 'application/json' },
      body: JSON.stringify({ model: model.id, prompt, n: 1 }),
      signal,
    })
  }
  await requireOk(response, `llama-swap's ${model.id}`)
  const body = JSON.parse(await readCapped(response)) as { data?: Array<{ b64_json?: unknown }> }
  return (body.data ?? []).flatMap((entry) =>
    typeof entry.b64_json === 'string' ? [entry.b64_json] : [],
  )
}

/** The base64 images the provider returned. `pnpm check:real` calls it directly. */
export async function requestImages(
  route: Ready,
  prompt: string,
  references: readonly Reference[],
  signal: AbortSignal,
  opts: Pick<ImageHostOptions, 'codex' | 'fetch'>,
): Promise<string[]> {
  if (route.provider === LLAMA_SWAP) return swapImages(route, prompt, references, signal, opts)
  const fetchImpl = opts.fetch ?? fetch
  if (route.provider === 'openai-codex') {
    // The ChatGPT backend generates images as a tool of a chat model.
    const output = await responsesStream(
      CODEX_RESPONSES_URL,
      codexHeaders(
        await opts.codex.accessToken(signal).catch((error: unknown) => {
          if (signal.aborted) throw error
          // The sign-in ran out: nothing was asked for yet.
          throw new CannotTake(error instanceof Error ? error.message : String(error))
        }),
      ),
      {
        model: 'gpt-6-astra',
        instructions: 'Generate the requested image using the image generation tool.',
        input: [
          {
            role: 'user',
            content: [
              { type: 'input_text', text: prompt },
              ...references.map((reference) => ({
                type: 'input_image',
                image_url: `data:${reference.mimeType};base64,${reference.bytes.toString('base64')}`,
              })),
            ],
          },
        ],
        tools: [
          {
            type: 'image_generation',
            model: route.modelId,
            size: '1024x1024',
            output_format: 'png',
          },
        ],
        tool_choice: { type: 'image_generation' },
      },
      signal,
      fetchImpl,
    )
    return output.flatMap((item) =>
      item.type === 'image_generation_call' && typeof item.result === 'string' ? [item.result] : [],
    )
  }
  if (route.provider === 'openai' && references.length > 0) {
    // Pictures to start from go to the edits endpoint, as files.
    const form = new FormData()
    form.append('model', route.modelId)
    form.append('prompt', prompt)
    form.append('n', '1')
    form.append('size', '1024x1024')
    form.append('output_format', 'png')
    for (const reference of references) {
      form.append(
        'image[]',
        new Blob([new Uint8Array(reference.bytes)], { type: reference.mimeType }),
        reference.name,
      )
    }
    const response = await fetchImpl('https://api.openai.com/v1/images/edits', {
      method: 'POST',
      headers: { authorization: `Bearer ${route.apiKey}` },
      body: form,
      signal,
      redirect: 'error',
    })
    await assertOk(response)
    const body = JSON.parse(await readCapped(response)) as { data?: Array<{ b64_json?: unknown }> }
    return (body.data ?? []).flatMap((entry) =>
      typeof entry.b64_json === 'string' ? [entry.b64_json] : [],
    )
  }
  if (route.provider === 'openai') {
    const response = await fetchImpl('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: { authorization: `Bearer ${route.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: route.modelId,
        prompt,
        n: 1,
        size: '1024x1024',
        output_format: 'png',
      }),
      signal,
      redirect: 'error',
    })
    await assertOk(response)
    const body = JSON.parse(await readCapped(response)) as { data?: Array<{ b64_json?: unknown }> }
    return (body.data ?? []).flatMap((entry) =>
      typeof entry.b64_json === 'string' ? [entry.b64_json] : [],
    )
  }
  const models = createModels({
    authContext: { env: async () => undefined, fileExists: async () => false },
  })
  models.setProvider(openrouterProvider())
  const model = models.getModelOfType('image', 'openrouter', route.modelId)
  if (!model) throw new Error(`OpenRouter image model ${route.modelId} is not available`)
  // Pi gives a failed request as words: the connection that was never made is kept here.
  let lost: unknown
  const send = cappedFetch((input, init) =>
    fetchImpl(input, init).catch((error: unknown) => {
      lost = error
      throw error
    }),
  )
  const response = await models.generateImages(
    model,
    {
      input: [
        { type: 'text', text: prompt },
        ...references.map((reference) => ({
          type: 'image' as const,
          data: reference.bytes.toString('base64'),
          mimeType: reference.mimeType,
        })),
      ],
    },
    { apiKey: route.apiKey, signal, maxRetries: 0, fetch: send },
  )
  if (response.stopReason !== 'stop' && cannotTake(lost)) throw lost
  if (response.stopReason !== 'stop')
    throw refusal(
      response.errorMessage || `OpenRouter stopped: ${response.stopReason}`,
      Number(/^(\d{3})\b/.exec(response.errorMessage ?? '')?.[1]) || undefined,
      response.errorMessage ?? '',
    )
  return response.output.flatMap((part) => (part.type === 'image' ? [part.data] : []))
}

/** One host per turn: it counts the turn's calls and saves images into the turn's conversation. */
export function createImageGenerationHost(opts: ImageHostOptions): ImageGenerationHost {
  let calls = 0
  return {
    loading: (signal) => {
      const env = opts.env()
      return loadingNote(agentAbility(opts.db, opts.agentId, 'images', env).model, env, {
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
        signal: signal ? AbortSignal.any([opts.signal, signal]) : opts.signal,
      })
    },
    async generate(input: ImageGenerationInput) {
      const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : ''
      if (!prompt || Buffer.byteLength(prompt) > 8192)
        throw new Error('image_generate needs a prompt of at most 8 KiB')
      if (input.name !== undefined && !SAFE_NAME.test(input.name))
        throw new Error(
          'The image name must be a plain file name (letters, digits, space, _ . -; at most 120 characters)',
        )
      const references = (input.references ?? []).map((path) => readReference(opts, path))
      if (++calls > MAX_CALLS_PER_TURN)
        throw new Error('Image limit reached: at most four image_generate calls per turn')
      const env = opts.env()
      const pair = routePair(agentAbility(opts.db, opts.agentId, 'images', env), (model) =>
        imageRoute(env, opts.codex.connected(), model),
      )
      if ('reason' in pair) throw new Error(pair.reason)
      if (!input.background) {
        // The turn waits for it, so its line names the model meanwhile.
        return generateAndSave(pair, prompt, references, input, opts.signal, opts, opts.asks)
      }
      // In the background: the turn goes on, and the end of the turn does not stop it. Like a
      // video, it is recorded until its Agent is told, ends when the daemon stops, and an update
      // waits for it.
      makeInBackground({
        paths: opts.paths,
        wake: `image:${input.toolCallId}`,
        agentId: opts.agentId,
        conversationId: opts.conversationId,
        forOwner: opts.forOwner === true,
        what: 'picture',
        model: pair.first.model,
        make: (stop) => generateAndSave(pair, prompt, references, input, stop, opts),
        done: (output) => ({
          summary: 'A picture you asked for is ready',
          text: [
            `The picture is saved: ${output.files.map((file) => `"${file.name}" as result ${file.result.resultId}`).join(', ')}.${output.note ? ` ${output.note}` : ''}`,
            `Show it to the user with deliver_file and result set to ${output.files.map((file) => file.result.resultId).join(', then ')}, and say what it is.`,
          ].join('\n\n'),
        }),
        failed: (error) => ({
          summary: 'A picture you asked for could not be made',
          text: `${pair.first.model} failed: ${(error instanceof Error ? error.message : String(error)).replace(/\.$/, '')}. Tell the user, and try again only if it is worth it.`,
        }),
      })
      return { model: pair.first.model, files: [], pending: true }
    },
  }
}

function readReference(opts: ImageHostOptions, path: string): Reference {
  if (typeof path !== 'string' || !path) throw new Error('A reference is a path to a picture')
  if (!opts.readReference) throw new Error('This turn cannot read reference pictures')
  const bytes = opts.readReference(path)
  if (bytes.length > MAX_PICTURE_BYTES) throw new Error(`${path} is larger than 25 MiB`)
  const type = pictureType(bytes)
  // The image models take these three; a GIF is not one of them.
  if (!type || type.mimeType === 'image/gif')
    throw new Error(`${path} is not a PNG, JPEG or WebP picture`)
  return { bytes, mimeType: type.mimeType, name: `reference.${type.extension}` }
}

/** One model's pictures, decoded and checked. */
async function drawn(
  route: Ready,
  prompt: string,
  references: readonly Reference[],
  signal: AbortSignal,
  opts: ImageHostOptions,
) {
  // A llama-swap model may have to be loaded first, which takes as long as it takes: only the
  // turn's stop ends the wait for it (BAZ-148). Each model has the whole of the deadline.
  const wait =
    route.provider === LLAMA_SWAP
      ? signal
      : AbortSignal.any([signal, AbortSignal.timeout(DEADLINE_MS)])
  const images = (await requestImages(route, prompt, references, wait, opts)).slice(0, 4)
  if (!images.length) throw new Error(`${route.model} returned no image`)
  return images.map((data) => {
    const bytes = Buffer.from(data, 'base64')
    const type = pictureType(bytes)
    if (!type || type.mimeType === 'image/gif')
      throw new Error(`${route.model} returned data that is not a PNG, JPEG or WebP image`)
    return { bytes, ...type }
  })
}

async function generateAndSave(
  pair: Pair<ImageRoute>,
  prompt: string,
  references: readonly Reference[],
  input: ImageGenerationInput,
  signal: AbortSignal,
  opts: ImageHostOptions,
  says?: SaysCallModel,
): Promise<ImageGenerationOutput> {
  const {
    made: decoded,
    route,
    instead,
  } = await inTurn(pair, (chosen) =>
    askingModel(
      says,
      input.toolCallId,
      askedOf(chosen.modelId, chosen),
      () => drawn(chosen, prompt, references, signal, opts),
      opts.fetch,
    ),
  )
  const stem = (input.name ?? 'generated-image').replace(/\.(png|jpe?g|webp)$/i, '')
  // All images of the call are saved, or none (a disk that is full).
  const saved = results.publishAll(
    opts.db,
    decoded.map((image, index) => ({
      teamId: opts.teamId,
      agentId: opts.agentId,
      conversationId: opts.conversationId,
      toolCallId: input.toolCallId,
      sourceIndex: index,
      model: route.model,
      name: `${stem}${decoded.length > 1 ? `-${index + 1}` : ''}.${image.extension}`,
      mimeType: image.mimeType,
      bytes: image.bytes,
    })),
  )
  const files = saved.map((file) => ({
    name: file.name,
    mimeType: file.mimeType,
    result: { resultId: file.id },
  }))
  const note = insteadNote(instead)
  return { model: route.model, files, ...(note ? { note } : {}) }
}
