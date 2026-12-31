// The messages a reader shows, and a turn's last frame cut to what follows them: for the page
// that streams a turn, and for one that joins it while it runs (BAZ-160).

import type { AgentFile, ChatFrame, ProviderMessage } from '@bazilion/api-types'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { Shown } from '../worker/ipc-protocol.ts'
import { piMessagesToProviderView } from './events.ts'
import { withImageRefs } from './session-file.ts'

/**
 * The messages a request says its client shows, when it says it well. `at` is null when the
 * client could not say when the last of them was written.
 */
export function shownToClient(known: unknown): Shown | null {
  if (!known || typeof known !== 'object') return null
  const { count, at } = known as { count?: unknown; at?: unknown }
  return typeof count === 'number' &&
    Number.isInteger(count) &&
    count > 0 &&
    (typeof at === 'number' || at === null)
    ? { count, at }
    : null
}

/**
 * A turn's last frame as its client is to have it. The worker sends the whole conversation, with
 * where its earlier parts are (`earlier`). A client that named the messages it shows (`known`)
 * is sent what follows them, when they are still the conversation's (the last of them written
 * at `known.at`): a long conversation is not sent whole again at the end of each turn. When they
 * are not (the transcript was cut or written anew), or when it could not say when the last was
 * written (`at` null), it is given the conversation as its reader opens it: from its latest
 * compaction on, with the earlier parts. A client that named none is given the conversation
 * whole, as before.
 */
export function afterKnown(frame: ChatFrame, known: Shown | null): ChatFrame {
  if (frame.kind !== 'done') return frame
  const { earlier, ...rest } = frame
  // Whole: the frame itself when it says nothing of parts.
  const whole = earlier ? rest : frame
  if (!known) return whole
  const last = whole.messages[known.count - 1]
  if (last && known.at !== null && last.at === known.at) {
    return { ...whole, messages: whole.messages.slice(known.count), from: known.count }
  }
  const start = earlier?.at(-1)?.to ?? 0
  return earlier && start > 0 ? { ...whole, messages: whole.messages.slice(start), earlier } : whole
}

/**
 * A user's message as the conversation shows it, for a reader told of it while its turn runs:
 * without the notes meant for the Agent, with its files. Its pictures are where the daemon
 * serves them once the message is saved (`entryId`: the entry it was saved as); before that,
 * and when nobody can say where, each has its type alone.
 */
export function userMessageShown(
  message: AgentMessage,
  options: {
    entryId?: string
    secrets: readonly string[]
    imageUrl: (ref: string) => string
    files: (named: string) => AgentFile | null
  },
): ProviderMessage {
  const { entryId, secrets, imageUrl, files } = options
  const read = entryId
    ? withImageRefs({ type: 'message', id: entryId, message } as Parameters<
        typeof withImageRefs
      >[0])
    : null
  const saved = read && read.type === 'message' ? read.message : message
  const [shown] = piMessagesToProviderView([saved as AgentMessage], secrets, imageUrl, files)
  const said: ProviderMessage = shown ?? { role: 'user', content: '' }
  if (entryId) return said
  const content = (message as { content?: unknown }).content
  const pictures = Array.isArray(content)
    ? content.flatMap((block: { type?: unknown; mimeType?: unknown }) =>
        block.type === 'image' && typeof block.mimeType === 'string'
          ? [{ mimeType: block.mimeType }]
          : [],
      )
    : []
  const { images: _bytes, ...rest } = said
  return pictures.length > 0 ? { ...rest, images: pictures } : rest
}
