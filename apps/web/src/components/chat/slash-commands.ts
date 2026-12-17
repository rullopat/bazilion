// The commands typed in the composer: `/context`, `/compact`, `/new` and `/help`. What each says
// back is a note in the conversation, in the words the rest of the page uses.

import type {
  ChatCompactRequest,
  ChatCompactResponse,
  ChatContextResponse,
} from '@bazilion/api-types'
import { api, errorMessage } from '../../lib/api'

export const SLASH_HELP = [
  'Commands you can type here:',
  '/context: what the Agent’s next turn carries, its instructions, tools, skills and this conversation',
  '/compact: summarize the older messages now, as happens on its own when the model’s window fills; words after it say what the summary is to keep (/compact keep the budget figures)',
  '/new: start a new conversation; this one stays in the conversation menu, and words after it wait in the field for the new one',
  '/help: this list',
].join('\n')

/** The command and the text after it, as it was typed (its lines included). */
export function parseSlashCommand(text: string): { command: string; rest: string } | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('/')) return null
  const command = trimmed.split(/\s/, 1)[0] ?? ''
  return { command: command.toLowerCase(), rest: trimmed.slice(command.length).trim() }
}

/** Numbers as the rest of the page writes them, whatever the browser's language. */
const number = (value: number) => value.toLocaleString('en')

const tokens = (value: number) => `about ${number(value)} token${value === 1 ? '' : 's'}`

function size(bytes: number): string {
  if (bytes < 1024) return `${number(bytes)} bytes`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${number(count)} ${count === 1 ? one : many}`
}

/** What the next turn of the Agent would carry, by part, with the largest of each listed first. */
export function formatContext(context: ChatContextResponse, agentName: string): string {
  const { systemPrompt, tools, skills, history, totals, window } = context
  const lines = [
    `What ${agentName}’s next turn carries, on ${context.model}:`,
    '',
    `Instructions: ${tokens(systemPrompt.tokens)}.`,
    ...systemPrompt.files.map((file) => `  ${file.name}: ${tokens(file.tokens)}`),
    '',
    `Tools: ${plural(tools.count, 'tool')}, ${tokens(Math.ceil((tools.listChars + tools.schemaChars) / 4))} of definitions.`,
  ]
  const largest = tools.entries.slice(0, 5)
  if (largest.length > 0) {
    lines.push(`  The largest: ${largest.map((tool) => tool.name).join(', ')}.`)
  }
  if (skills.count > 0) {
    lines.push('', `Skills: ${plural(skills.count, 'skill')}.`)
    for (const skill of skills.entries.slice(0, 10)) {
      lines.push(`  ${skill.name}: ${tokens(Math.ceil(skill.blockChars / 4))}`)
    }
    if (skills.count > 10) lines.push(`  and ${plural(skills.count - 10, 'more', 'more')}`)
  }
  const summaries =
    history.compactionEntries === 0
      ? ''
      : history.compactionEntries === 1
        ? ', summarized once'
        : `, summarized ${number(history.compactionEntries)} times`
  lines.push(
    '',
    `This conversation: ${plural(history.messageEntries, 'message')}${summaries}, ${tokens(history.tokensEstimate)} (${size(history.bytes)} on disk).`,
    '',
    `In all, ${tokens(totals.tokens)}.`,
  )
  if (window.tokens !== null && window.window !== null) {
    lines.push(
      `The model last read ${number(window.tokens)} of the ${number(window.window)} tokens its window holds.`,
    )
  } else if (window.window !== null) {
    lines.push(`The model’s window holds ${number(window.window)} tokens.`)
  }
  return lines.join('\n')
}

/** What `/compact` did, said after the conversation shows its summary divider. */
export function formatCompaction(result: ChatCompactResponse): string {
  const kept =
    result.keptTail > 0
      ? `, and the latest ${result.keptTail === 1 ? 'message' : `${number(result.keptTail)} messages`} as they are`
      : ''
  const figures =
    result.tokensAfter > 0
      ? ` The conversation went from ${tokens(result.tokensBefore)} to ${tokens(result.tokensAfter)}.`
      : ` It was ${tokens(result.tokensBefore)}.`
  return `Summarized the older messages: the Agent now reads the summary in their place${kept}. You can still read them: Earlier messages, where the conversation starts, shows them.${figures}`
}

/** What a slash command needs from the chat it runs in. */
export interface SlashCommandChat {
  /** The Agent's API path. */
  base: string
  agentName: string
  /** Messages in the saved history: /compact needs two. */
  messageCount: number
  pushNote: (content: string) => void
  /** Starts a new conversation, as the conversation menu's own item does. */
  onNewConversation: () => void
  /** /compact holds the chat as a turn does, from its request until the answer. */
  setCompacting: (compacting: boolean) => void
  /** Loads the conversation again, in place, so that it shows the summary. */
  reload: () => Promise<void>
}

/** What a command that ran leaves in the composer: the words `/new` keeps for the new one. */
export interface SlashCommandResult {
  keep: string
}

async function compact(instructions: string, chat: SlashCommandChat) {
  if (chat.messageCount < 2) {
    chat.pushNote('There is nothing to summarize yet: that takes two messages or more.')
    return
  }
  chat.setCompacting(true)
  let result: ChatCompactResponse
  try {
    // The words after it guide the summary, as `bazilion agent chat-compact --instructions` does.
    const body: ChatCompactRequest = instructions ? { customInstructions: instructions } : {}
    result = await api<ChatCompactResponse>(`${chat.base}/chat/compact`, { body })
  } catch (error) {
    chat.pushNote(`The conversation was not summarized: ${errorMessage(error)}`)
    return
  } finally {
    chat.setCompacting(false)
  }
  await chat.reload()
  chat.pushNote(formatCompaction(result))
}

/** Runs `command` when it is a slash command, with `rest`, the text typed after it; null otherwise. */
export async function runSlashCommand(
  command: string,
  rest: string,
  chat: SlashCommandChat,
): Promise<SlashCommandResult | null> {
  switch (command) {
    case '/help':
      chat.pushNote(SLASH_HELP)
      return { keep: '' }
    case '/context':
      try {
        const context = await api<ChatContextResponse>(`${chat.base}/chat/context`)
        chat.pushNote(formatContext(context, chat.agentName))
      } catch (error) {
        chat.pushNote(`What the next turn carries could not be read: ${errorMessage(error)}`)
      }
      return { keep: '' }
    case '/new':
      chat.onNewConversation()
      // Not sent: it waits in the field, for the new conversation.
      return { keep: rest }
    case '/compact':
      await compact(rest, chat)
      return { keep: '' }
    default:
      return null
  }
}
