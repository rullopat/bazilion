// Memory searched by meaning and reranked, with stand-ins for a provider's models: what is
// embedded and when, what a search asks, and what happens when the model is another, refuses
// or stops answering.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import {
  type MemoryIndex,
  type MemoryIndexOptions,
  openMemoryIndex,
} from '../../src/runtime/memory/memory-index.ts'
import {
  type Embedder,
  ModelChanged,
  ModelRefusal,
  type Reranker,
  type TextKind,
} from '../../src/runtime/memory/models.ts'

let home: string
let root: string
const opened: MemoryIndex[] = []

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'bazilion-mem-meaning-'))
  root = join(home, 'team')
  mkdirSync(root)
})
afterEach(async () => {
  for (const index of opened.splice(0)) await index.close()
  rmSync(home, { recursive: true, force: true })
})

/** Words that say the same thing: a stand-in model gives them one place in its vectors. */
const MEANS: Record<string, string> = {
  automobile: 'car',
  vehicle: 'car',
  railway: 'train',
  seaside: 'coast',
}

interface StandIn {
  embedder: Embedder
  /** Every request made of it. */
  asked: { texts: string[]; kind: TextKind }[]
  /** How many numbers its vectors have. */
  size: number
  /** The model that answers under the name. */
  serving: string
  /** Every request fails with it. */
  down?: Error
  /** How long a request takes, in milliseconds. */
  delay: number
  /** What it will not take: more texts at once, or a text that holds a word. */
  atMost: number
  refuses?: string
  /** The model it last answered as, as a provider's client remembers it. */
  learned?: string
}

function standIn(name = 'stand-in:the-model'): StandIn {
  const model: StandIn = {
    asked: [],
    size: 64,
    serving: 'the-model',
    delay: 0,
    atMost: Number.POSITIVE_INFINITY,
    embedder: {
      name,
      identity: async () => `${name}: ${model.serving} (plain)`,
      async embed(texts, kind, signal) {
        const serving = model.serving
        model.asked.push({ texts: [...texts], kind })
        // As a request does: stopped at once when it is stopped already.
        signal?.throwIfAborted()
        if (model.delay > 0) {
          await new Promise<void>((done, failed) => {
            const timer = setTimeout(done, model.delay)
            signal?.addEventListener('abort', () => {
              clearTimeout(timer)
              failed(signal.reason)
            })
          })
        }
        if (model.down) throw model.down
        if (texts.length > model.atMost) throw new ModelRefusal('too many texts at once')
        const refused = model.refuses
        if (refused && texts.some((text) => text.includes(refused))) {
          throw new ModelRefusal('a text it does not take')
        }
        if (serving !== model.learned) {
          const was = model.learned
          model.learned = serving
          if (was) throw new ModelChanged(`${name} is ${serving} now, and was ${was}`)
        }
        return texts.map((text) => {
          const vector = new Float32Array(model.size)
          for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
            let place = 0
            for (const char of MEANS[word] ?? word) {
              place = (place * 31 + char.charCodeAt(0)) % model.size
            }
            vector[place] = (vector[place] ?? 0) + 1
          }
          return vector
        })
      },
    },
  }
  return model
}

const team = () => ({ id: 'team', root })

function indexWith(options: Partial<MemoryIndexOptions>): MemoryIndex {
  const index = openMemoryIndex({
    dbPath: join(home, '.search.sqlite'),
    teams: [team()],
    method: options.reranker ? 'reranked' : 'meaning',
    ...options,
  })
  opened.push(index)
  return index
}

const close = async (index: MemoryIndex) => {
  opened.splice(opened.indexOf(index), 1)
  await index.close()
}

const CAR = 'The car needs new tyres before winter.'
const TRIP = 'We take the night train to the coast.'

async function twoNotes(index: MemoryIndex) {
  const memory = index.team(team())
  await memory.write('car.md', CAR)
  await memory.write('trip.md', TRIP)
  return memory
}

const keys = (hits: { key: string }[]) => hits.map((hit) => hit.key)

test('notes are found by their words until they are embedded, and by what they mean after', async () => {
  const model = standIn()
  const index = indexWith({ embedder: model.embedder })
  const memory = await twoNotes(index)
  // Nothing is embedded yet: the model is not asked, and no note holds the word.
  expect(keys(await memory.search('automobile'))).toEqual([])
  expect(keys(await memory.search('night train'))).toEqual(['trip.md'])
  expect(model.asked).toEqual([])
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 2 })

  await index.embed()
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 0 })
  // Each note is told as a note, under its title; the question as a question.
  expect(model.asked).toEqual([{ kind: 'note', texts: [`car\n\n${CAR}`, `trip\n\n${TRIP}`] }])
  expect(keys(await memory.search('automobile'))[0]).toBe('car.md')
  expect(keys(await memory.search('a railway to the seaside'))[0]).toBe('trip.md')
  expect(model.asked.at(-1)).toEqual({ kind: 'question', texts: ['a railway to the seaside'] })
  // With nothing new to embed, a run asks nothing.
  const before = model.asked.length
  await index.embed()
  expect(model.asked).toHaveLength(before)
})

/** A model that places a text by the subjects it is about, and by nothing else it says. */
function subjectModel(subjects: readonly (readonly string[])[]): Embedder {
  return {
    name: 'stand-in:subjects',
    identity: async () => 'stand-in:subjects (plain)',
    embed: async (texts) =>
      texts.map((text) => {
        const words = text.toLowerCase().match(/[a-z]+/g) ?? []
        return Float32Array.from(
          subjects.map((subject) => words.filter((word) => subject.includes(word)).length),
        )
      }),
  }
}

test('the note nearest by meaning stays first, though another shares more words with the question', async () => {
  const embedder = subjectModel([
    ['bake', 'bread', 'sourdough', 'oven', 'loaf'],
    ['tea', 'coffee'],
    ['lawn', 'mow'],
  ])
  const index = indexWith({ embedder })
  const memory = index.team(team())
  await memory.write('sourdough.md', 'Sourdough: the oven at its highest for forty minutes.')
  // About something else, in several of the question's own words.
  await memory.write(
    'likes.md',
    'How hot I like tea: coffee for the others, tea for me, with bread.',
  )
  await memory.write('lawn.md', 'Mow the lawn on Saturdays.')
  await index.embed()
  const hits = await memory.search('How long do I bake the bread, and how hot?')
  expect(keys(hits)).toEqual(['sourdough.md', 'likes.md', 'lawn.md'])
  // What a hit says of itself falls with its place.
  const scores = hits.map((hit) => hit.score)
  expect(scores).toEqual([...scores].sort((a, b) => b - a))
  expect(scores[0]).toBeLessThanOrEqual(1)
  expect(scores.at(-1)).toBeGreaterThanOrEqual(0)
})

test('among notes equally near by meaning, the one that holds the question’s words is first', async () => {
  const embedder = subjectModel([['walk', 'walkers', 'ridge'], ['account']])
  const index = indexWith({ embedder })
  const memory = index.team(team())
  await memory.write('reports/march.md', 'Walk report. Nine walkers on the ridge, 7 March.')
  await memory.write('reports/april.md', 'Walk report. Twelve walkers on the ridge, 21 April.')
  await memory.write('reports/may.md', 'Walk report. Eight walkers on the ridge, 9 May.')
  await memory.write('bank.md', 'The account stands at 400.')
  await index.embed()
  expect(keys(await memory.search('How many walkers were out on 21 April?'))[0]).toBe(
    'reports/april.md',
  )
  expect(keys(await memory.search('How many walkers were out on 9 May?'))[0]).toBe('reports/may.md')
})

test('a note written a moment ago is found by its words among those found by meaning', async () => {
  const model = standIn()
  const index = indexWith({ embedder: model.embedder })
  const memory = await twoNotes(index)
  await index.embed()
  await memory.write('ferry.md', 'The ferry to the island leaves at nine.')
  expect(await index.status()).toMatchObject({ notes: 3, waiting: 1 })
  // It has no vector yet, and holds what is asked: it stands before what is only near.
  expect(keys(await memory.search('the ferry to the island'))[0]).toBe('ferry.md')
  // Holding some of it, it is among what is found.
  expect(keys(await memory.search('when does the ferry leave'))).toContain('ferry.md')
  // A question about something else still finds the nearest note first.
  expect(keys(await memory.search('automobile tyres'))[0]).toBe('car.md')
})

test('a note is embedded again only where it changed, and the same text once', async () => {
  const model = standIn()
  const index = indexWith({ embedder: model.embedder })
  const memory = index.team(team())
  const part = (name: string) => [
    `## ${name}`,
    '',
    ...Array.from({ length: 9 }, (_, i) => `${name} line ${i} ${'x'.repeat(80)}`),
  ]
  const note = (last: string) =>
    ['# Log', '', ...part('First'), '', ...part('Second'), '', ...part(last)].join('\n')
  await memory.write('log.md', note('Third'))
  // A copy of it: the same pieces, which have their vectors already.
  await memory.write('copy.md', note('Third'))
  await index.embed()
  const first = model.asked.flatMap((request) => request.texts)
  expect(first.length).toBeGreaterThan(2)
  expect(new Set(first).size).toBe(first.length)
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 0 })

  model.asked.length = 0
  await memory.write('log.md', note('Fourth'))
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 1 })
  await index.embed()
  const again = model.asked.flatMap((request) => request.texts)
  expect(again.length).toBeLessThan(first.length)
  for (const text of again) expect(text).toContain('Fourth')
})

test('what a question leaves out, and the fields asked for, hold for the search by meaning too', async () => {
  const model = standIn()
  const index = indexWith({ embedder: model.embedder })
  const memory = index.team(team())
  await memory.write('car.md', `---\nstatus: open\n---\n${CAR}`)
  await memory.write(
    'van.md',
    '---\nstatus: done\n---\nThe van, our other vehicle, was sold in May.',
  )
  await memory.write('trip.md', TRIP)
  await index.embed()
  expect(
    keys(await memory.search('automobile'))
      .slice(0, 2)
      .sort(),
  ).toEqual(['car.md', 'van.md'])
  expect(keys(await memory.search('automobile -sold'))).not.toContain('van.md')
  // The model is asked the question without what it leaves out.
  expect(model.asked.at(-1)).toEqual({ kind: 'question', texts: ['automobile'] })
  expect(keys(await memory.search('automobile', { where: { status: 'done' } }))).toEqual(['van.md'])
  expect(await memory.search('automobile', { where: { status: 'lost' } })).toEqual([])
})

test('a hit by meaning shows the piece that is nearest to the question, from its top', async () => {
  const model = standIn()
  const index = indexWith({ embedder: model.embedder })
  const memory = index.team(team())
  const filler = (name: string, count: number) =>
    Array.from(
      { length: count },
      (_, i) => `${name} entry ${i}: nothing of note, the day was ${'z'.repeat(50)}`,
    )
  const note = [
    '# Year',
    '',
    ...filler('spring', 7),
    '',
    '## Garage',
    '',
    CAR,
    ...filler('garage', 5),
    '',
    '## Autumn',
    '',
    ...filler('autumn', 7),
  ]
  await memory.write('year.md', note.join('\n'))
  await index.embed()
  // A piece is told under its note's title and the headings above its first line; the piece
  // that begins with the title says it itself.
  const told = model.asked.flatMap((request) => request.texts)
  expect(told).toHaveLength(3)
  expect(told[0]?.startsWith('# Year\n\nspring entry 0')).toBe(true)
  expect(told[1]?.startsWith(`Year\n\n## Garage\n\n${CAR}\n`)).toBe(true)
  expect(told[2]?.startsWith('Year\n\n## Autumn\n\nautumn entry 0')).toBe(true)
  // No line holds the word asked: the piece was found by what it means, somewhere in it.
  const [hit] = await memory.search('automobile')
  expect(hit).toMatchObject({ key: 'year.md', line: note.indexOf('## Garage') + 1 })
  expect(hit?.snippet.startsWith(`## Garage\n\n${CAR}\ngarage entry 0`)).toBe(true)
  expect(hit?.snippet).toHaveLength(500)
  // A line that holds a word asked is the one shown, with those around it.
  const [named] = await memory.search('vehicle tyres')
  const at = note.indexOf(CAR)
  expect(named).toMatchObject({ line: at + 1, snippet: note.slice(at, at + 3).join('\n') })
})

test('another model named in the settings embeds every note again', async () => {
  const first = standIn('stand-in:first')
  let index = indexWith({ embedder: first.embedder })
  await twoNotes(index)
  await index.embed()
  await close(index)

  const second = standIn('stand-in:second')
  second.size = 32
  let waiting = 0
  index = indexWith({ embedder: second.embedder, onWaiting: () => waiting++ })
  const memory = index.team(team())
  // The first model's vectors are gone before the second is asked anything.
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 2 })
  expect(waiting).toBeGreaterThan(0)
  expect(keys(await memory.search('automobile'))).toEqual([])
  expect(second.asked).toEqual([])
  await index.embed()
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 0 })
  expect(keys(await memory.search('automobile'))[0]).toBe('car.md')
})

test('a search by words keeps the vectors, for when notes are searched by meaning again', async () => {
  const model = standIn()
  let index = indexWith({ embedder: model.embedder })
  await twoNotes(index)
  await index.embed()
  await close(index)

  index = indexWith({ method: 'keywords', embedder: model.embedder })
  expect(index.method).toBe('keywords')
  const byWords = index.team(team())
  expect(keys(await byWords.search('automobile'))).toEqual([])
  // Nothing waits for a model the search does not use, and none is asked.
  await byWords.write('boat.md', 'The boat is on the trailer.')
  expect(await index.status()).toMatchObject({ notes: 3, waiting: 0 })
  await index.embed()
  await close(index)

  model.asked.length = 0
  index = indexWith({ embedder: model.embedder })
  expect(await index.status()).toMatchObject({ notes: 3, waiting: 1 })
  await index.embed()
  expect(model.asked.flatMap((request) => request.texts)).toEqual([
    'boat\n\nThe boat is on the trailer.',
  ])
})

test('a name another model answers to now is found out at the next search, and the notes embedded again', async () => {
  const model = standIn()
  let index = indexWith({ embedder: model.embedder })
  await twoNotes(index)
  await index.embed()
  await close(index)

  // The server gives the name to another model while the daemon is away.
  model.serving = 'another-model'
  model.learned = undefined
  let waiting = 0
  const failures: Error[] = []
  index = indexWith({
    embedder: model.embedder,
    onWaiting: () => waiting++,
    onMeaningFailed: (error) => failures.push(error),
  })
  const memory = index.team(team())
  // The index cannot know before it asks: nothing waits yet.
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 0 })
  expect(keys(await memory.search('automobile'))).toEqual([])
  expect(waiting).toBe(1)
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 2 })
  expect(failures).toEqual([])
  await index.embed()
  expect(keys(await memory.search('automobile'))[0]).toBe('car.md')
})

test('a model that changes under its name while the index is open is said once, and its notes embedded again', async () => {
  const model = standIn()
  let waiting = 0
  const failures: Error[] = []
  const index = indexWith({
    embedder: model.embedder,
    onWaiting: () => waiting++,
    onMeaningFailed: (error) => failures.push(error),
  })
  const memory = await twoNotes(index)
  await index.embed()
  expect(keys(await memory.search('automobile'))[0]).toBe('car.md')

  model.serving = 'another-model'
  waiting = 0
  // The notes are found by their words meanwhile.
  expect(keys(await memory.search('night train'))).toEqual(['trip.md'])
  expect(failures.map((failure) => failure.message)).toEqual([
    'stand-in:the-model is another-model now, and was the-model',
  ])
  expect(waiting).toBe(1)
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 2 })
  await index.embed()
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 0 })
  expect(keys(await memory.search('automobile'))[0]).toBe('car.md')
  expect(failures).toHaveLength(1)
})

test('a model that changes while notes are being embedded embeds them all as what it is now', async () => {
  const model = standIn()
  const index = indexWith({ embedder: model.embedder })
  const memory = await twoNotes(index)
  await index.embed()
  model.serving = 'another-model'
  await memory.write('boat.md', 'The boat is on the trailer.')
  model.asked.length = 0
  await index.embed()
  expect(await index.status()).toMatchObject({ notes: 3, waiting: 0 })
  // The request that found it out, then every piece again.
  expect(
    model.asked
      .flatMap((request) => request.texts)
      .slice(1)
      .sort(),
  ).toEqual(['boat\n\nThe boat is on the trailer.', `car\n\n${CAR}`, `trip\n\n${TRIP}`])
})

test('vectors of another size under the same name are made again', async () => {
  const model = standIn()
  const failures: Error[] = []
  const index = indexWith({
    embedder: model.embedder,
    onMeaningFailed: (error) => failures.push(error),
  })
  const memory = await twoNotes(index)
  await index.embed()
  model.size = 32
  expect(keys(await memory.search('night train'))).toEqual(['trip.md'])
  expect(failures.map((failure) => failure.message)).toEqual([
    'the embedding model stand-in:the-model gives vectors of 32 numbers now, and the notes have vectors of 64: the notes are embedded again',
  ])
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 2 })
  await index.embed()
  expect(keys(await memory.search('automobile'))[0]).toBe('car.md')
})

test('a provider that stops answering leaves the notes found by their words, said once', async () => {
  const model = standIn()
  const failures: Error[] = []
  const index = indexWith({
    embedder: model.embedder,
    onMeaningFailed: (error) => failures.push(error),
  })
  const memory = await twoNotes(index)
  await index.embed()
  model.down = new Error('the embedding model stand-in:the-model answered 503')
  expect(keys(await memory.search('night train'))).toEqual(['trip.md'])
  expect(keys(await memory.search('night train'))).toEqual(['trip.md'])
  expect(failures).toEqual([model.down])
  // A note written meanwhile is found by its words too; embedding it waits for the provider.
  await memory.write('boat.md', 'The boat is on the trailer.')
  expect(keys(await memory.search('trailer'))).toEqual(['boat.md'])
  await expect(index.embed()).rejects.toThrow('answered 503')
  expect(await index.status()).toMatchObject({ notes: 3, waiting: 1 })
  // It answers again: the note that waited is embedded, and the others are not asked again.
  model.down = undefined
  model.asked.length = 0
  await index.embed()
  expect(model.asked).toEqual([{ kind: 'note', texts: ['boat\n\nThe boat is on the trailer.'] }])
})

test('texts a model does not take at once are sent in halves, and one it refuses alone waits', async () => {
  const model = standIn()
  model.atMost = 2
  model.refuses = 'UNSPEAKABLE'
  const index = indexWith({ embedder: model.embedder })
  const memory = index.team(team())
  for (let note = 0; note < 7; note += 1) {
    await memory.write(`note-${note}.md`, `Note ${note} about the garden.`)
  }
  await memory.write('odd.md', 'An UNSPEAKABLE note about the automobile.')
  await expect(index.embed()).rejects.toThrow(
    'a piece of the notes could not be embedded: a text it does not take',
  )
  // Every other note has its vector, and is found by what it means.
  expect(await index.status()).toMatchObject({ notes: 8, waiting: 1 })
  expect(model.asked.every((request) => request.texts.length <= 8)).toBe(true)
  expect(keys(await memory.search('garden'))).toHaveLength(7)
  // The refused one is found by its words.
  expect(keys(await memory.search('unspeakable'))[0]).toBe('odd.md')
})

test('a model that refuses every text is not asked for the rest', async () => {
  const model = standIn()
  model.atMost = 0
  const index = indexWith({ embedder: model.embedder })
  for (let note = 0; note < 80; note += 1) {
    writeFileSync(join(root, `note-${note}.md`), `Note ${note} about the garden.`)
  }
  await index.team(team()).init()
  await expect(index.embed()).rejects.toThrow('32 pieces of the notes could not be embedded')
  expect(await index.status()).toMatchObject({ notes: 80, waiting: 80 })
  // One batch, halved down to each text: no more than twice its texts in requests.
  expect(model.asked.length).toBeLessThan(64)
})

test('an embedding run that a close stops says the index was closed, and the rest wait', async () => {
  for (let note = 0; note < 70; note += 1) {
    writeFileSync(join(root, `note-${note}.md`), `Note ${note} about the garden and the coast.`)
  }
  const model = standIn()
  let index = indexWith({ embedder: model.embedder })
  await index.team(team()).init()
  let closing: Promise<void> | undefined
  const stopped = index
  const embedding = index.embed({
    onProgress: () => {
      model.delay = 5_000
      closing ??= close(stopped)
    },
  })
  await expect(embedding).rejects.toThrow('the memory index was closed')
  await closing
  model.delay = 0
  index = indexWith({ embedder: model.embedder })
  const { waiting } = await index.status()
  expect(waiting).toBeGreaterThan(0)
  expect(waiting).toBeLessThan(70)
})

test('a closed index refuses what is asked after, and breaks off what waits for a model', async () => {
  const model = standIn()
  const index = indexWith({ embedder: model.embedder })
  const memory = await twoNotes(index)
  await index.embed()
  model.delay = 5_000
  const searching = memory.search('automobile')
  const started = Date.now()
  await close(index)
  await expect(searching).rejects.toThrow('the memory index was closed')
  expect(Date.now() - started).toBeLessThan(2_000)
  await expect(memory.search('night train')).rejects.toThrow('the memory index was closed')
  await expect(index.embed()).rejects.toThrow('the memory index was closed')
})

/** A reranker that likes a text for each of `words` it holds, and says what it was given. */
function reranking(words: string[], name = 'stand-in:the-reranker') {
  const asked: { question: string; texts: string[] }[] = []
  let down: Error | undefined
  const reranker: Reranker = {
    name,
    async rerank(question, texts) {
      asked.push({ question, texts: [...texts] })
      if (down) throw down
      return texts.map((text) => words.filter((word) => text.includes(word)).length)
    },
  }
  return {
    reranker,
    asked,
    fail(error: Error) {
      down = error
    },
  }
}

test('a reranker puts what is found in its own order, and a hit shows the piece it liked', async () => {
  const model = standIn()
  const judge = reranking(['ferry'])
  const index = indexWith({ embedder: model.embedder, reranker: judge.reranker })
  expect(index.method).toBe('reranked')
  const memory = index.team(team())
  await memory.write('trip.md', `# Trip\n\n${TRIP}`)
  await memory.write('car.md', `${CAR}\nThe car is the last thing on the ferry.`)
  await memory.write('boat.md', '# Boat\n\nThe boat is on the trailer.')
  await index.embed()
  const hits = await memory.search('night train to the coast -trailer')
  // By words and meaning the trip is first; the reranker likes the note that names the ferry.
  expect(keys(hits)).toEqual(['car.md', 'trip.md'])
  expect(hits[0]?.score).toBe(1)
  // It is asked the question without what it leaves out. A note that begins with its title is
  // read as written, one without a heading under its file's name.
  expect(judge.asked).toHaveLength(1)
  expect(judge.asked[0]?.question).toBe('night train to the coast')
  expect([...(judge.asked[0]?.texts ?? [])].sort()).toEqual([
    `# Trip\n\n${TRIP}`,
    `car\n\n${CAR}\nThe car is the last thing on the ferry.`,
  ])
})

test('a reranker that fails leaves the order words and meaning gave, said once', async () => {
  const model = standIn()
  const judge = reranking(['ferry'])
  const failures: Error[] = []
  const index = indexWith({
    embedder: model.embedder,
    reranker: judge.reranker,
    onMeaningFailed: (error) => failures.push(error),
  })
  const memory = index.team(team())
  await memory.write('trip.md', TRIP)
  await memory.write('car.md', `${CAR}\nThe car is the last thing on the ferry.`)
  await index.embed()
  judge.fail(new Error('the reranker stand-in:the-reranker answered 503'))
  expect(keys(await memory.search('night train to the coast'))[0]).toBe('trip.md')
  expect(keys(await memory.search('night train to the coast'))[0]).toBe('trip.md')
  expect(failures.map((failure) => failure.message)).toEqual([
    'the reranker stand-in:the-reranker answered 503',
  ])
})

test('without an embedding model a reranker is not used: notes are found by their words', () => {
  const judge = reranking([])
  expect(indexWith({ method: 'reranked', reranker: judge.reranker }).method).toBe('keywords')
  expect(indexWith({ method: 'meaning' }).method).toBe('keywords')
  const model = standIn()
  expect(indexWith({ method: 'reranked', embedder: model.embedder }).method).toBe('meaning')
})

test('a fallback embedding model embeds every note too, and answers when the first cannot', async () => {
  const first = standIn('stand-in:first')
  const second = standIn('stand-in:second')
  // Another model: its vectors are of another size, and are never compared with the first's.
  second.size = 48
  const failures: Error[] = []
  const index = indexWith({
    embedder: first.embedder,
    fallbackEmbedder: second.embedder,
    onMeaningFailed: (error) => failures.push(error),
  })
  const memory = await twoNotes(index)
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 2, fallbackWaiting: 2 })
  const progress: [number, number][] = []
  await index.embed({ onProgress: (done, total) => progress.push([done, total]) })
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 0, fallbackWaiting: 0 })
  // Each made a vector of both notes: four of four.
  expect(progress.at(-1)).toEqual([4, 4])
  expect(first.asked).toHaveLength(1)
  expect(second.asked).toHaveLength(1)

  // While the first answers, the second is not asked.
  expect(keys(await memory.search('automobile'))[0]).toBe('car.md')
  expect(second.asked).toHaveLength(1)
  expect(failures).toEqual([])

  // The first stops answering. The question it has just answered is not asked of it again;
  // another one is the second's, which finds the note by what it means, and it is said once.
  first.down = new Error('the embedding model stand-in:first could not be reached')
  expect(keys(await memory.search('automobile'))[0]).toBe('car.md')
  expect(second.asked.filter((each) => each.kind === 'question')).toHaveLength(0)
  expect(keys(await memory.search('a vehicle'))[0]).toBe('car.md')
  expect(keys(await memory.search('a railway to the seaside'))[0]).toBe('trip.md')
  expect(second.asked.filter((each) => each.kind === 'question')).toHaveLength(2)
  expect(failures.map((failure) => failure.message)).toEqual([
    'the embedding model stand-in:first could not be reached; its fallback stand-in:second answered instead',
  ])
})

test('with both embedding models away, notes are found by their words', async () => {
  const first = standIn('stand-in:first')
  const second = standIn('stand-in:second')
  const failures: Error[] = []
  const index = indexWith({
    embedder: first.embedder,
    fallbackEmbedder: second.embedder,
    onMeaningFailed: (error) => failures.push(error),
  })
  const memory = await twoNotes(index)
  await index.embed()
  first.down = new Error('the first is away')
  second.down = new Error('the second is away')
  expect(keys(await memory.search('automobile'))).toEqual([])
  expect(keys(await memory.search('night train'))).toEqual(['trip.md'])
  expect(failures.map((failure) => failure.message)).toEqual(['the first is away'])
})

test('an embedding model that cannot embed the notes leaves its fallback to, which then finds them', async () => {
  const first = standIn('stand-in:first')
  const second = standIn('stand-in:second')
  first.down = new Error('the first is away')
  const index = indexWith({ embedder: first.embedder, fallbackEmbedder: second.embedder })
  const memory = await twoNotes(index)
  // The run says what failed, after the fallback had its turn.
  await expect(index.embed()).rejects.toThrow('the first is away')
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 2, fallbackWaiting: 0 })
  // The first has no vector to compare a question with, and is not asked: the fallback answers.
  first.asked.length = 0
  expect(keys(await memory.search('automobile'))[0]).toBe('car.md')
  expect(first.asked).toEqual([])
})

test('a fallback that becomes the chosen model keeps its vectors, and a model no longer named loses them', async () => {
  const first = standIn('stand-in:first')
  const second = standIn('stand-in:second')
  const third = standIn('stand-in:third')
  let index = indexWith({ embedder: first.embedder, fallbackEmbedder: second.embedder })
  await twoNotes(index)
  await index.embed()
  await close(index)

  // The two change places, and nothing is embedded again.
  first.asked.length = 0
  second.asked.length = 0
  index = indexWith({ embedder: second.embedder, fallbackEmbedder: first.embedder })
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 0, fallbackWaiting: 0 })
  await index.embed()
  expect(first.asked).toEqual([])
  expect(second.asked).toEqual([])
  await close(index)

  // A third model in the first's place: the first's vectors go, the second's stay.
  index = indexWith({ embedder: second.embedder, fallbackEmbedder: third.embedder })
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 0, fallbackWaiting: 2 })
  await close(index)
  index = indexWith({ embedder: first.embedder })
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 2 })
})

test('a model that is named and cannot be asked now keeps its vectors', async () => {
  const first = standIn('stand-in:first')
  const second = standIn('stand-in:second')
  let index = indexWith({ embedder: first.embedder, fallbackEmbedder: second.embedder })
  await twoNotes(index)
  await index.embed()
  await close(index)

  // The fallback's account is gone for a while: the index is opened without it, and told so.
  index = indexWith({ embedder: first.embedder, keep: ['stand-in:second'] })
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 0 })
  await close(index)

  // Back again, it has nothing to embed.
  second.asked.length = 0
  index = indexWith({ embedder: first.embedder, fallbackEmbedder: second.embedder })
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 0, fallbackWaiting: 0 })
  await index.embed()
  expect(second.asked).toEqual([])
})

test('the same model named as its own fallback is asked once', async () => {
  const model = standIn()
  const index = indexWith({ embedder: model.embedder, fallbackEmbedder: model.embedder })
  await twoNotes(index)
  await index.embed()
  expect(await index.status()).toMatchObject({ notes: 2, waiting: 0 })
  expect(model.asked).toHaveLength(1)
})

test('a fallback reranker puts the notes in order when the first cannot, said once', async () => {
  const model = standIn()
  const first = reranking(['ferry'], 'stand-in:first-reranker')
  const second = reranking(['ferry'], 'stand-in:second-reranker')
  const failures: Error[] = []
  const index = indexWith({
    embedder: model.embedder,
    reranker: first.reranker,
    fallbackReranker: second.reranker,
    onMeaningFailed: (error) => failures.push(error),
  })
  const memory = index.team(team())
  await memory.write('trip.md', TRIP)
  await memory.write('car.md', `${CAR}\nThe car is the last thing on the ferry.`)
  await index.embed()
  // While the first answers, the second is not asked.
  expect(keys(await memory.search('night train to the coast'))[0]).toBe('car.md')
  expect(second.asked).toEqual([])

  first.fail(new Error('the reranker stand-in:first-reranker answered 503'))
  expect(keys(await memory.search('night train to the coast'))[0]).toBe('car.md')
  expect(keys(await memory.search('night train to the coast'))[0]).toBe('car.md')
  expect(second.asked).toHaveLength(2)
  expect(failures.map((failure) => failure.message)).toEqual([
    'the reranker stand-in:first-reranker answered 503; its fallback stand-in:second-reranker answered instead',
  ])

  // Both away: the order words and meaning gave stands.
  second.fail(new Error('the reranker stand-in:second-reranker answered 503'))
  expect(keys(await memory.search('night train to the coast'))[0]).toBe('trip.md')
})
