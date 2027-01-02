// A picture drawn again as SVG (BAZ-167): a model of a llama-swap server that reads a picture and
// writes its shapes as markup. It is asked as a chat model is, with the picture alone and no
// limit on what it writes: the server lets it write until it is done or its window is full.

import type { ChosenRoute, MediaRouteDef } from '../../core/media-routes.ts'
import { routeOf, swapFetch, swapModel } from '../llama-swap.ts'
import { type Fetch, okJson } from './http.ts'

type Ready = Extract<ChosenRoute<MediaRouteDef>, { ready: true }>

export interface SvgOptions {
  fetch?: Fetch
  signal?: AbortSignal
}

/**
 * The drawing in what a model wrote: from its `<svg` to its last `</svg>`, so that words or a
 * code fence around it are left out. Null when it wrote none, or did not end it.
 */
export function svgIn(text: string): string | null {
  const from = text.search(/<svg[\s>]/i)
  // Looked for in the text itself: a copy in lower case can be longer, and its places are not
  // this one's.
  let to = -1
  for (const end of text.matchAll(/<\/svg>/gi)) to = end.index + end[0].length
  return from >= 0 && to > from ? text.slice(from, to) : null
}

/** `picture` as an SVG document, written by the chosen model. */
export async function pictureToSvg(
  chosen: Ready,
  picture: { bytes: Buffer; mimeType: string },
  options: SvgOptions = {},
): Promise<string> {
  const { server } = chosen
  if (!server) throw new Error(`${chosen.route.model} is not a model of a llama-swap server`)
  const ask = options.fetch ?? swapFetch
  const withSignal = options.signal ? { signal: options.signal } : {}
  const listed = await swapModel(server, chosen.modelId, 'svg', { fetch: ask, ...withSignal })
  const who = `llama-swap's ${listed.id}`
  const body = await okJson<{
    choices?: { message?: { content?: unknown }; finish_reason?: unknown }[]
  }>(
    await ask(routeOf(server, listed.route ?? '/v1/chat/completions'), {
      method: 'POST',
      headers: { ...server.headers, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: listed.id,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image_url',
                image_url: {
                  url: `data:${picture.mimeType};base64,${picture.bytes.toString('base64')}`,
                },
              },
            ],
          },
        ],
      }),
      ...withSignal,
    }),
    who,
  )
  const [choice] = body.choices ?? []
  const written = typeof choice?.message?.content === 'string' ? choice.message.content : ''
  const svg = svgIn(written)
  if (svg) return svg
  // Stopped by its window before the drawing was closed: half a drawing is not one.
  if (choice?.finish_reason === 'length')
    throw new Error(
      `${who} ran out of room before the drawing was done: the picture has more in it than the model can write. Try a simpler or a smaller one`,
    )
  throw new Error(`${who} wrote no SVG`)
}
