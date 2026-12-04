// Videos (BAZ-095): one short clip with sound from a prompt, or from a picture as its first frame,
// through the chosen route. xAI and MiniMax run a job and are asked about it until they say it is
// done or failed: a look that gets no answer (the network, a provider busy for a moment) is asked
// again, since the job, already paid for, goes on at the provider. Gemini Omni answers the request
// itself when the video is made. Endpoints and fields as each provider documented them on
// 2026-11-27.

import type { ChosenRoute, VideoRouteDef } from '../../core/media-routes.ts'
import { type Fetch, mediaType, okBytes, okJson, pause, requireOk } from './http.ts'

export type VideoShape = 'landscape' | 'portrait' | 'square'

export interface VideoRequest {
  prompt: string
  seconds: number
  shape: VideoShape
  /** The first frame, when the video starts from a picture. */
  image?: { bytes: Buffer; mimeType: string }
}

/** What each route takes, from its provider's documentation: lengths in whole seconds, shapes. */
export const VIDEO_CHOICES: Record<
  VideoRouteDef['id'],
  { seconds: { least: number; most: number }; shapes: readonly VideoShape[] }
> = {
  'xai:grok-imagine-video-1.5': {
    seconds: { least: 1, most: 15 },
    shapes: ['landscape', 'portrait', 'square'],
  },
  'google:gemini-omni-1.2-flash': {
    seconds: { least: 3, most: 15 },
    shapes: ['landscape', 'portrait'],
  },
  'minimax:MiniMax-H3': {
    seconds: { least: 4, most: 15 },
    shapes: ['landscape', 'portrait', 'square'],
  },
}

const RATIO: Record<VideoShape, string> = { landscape: '16:9', portrait: '9:16', square: '1:1' }

/** How often a job is asked about, as each provider suggests. */
const LOOK_EVERY_MS = { xai: 5_000, minimax: 10_000 } as const

type Ready = Extract<ChosenRoute<VideoRouteDef>, { ready: true }>

export interface VideoOptions {
  fetch?: Fetch
  signal?: AbortSignal
  /** Tests shorten the wait between looks at a job. */
  pause?: (ms: number, signal?: AbortSignal) => Promise<void>
}

export interface MadeVideo {
  bytes: Buffer
  mimeType: string
  extension: string
}

/** Check a request against what the route takes; throws with what it does take. */
export function checkVideoRequest(route: VideoRouteDef, request: VideoRequest): void {
  const choices = VIDEO_CHOICES[route.id]
  const { least, most } = choices.seconds
  if (!Number.isInteger(request.seconds) || request.seconds < least || request.seconds > most)
    throw new Error(`${route.model} makes videos of ${least} to ${most} whole seconds`)
  if (!choices.shapes.includes(request.shape))
    throw new Error(`${route.model} makes ${choices.shapes.join(' or ')} videos`)
}

const dataUrl = (image: { bytes: Buffer; mimeType: string }) =>
  `data:${image.mimeType};base64,${image.bytes.toString('base64')}`

/**
 * The provider's answer to `ask`, read by `read`; null when none came: the request failed on the
 * network (a computer that slept, a connection that dropped, a body cut short) or the provider was
 * busy for a moment (429, 5xx). The job is still there at the provider then, so it is asked about
 * again. Only the provider's own answer ends it (a refusal throws with its reason), or `signal`.
 */
async function answer<T>(
  ask: () => Promise<Response>,
  read: (response: Response) => Promise<T>,
  model: string,
  signal: AbortSignal | undefined,
): Promise<T | null> {
  let response: Response
  try {
    response = await ask()
  } catch (error) {
    if (signal?.aborted) throw error
    return null
  }
  if (response.status === 429 || response.status >= 500) {
    await response.body?.cancel().catch(() => {})
    return null
  }
  await requireOk(response, model)
  try {
    return await read(response)
  } catch (error) {
    if (signal?.aborted) throw error
    return null
  }
}

/** A look at a running job: its JSON, or null to ask again (`answer`). */
function look<T>(ask: () => Promise<Response>, model: string, signal?: AbortSignal) {
  return answer(ask, (response) => response.json() as Promise<T>, model, signal)
}

/** The bytes of what a finished job made, fetched until they come (`answer`). */
async function madeBytes(
  ask: () => Promise<Response>,
  every: number,
  options: { wait: NonNullable<VideoOptions['pause']>; model: string; signal?: AbortSignal },
): Promise<Buffer> {
  for (;;) {
    const read = (response: Response) => response.arrayBuffer()
    const bytes = await answer(ask, read, options.model, options.signal)
    if (bytes) return Buffer.from(bytes)
    await options.wait(every, options.signal)
  }
}

/** The finished video's address: only https, from the provider's answer. */
function videoAddress(url: string, model: string): string {
  if (new URL(url).protocol !== 'https:')
    throw new Error(`${model} gave a video address that is not https`)
  return url
}

function asVideo(bytes: Buffer, model: string): MadeVideo {
  const type = mediaType(bytes)
  if (!type?.mimeType.startsWith('video/')) throw new Error(`${model} returned no video`)
  return { bytes, ...type }
}

export async function generateVideo(
  chosen: Ready,
  request: VideoRequest,
  options: VideoOptions = {},
): Promise<MadeVideo> {
  checkVideoRequest(chosen.route, request)
  const fetchImpl = options.fetch ?? fetch
  const wait = options.pause ?? pause
  const { signal } = options
  const model = chosen.route.model
  switch (chosen.route.provider) {
    case 'xai': {
      const auth = { authorization: `Bearer ${chosen.apiKey}` }
      const started = await okJson<{ request_id?: string }>(
        await fetchImpl('https://api.x.ai/v1/videos/generations', {
          method: 'POST',
          headers: { ...auth, 'content-type': 'application/json' },
          body: JSON.stringify({
            model: chosen.modelId,
            prompt: request.prompt,
            duration: request.seconds,
            aspect_ratio: RATIO[request.shape],
            resolution: '720p',
            ...(request.image ? { image: { url: dataUrl(request.image) } } : {}),
          }),
          ...(signal ? { signal } : {}),
        }),
        model,
      )
      if (!started.request_id) throw new Error(`${model} started no job`)
      const jobUrl = `https://api.x.ai/v1/videos/${encodeURIComponent(started.request_id)}`
      for (;;) {
        await wait(LOOK_EVERY_MS.xai, signal)
        const job = await look<{
          status?: string
          video?: { url?: string }
          error?: { message?: string }
        }>(() => fetchImpl(jobUrl, { headers: auth, ...(signal ? { signal } : {}) }), model, signal)
        // No answer this time, or still making it: ask again.
        if (!job || job.status === 'pending') continue
        if (job.status !== 'done')
          throw new Error(
            job.error?.message || `${model} ended the job: ${job.status ?? 'no status'}`,
          )
        if (!job.video?.url) throw new Error(`${model} held the video back (moderation)`)
        // A temporary address on xAI's own host: fetched without the key.
        const address = videoAddress(job.video.url, model)
        return asVideo(
          await madeBytes(() => fetchImpl(address, signal ? { signal } : {}), LOOK_EVERY_MS.xai, {
            wait,
            model,
            ...(signal ? { signal } : {}),
          }),
          model,
        )
      }
    }
    case 'google': {
      const body = await okJson<{
        status?: string
        error?: { message?: string }
        steps?: { type?: string; content?: { type?: string; data?: string; uri?: string }[] }[]
      }>(
        await fetchImpl('https://generativelanguage.googleapis.com/v1beta/interactions', {
          method: 'POST',
          headers: {
            'x-goog-api-key': chosen.apiKey,
            'content-type': 'application/json',
            'api-revision': '2026-05-20',
          },
          body: JSON.stringify({
            model: chosen.modelId,
            input: request.image
              ? [
                  { type: 'text', text: request.prompt },
                  {
                    type: 'image',
                    data: request.image.bytes.toString('base64'),
                    mime_type: request.image.mimeType,
                  },
                ]
              : request.prompt,
            response_format: {
              type: 'video',
              aspect_ratio: RATIO[request.shape],
              resolution: '720p',
              duration: `${request.seconds}s`,
              delivery: 'inline',
            },
            store: false,
            background: false,
            stream: false,
          }),
          ...(signal ? { signal } : {}),
        }),
        model,
      )
      if (body.status && body.status !== 'completed')
        throw new Error(body.error?.message || `${model} ended ${body.status}`)
      const video = (body.steps ?? [])
        .flatMap((step) => step.content ?? [])
        .find((part) => part.type === 'video')
      if (video?.data) return asVideo(Buffer.from(video.data, 'base64'), model)
      if (video?.uri && new URL(video.uri).host === 'generativelanguage.googleapis.com') {
        return asVideo(
          await okBytes(
            await fetchImpl(video.uri, {
              headers: { 'x-goog-api-key': chosen.apiKey },
              ...(signal ? { signal } : {}),
            }),
            model,
          ),
          model,
        )
      }
      throw new Error(`${model} returned no video`)
    }
    case 'minimax': {
      const auth = { authorization: `Bearer ${chosen.apiKey}` }
      const started = await okJson<{ task_id?: string }>(
        await fetchImpl('https://api.minimax.io/v2/video_generation', {
          method: 'POST',
          headers: { ...auth, 'content-type': 'application/json' },
          body: JSON.stringify({
            model: chosen.modelId,
            content: [
              { type: 'text', text: request.prompt },
              ...(request.image
                ? [
                    {
                      type: 'image_url',
                      image_url: { url: dataUrl(request.image) },
                      role: 'first_frame',
                    },
                  ]
                : []),
            ],
            resolution: '768P',
            duration: request.seconds,
            // From a picture the video takes the picture's shape.
            ratio: request.image ? 'adaptive' : RATIO[request.shape],
          }),
          ...(signal ? { signal } : {}),
        }),
        model,
      )
      if (!started.task_id) throw new Error(`${model} started no job`)
      const taskUrl = `https://api.minimax.io/v2/query/video_generation/${encodeURIComponent(started.task_id)}`
      for (;;) {
        await wait(LOOK_EVERY_MS.minimax, signal)
        const looked = await look<{
          task?: { status?: string; content?: { url?: string }; error?: { message?: string } }
        }>(
          () => fetchImpl(taskUrl, { headers: auth, ...(signal ? { signal } : {}) }),
          model,
          signal,
        )
        // No answer this time, or still making it: ask again.
        const task = looked?.task
        if (!looked || task?.status === 'queued' || task?.status === 'running') continue
        if (task?.status !== 'succeeded')
          throw new Error(
            task?.error?.message || `${model} ended the job: ${task?.status ?? 'no status'}`,
          )
        if (!task.content?.url) throw new Error(`${model} returned no video`)
        const address = videoAddress(task.content.url, model)
        return asVideo(
          await madeBytes(
            () => fetchImpl(address, signal ? { signal } : {}),
            LOOK_EVERY_MS.minimax,
            { wait, model, ...(signal ? { signal } : {}) },
          ),
          model,
        )
      }
    }
  }
}
