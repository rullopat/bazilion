import type {
  AbilityEntry,
  AgentRef,
  ChatModelEntry,
  MediaAbility,
  MediaRouteEntry,
  ModelsResponse,
  SettingFill,
} from '@bazilion/api-types'
import { expect, test } from 'vitest'
import {
  abilityListed,
  abilityWords,
  accountsFor,
  andList,
  CHOICE_GROUPS,
  chatShares,
  chatState,
  fallbackConcerns,
  fillModels,
  fillName,
  fillSettings,
  followed,
  MEDIA,
  MEDIA_ORDER,
  mediaState,
  orList,
  pairNote,
  readsLine,
  routeUse,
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

test('the Chat line spreads the Agents over their models, the most used first', () => {
  expect(
    chatShares(CHAT).map((share) => [share.label, share.account, share.note, share.agents.length]),
  ).toEqual([
    ['GPT-6.2 Sol', 'ChatGPT', 'Default template', 3],
    ['Claude Opus 5.5', 'Anthropic', undefined, 1],
  ])
})

test('the Agents that take Setup’s fallback', () => {
  const fallback: ModelsResponse['fallback'] = {
    selected: 'fireworks:auto',
    spread: [
      { model: 'fireworks:auto', own: false, agents: [agent('a'), agent('b')] },
      { model: null, own: true, agents: [agent('c')] },
    ],
  }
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
      routes: [
        route('xai:a', 'xAI', false),
        route('xai:b', 'xAI', false),
        route('g:c', 'G', false),
      ],
    }),
  ).toEqual(['xAI', 'G'])
})

const IMAGES: AbilityEntry = {
  selected: 'openai:gpt-image-2',
  fallback: 'off',
  routes: [
    route('openai:gpt-image-2', 'OpenAI', true),
    route('xai:grok-image', 'xAI', true),
    { ...route('google:imagen', 'Google Gemini', false), needs: 'an API key' },
  ],
  chosenBy: [],
}
const chosen = (name: string, model: string | null, fallback: string | null = null) => ({
  kind: 'agent' as const,
  id: name.toLowerCase(),
  name,
  model,
  fallback,
})

test('an ability’s line says what does it, what stands behind it and who chose apart', () => {
  const line = (more: Partial<AbilityEntry>) => {
    const { text, status } = mediaState({ ...IMAGES, ...more })
    return [text, status.label]
  }
  expect(line({})).toEqual(['openai:gpt-image-2', 'On'])
  expect(
    line({ fallback: 'xai:grok-image', chosenBy: [chosen('Lena', 'xai:grok-image')] }),
  ).toEqual(['openai:gpt-image-2, then xai:grok-image; 1 chosen apart', 'On'])
  // The same model twice is no fallback.
  expect(line({ fallback: 'openai:gpt-image-2' })).toEqual(['openai:gpt-image-2', 'On'])
  expect(line({ selected: 'google:imagen' })).toEqual([
    'google:imagen needs an API key',
    'Not working',
  ])
  expect(line({ selected: 'gone:model' })).toEqual([
    '“gone:model” is not one of its models',
    'Not working',
  ])
  expect(line({ selected: 'off' })).toEqual(['No model chosen', 'Off'])
  expect(line({ selected: 'off', chosenBy: [chosen('Lena', 'xai:grok-image')] })).toEqual([
    'Only for Lena',
    'On for some',
  ])
  expect(line({ selected: 'off', routes: IMAGES.routes.filter((each) => !each.ready) })).toEqual([
    'Needs Google Gemini',
    'Off',
  ])
  // An ability no account offers a model for (BAZ-167) names none to connect.
  expect(line({ selected: 'off', routes: [] })).toEqual([
    'No connected account has a model for it',
    'Off',
  ])
})

test('an ability only a server of one’s own does is listed once there is a model for it', () => {
  const none: AbilityEntry = { selected: 'off', fallback: 'off', routes: [], chosenBy: [] }
  expect(abilityListed(none)).toBe(false)
  // Its server lists one; or one was chosen and the server is away; or somebody chose apart.
  expect(abilityListed({ ...none, routes: [route('llama-swap:svg', 'llama-swap', true)] })).toBe(
    true,
  )
  expect(abilityListed({ ...none, selected: 'llama-swap:svg' })).toBe(true)
  expect(abilityListed({ ...none, chosenBy: [chosen('Lena', 'llama-swap:svg')] })).toBe(true)
  // The abilities hosted accounts give are always listed: one of them could be connected.
  expect(abilityListed({ ...IMAGES, selected: 'off' })).toBe(true)
  // Each is in one group of an Agent's or a template's own choices, in the order of the pages.
  expect(CHOICE_GROUPS.flatMap((group) => group.abilities)).toEqual(MEDIA_ORDER)
  expect(CHOICE_GROUPS.map((group) => [group.title, group.abilities.length])).toEqual([
    ['Pictures, sound and speech', 8],
    ['Decisions and moderation', 2],
  ])
  // Every ability has a name, a setting and its fallback, and a place in the order.
  expect(MEDIA_ORDER).toHaveLength(Object.keys(MEDIA).length)
  expect(MEDIA_ORDER.map((ability) => MEDIA[ability].name)).toEqual([
    'Images',
    'Picture to SVG',
    'Video',
    'Music and sound',
    'Transcription',
    'Speech',
    'Voice design',
    'Voice cloning',
    'Decisions',
    'Moderation',
  ])
  expect(
    new Set(MEDIA_ORDER.flatMap((id) => [MEDIA[id].field, MEDIA[id].fallbackField])).size,
  ).toBe(2 * MEDIA_ORDER.length)
  expect(['audio', 'svg', 'voice-cloning'].map((id) => abilityWords(id as MediaAbility))).toEqual([
    'music and sound',
    'picture to SVG',
    'voice cloning',
  ])
})

test('a model says what it is used for', () => {
  const entry = {
    ...IMAGES,
    fallback: 'xai:grok-image',
    chosenBy: [chosen('Lena', 'xai:grok-image'), chosen('Otto', null, 'xai:grok-image')],
  }
  expect(routeUse(entry, 'openai:gpt-image-2')).toBe('Default')
  expect(routeUse(entry, 'xai:grok-image')).toBe('Fallback · Chosen for Lena and Otto')
  expect(routeUse(entry, 'google:imagen')).toBe('Not used yet')
  expect(andList(['Lena', 'Otto', 'Mia'])).toBe('Lena, Otto and Mia')
})

test('an Agent follows its template where that chose, and Setup where it did not', () => {
  const setup = { model: 'openai:gpt-image-2', fallback: 'off' }
  expect(followed(setup)).toEqual({
    model: { from: 'Setup’s', value: 'openai:gpt-image-2' },
    fallback: { from: 'Setup’s', value: 'off' },
  })
  expect(followed(setup, { model: 'xai:grok-image', fallback: null })).toEqual({
    model: { from: 'Template’s', value: 'xai:grok-image' },
    fallback: { from: 'Setup’s', value: 'off' },
  })
  expect(pairNote('off', 'xai:grok-image', 'this Agent')).toBe('Off for this Agent.')
  expect(pairNote('a', 'a', 'this Agent')).toBe('The same model, so there is no fallback.')
  expect(pairNote('a', 'b', 'this Agent')).toBeNull()
})

test('Chat’s line names the model most Agents run on and the one behind them', () => {
  const models = (chat: ChatModelEntry[], selected: string | null) =>
    ({ chat, fallback: { selected, spread: [] } }) as unknown as ModelsResponse
  expect(chatState(models(CHAT, 'fireworks:auto')).text).toBe('GPT-6.2 Sol and 1 more, then auto')
  expect(chatState(models([auto], null)).text).toBe('1 model to choose from')
  expect(chatState(models([], null)).status.label).toBe('Needs an account')
})

test('what a server would fill is said by its line, with the model a name stands for now (BAZ-168)', () => {
  const images: SettingFill = {
    place: 'images',
    values: { BAZILION_IMAGE_MODEL: 'llama-swap:image' },
    models: [{ setting: 'BAZILION_IMAGE_MODEL', name: 'image', now: 'paper-painter-2' }],
  }
  const speech: SettingFill = {
    place: 'voice-design',
    values: { BAZILION_VOICE_DESIGN_MODEL: 'llama-swap:paper-voices' },
    models: [{ setting: 'BAZILION_VOICE_DESIGN_MODEL', name: 'paper-voices' }],
  }
  const memory: SettingFill = {
    place: 'memory-search',
    values: {
      BAZILION_MEMORY_EMBEDDINGS: 'llama-swap:embed',
      BAZILION_MEMORY_RERANKER: 'llama-swap:rerank',
      BAZILION_MEMORY_SEARCH: 'reranked',
    },
    models: [
      { setting: 'BAZILION_MEMORY_EMBEDDINGS', name: 'embed', now: 'paper-embedder' },
      { setting: 'BAZILION_MEMORY_RERANKER', name: 'rerank' },
    ],
  }
  expect([images, speech, memory].map(fillName)).toEqual([
    'Images',
    'Voice design',
    'Memory search',
  ])
  expect(fillModels(images)).toBe('image, now paper-painter-2')
  expect(fillModels(speech)).toBe('paper-voices')
  expect(fillModels(memory)).toBe('by meaning with embed, now paper-embedder · reranked by rerank')
  // A reranker alone, for a search that has its embedding model already.
  expect(fillModels({ ...memory, models: memory.models.slice(1) })).toBe('reranked by rerank')

  // What is left out is not stored; the rest is, together.
  expect(fillSettings([images, speech, memory], new Set(['voice-design']))).toEqual({
    BAZILION_IMAGE_MODEL: 'llama-swap:image',
    BAZILION_MEMORY_EMBEDDINGS: 'llama-swap:embed',
    BAZILION_MEMORY_RERANKER: 'llama-swap:rerank',
    BAZILION_MEMORY_SEARCH: 'reranked',
  })
  expect(fillSettings([images], new Set(['images']))).toEqual({})
})
