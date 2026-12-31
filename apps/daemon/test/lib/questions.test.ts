import { randomUUID } from 'node:crypto'
import type { AgentQuestion } from '@bazilion/api-types'
import { expect, test, vi } from 'vitest'
import { _resetAgentTurnsForTest, stopAgentTurns } from '../../src/lib/agent-cancel.ts'
import {
  parseQuestionAnswer,
  parseQuestionInput,
  QUESTION_LIMITS,
  QuestionRegistry,
} from '../../src/lib/questions.ts'

const item = {
  prompt: 'Which output format?',
  choices: [{ label: 'Markdown', description: 'Readable text' }, { label: 'JSON' }],
  recommendedIndex: 0,
}
const input = { questions: [item] }
const context = () => ({ agentId: randomUUID(), conversationId: randomUUID() })
const pick = (index: number) => ({ kind: 'answers', answers: [{ kind: 'choice', index }] })

test('a question keeps its content, ignores unknown keys and rejects ambiguous or oversized input', () => {
  expect(parseQuestionInput({ ...input, recipient: 'someone-else' })).toEqual(input)
  expect(
    parseQuestionInput({
      questions: [{ ...item, prompt: 'x'.repeat(QUESTION_LIMITS.promptChars) }],
    }),
  ).toBeTruthy()
  for (const patch of [
    { prompt: 'x'.repeat(QUESTION_LIMITS.promptChars + 1) },
    { prompt: '  ' },
    { choices: [{ label: 'Only' }] },
    { choices: Array.from({ length: 5 }, (_, i) => ({ label: String(i) })) },
    { choices: [{ label: 'Yes' }, { label: ' yes ' }] },
    { choices: [{ label: 'Ａ' }, { label: 'A' }] },
    { choices: [{ label: 'a'.repeat(121) }, { label: 'B' }] },
    { choices: [{ label: 'A', description: 'x'.repeat(501) }, { label: 'B' }] },
    { recommendedIndex: -1 },
    { recommendedIndex: 2 },
    { recommendedIndex: 0.5 },
  ])
    expect(() => parseQuestionInput({ questions: [{ ...item, ...patch }] })).toThrow()
  for (const bad of [
    {},
    { questions: [] },
    { questions: [item], action: { reason: 'r', instructions: 'i' } },
  ])
    expect(() => parseQuestionInput(bad)).toThrow()
})

test('an answer is an existing choice, non-empty text or Skip, one per question', () => {
  for (const one of [
    { kind: 'choice', index: 1 },
    { kind: 'text', text: 'YAML' },
    { kind: 'skip' },
  ])
    expect(parseQuestionAnswer({ kind: 'answers', answers: [one] }, input)).toEqual({
      kind: 'answers',
      answers: [one],
    })
  expect(parseQuestionAnswer({ kind: 'skip' }, input)).toEqual({ kind: 'skip' })
  for (const one of [
    { kind: 'choice', index: 2 },
    { kind: 'choice', index: 0.5 },
    { kind: 'choice', index: '1' },
    { kind: 'choices', indexes: [0, 1] },
    { kind: 'text', text: '  ' },
    { kind: 'text', text: 'x'.repeat(QUESTION_LIMITS.answerChars + 1) },
    { kind: 'allow' },
    undefined,
  ])
    expect(() => parseQuestionAnswer({ kind: 'answers', answers: [one] }, input)).toThrow()
  // One answer per question, no more and no fewer.
  expect(() => parseQuestionAnswer({ kind: 'answers', answers: [] }, input)).toThrow(
    /one answer for each/,
  )
  expect(() => parseQuestionAnswer({ kind: 'done' }, input)).toThrow()
})

test('a question with several choices takes them together, in order and once each', () => {
  const card = {
    questions: [
      { ...item, multiple: true },
      { prompt: 'Why?', choices: [{ label: 'A' }, { label: 'B' }] },
    ],
  }
  expect(parseQuestionInput(card).questions?.[0]?.multiple).toBe(true)
  expect(
    parseQuestionAnswer(
      { kind: 'answers', answers: [{ kind: 'choices', indexes: [1, 0, 1] }, { kind: 'skip' }] },
      card,
    ),
  ).toEqual({ kind: 'answers', answers: [{ kind: 'choices', indexes: [0, 1] }, { kind: 'skip' }] })
})

test('the first answer wins and settles the waiting tool call once', async () => {
  const registry = new QuestionRegistry()
  const where = context()
  const { question, result } = registry.ask(where, input)
  expect(registry.list(where.agentId)).toEqual([question])
  expect(registry.list(randomUUID())).toEqual([])
  expect(() => registry.answer(where.agentId, question.id, pick(9))).toThrow()
  expect(registry.answer(randomUUID(), question.id, { kind: 'skip' })).toBe(false)
  expect(registry.answer(where.agentId, question.id, pick(1))).toBe(true)
  expect(registry.answer(where.agentId, question.id, { kind: 'skip' })).toBe(false)
  expect(await result).toEqual({
    questionId: question.id,
    question: input,
    kind: 'answer',
    answers: [{ kind: 'choice', index: 1 }],
  })
  expect(registry.list(where.agentId)).toEqual([])
  expect(registry.settled(question.id)).toBeUndefined()
})

test('Skip and the end of the turn settle without an answer', async () => {
  const registry = new QuestionRegistry()
  const skipped = registry.ask(context(), input)
  registry.answer(skipped.question.agentId, skipped.question.id, { kind: 'skip' })
  expect(await skipped.result).toMatchObject({ kind: 'no_answer', reason: 'skipped' })

  const turn = new AbortController()
  const cancelled = registry.ask(context(), input, turn.signal)
  turn.abort()
  expect(await cancelled.result).toMatchObject({ kind: 'no_answer', reason: 'cancelled' })
  expect(() => registry.ask(context(), input, turn.signal)).toThrow('turn has ended')
})

test('a card waits for its answer however long that takes', async () => {
  vi.useFakeTimers()
  try {
    const registry = new QuestionRegistry()
    const where = context()
    const { question, result } = registry.ask(where, input)
    // Longer than a card used to wait before the turn went on without an answer.
    await vi.advanceTimersByTimeAsync(6 * 60 * 60_000)
    expect(registry.get(question.id)).toBeDefined()
    expect(vi.getTimerCount()).toBe(0)
    expect(registry.answer(where.agentId, question.id, pick(0))).toBe(true)
    expect(await result).toMatchObject({ kind: 'answer' })
  } finally {
    vi.useRealTimers()
  }
})

/** A store as the home's, in memory. */
function memoryStore() {
  const kept = new Map<string, AgentQuestion>()
  return {
    kept,
    store: {
      // As the home keeps it: what it was when it was saved.
      save: (question: AgentQuestion) => kept.set(question.id, structuredClone(question)),
      remove: (id: string) => kept.delete(id),
    },
  }
}

test('what waits is kept: a card with the turn that waits for it, an action, a secret request', () => {
  const { kept, store } = memoryStore()
  const registry = new QuestionRegistry(() => {}, store)
  const where = context()
  const card = registry.ask({ ...where, turnId: 'turn-1' }, input).question
  expect(kept.get(card.id)).toMatchObject({ turnId: 'turn-1', question: input })
  registry.answer(where.agentId, card.id, pick(0))
  expect(kept.size).toBe(0)

  const action = registry.ask(where, { action: { reason: 'Sign in', instructions: 'Log in.' } })
  const secret = registry.askSecret(where, { name: 'API_KEY', reason: 'To call it' })
  expect([...kept.keys()].sort()).toEqual([action.question.id, secret.id].sort())
  registry.answer(where.agentId, action.question.id, { kind: 'cannot' })
  registry.answer(where.agentId, secret.id, { kind: 'decline' })
  expect(kept.size).toBe(0)
})

test('a card answered question by question is kept with what is answered so far', () => {
  const { kept, store } = memoryStore()
  const registry = new QuestionRegistry(() => {}, store)
  const where = context()
  const card = registry.ask(where, {
    questions: [item, { prompt: 'Tone?', choices: [{ label: 'Calm' }, { label: 'Bold' }] }],
  }).question
  registry.answerOne(where.agentId, card.id, 1, { kind: 'choice', index: 1 })
  expect(kept.get(card.id)?.answered).toEqual([null, { kind: 'choice', index: 1 }])
})

test("a card whose turn the daemon's stop cuts short stays kept, and one the owner stops does not", async () => {
  const { kept, store } = memoryStore()
  const registry = new QuestionRegistry(() => {}, store)
  const stopped = new AbortController()
  registry.ask(context(), input, stopped.signal)
  stopped.abort()
  expect(kept.size).toBe(0)

  const cut = new AbortController()
  const { question, result } = registry.ask(context(), input, cut.signal)
  try {
    void stopAgentTurns()
    cut.abort()
    expect(await result).toMatchObject({ kind: 'no_answer', reason: 'cancelled' })
    expect([...kept.keys()]).toEqual([question.id])
  } finally {
    _resetAgentTurnsForTest()
  }
})

test('after a restart a card is answered as before, and whoever goes on with its turn is told', () => {
  const { kept, store } = memoryStore()
  const where = context()
  const before = new QuestionRegistry(() => {}, store)
  const card = before.ask({ ...where, turnId: 'turn-1' }, input).question

  const after = new QuestionRegistry(() => {}, store)
  const told: unknown[] = []
  after.restore(kept.get(card.id) as AgentQuestion, (outcome) => told.push(outcome))
  expect(after.list(where.agentId)).toMatchObject([{ id: card.id, turnId: 'turn-1' }])
  // One card at a time still, the one put back included.
  expect(() => after.ask(where, input)).toThrow('still waiting')
  expect(after.answer(where.agentId, card.id, pick(1))).toBe(true)
  expect(told).toEqual([{ kind: 'answer', answers: [{ kind: 'choice', index: 1 }] }])
  expect(kept.size).toBe(0)
  expect(after.list()).toEqual([])
})

test('a card put back is dropped with nobody told when its turn is stopped', () => {
  const { kept, store } = memoryStore()
  const before = new QuestionRegistry(() => {}, store)
  const card = before.ask(context(), input).question
  const after = new QuestionRegistry(() => {}, store)
  const told = vi.fn()
  after.restore(kept.get(card.id) as AgentQuestion, told)
  after.drop(card.id)
  expect(after.list()).toEqual([])
  expect(kept.size).toBe(0)
  expect(told).not.toHaveBeenCalled()
})

test('a card put back is left in the home when the daemon stops, and whoever follows it is told it was not answered', async () => {
  const { kept, store } = memoryStore()
  const where = context()
  const card = new QuestionRegistry(() => {}, store).ask({ ...where, turnId: 'turn-1' }, input)
  const registry = new QuestionRegistry(() => {}, store)
  const told = vi.fn()
  registry.restore(kept.get(card.question.id) as AgentQuestion, told)
  const followed = registry.settled(card.question.id)

  registry.leave(card.question.id)
  expect(await followed).toMatchObject({ kind: 'no_answer', reason: 'cancelled' })
  expect(registry.list()).toEqual([])
  // The turn it is for is told nothing, and the next start still finds the card.
  expect(told).not.toHaveBeenCalled()
  expect([...kept.keys()]).toEqual([card.question.id])

  // An action and a secret request hold no turn: there is nothing to leave, and they wait on.
  const action = registry.ask(where, { action: { reason: 'Sign in', instructions: 'Log in.' } })
  registry.leave(action.question.id)
  registry.leave('never-asked')
  expect(registry.list().map((question) => question.id)).toEqual([action.question.id])
})

test('nothing is answered while the daemon stops, whatever was asked: it waits for the next start', async () => {
  const { _resetWakesForTest, takeWakes } = await import('../../src/lib/wakes.ts')
  _resetWakesForTest()
  const { kept, store } = memoryStore()
  const stored: string[] = []
  const registry = new QuestionRegistry((_agentId, _secret, value) => stored.push(value), store)
  const first = context()
  const second = context()
  const card = registry.ask(first, input)
  const two = registry.ask(second, { questions: [item, { ...item, prompt: 'And when?' }] })
  const action = registry.ask(first, { action: { reason: 'Sign in', instructions: 'Log in.' } })
  const secret = registry.askSecret(first, { name: 'API_KEY', reason: 'To call it' })
  const answered = vi.fn()
  void card.result.then(answered)
  try {
    void stopAgentTurns()
    // An answer now would wake nobody: it is refused, as one for a card that waits no more.
    expect(registry.answer(first.agentId, card.question.id, pick(1))).toBe(false)
    expect(
      registry.answerOne(second.agentId, two.question.id, 0, { kind: 'choice', index: 0 }),
    ).toBe(false)
    expect(registry.answer(first.agentId, action.question.id, { kind: 'done' })).toBe(false)
    expect(registry.answer(first.agentId, secret.id, { kind: 'secret', value: 's3cret' })).toBe(
      false,
    )
    await Promise.resolve()
    expect(answered).not.toHaveBeenCalled()
    // Nothing was stored, nobody is woken, and all of it still waits, in the home too.
    expect(stored).toEqual([])
    expect(takeWakes(first.agentId)).toEqual([])
    expect(registry.list()).toHaveLength(4)
    expect(kept.size).toBe(4)
    expect(kept.get(two.question.id)?.answered).toBeUndefined()
  } finally {
    _resetAgentTurnsForTest()
  }
  // A daemon that runs takes the answers as ever.
  expect(registry.answer(first.agentId, card.question.id, pick(1))).toBe(true)
  expect(answered).not.toHaveBeenCalled()
  expect(await card.result).toMatchObject({ kind: 'answer' })
})

test('after a restart an action and a secret request wait as they did, and their answer wakes the Agent', async () => {
  const { _resetWakesForTest, takeWakes } = await import('../../src/lib/wakes.ts')
  _resetWakesForTest()
  const { kept, store } = memoryStore()
  const where = context()
  const stored: string[] = []
  const before = new QuestionRegistry(() => {}, store)
  const action = before.ask(where, { action: { reason: 'Sign in', instructions: 'Log in.' } })
  const secret = before.askSecret(where, { name: 'API_KEY', reason: 'To call it' })

  const after = new QuestionRegistry((_agentId, _secret, value) => stored.push(value), store)
  for (const question of kept.values()) after.restore(question)
  expect(
    after
      .list(where.agentId)
      .map((question) => question.id)
      .sort(),
  ).toEqual([action.question.id, secret.id].sort())
  // The same request asked again is the one that waits.
  expect(after.askSecret(where, { name: 'API_KEY', reason: 'To call it' }).id).toBe(secret.id)
  expect(after.answer(where.agentId, action.question.id, { kind: 'done' })).toBe(true)
  expect(after.answer(where.agentId, secret.id, { kind: 'secret', value: 's3cret' })).toBe(true)
  expect(stored).toEqual(['s3cret'])
  expect(kept.size).toBe(0)
  expect(takeWakes(where.agentId).map((wake) => wake.summary)).toEqual([
    'The user did it: Sign in',
    'The user stored API_KEY',
  ])
})

test('an Agent waits on one question at a time', () => {
  const registry = new QuestionRegistry()
  const where = context()
  registry.ask(where, input)
  expect(() => registry.ask(where, input)).toThrow('still waiting')
  expect(() => registry.ask(context(), input)).not.toThrow()
})

test('a card answered question by question settles once each question has an answer', async () => {
  const registry = new QuestionRegistry()
  const where = context()
  const card = {
    questions: [item, { prompt: 'Tone?', choices: [{ label: 'Calm' }, { label: 'Bold' }] }],
  }
  const { question, result } = registry.ask(where, card)
  expect(registry.answerOne(where.agentId, question.id, 1, { kind: 'choice', index: 0 })).toBe(true)
  expect(registry.get(question.id)?.answered).toEqual([null, { kind: 'choice', index: 0 }])
  expect(registry.answerOne(where.agentId, question.id, 0, { kind: 'text', text: 'YAML' })).toBe(
    true,
  )
  expect(await result).toMatchObject({
    kind: 'answer',
    answers: [
      { kind: 'text', text: 'YAML' },
      { kind: 'choice', index: 0 },
    ],
  })
})

test('an action does not hold the turn, waits until answered, and the answer wakes the Agent', async () => {
  const { _resetWakesForTest, takeWakes } = await import('../../src/lib/wakes.ts')
  _resetWakesForTest()
  const registry = new QuestionRegistry()
  const where = context()
  const turn = new AbortController()
  const asked = registry.ask(
    where,
    {
      action: {
        reason: 'Sign in to the shop',
        instructions: 'Log in, then come back.',
        url: 'https://shop.example',
      },
    },
    turn.signal,
  )
  expect(await asked.result).toMatchObject({ kind: 'action_asked' })
  // The turn's end does not end it, and a question may still be asked beside it.
  turn.abort()
  expect(registry.get(asked.question.id)).toBeDefined()
  expect(() => registry.ask(where, input)).not.toThrow()
  expect(() =>
    registry.answer(where.agentId, asked.question.id, { kind: 'answers', answers: [] }),
  ).toThrow()
  expect(registry.answer(where.agentId, asked.question.id, { kind: 'done', note: 'All set' })).toBe(
    true,
  )
  expect(registry.get(asked.question.id)).toBeUndefined()
  const [wake] = takeWakes(where.agentId)
  expect(wake).toMatchObject({
    conversationId: where.conversationId,
    summary: 'The user did it: Sign in to the shop',
    // The owner's own answer starts this turn: its end is news for their devices.
    forOwner: true,
  })
  expect(wake?.text).toContain('Their note: All set')
  expect(() =>
    registry.ask(where, { action: { reason: 'r', instructions: 'i', url: 'javascript:alert(1)' } }),
  ).toThrow(/http/)
})

test('a secret request outlives the turn; the value is stored, and the Agent hears only the outcome', async () => {
  const { _resetWakesForTest, takeWakes } = await import('../../src/lib/wakes.ts')
  _resetWakesForTest()
  const stored: Array<{ agentId: string; name: string; value: string }> = []
  const registry = new QuestionRegistry((agentId, secret, value) => {
    if (value === 'refuse me') throw new Error('not stored')
    stored.push({ agentId, name: secret.name, value })
  })
  const where = context()
  const secret = {
    name: 'GITHUB_TOKEN',
    reason: 'Open the pull request',
    hosts: ['api.github.com'],
  }
  const asked = registry.askSecret(where, secret)
  expect(asked).toMatchObject({ question: { secret } })
  // Asking again for the same name is the same card.
  expect(registry.askSecret(where, secret).id).toBe(asked.id)
  expect(() => registry.answer(where.agentId, asked.id, { kind: 'done' })).toThrow(
    /answered with the secret or decline/,
  )
  expect(() => registry.answer(where.agentId, asked.id, { kind: 'secret', value: '  ' })).toThrow(
    /empty/,
  )
  // A store that refuses leaves the card open.
  expect(() =>
    registry.answer(where.agentId, asked.id, { kind: 'secret', value: 'refuse me' }),
  ).toThrow(/not stored/)
  expect(registry.get(asked.id)).toBeDefined()

  expect(registry.answer(where.agentId, asked.id, { kind: 'secret', value: 'ghp_real' })).toBe(true)
  expect(stored).toEqual([{ agentId: where.agentId, name: 'GITHUB_TOKEN', value: 'ghp_real' }])
  expect(registry.get(asked.id)).toBeUndefined()
  const [wake] = takeWakes(where.agentId)
  expect(wake).toMatchObject({
    conversationId: where.conversationId,
    summary: 'The user stored GITHUB_TOKEN',
    forOwner: true,
  })
  expect(wake?.text).toContain('{{secret:GITHUB_TOKEN}}')
  expect(wake?.text).not.toContain('ghp_real')

  const declined = registry.askSecret(where, { name: 'NPM_TOKEN', reason: 'Publish' })
  expect(
    registry.answer(where.agentId, declined.id, { kind: 'decline', note: 'Use the CI one' }),
  ).toBe(true)
  expect(takeWakes(where.agentId)[0]?.text).toMatch(
    /declined to give NPM_TOKEN[\s\S]*Use the CI one/,
  )

  // Stored another way (the sheet, the CLI): the waiting request is answered too.
  const other = registry.askSecret(where, { name: 'SENTRY_TOKEN', reason: 'Read errors' })
  registry.settleSecret(where.agentId, 'SENTRY_TOKEN', [])
  expect(registry.get(other.id)).toBeUndefined()
  expect(takeWakes(where.agentId)[0]?.summary).toBe('The user stored SENTRY_TOKEN')
  // Only a secret request takes a secret.
  const card = registry.ask(where, input)
  expect(() =>
    registry.answer(where.agentId, card.question.id, { kind: 'secret', value: 'x' }),
  ).toThrow()
  _resetWakesForTest()
})
