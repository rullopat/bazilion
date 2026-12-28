// Pictures a model is not given: Pi puts a line of text in their place for one that reads text
// only. The message that brought them keeps which model that was, so the conversation says it,
// during the turn and afterwards.

import type { ReplyModel } from '@bazilion/api-types'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { Api, Model } from '@earendil-works/pi-ai'
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'
import { providerNameFromPi } from '../../core/providers.ts'

const UNREAD = 'bazilionPicturesUnread'

/** The model, as the conversation names it, when it is given no pictures; else undefined. */
export function readsNoPictures(model: Model<Api> | undefined): ReplyModel | undefined {
  if (!model || model.input.includes('image')) return undefined
  return { provider: providerNameFromPi(model.provider), model: model.id }
}

/** Marks each message the user role sends with pictures, in a session of a model that gets none. */
export function markUnreadPictures(model: ReplyModel): ExtensionFactory {
  return (pi) => {
    pi.on('message_end', ({ message }) => {
      if (message.role !== 'user' || typeof message.content === 'string') return undefined
      if (!message.content.some((part) => part.type === 'image')) return undefined
      return { message: { ...message, [UNREAD]: model } as AgentMessage }
    })
  }
}

/** The model a message's pictures were not given to. */
export function picturesUnread(message: AgentMessage): ReplyModel | undefined {
  return (message as { [UNREAD]?: ReplyModel })[UNREAD]
}
