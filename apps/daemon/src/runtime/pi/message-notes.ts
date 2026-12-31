// What the model is told with each message rather than in its tools or system prompt (issue
// #178). A provider caches the start of a request (the tools, the system prompt, the messages so
// far) and reads again everything after the first difference, so nothing there may change from
// one turn to the next. The time a message was sent comes from its own `timestamp`, and what the
// turn's start knew (messages from other Agents waiting unread) is kept with the message: neither
// changes afterwards. Both are added to the request only (Pi's `transformContext`); the
// transcript, which people read, keeps each message as it was written. A summary that stands
// for older messages is given with how many they are and where they can still be read
// (BAZ-156): the same words for as long as that summary is the latest.

import type { AgentMessage } from '@earendil-works/pi-agent-core'
import {
  type AgentSession,
  convertToLlm,
  type ExtensionFactory,
} from '@earendil-works/pi-coding-agent'
import { conversationHistory } from './history.ts'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

/** Where a message keeps the note of its turn's start in the transcript. */
export const TURN_NOTE = 'bazilionNote'

type UserMessage = Extract<AgentMessage, { role: 'user' }>

/** "Fri 2026-12-04 14:05": a moment on this computer's clock. */
function clock(timestamp: number): string {
  const date = new Date(timestamp)
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return `${WEEKDAYS[date.getDay()]} ${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** "[Sent Fri 2026-12-04 14:05]": when a message was sent, on this computer's clock. */
export function sentNote(timestamp: number): string {
  return `[Sent ${clock(timestamp)}]`
}

/** A message another Agent sent without waking its recipient, as the recipient's next turn gets it. */
export interface QuietMail {
  id: string
  /** The sender's id, and its name when it is still known. */
  from: string
  fromName: string | null
  sentAt: number
  text: string
  /** The answer to a message the recipient sent, by that message's id. */
  replyTo: string | null
  /** False when its sender asked for no answer. */
  reply: boolean
  /** Where the files it brought are, a line each, as the Agent's file tools name them. */
  files?: string[]
}

/**
 * The messages other Agents sent without waking the Agent, in full, with the turn that follows
 * them: they are its to read now, and are settled with the turn's end (lib/request-states.ts).
 * None, no note.
 */
export function quietMailNote(mail: readonly QuietMail[]): string | undefined {
  if (mail.length === 0) return undefined
  const one = mail.length === 1
  const lines = [
    `[${one ? 'A message from another Agent' : `${mail.length} messages from other Agents`}, sent without starting a turn of yours, ${one ? 'comes' : 'come'} with this one:]`,
    '',
  ]
  for (const m of mail) {
    const label = m.fromName ? `${m.fromName} (${m.from})` : m.from
    const about = m.replyTo ? `, reply to ${m.replyTo}` : m.reply ? '' : ', no reply asked'
    lines.push(`--- from ${label} (message ${m.id}${about}, sent ${clock(m.sentAt)}) ---`)
    // A line shaped like a header would start a message of its own: indented, it is the text.
    lines.push(m.text.replace(/^--- from /gm, ' --- from '), ...(m.files ?? []), '')
  }
  lines.push(
    `[${one ? 'It was' : 'They were'} sent for you to know rather than to act on at once: use ${one ? 'it' : 'them'} where ${one ? 'it bears' : 'they bear'} on what you are doing. ` +
      'Answer one with `send_message` and its `reply_to` only when it asks for an answer and is not marked "no reply asked"; a reply needs no answer.]',
  )
  return lines.join('\n')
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

/** What a summary is given with: how many messages it stands for, and where they are read. */
export function summaryNote(replaced: number): string {
  return `[This summary stands for messages 1 to ${replaced} of this conversation, which stay saved: \`recall\` searches them and reads them in full.]`
}

/**
 * The summary of a conversation's older messages as the model gets it: Pi's own words around
 * it, then `summaryNote`, when it replaced any message. `replaced` is asked only when the
 * messages hold a summary. Other messages are left as they are, and none is changed.
 */
export function withSummaryNote(
  messages: readonly AgentMessage[],
  replaced: () => number,
): AgentMessage[] {
  if (!messages.some((message) => message.role === 'compactionSummary')) return [...messages]
  const count = replaced()
  if (count < 1) return [...messages]
  return messages.map((message) => {
    if (message.role !== 'compactionSummary') return message
    const [given] = convertToLlm([message])
    if (given?.role !== 'user' || typeof given.content === 'string') return message
    const last = given.content.findLastIndex((part) => part.type === 'text')
    return {
      ...given,
      content: given.content.map((part, index) =>
        index === last && part.type === 'text'
          ? { ...part, text: `${part.text}\n\n${summaryNote(count)}` }
          : part,
      ),
    }
  })
}

/**
 * Gives the model each message with its notes (`withMessageNotes`) and the summary with its
 * own (`withSummaryNote`) in every request of the session. Wraps the context transform Pi
 * installs for its own projections, after them.
 */
export function noteMessages(session: AgentSession): void {
  const piTransform = session.agent.transformContext
  session.agent.transformContext = async (messages, signal) => {
    const transformed = piTransform ? await piTransform(messages, signal) : messages
    // The messages are given their notes first: the summary is no message anybody sent.
    return withSummaryNote(
      withMessageNotes(transformed),
      () => conversationHistory(session.sessionManager.getBranch()).compactions.at(-1)?.index ?? 0,
    )
  }
}
