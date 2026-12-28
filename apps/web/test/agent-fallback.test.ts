import type { ChatModelEntry } from '@bazilion/api-types'
import { expect, test } from 'vitest'
import { fallbackHint } from '../src/components/agent/AgentModel.tsx'

const entry = (value: string, providerName: string, images?: boolean) =>
  ({ value, providerName, ...(images === undefined ? {} : { images }) }) as ChatModelEntry

const chat = [
  entry('openai-codex:gpt-6.2-sol', 'ChatGPT', true),
  entry('anthropic:claude-sonnet-5-5', 'Anthropic', true),
  entry('fireworks:auto', 'Fireworks AI'),
]

test('the fallback’s hint says when it answers, and what it leaves out', () => {
  expect(fallbackHint('openai-codex:gpt-6.2-sol', 'anthropic:claude-sonnet-5-5', chat)).toBe(
    'Answers once when ChatGPT refuses a reply.',
  )
  // Pictures not known count as not read.
  expect(fallbackHint('openai-codex:gpt-6.2-sol', 'fireworks:auto', chat)).toBe(
    'Answers once when ChatGPT refuses a reply. Reads text only, so pictures in the conversation are left out when it does.',
  )
  // An Agent whose own model reads no pictures loses none.
  expect(fallbackHint('fireworks:auto', 'anthropic:claude-sonnet-5-5', chat)).toBe(
    'Answers once when Fireworks AI refuses a reply.',
  )
})

test('no fallback, or the Agent’s own model, is said as it is', () => {
  expect(fallbackHint('openai-codex:gpt-6.2-sol', null, chat)).toBe(
    'No fallback: a reply its provider refuses fails.',
  )
  expect(fallbackHint('fireworks:auto', 'fireworks:auto', chat)).toBe(
    'That is this Agent’s own model: it never stands in for itself.',
  )
  // A model out of Chat is named by its provider's id.
  expect(fallbackHint('groq:llama', 'fireworks:auto', chat)).toBe(
    'Answers once when groq refuses a reply.',
  )
})

test('a fallback whose window nothing says is told it cannot answer', () => {
  const unknown = {
    ...entry('ollama:qwen3', 'Ollama'),
    window: { tokens: null, source: 'server', set: null, settable: true },
  } as ChatModelEntry
  expect(fallbackHint('openai-codex:gpt-6.2-sol', 'ollama:qwen3', [...chat, unknown])).toBe(
    'Answers once when ChatGPT refuses a reply. Its context window is not known, so it cannot answer: set it on the page of its account.',
  )
})
