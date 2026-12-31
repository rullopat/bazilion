// `recall` asked the evaluation's questions about conversations, each as the sentence it is, in
// the conversation that holds its answer: what the tool lists is what the Agent reads, so the
// place of the right message among its lines is what is measured.

import { type RecallSource, recallTool } from '../../apps/daemon/src/runtime/tools/recall.ts'
import { type EvalAgent, type SaidQuestion, saidKey } from './conversations.ts'
import type { Found } from './score.ts'

type Branch = ReturnType<RecallSource['branch']>

/**
 * A conversation as its file holds it: every message of it, then a summary that stands for
 * them all and one message it kept.
 */
function summarized(conversation: EvalAgent['conversations'][number]): Branch {
  const entries: Record<string, unknown>[] = []
  const add = (entry: Record<string, unknown>): string => {
    const id = `entry-${entries.length + 1}`
    entries.push({ id, parentId: entries.at(-1)?.id ?? null, ...entry })
    return id
  }
  for (const message of conversation.messages) {
    add({
      type: 'message',
      timestamp: new Date(message.at).toISOString(),
      message: {
        role: message.role,
        content: [{ type: 'text', text: message.text }],
        timestamp: message.at,
      },
    })
  }
  const last = (conversation.messages.at(-1)?.at ?? 0) + 60_000
  const kept = add({
    type: 'message',
    timestamp: new Date(last).toISOString(),
    message: { role: 'user', content: [{ type: 'text', text: 'Let us go on.' }], timestamp: last },
  })
  add({
    type: 'compaction',
    timestamp: new Date(last).toISOString(),
    summary: 'What was arranged so far.',
    firstKeptEntryId: kept,
    tokensBefore: 20_000,
  })
  return entries as unknown as Branch
}

/** What `recall` lists for each question, asked in the question's own conversation. */
export async function recalled(
  agents: readonly EvalAgent[],
  questions: readonly SaidQuestion[],
): Promise<Found[]> {
  const sessions = new Map(
    agents.flatMap((agent) =>
      agent.conversations.map((conversation) => [conversation.id, summarized(conversation)]),
    ),
  )
  const found: Found[] = []
  for (const question of questions) {
    const branch = sessions.get(question.conversation)
    if (!branch) throw new Error(`the evaluation has no conversation ${question.conversation}`)
    const tool = recallTool({ branch: () => branch, secrets: [] })
    const started = performance.now()
    let listed: string
    try {
      listed = String(await tool.invoke({ query: question.ask }))
    } catch {
      // A search it refuses (too many words, before it took a sentence) lists nothing.
      listed = ''
    }
    const ms = Math.round(performance.now() - started)
    const numbers = [...listed.matchAll(/^#(\d+) · /gm)].map((match) => Number(match[1]))
    found.push({ keys: numbers.map((number) => saidKey(question.conversation, number)), ms })
  }
  return found
}
