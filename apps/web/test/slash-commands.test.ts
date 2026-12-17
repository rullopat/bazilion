// The commands typed in the composer answer in plain words, and act in place: /compact loads the
// conversation again without reloading the page, /new starts a new conversation. What is typed
// after them counts: what /compact is to keep, the text /new leaves for the new conversation.
import type { ChatCompactResponse, ChatContextResponse } from '@bazilion/api-types'
import { beforeEach, expect, test, vi } from 'vitest'

const answers = vi.hoisted(() => new Map<string, unknown>())
const sent = vi.hoisted(() => [] as { path: string; body: unknown }[])
vi.mock('../src/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/api')>()),
  api: vi.fn(async (path: string, init?: { body?: unknown }) => {
    sent.push({ path, body: init?.body })
    const answer = answers.get(path)
    if (answer instanceof Error) throw answer
    return answer
  }),
}))

const { SLASH_HELP, formatCompaction, formatContext, parseSlashCommand, runSlashCommand } =
  await import('../src/components/chat/slash-commands.ts')

const base = '/api/agents/a1'

function chat(messageCount = 4) {
  const notes: string[] = []
  const calls: string[] = []
  return {
    notes,
    calls,
    chat: {
      base,
      agentName: 'Mira',
      messageCount,
      pushNote: (note: string) => notes.push(note),
      onNewConversation: () => calls.push('new'),
      setCompacting: (on: boolean) => calls.push(on ? 'hold' : 'release'),
      reload: async () => {
        calls.push('reload')
      },
    },
  }
}

const context: ChatContextResponse = {
  agentId: '0b9d6c1e-2f43-4c55-9d1a-6f2c1f3e8a70',
  model: 'lmstudio:paper-coder-32b',
  systemPrompt: {
    chars: 12_344,
    tokens: 3_086,
    files: [{ name: 'SOUL.md', chars: 4_000, tokens: 1_000 }],
    skillsListChars: 0,
    teamListChars: 0,
    userMdChars: 0,
    memoryHintChars: 0,
  },
  tools: {
    count: 31,
    listChars: 12_000,
    schemaChars: 28_000,
    entries: [
      { name: 'bash', schemaChars: 3_000, descriptionChars: 0, paramCount: 2 },
      { name: 'web_fetch', schemaChars: 2_000, descriptionChars: 0, paramCount: 1 },
    ],
  },
  skills: { count: 1, entries: [{ name: 'brand-voice', blockChars: 2_000 }] },
  team: { id: 'launch', name: 'Launch', path: '/x', userMdChars: 0 },
  history: {
    messageEntries: 12,
    compactionEntries: 1,
    chars: 12_000,
    bytes: 48_128,
    tokensEstimate: 3_000,
  },
  totals: { chars: 64_000, tokens: 16_000 },
  window: { tokens: 41_000, window: 272_000 },
}

beforeEach(() => {
  answers.clear()
  sent.length = 0
})

test('/context says what the next turn carries in words, not as a debug dump', () => {
  const text = formatContext(context, 'Mira')
  expect(text).toContain('What Mira’s next turn carries, on lmstudio:paper-coder-32b:')
  expect(text).toContain('Instructions: about 3,086 tokens.')
  // A tool is its description and its parameters: the model is sent both.
  expect(text).toContain('Tools: 31 tools, about 10,000 tokens of definitions.')
  expect(text).toContain('The largest: bash, web_fetch.')
  expect(text).toContain('This conversation: 12 messages, summarized once, about 3,000 tokens')
  expect(text).toContain('In all, about 16,000 tokens.')
  expect(text).toContain('The model last read 41,000 of the 272,000 tokens its window holds.')
  for (const debug of [context.agentId, 'TOTAL', 'tok)', 'chars', 'context for']) {
    expect(text).not.toContain(debug)
  }
})

test('/compact says what it did in words', () => {
  const result: ChatCompactResponse = {
    before: 40,
    after: 41,
    summarized: 0,
    keptTail: 11,
    tokensBefore: 24_000,
    tokensAfter: 3_000,
    summary: '…',
  }
  const text = formatCompaction(result)
  expect(text).toBe(
    'Summarized the older messages: the Agent now reads the summary in their place, and the latest 11 messages as they are. You can still read them: Earlier messages, where the conversation starts, shows them. The conversation went from about 24,000 tokens to about 3,000 tokens.',
  )
  expect(formatCompaction({ ...result, keptTail: 0, tokensAfter: 0 })).toBe(
    'Summarized the older messages: the Agent now reads the summary in their place. You can still read them: Earlier messages, where the conversation starts, shows them. It was about 24,000 tokens.',
  )
  for (const debug of ['→', 'tok)', 'reloading', 'entries']) expect(text).not.toContain(debug)
})

test('/compact loads the conversation again in place, then says what it did', async () => {
  answers.set(`${base}/chat/compact`, {
    before: 10,
    after: 11,
    summarized: 0,
    keptTail: 2,
    tokensBefore: 9_000,
    tokensAfter: 1_000,
    summary: '…',
  } satisfies ChatCompactResponse)
  // The page is never reloaded: a page reload would end what else is going on in it.
  const reload = vi.fn()
  vi.stubGlobal('window', { location: { reload } })
  vi.useFakeTimers()
  try {
    const run = chat()
    expect(await runSlashCommand('/compact', '', run.chat)).toEqual({ keep: '' })
    expect(run.calls).toEqual(['hold', 'release', 'reload'])
    expect(sent).toEqual([{ path: `${base}/chat/compact`, body: {} }])
    expect(run.notes).toHaveLength(1)
    expect(run.notes[0]).toMatch(/^Summarized the older messages/)
    vi.runAllTimers()
    expect(reload).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

test('the words after /compact tell the summary what to keep', async () => {
  answers.set(`${base}/chat/compact`, {
    before: 10,
    after: 11,
    summarized: 0,
    keptTail: 2,
    tokensBefore: 9_000,
    tokensAfter: 1_000,
    summary: '…',
  } satisfies ChatCompactResponse)
  const typed = parseSlashCommand('/compact focus on the budget\nand the dates')
  expect(typed).toEqual({ command: '/compact', rest: 'focus on the budget\nand the dates' })
  const run = chat()
  expect(await runSlashCommand('/compact', typed?.rest ?? '', run.chat)).toEqual({ keep: '' })
  expect(sent).toEqual([
    {
      path: `${base}/chat/compact`,
      body: { customInstructions: 'focus on the budget\nand the dates' },
    },
  ])
  expect(SLASH_HELP).toContain('words after it say what the summary is to keep')
})

test('/compact with too little to summarize, or refused, says so plainly', async () => {
  const few = chat(1)
  await runSlashCommand('/compact', '', few.chat)
  expect(few.notes).toEqual(['There is nothing to summarize yet: that takes two messages or more.'])
  expect(few.calls).toEqual([])

  answers.set(`${base}/chat/compact`, new Error('the model is not reachable'))
  const refused = chat()
  await runSlashCommand('/compact', '', refused.chat)
  expect(refused.notes).toEqual(['The conversation was not summarized: the model is not reachable'])
  expect(refused.calls).toEqual(['hold', 'release'])
})

test('/new starts a new conversation; /help lists the commands; other text is a message', async () => {
  const run = chat()
  expect(await runSlashCommand('/new', '', run.chat)).toEqual({ keep: '' })
  expect(run.calls).toEqual(['new'])
  expect(await runSlashCommand('/help', '', run.chat)).toEqual({ keep: '' })
  expect(run.notes).toEqual([SLASH_HELP])
  expect(SLASH_HELP).toContain('/new: start a new conversation')
  expect(SLASH_HELP).not.toMatch(/\[N\]|—/)
  expect(await runSlashCommand('/usr/bin', '', run.chat)).toBeNull()
  expect(parseSlashCommand('Plan the launch')).toBeNull()
})

test('the text after /new waits in the field for the new conversation, not sent', async () => {
  const typed = parseSlashCommand('  /NEW Plan the launch:\n- budget  ')
  expect(typed).toEqual({ command: '/new', rest: 'Plan the launch:\n- budget' })
  const run = chat()
  expect(await runSlashCommand('/new', typed?.rest ?? '', run.chat)).toEqual({
    keep: 'Plan the launch:\n- budget',
  })
  expect(run.calls).toEqual(['new'])
  // Nothing went to the daemon: the new conversation's first message is still to be sent.
  expect(sent).toEqual([])
  expect(SLASH_HELP).toContain('words after it wait in the field for the new one')
})
