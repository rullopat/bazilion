// What was said in an Agent's conversations, in the memory index beside its Team's notes
// (BAZ-156): found by that Agent alone, apart from the notes, read only by the models of the
// owner's own servers, and gone with what a conversation or an Agent loses.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import {
  type MemoryIndex,
  type MemoryIndexOptions,
  openMemoryIndex,
  type SaidMessage,
} from '../../src/runtime/memory/memory-index.ts'
import type { Embedder, Reranker, TextKind } from '../../src/runtime/memory/models.ts'
import type { ConversationRow } from '../../src/runtime/memory/store.ts'

let home: string
let root: string
const opened: MemoryIndex[] = []

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'bazilion-mem-said-'))
  root = join(home, 'team')
  mkdirSync(root)
})
afterEach(async () => {
  for (const index of opened.splice(0)) await index.close()
  rmSync(home, { recursive: true, force: true })
})

/** Words that say the same thing: the stand-in model gives them one place in its vectors. */
const MEANS: Record<string, string> = { automobile: 'car', vehicle: 'car', railway: 'train' }

function standIn(name: string) {
  const asked: { texts: string[]; kind: TextKind }[] = []
  const embedder: Embedder = {
    name,
    identity: async () => `${name} (plain)`,
    async embed(texts, kind) {
      asked.push({ texts: [...texts], kind })
      return texts.map((text) => {
        const vector = new Float32Array(64)
        for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
          let place = 0
          for (const char of MEANS[word] ?? word) place = (place * 31 + char.charCodeAt(0)) % 64
          vector[place] = (vector[place] ?? 0) + 1
        }
        return vector
      })
    },
  }
  /** Every text it was given, whatever for. */
  const read = () => asked.flatMap((each) => each.texts).join('\n')
  return { embedder, asked, read }
}

/** A reranker that puts first the text that holds `word`, and keeps what it was given. */
function rerankerFor(name: string, word: string) {
  const given: string[] = []
  const reranker: Reranker = {
    name,
    async rerank(_query, texts) {
      given.push(...texts)
      return texts.map((text) => (text.includes(word) ? 1 : 0))
    },
  }
  return { reranker, given }
}

const team = () => ({ id: 'team', root })

function indexWith(options: Partial<MemoryIndexOptions> = {}): MemoryIndex {
  const index = openMemoryIndex({
    dbPath: join(home, '.search.sqlite'),
    teams: [team()],
    method: options.reranker ? 'reranked' : options.embedder ? 'meaning' : 'keywords',
    ...options,
  })
  opened.push(index)
  return index
}

const AGENT = 'agent-one'
const OTHER = 'agent-two'
const TALK = '11111111-1111-4111-8111-111111111111'
const LATER = '22222222-2222-4222-8222-222222222222'

const conversation = (id: string, agent = AGENT, upto = 4): ConversationRow => ({
  id,
  agent,
  file: '7',
  size: 100,
  leaf: 'leaf',
  count: 4,
  upto,
})

const AT = Date.parse('2026-11-20T10:00:00Z')
const MESSAGES: SaidMessage[] = [
  { number: 1, role: 'user', at: AT, text: 'The car goes to the garage on Thursday at nine.' },
  { number: 2, role: 'assistant', at: AT + 1, text: 'Noted: the garage, Thursday at nine.' },
  { number: 4, role: 'user', at: AT + 2, text: 'We take the night train to the coast in May.' },
]

const numbers = (hits: { number: number }[]) => hits.map((hit) => hit.number)

test('what a conversation said is found by its Agent alone, apart from the Team’s notes', async () => {
  const index = indexWith()
  const memory = index.team(team())
  await memory.write('garage.md', 'The garage is on Mill Lane.')
  await index.said(AGENT).put(conversation(TALK), MESSAGES)

  const found = await index.said(AGENT).search('garage Thursday')
  expect(numbers(found)).toEqual([2, 1])
  expect(found[0]).toMatchObject({ conversation: TALK, role: 'assistant', at: AT + 1 })
  expect(found[0]?.snippet).toBe('Noted: the garage, Thursday at nine.')
  // No message holds every word of these: the one that holds the rarest is first.
  expect(numbers(await index.said(AGENT).search('which train did we take'))).toEqual([4])

  // The Team's notes are searched apart: neither finds the other's.
  expect((await memory.search('garage')).map((hit) => hit.key)).toEqual(['garage.md'])
  expect(await index.said(AGENT).search('Mill Lane')).toEqual([])
  expect((await memory.list()).map((entry) => entry.key)).toEqual(['garage.md'])
  // Another Agent of the same Team is shown nothing of it.
  expect(await index.said(OTHER).search('garage')).toEqual([])
  expect(await index.status()).toMatchObject({
    notes: 1,
    said: { conversations: 1, messages: 3, method: 'keywords', waiting: 0 },
  })
})

test('a conversation’s place in its file is kept, and is its Agent’s alone', async () => {
  const index = indexWith()
  await index.said(AGENT).put(conversation(TALK), MESSAGES)
  expect(await index.said(AGENT).conversation(TALK)).toEqual(conversation(TALK))
  expect(await index.said(OTHER).conversation(TALK)).toBeUndefined()
  // A file that only grew: how far it was read, and the messages added, beside the others.
  await index
    .said(AGENT)
    .add({ ...conversation(TALK), size: 250, leaf: 'next', count: 6 }, [
      { number: 6, role: 'assistant', at: AT + 3, text: 'The garage rang: the car is ready.' },
    ])
  expect(await index.said(AGENT).conversation(TALK)).toMatchObject({
    size: 250,
    leaf: 'next',
    count: 6,
  })
  expect(numbers(await index.said(AGENT).search('garage'))).toEqual([2, 6, 1])
  // Nothing added: only how far it was read.
  await index.said(AGENT).add({ ...conversation(TALK), size: 300, leaf: 'last', count: 7 }, [])
  expect(await index.said(AGENT).conversation(TALK)).toMatchObject({ size: 300, count: 7 })
  expect(numbers(await index.said(AGENT).search('garage'))).toEqual([2, 6, 1])
  expect((await index.conversations()).map((each) => each.id)).toEqual([TALK])
})

test('asked from a conversation, the messages its Agent still reads are not found', async () => {
  const index = indexWith()
  // A summary stands for the first two messages of this one; the third is still read.
  await index.said(AGENT).put({ ...conversation(TALK), upto: 2 }, MESSAGES)
  await index
    .said(AGENT)
    .put({ ...conversation(LATER), count: 1, upto: 0 }, [
      { number: 1, role: 'user', at: AT + 9, text: 'Is the night train to the coast booked?' },
    ])
  const said = index.said(AGENT)
  // From nowhere, and from a conversation that is not this Agent's: everything.
  expect((await said.search('night train coast')).map((hit) => hit.conversation)).toEqual([
    LATER,
    TALK,
  ])
  expect(await index.said(OTHER).search('night train coast', { here: TALK })).toEqual([])
  // From the first: its own later message is before the asker, the other conversation's is not.
  expect(await said.search('night train coast', { here: TALK })).toMatchObject([
    { conversation: LATER, number: 1 },
  ])
  expect(numbers(await said.search('garage Thursday', { here: TALK }))).toEqual([2, 1])
  // From the second, never summarized: nothing of itself, all of the first.
  expect(await said.search('night train coast', { here: LATER })).toMatchObject([
    { conversation: TALK, number: 4 },
  ])
})

test('a model on the owner’s own servers reads what was said, and finds it by meaning', async () => {
  const model = standIn('own:embedder')
  const index = indexWith({ embedder: model.embedder, own: ['own:embedder'] })
  await index.team(team()).write('note.md', 'The boiler is serviced in autumn.')
  await index.said(AGENT).put(conversation(TALK), MESSAGES)
  expect(await index.status()).toMatchObject({
    waiting: 1,
    said: { method: 'meaning', messages: 3, waiting: 3 },
  })
  await index.embed()
  expect(await index.status()).toMatchObject({ waiting: 0, said: { waiting: 0 } })
  expect(model.read()).toContain('night train')

  // "automobile" is in no message: the one about the car is found by what it means.
  const before = model.asked.length
  expect(numbers(await index.said(AGENT).search('automobile'))[0]).toBe(1)
  // The notes are asked the same question next: the model is asked for its vector once.
  await index.team(team()).search('automobile')
  expect(model.asked.slice(before)).toEqual([{ texts: ['automobile'], kind: 'question' }])
})

test('a hosted model is never given what was said: it is found by its words', async () => {
  const model = standIn('hosted:embedder')
  const index = indexWith({ embedder: model.embedder })
  await index.team(team()).write('note.md', 'The boiler is serviced in autumn.')
  await index.said(AGENT).put(conversation(TALK), MESSAGES)
  // Only the note waits for the model.
  expect(await index.status()).toMatchObject({
    waiting: 1,
    said: { method: 'keywords', messages: 3, waiting: 0 },
  })
  let progress: [number, number] | undefined
  await index.embed({ onProgress: (done, total) => (progress = [done, total]) })
  expect(progress).toEqual([1, 1])
  expect(model.read()).toContain('boiler')
  expect(model.read()).not.toMatch(/garage|night train/)

  // By words: the message that holds the word, and none for a word it only means.
  const asked = model.asked.length
  expect(numbers(await index.said(AGENT).search('garage'))).toEqual([2, 1])
  expect(await index.said(AGENT).search('automobile')).toEqual([])
  expect(model.asked.length).toBe(asked)
  expect(index.said(AGENT).method).toBe('keywords')
})

test('of two embedding models, only the one on the owner’s own servers reads what was said', async () => {
  const hosted = standIn('hosted:embedder')
  const own = standIn('own:embedder')
  const index = indexWith({
    embedder: hosted.embedder,
    fallbackEmbedder: own.embedder,
    own: ['own:embedder'],
  })
  await index.team(team()).write('note.md', 'The boiler is serviced in autumn.')
  await index.said(AGENT).put(conversation(TALK), MESSAGES)
  await index.embed()
  expect(hosted.read()).not.toMatch(/garage|night train/)
  expect(own.read()).toMatch(/garage/)
  expect(own.read()).toMatch(/boiler/)
  // What was said is found by the model that read it, and that one alone is asked.
  const asked = hosted.asked.length
  expect(numbers(await index.said(AGENT).search('automobile'))[0]).toBe(1)
  expect(hosted.asked.length).toBe(asked)
  expect(index.said(AGENT).method).toBe('meaning')
  expect(await index.status()).toMatchObject({ said: { method: 'meaning', waiting: 0 } })
})

test('a hosted reranker is not given what was said, and one of the owner’s own puts it in order', async () => {
  const model = standIn('own:embedder')
  const hosted = rerankerFor('hosted:reranker', 'coast')
  const first = indexWith({
    embedder: model.embedder,
    reranker: hosted.reranker,
    own: ['own:embedder'],
  })
  await first.said(AGENT).put(conversation(TALK), MESSAGES)
  await first.embed()
  expect(first.said(AGENT).method).toBe('meaning')
  await first.said(AGENT).search('the garage on Thursday')
  expect(hosted.given).toEqual([])
  opened.splice(opened.indexOf(first), 1)
  await first.close()

  const own = rerankerFor('own:reranker', 'coast')
  const second = indexWith({
    embedder: model.embedder,
    reranker: own.reranker,
    own: ['own:embedder', 'own:reranker'],
  })
  expect(second.said(AGENT).method).toBe('reranked')
  // The reranker reads them again and says which answers best.
  expect(numbers(await second.said(AGENT).search('the garage on Thursday'))[0]).toBe(4)
  expect(own.given.join('\n')).toContain('garage')
})

test('a conversation cut back loses its messages, and one that is the same keeps its vectors', async () => {
  const model = standIn('own:embedder')
  const index = indexWith({ embedder: model.embedder, own: ['own:embedder'] })
  const said = index.said(AGENT)
  await said.put(conversation(TALK), MESSAGES)
  await index.embed()
  const embedded = model.asked.length

  // The same messages again, one of them changed: only that one is embedded again.
  const changed = MESSAGES.map((message) =>
    message.number === 2 ? { ...message, text: 'Noted: the garage, Friday at ten.' } : message,
  )
  await said.put(conversation(TALK), changed)
  expect(await index.status()).toMatchObject({ said: { messages: 3, waiting: 1 } })
  await index.embed()
  expect(model.asked.slice(embedded)).toEqual([
    { texts: ['Noted: the garage, Friday at ten.'], kind: 'note' },
  ])
  expect((await said.search('Friday'))[0]?.number).toBe(2)
  // What it said before is found no more: "nine" is the first message's alone now.
  expect((await said.search('nine'))[0]?.number).toBe(1)

  // Cut back to its first message: the others are gone, from the words and from the vectors
  // (a search by meaning lists every message that has one).
  await said.put(conversation(TALK, AGENT, 1), MESSAGES.slice(0, 1))
  expect(numbers(await said.search('garage'))).toEqual([1])
  expect(numbers(await said.search('night train to the coast'))).toEqual([1])
  expect(await index.status()).toMatchObject({ said: { conversations: 1, messages: 1 } })

  // Cut back to before any summary: nothing of it is held, but where its file was read to.
  await said.put(conversation(TALK, AGENT, 0), [])
  expect(await said.search('garage')).toEqual([])
  expect(await index.status()).toMatchObject({ said: { conversations: 0, messages: 0 } })
  expect(await said.conversation(TALK)).toMatchObject({ upto: 0 })
})

test('a conversation and an Agent that are gone leave nothing behind', async () => {
  const index = indexWith()
  await index.team(team()).write('garage.md', 'The garage is on Mill Lane.')
  await index.said(AGENT).put(conversation(TALK), MESSAGES)
  await index
    .said(AGENT)
    .put(conversation(LATER), [
      { number: 1, role: 'user', text: 'The garage called: the car is ready.' },
    ])
  await index
    .said(OTHER)
    .put(conversation('33333333-3333-4333-8333-333333333333', OTHER), [
      { number: 1, role: 'user', text: 'Book the garage for the van.' },
    ])
  expect((await index.said(AGENT).search('garage')).map((hit) => hit.conversation)).toEqual(
    expect.arrayContaining([TALK, LATER]),
  )

  // Another Agent cannot remove it, by its id or otherwise.
  await index.said(OTHER).remove(TALK)
  expect(await index.said(AGENT).conversation(TALK)).toBeDefined()
  await index.said(AGENT).remove(TALK)
  expect((await index.said(AGENT).search('garage')).map((hit) => hit.conversation)).toEqual([LATER])
  expect(await index.said(AGENT).conversation(TALK)).toBeUndefined()

  await index.forgetAgent(AGENT)
  expect(await index.said(AGENT).search('garage')).toEqual([])
  expect(await index.said(AGENT).conversation(LATER)).toBeUndefined()
  // The other Agent's and the Team's notes are as they were.
  expect(numbers(await index.said(OTHER).search('garage'))).toEqual([1])
  expect((await index.team(team()).search('garage')).map((hit) => hit.key)).toEqual(['garage.md'])
  // A Team that is deleted takes its notes, not what its Agents said.
  await index.forget('team')
  expect(numbers(await index.said(OTHER).search('garage'))).toEqual([1])
})

test('a long message is found by the part that answers, and shown from there', async () => {
  const index = indexWith()
  const long = [
    '# Plan for the week',
    '',
    ...Array.from({ length: 40 }, (_, n) => `Day ${n + 1}: nothing special happens, as usual.`),
    '',
    'The locksmith comes on Tuesday to change the cellar lock.',
  ].join('\n')
  await index.said(AGENT).put(conversation(TALK), [{ number: 3, role: 'assistant', text: long }])
  const [hit] = await index.said(AGENT).search('locksmith cellar')
  expect(hit).toMatchObject({ number: 3 })
  expect(hit?.snippet).toBe('The locksmith comes on Tuesday to change the cellar lock.')
})
