// What memory_search gives an Agent: the Team's notes, and apart from them the messages of its
// own conversations (BAZ-156).

import type { MemoryEarlierHit, MemoryHit } from '@bazilion/api-types'
import { expect, test } from 'vitest'
import type { MemoryBackend, MemorySearchOptions } from '../../src/runtime/memory/types.ts'
import { memoryTools } from '../../src/runtime/tools/memory.ts'

const AT = Date.parse('2026-11-20T10:00:00Z')
const NOTE: MemoryHit = {
  key: 'trip/ferry.md',
  line: 4,
  snippet: 'The ferry\nleaves at 7:40.',
  score: 1,
}
const HERE: MemoryEarlierHit = {
  conversationId: '11111111-1111-4111-8111-111111111111',
  conversationTitle: 'Ferry to the island',
  here: true,
  number: 12,
  role: 'user',
  at: AT,
  snippet: 'The ferry leaves from pier 3.',
  score: 0.8,
}
const ELSEWHERE: MemoryEarlierHit = {
  ...HERE,
  conversationId: '22222222-2222-4222-8222-222222222222',
  conversationTitle: 'Last\nsummer',
  here: false,
  number: 40,
  role: 'assistant',
  at: null,
  snippet: 'We took the\nlate ferry back.',
}

function backend(notes: MemoryHit[], earlier?: MemoryEarlierHit[]) {
  const asked: { search: MemorySearchOptions[]; earlier: ({ limit?: number } | undefined)[] } = {
    search: [],
    earlier: [],
  }
  const unused = async (): Promise<never> => {
    throw new Error('not called in this test')
  }
  const memory: MemoryBackend = {
    init: async () => {},
    read: unused,
    write: unused,
    list: unused,
    remove: unused,
    folders: unused,
    describeFolder: unused,
    async search(_query, opts) {
      asked.search.push(opts ?? {})
      return notes
    },
    ...(earlier
      ? {
          async earlier(_query, opts) {
            asked.earlier.push(opts)
            return earlier
          },
        }
      : {}),
  }
  const tool = memoryTools(memory).find((each) => each.def.name === 'memory_search')
  if (!tool) throw new Error('memory_search is not among the memory tools')
  return { asked, search: (args: Record<string, unknown>) => tool.invoke(args) as Promise<string> }
}

test('notes alone are listed as they always were', async () => {
  expect(await backend([], []).search({ query: 'ferry' })).toBe('no matches')
  expect(await backend([NOTE], []).search({ query: 'ferry' })).toBe(
    'trip/ferry.md:4: The ferry leaves at 7:40.',
  )
  // A memory that has no conversations to search: the Team's notes, as the web UI has them.
  expect(await backend([NOTE]).search({ query: 'ferry' })).toBe(
    'trip/ferry.md:4: The ferry leaves at 7:40.',
  )
})

test('messages of conversations are a group of their own, each with where recall reads on', async () => {
  const here = backend([NOTE], [HERE])
  expect(await here.search({ query: 'ferry' })).toBe(
    [
      'trip/ferry.md:4: The ferry leaves at 7:40.',
      '',
      'Earlier in your conversations (your other ones, and what a summary replaced in this one):',
      'this conversation #12 · user · 2026-11-20 10:00 UTC: The ferry leaves from pier 3.',
      'Read one in full with `recall`: `from` and its number.',
    ].join('\n'),
  )
  const both = backend([], [HERE, ELSEWHERE])
  expect(await both.search({ query: 'ferry' })).toBe(
    [
      "No note of the Team's memory matches.",
      '',
      'Earlier in your conversations (your other ones, and what a summary replaced in this one):',
      'this conversation #12 · user · 2026-11-20 10:00 UTC: The ferry leaves from pier 3.',
      'conversation "Last summer" (id 22222222-2222-4222-8222-222222222222) #40 · assistant: We took the late ferry back.',
      'Read one in full with `recall`: `from` and its number, and `conversation` with its id when it is another conversation.',
    ].join('\n'),
  )
})

test('as many of them are asked for as notes, and none when the search is for notes with certain fields', async () => {
  const some = backend([NOTE], [HERE])
  await some.search({ query: 'ferry' })
  await some.search({ query: 'ferry', limit: 3 })
  await some.search({ query: 'ferry', limit: 40 })
  expect(some.asked.search.map((opts) => opts.limit)).toEqual([10, 3, 40])
  expect(some.asked.earlier).toEqual([{ limit: 10 }, { limit: 3 }, { limit: 40 }])

  const fields = backend([NOTE], [HERE])
  expect(await fields.search({ query: 'ferry', where: { status: 'open' } })).toBe(
    'trip/ferry.md:4: The ferry leaves at 7:40.',
  )
  expect(fields.asked.earlier).toEqual([])
})
