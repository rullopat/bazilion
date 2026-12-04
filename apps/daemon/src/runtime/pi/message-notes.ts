// What the model is told with each message rather than in its tools or system prompt (issue
// #178). A provider caches the start of a request (the tools, the system prompt, the messages so
// far) and reads again everything after the first difference, so nothing there may change from
// one turn to the next. The time a message was sent comes from its own `timestamp`, and what the
// turn's start knew (messages from other Agents waiting unread) is kept with the message: neither
// changes afterwards. Both are added to the request only (Pi's `transformContext`); the
// transcript, which people read, keeps each message as it was written.

import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { AgentSession, ExtensionFactory } from '@earendil-works/pi-coding-agent'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

/** Where a message keeps the note of its turn's start in the transcript. */
export const TURN_NOTE = 'bazilionNote'

type UserMessage = Extract<AgentMessage, { role: 'user' }>

/** "[Sent Fri 2026-12-04 14:05]": when a message was sent, on this computer's clock. */
export function sentNote(timestamp: number): string {
  const date = new Date(timestamp)
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return `[Sent ${WEEKDAYS[date.getDay()]} ${day} ${pad(date.getHours())}:${pad(date.getMinutes())}]`
}

/** The note on messages from other Agents waiting unread when the turn started; none for none. */
export function unreadNote(count: number): string | undefined {
  if (count <= 0) return undefined
  const waiting =
    count === 1 ? 'A message from another Agent is' : `${count} messages from other Agents are`
  const them = count === 1 ? 'it' : 'them'
  const bear = count === 1 ? 'it bears' : 'they bear'
  return `[${waiting} waiting in your inbox, sent for you to know rather than to act on at once: read ${them} with \`read_inbox\` when ${bear} on what you are doing.]`
}

/**
 * Keeps `note` with the turn's own message, the first one the user role sends in this session, so
 * the transcript holds it and every later request shows it the same way.
 */
export function noteTurnMessage(note: string): ExtensionFactory {
  return (pi) => {
    let noted = false
    pi.on('message_end', (event) => {
      if (noted || event.message.role !== 'user') return undefined
      noted = true
      return { message: { ...event.message, [TURN_NOTE]: note } as AgentMessage }
    })
  }
}

/**
 * Each message the user role sends (the owner's, a schedule's run, a wake, another Agent's mail, a
 * helper's task) as the model gets it: its sent note first, its turn's note after its text. Other
 * messages (replies, tool results, summaries, Pi's own) are left as they are. The messages given
 * are never changed.
 */
export function withMessageNotes(messages: readonly AgentMessage[]): AgentMessage[] {
  return messages.map((message) => (message.role === 'user' ? notedMessage(message) : message))
}

function notedMessage(message: UserMessage): UserMessage {
  const { timestamp } = message
  const sent = Number.isFinite(timestamp) && timestamp > 0 ? sentNote(timestamp) : ''
  const kept = (message as { [TURN_NOTE]?: unknown })[TURN_NOTE]
  const note = typeof kept === 'string' ? kept : ''
  if (!sent && !note) return message
  const around = (text: string) =>
    [[sent, text].filter(Boolean).join('\n'), note].filter(Boolean).join('\n\n')
  const copy: UserMessage = { ...message, content: notedContent(message.content, around) }
  delete (copy as { [TURN_NOTE]?: unknown })[TURN_NOTE]
  return copy
}

function notedContent(
  content: UserMessage['content'],
  around: (text: string) => string,
): UserMessage['content'] {
  if (typeof content === 'string') return around(content)
  const first = content.findIndex((part) => part.type === 'text')
  if (first === -1) return [{ type: 'text', text: around('') }, ...content]
  return content.map((part, index) =>
    index === first && part.type === 'text' ? { ...part, text: around(part.text) } : part,
  )
}

/**
 * Gives the model each message with its notes (`withMessageNotes`) in every request of the
 * session. Wraps the context transform Pi installs for its own projections, after them.
 */
export function noteMessages(session: AgentSession): void {
  const piTransform = session.agent.transformContext
  session.agent.transformContext = async (messages, signal) => {
    const transformed = piTransform ? await piTransform(messages, signal) : messages
    return withMessageNotes(transformed)
  }
}
