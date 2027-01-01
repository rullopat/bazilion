// The model a tool call asks, said while the call runs (BAZ-164): a picture's, a voice's, a
// transcription's. A turn's line names its chat model while that is asked; a call that asks
// another model names that one, and its fallback once that has stepped in. A model of a
// llama-swap server may be loaded first, for as long as that takes: the server's status says so
// as it does for the chat model (`swap-loading.ts`).

import type { CallModel } from '@bazilion/api-types'
import type { SwapServer } from '../core/llama-swap.ts'
import { listingOnce, watchLoading } from '../runtime/pi/swap-loading.ts'

/** Says the model a call asks, by the call's id; null once it has its answer. */
export type SaysCallModel = (callId: string, asks: CallModel | null) => void

export interface AskedModel {
  /** The model's name, as Setup shows it. */
  name: string
  /** Its llama-swap server and the name it is asked under there, for one of that server's. */
  swap?: { server: SwapServer; model: string }
}

/** The model of a route a host chose, under the name its kind of route shows it by. */
export const askedOf = (
  name: string,
  route: { modelId: string; server?: SwapServer },
): AskedModel => ({
  name,
  ...(route.server ? { swap: { server: route.server, model: route.modelId } } : {}),
})

/**
 * Make what a call asks `model` for, saying meanwhile that it asks it. Without `says` or an id
 * (a helper's call, one made in the background) nothing is said.
 */
export async function askingModel<T>(
  says: SaysCallModel | undefined,
  callId: string | undefined,
  model: AskedModel,
  make: () => Promise<T>,
  ask?: typeof fetch,
): Promise<T> {
  if (!says || !callId) return make()
  says(callId, { model: model.name })
  const stop = model.swap
    ? watchLoading({
        server: model.swap.server,
        name: model.swap.model,
        listing: listingOnce(model.swap.server, ask),
        ...(ask ? { fetch: ask } : {}),
        say: (loading) =>
          says(
            callId,
            loading
              ? {
                  model: loading.model,
                  loading: {
                    ...(loading.stage ? { stage: loading.stage } : {}),
                    ...(loading.share !== undefined ? { share: loading.share } : {}),
                  },
                }
              : { model: model.name },
          ),
      })
    : undefined
  try {
    return await make()
  } finally {
    stop?.()
    says(callId, null)
  }
}
