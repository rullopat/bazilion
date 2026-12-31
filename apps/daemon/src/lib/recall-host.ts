// `recall` with `everywhere`: the turn's Agent searches its other conversations, every message of
// them, and reads one by its id. Only the Agent's own conversations; stored credentials are taken
// out as `recall` does for the conversation it is in. The messages that hold every word are
// listed; when no conversation has one (a question written as a sentence seldom does), the ones
// that hold some of the words are, by how rare those are among all the messages. That reads
// every conversation that holds any of the words, so it is done only then.

import { join } from 'node:path'
import type { BazilionDb } from '../core/db/client.ts'
import type { Paths } from '../core/paths.ts'
import { branchOf } from '../runtime/pi/history.ts'
import { parseSessionText, readSessionText } from '../runtime/pi/session-file.ts'
import {
  numberedMessages,
  type Recalled,
  read,
  recallHits,
  recallWords,
  shareHeld,
  snippetOf,
  tellingWord,
  wordsHeld,
  wordWeights,
} from '../runtime/tools/recall.ts'
import type { RecallHost } from '../runtime/worker/ipc-protocol.ts'

/** The most hits listed for one conversation, and in all: the latest ones. Shapes output only. */
const HITS_PER_CONVERSATION = 4
const HITS_IN_ALL = 12

interface Row {
  id: string
  title: string
  updatedAt: number
}

export function createRecallHost(options: {
  db: BazilionDb
  paths: Paths
  agentId: string
  /** The conversation the turn is in: `recall` reads its own summarized part itself. */
  conversationId: string
  secrets: readonly string[]
}): RecallHost {
  const { db, paths, agentId } = options
  const directory = join(paths.agentDir(agentId), 'sessions')
  const others = (): Row[] =>
    db.raw
      .query<Row, [string, string]>(
        `SELECT id, title, updated_at AS updatedAt FROM agent_conversations
         WHERE agent_id = ? AND id != ? ORDER BY updated_at DESC, id`,
      )
      .all(agentId, options.conversationId)
  const messagesIn = (text: string, id: string) =>
    numberedMessages(branchOf(parseSessionText(text, id)), options.secrets)
  const messagesOf = (id: string) => messagesIn(readSessionText(directory, id), id)
  /** The daemon does other things between two conversations. */
  const pause = () => new Promise((resolve) => setImmediate(resolve))

  /**
   * The messages of the other conversations that hold some of the words, the ones that hold the
   * rarest first: what a word counts for is taken over every message of them all.
   */
  async function someWords(words: readonly string[], raw: readonly string[]) {
    /** Every message that holds a word: where it is and which words, without its text. */
    const holding: { row: Row; number: number; held: boolean[] }[] = []
    let total = 0
    for (const row of others()) {
      await pause()
      let messages: Recalled[]
      try {
        const text = readSessionText(directory, row.id)
        const lower = text.toLowerCase()
        if (!raw.some((word) => lower.includes(word))) {
          // None of its messages holds a word: they count among all the messages, one for each
          // line of the file, which is what a message takes.
          total += text.split('\n').length - 1
          continue
        }
        messages = messagesIn(text, row.id)
      } catch {
        continue
      }
      total += messages.length
      for (const message of messages) {
        const held = wordsHeld(message.text, words)
        if (held.some(Boolean)) holding.push({ row, number: message.number, held })
      }
    }
    const weights = wordWeights(
      total,
      words.map((_, word) => holding.filter((each) => each.held[word]).length),
    )
    const best = holding
      .map((each) => ({ ...each, share: shareHeld(each.held, weights) }))
      .filter((each) => each.share > 0)
      .sort((a, b) => b.share - a.share || b.row.updatedAt - a.row.updatedAt || b.number - a.number)
      .slice(0, HITS_IN_ALL)
    // Their text is read again: only that of the few that are listed.
    const read = new Map<string, Recalled[]>()
    const lines: string[] = []
    for (const hit of best) {
      let messages = read.get(hit.row.id)
      if (!messages) {
        await pause()
        try {
          messages = messagesOf(hit.row.id)
        } catch {
          continue
        }
        read.set(hit.row.id, messages)
      }
      const message = messages.find((each) => each.number === hit.number)
      if (!message) continue
      lines.push(
        `Conversation "${hit.row.title}" (id ${hit.row.id}) ${message.heading}: ${snippetOf(message.text, tellingWord(hit.held, weights, words))}`,
      )
    }
    return lines
  }

  return {
    async search(query) {
      const words = recallWords(query)
      // In the raw JSON a word reads as JSON writes it.
      const raw = words.map((word) => JSON.stringify(word).slice(1, -1))
      const lines: string[] = []
      let listed = 0
      let found = 0
      let conversations = 0
      for (const row of others()) {
        await pause()
        let text: string
        try {
          text = readSessionText(directory, row.id)
        } catch {
          continue
        }
        const lower = text.toLowerCase()
        if (!raw.every((word) => lower.includes(word))) continue
        let hits: ReturnType<typeof recallHits>
        try {
          hits = recallHits(messagesIn(text, row.id), words)
        } catch {
          continue
        }
        if (hits.length === 0) continue
        found += hits.length
        conversations++
        if (listed >= HITS_IN_ALL) continue
        const shown = hits.slice(-Math.min(HITS_PER_CONVERSATION, HITS_IN_ALL - listed))
        listed += shown.length
        lines.push(
          `Conversation "${row.title}" (id ${row.id}, last changed ${new Date(row.updatedAt).toISOString().slice(0, 10)}): ${hits.length} ${hits.length === 1 ? 'message holds' : 'messages hold'} every word`,
          ...shown.map((hit) => `  ${hit.heading}: ${hit.snippet}`),
        )
      }
      if (found === 0) {
        const none = `None of your other conversations holds every word of "${query}".`
        const some = words.length > 1 ? await someWords(words, raw) : []
        if (some.length === 0) return none
        return [
          `${none} ${some.length === 1 ? 'This message holds' : 'These messages hold'} some of its words; the ones that hold the rarest come first:`,
          ...some,
          'Read one in full with `conversation` and `from`.',
        ].join('\n')
      }
      return [
        ...lines,
        ...(listed < found
          ? [
              `${found - listed} more in ${conversations} conversations are not listed: add a word to narrow it.`,
            ]
          : []),
        'Read one in full with `conversation` and `from`.',
      ].join('\n')
    },
    async read(conversationId, from, count) {
      if (!others().some((row) => row.id === conversationId)) {
        throw new Error(
          conversationId === options.conversationId
            ? 'recall: that is this conversation; read its summarized part with `from` alone'
            : 'recall: you have no other conversation with that id',
        )
      }
      return read(messagesOf(conversationId), from, count, 'messages')
    },
  }
}
