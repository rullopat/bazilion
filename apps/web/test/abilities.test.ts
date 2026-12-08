import type {
  AgentRef,
  ChatModelEntry,
  MediaRouteEntry,
  ModelsResponse,
  ProviderConfigEntry,
} from '@bazilion/api-types'
import { expect, test } from 'vitest'
import {
  accountsFor,
  bestAccounts,
  chatShares,
  fallbackConcerns,
  fallbackShares,
  missingAbilities,
  orList,
  readsLine,
  takingSetupFallback,
} from '../src/lib/abilities.ts'

const agent = (id: string): AgentRef => ({ id, name: id.toUpperCase() })

function chat(
  value: string,
  providerName: string,
  more: Partial<ChatModelEntry> = {},
): ChatModelEntry {
  return {
    id: value.slice(value.indexOf(':') + 1),
    value,
    provider: value.slice(0, value.indexOf(':')),
    providerName,
    providerConnect: 'fields',
    providerState: 'working',
    selected: true,
    suggested: false,
    usedBy: { agents: 0, agentList: [], templates: [] },
    fallbackFor: [],
    window: { tokens: null, source: 'catalog', set: null, settable: false },
    ...more,
  }
}

const users = (agents: AgentRef[], templates: string[] = []) => ({
  agents: agents.length,
  agentList: agents,
  templates,
})

const sol = chat('openai-codex:gpt-6.2-sol', 'ChatGPT', {
  name: 'GPT-6.2 Sol',
  images: true,
  usedBy: users([agent('a'), agent('b'), agent('c')], ['Default']),
})
const luna = chat('openai-codex:gpt-6.1-luna', 'ChatGPT', { name: 'GPT-6.1 Luna', images: true })
const opus = chat('anthropic:claude-opus-5-5', 'Anthropic', {
  name: 'Claude Opus 5.5',
  images: true,
  usedBy: users([agent('d')]),
})
const auto = chat('fireworks:auto', 'Fireworks AI')
const CHAT = [sol, luna, opus, auto]

function route(id: string, providerName: string, ready: boolean): MediaRouteEntry {
  const provider = id.slice(0, id.indexOf(':'))
  return { id, model: id, provider, providerName, billing: '', ready }
}

function provider(id: string, gives: ProviderConfigEntry['gives'], listed = false) {
  return { id, displayName: id, gives, listed } as ProviderConfigEntry
}

test('the Chat line spreads the Agents over their models, the most used first', () => {
  expect(
    chatShares(CHAT).map((share) => [share.label, share.account, share.note, share.agents.length]),
  ).toEqual([
    ['GPT-6.2 Sol', 'ChatGPT', 'Default template', 3],
    ['Claude Opus 5.5', 'Anthropic', undefined, 1],
  ])
})

test('the Fallback line names Setup’s share and the Agents’ own, None included', () => {
  const fallback: ModelsResponse['fallback'] = {
    selected: 'fireworks:auto',
    spread: [
      { model: 'fireworks:auto', own: false, agents: [agent('a'), agent('b')] },
      { model: null, own: true, agents: [agent('c')] },
      { model: 'gone:model', own: true, agents: [agent('d')] },
    ],
  }
  expect(
    fallbackShares(fallback, CHAT).map((share) => [share.label, share.account, share.note]),
  ).toEqual([
    ['auto', 'Fireworks AI', 'Setup’s choice'],
    ['None', undefined, 'their own'],
    // A model out of Chat is named as it is stored.
    ['gone:model', undefined, 'their own'],
  ])
  expect(takingSetupFallback(fallback).map((ref) => ref.id)).toEqual(['a', 'b'])
})

test('a fallback on the same account, or one that reads less, is a concern for those it stands in for', () => {
  const takers = [agent('a'), agent('b'), agent('c'), agent('d')]
  // Luna shares ChatGPT with Sol (three Agents); it reads pictures as they do.
  expect(fallbackConcerns(luna, CHAT, takers)).toEqual({ sameAccount: 3, textOnly: 0 })
  // auto says nothing about pictures: all four Agents' models read them.
  expect(fallbackConcerns(auto, CHAT, takers)).toEqual({ sameAccount: 0, textOnly: 4 })
  // A fallback that is an Agent's own model never stands in for it.
  expect(fallbackConcerns(sol, CHAT, takers)).toEqual({ sameAccount: 0, textOnly: 0 })
})

test('what a model reads, and lists said the way people say them', () => {
  expect(readsLine({ images: true })).toBe('Text and pictures')
  expect(readsLine({ images: false })).toBe('Text')
  expect(readsLine({})).toBe('Text; pictures not known')
  expect(orList([])).toBe('')
  expect(orList(['xAI'])).toBe('xAI')
  expect(orList(['xAI', 'Google Gemini'])).toBe('xAI or Google Gemini')
  expect(orList(['xAI', 'Google Gemini', 'MiniMax'])).toBe('xAI, Google Gemini or MiniMax')
  expect(
    accountsFor({
      selected: 'off',
      routes: [
        route('xai:a', 'xAI', false),
        route('xai:b', 'xAI', false),
        route('g:c', 'G', false),
      ],
    }),
  ).toEqual(['xAI', 'G'])
})

test('what is missing, and the accounts that turn on the most of it, ties included', () => {
  const off = (routes: MediaRouteEntry[]) => ({ selected: 'off', routes })
  const models = {
    images: off([route('openai-codex:gpt-image-2', 'ChatGPT', true)]),
    video: off([route('xai:v', 'xAI', false), route('gemini:v', 'Gemini', false)]),
    audio: off([route('elevenlabs:m', 'ElevenLabs', false), route('gemini:m', 'Gemini', false)]),
    speech: off([route('elevenlabs:s', 'ElevenLabs', false), route('xai:s', 'xAI', false)]),
    transcription: off([route('groq:t', 'Groq', false)]),
  } as unknown as ModelsResponse
  const missing = missingAbilities(models)
  expect(missing).toEqual(['video', 'audio', 'speech', 'transcription'])
  const providers = [
    provider('gemini', ['chat', 'video', 'audio']),
    provider('elevenlabs', ['audio', 'speech']),
    provider('xai', ['chat', 'video', 'speech']),
    provider('groq', ['chat', 'transcription']),
    // Already set up: it is not offered again.
    provider('minimax', ['chat', 'video', 'audio', 'speech'], true),
  ]
  expect(
    bestAccounts(providers, missing).map((entry) => [entry.provider.id, entry.turnsOn]),
  ).toEqual([
    ['gemini', ['video', 'audio']],
    ['elevenlabs', ['audio', 'speech']],
    ['xai', ['video', 'speech']],
  ])
  expect(bestAccounts(providers, [])).toEqual([])
})
