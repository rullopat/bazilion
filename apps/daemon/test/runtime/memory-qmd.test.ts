import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MemoryWhere } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test } from 'vitest'
import {
  type MemoryIndex,
  type MemoryIndexOptions,
  openMemoryIndex,
  queryParts,
} from '../../src/runtime/memory/qmd.ts'
import type { MemoryBackend } from '../../src/runtime/memory/types.ts'

let home: string
let root: string
let mem: MemoryBackend
const opened: MemoryIndex[] = []

/** The home's index, by keywords, beside the Team's memory folder as in a home. */
function indexOf(
  teams: MemoryIndexOptions['teams'],
  options: Partial<MemoryIndexOptions> = {},
): MemoryIndex {
  const index = openMemoryIndex({
    dbPath: join(home, '.index.sqlite'),
    teams,
    method: 'keywords',
    ...options,
  })
  opened.push(index)
  return index
}

/** A Team's memory in a newly opened index. */
async function backendAt(dir: string, options: Partial<MemoryIndexOptions> = {}) {
  const team = { id: 'team', root: dir }
  const backend = indexOf([team], options).team(team)
  await backend.init()
  return backend
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'bazilion-mem-qmd-'))
  root = join(home, 'team')
  mkdirSync(root)
  mem = await backendAt(root)
})
afterEach(async () => {
  for (const index of opened.splice(0)) await index.close()
  rmSync(home, { recursive: true, force: true })
})

test('write then read returns the content', async () => {
  await mem.write('notes.md', 'hello world')
  const entry = await mem.read('notes.md')
  expect(entry.content).toBe('hello world')
  expect(entry.key).toBe('notes.md')
})

test('write to nested key creates directories', async () => {
  await mem.write('daily/2026-04-11.md', 'today')
  expect(existsSync(join(root, 'daily', '2026-04-11.md'))).toBe(true)
  const entry = await mem.read('daily/2026-04-11.md')
  expect(entry.content).toBe('today')
})

test('read missing key throws a not-found domain error', async () => {
  await expect(mem.read('ghost.md')).rejects.toMatchObject({
    status: 404,
    message: 'memory entry not found: ghost.md',
  })
})

test('list returns all entries sorted by key', async () => {
  await mem.write('b.md', 'two')
  await mem.write('a.md', 'one')
  await mem.write('nested/c.md', 'three')
  const all = await mem.list()
  expect(all.map((e) => e.key)).toEqual(['a.md', 'b.md', 'nested/c.md'])
})

test("the index is the home's, outside the Team's memory folder", async () => {
  await mem.write('a.md', 'one')
  expect(existsSync(join(home, '.index.sqlite'))).toBe(true)
  expect(existsSync(join(root, '.qmd-index.sqlite'))).toBe(false)
  const all = await mem.list()
  expect(all.map((e) => e.key)).toEqual(['a.md'])
})

test('search returns matching entries via BM25', async () => {
  await mem.write('colors.md', 'My favorite color is blue.')
  await mem.write('food.md', 'I like pasta and pizza.')
  await mem.write('other.md', 'unrelated content')

  const hits = await mem.search('color')
  expect(hits.length).toBeGreaterThanOrEqual(1)
  expect(hits[0]?.key).toBe('colors.md')
  expect(hits[0]?.snippet.toLowerCase()).toContain('color')
})

test('search scores more relevant documents higher', async () => {
  await mem.write('a.md', 'pizza pizza pizza')
  await mem.write('b.md', 'I once ate pizza years ago')
  const hits = await mem.search('pizza')
  expect(hits.length).toBeGreaterThanOrEqual(2)
  // BM25 should rank the term-dense doc first.
  expect(hits[0]?.key).toBe('a.md')
})

test('a question finds the notes that hold some of its words, those with every word first', async () => {
  await mem.write(
    'decisions/launch.md',
    '# Launch\n\nWe ship version 2 on Friday, after the review.\n',
  )
  await mem.write('people/designers.md', 'The designers prefer feedback in writing, not calls.\n')
  await mem.write('notes/pricing.md', 'The yearly plan is cheaper than the monthly one.\n')
  const keys = async (query: string) => (await mem.search(query)).map((hit) => hit.key)
  // No note holds every word of these: the one that holds the rarest is first.
  expect((await keys('what did we decide about the launch date'))[0]).toBe('decisions/launch.md')
  expect((await keys('when do we ship'))[0]).toBe('decisions/launch.md')
  expect((await keys('how do the designers like feedback'))[0]).toBe('people/designers.md')
  expect((await keys('is the yearly subscription cheaper'))[0]).toBe('notes/pricing.md')
  // A note with every word comes before one with more of a single word.
  await mem.write('notes/plans.md', 'Plans, plans and plans: every plan we drew up this year.\n')
  expect(await keys('yearly plan')).toEqual(['notes/pricing.md', 'notes/plans.md'])
  // What no note holds finds nothing; a word after - still leaves its notes out.
  expect(await keys('quarterly budget')).toEqual([])
  expect(await keys('when do we ship -review')).not.toContain('decisions/launch.md')
  // As many as asked for, no more.
  expect(await mem.search('the', { limit: 2 })).toHaveLength(2)
  expect(await mem.search('the plan we ship', { limit: 2 })).toHaveLength(2)
})

test('a query is read in parts as qmd reads it: words, phrases, and what to leave out', () => {
  expect(queryParts('launch "release date" -draft -"old plan" go-live')).toEqual({
    positive: ['launch', '"release date"', 'go-live'],
    negative: ['-draft', '-"old plan"'],
  })
  expect(queryParts('  "unclosed phrase')).toEqual({
    positive: ['"unclosed phrase"'],
    negative: [],
  })
  expect(queryParts('- "" -')).toEqual({ positive: [], negative: [] })
})

test('search finds a note whose name holds spaces or #, and a dotted number in it', async () => {
  // Before qmd 2.6.3 the index kept such a name slugged, so the hit named no note and was dropped.
  await mem.write('release notes.md', 'We shipped version 2026.4.10 of the widget.')
  await mem.write('# Meeting - 12 June.md', 'The lighthouse budget was approved.')
  await mem.write('other.md', 'unrelated content')
  expect((await mem.search('widget')).map((hit) => hit.key)).toEqual(['release notes.md'])
  expect((await mem.search('2026.4.10')).map((hit) => hit.key)).toEqual(['release notes.md'])
  expect((await mem.search('lighthouse')).map((hit) => hit.key)).toEqual(['# Meeting - 12 June.md'])
})

test('a note rewritten at once with text of the same length is searched as it is now', async () => {
  await mem.write('note.md', 'pizza')
  expect((await mem.search('pizza')).map((hit) => hit.key)).toEqual(['note.md'])
  await mem.write('note.md', 'pasta')
  expect(await mem.search('pizza')).toEqual([])
  expect((await mem.search('pasta')).map((hit) => hit.key)).toEqual(['note.md'])
})

test('remove deletes the entry and drops it from search', async () => {
  await mem.write('temp.md', 'tmp content with pizza')
  let hits = await mem.search('pizza')
  expect(hits.length).toBe(1)

  await mem.remove('temp.md')
  expect(existsSync(join(root, 'temp.md'))).toBe(false)

  hits = await mem.search('pizza')
  expect(hits.length).toBe(0)
})

test('rejects unsafe keys with path traversal', async () => {
  await expect(mem.write('../../../etc/passwd', 'x')).rejects.toThrow(/unsafe/)
  await expect(mem.write('/abs/path', 'x')).rejects.toThrow(/unsafe/)
})

test('refuses a key that is not a markdown file, which would never be listed or found', async () => {
  await expect(mem.write('notes/first', 'The cat is called Baziu')).rejects.toThrow(
    'memory keys end in .md',
  )
  // A bad name is the caller's mistake: the route answers 400, not 500.
  await expect(mem.write('notes/first', 'x')).rejects.toMatchObject({ status: 400 })
  await expect(mem.write('../escape.md', 'x')).rejects.toMatchObject({ status: 400 })
  expect(existsSync(join(root, 'notes', 'first'))).toBe(false)
})

test('rejects symlink file escapes across read, write, remove, list, and search', async () => {
  const outside = mkdtempSync(join(tmpdir(), 'bazilion-mem-outside-'))
  const secret = join(outside, 'secret.txt')
  const link = join(root, 'leak.md')
  writeFileSync(secret, 'host secret', 'utf8')
  symlinkSync(secret, link)

  try {
    await expect(mem.read('leak.md')).rejects.toThrow(/unsafe memory path.*symbolic link/i)
    await expect(mem.write('leak.md', 'clobbered')).rejects.toThrow(
      /unsafe memory path.*symbolic link/i,
    )
    await expect(mem.remove('leak.md')).rejects.toThrow(/unsafe memory path.*symbolic link/i)
    await expect(mem.list()).rejects.toThrow(/unsafe memory path.*symbolic link/i)
    await expect(mem.search('secret')).rejects.toThrow(/unsafe memory path.*symbolic link/i)

    expect(readFileSync(secret, 'utf8')).toBe('host secret')
    expect(existsSync(link)).toBe(true)
  } finally {
    rmSync(outside, { recursive: true, force: true })
  }
})

test('rejects a symlinked directory ancestor before writing outside the root', async () => {
  const outside = mkdtempSync(join(tmpdir(), 'bazilion-mem-outside-dir-'))
  const victim = join(outside, 'victim.md')
  writeFileSync(victim, 'unchanged', 'utf8')
  symlinkSync(outside, join(root, 'escape'), 'dir')

  try {
    await expect(mem.write('escape/victim.md', 'clobbered')).rejects.toThrow(
      /unsafe memory path.*symbolic link/i,
    )
    await expect(mem.read('escape/victim.md')).rejects.toThrow(/unsafe memory path.*symbolic link/i)
    expect(readFileSync(victim, 'utf8')).toBe('unchanged')
  } finally {
    rmSync(outside, { recursive: true, force: true })
  }
})

test('persistence: a new backend instance sees previously written entries', async () => {
  await mem.write('persist.md', 'survives restart')
  for (const index of opened.splice(0)) await index.close()
  const fresh = await backendAt(root)
  const entry = await fresh.read('persist.md')
  expect(entry.content).toBe('survives restart')
  const hits = await fresh.search('survives')
  expect(hits.length).toBeGreaterThanOrEqual(1)
})

test('sanitizes a direct qmd native ABI mismatch without retaining its checkout path', async () => {
  const brokenRoot = mkdtempSync(join(tmpdir(), 'bazilion-mem-qmd-abi-'))
  const raw = new Error(
    "The module '/private/checkout/node_modules/better_sqlite3.node' was compiled against " +
      'a different Node.js version using NODE_MODULE_VERSION 141. This version of Node.js ' +
      'requires NODE_MODULE_VERSION 147.',
  )
  try {
    const error = await backendAt(brokenRoot, {
      createStore: async () => {
        throw raw
      },
    }).catch((caught: unknown) => caught)
    expect(error).toMatchObject({
      name: 'NativeModuleAbiMismatchError',
      code: 'native_module_abi_mismatch',
    })
    expect((error as Error).message).toMatch(
      /Bazilion memory could not load.*ABI 141.*requires ABI 147.*pnpm rebuild better-sqlite3/s,
    )
    expect((error as Error).message).not.toContain('/private/checkout')
    expect((error as Error).stack).not.toContain('/private/checkout')
  } finally {
    rmSync(brokenRoot, { recursive: true, force: true })
  }
})

test('each Team searches its own notes, one added after the index opened too', async () => {
  const other = join(home, 'other')
  mkdirSync(other)
  const index = indexOf([{ id: 'first', root }])
  const first = index.team({ id: 'first', root })
  await first.write('trip.md', 'The ferry leaves at seven.')
  // A Team made while the daemon runs joins the open index at its first use.
  const second = index.team({ id: 'second', root: other })
  await second.write('trip.md', 'The train leaves at nine.')
  expect((await first.search('leaves')).map((hit) => hit.snippet)).toEqual([
    expect.stringContaining('ferry'),
  ])
  expect((await second.search('leaves')).map((hit) => hit.snippet)).toEqual([
    expect.stringContaining('train'),
  ])
  await index.forget('second')
  expect(await first.search('train')).toEqual([])
})

test('a hit says the line it was found on', async () => {
  await mem.write(
    'garden.md',
    ['# Garden', '', 'Tomatoes need sun.', '', 'Basil goes beside them.', 'Water at dusk.'].join(
      '\n',
    ),
  )
  const [hit] = await mem.search('basil')
  expect(hit).toMatchObject({ key: 'garden.md', line: 5 })
  expect(hit?.snippet).toContain('Basil goes beside them.')
})

test('front matter filters a search, and the note keeps its lines', async () => {
  const note = (status: string, tags: string) =>
    [
      '---',
      `status: ${status}`,
      `tags: [${tags}]`,
      'priority: 2',
      '---',
      '',
      'Fix the gate latch.',
    ].join('\n')
  await mem.write('open.md', note('open', 'garden, tools'))
  await mem.write('done.md', note('done', 'garden'))
  await mem.write('plain.md', 'Fix the gate latch, no front matter.')
  const keys = async (where: Parameters<MemoryBackend['search']>[1]) =>
    (await mem.search('latch', where)).map((hit) => hit.key).sort()

  expect(await keys({})).toEqual(['done.md', 'open.md', 'plain.md'])
  expect(await keys({ where: { status: 'open' } })).toEqual(['open.md'])
  expect(await keys({ where: { status: ['open', 'done'] } })).toEqual(['done.md', 'open.md'])
  expect(await keys({ where: { tags: 'tools' } })).toEqual(['open.md'])
  expect(await keys({ where: { priority: 2, status: 'done' } })).toEqual(['done.md'])
  // A value given as both a text and a number (`--where priority=2`), and a list of both kinds.
  expect(await keys({ where: { priority: ['2', 2] } })).toEqual(['done.md', 'open.md'])
  expect(await keys({ where: { status: ['open', 3, 'done'] } })).toEqual(['done.md', 'open.md'])
  // The line is the note's own, front matter counted.
  expect((await mem.search('latch', { where: { status: 'open' } }))[0]?.line).toBe(7)

  // A field qmd would not keep leaves the others searchable: qmd's limits, at their edges.
  const fields = (extra: string[]) =>
    ['---', 'status: open', ...extra, '---', 'Mend the fence.'].join('\n')
  const longest = 'a'.repeat(1024)
  await mem.write('kept.md', fields([`summary: ${longest}`, `${'k'.repeat(128)}: yes`]))
  await mem.write('long.md', fields([`summary: ${longest}a`, `${'k'.repeat(129)}: yes`]))
  await mem.write(
    'list.md',
    fields([
      `tags: [${Array.from({ length: 129 }, (_, i) => `t${i}`).join(', ')}]`,
      ...Array.from({ length: 70 }, (_, i) => `field${i}: ${i}`),
    ]),
  )
  const fence = async (where: MemoryWhere) =>
    (await mem.search('fence', { where })).map((hit) => hit.key).sort()
  expect(await fence({ status: 'open' })).toEqual(['kept.md', 'list.md', 'long.md'])
  expect(await fence({ summary: longest })).toEqual(['kept.md'])
  expect(await fence({ ['k'.repeat(128)]: 'yes' })).toEqual(['kept.md'])
  // Of more fields than qmd keeps, the first ones are.
  expect(await fence({ field62: 62 })).toEqual(['list.md'])
  expect(await fence({ field63: 63 })).toEqual([])
  // What is read is the note as written.
  expect((await mem.read('open.md')).content).toBe(note('open', 'garden, tools'))
})

test("a hit's excerpt is the note's text, never its front matter", async () => {
  await mem.write(
    'fence.md',
    ['---', 'status: open', '---', 'Mend the fence.', 'Paint it after.'].join('\n'),
  )
  await mem.write('gate.md', ['---', 'status: open', 'tags: [gate]', '---', ''].join('\n'))
  const [fence] = await mem.search('fence')
  expect(fence).toMatchObject({
    key: 'fence.md',
    line: 4,
    snippet: 'Mend the fence.\nPaint it after.',
  })
  // Found by a field alone: the note's text, or its fields when it holds nothing else.
  const byField = Object.fromEntries(
    (await mem.search('open')).map((hit) => [hit.key, { line: hit.line, snippet: hit.snippet }]),
  )
  expect(byField).toEqual({
    'fence.md': { line: 4, snippet: 'Mend the fence.\nPaint it after.' },
    'gate.md': { line: 2, snippet: 'status: open\ntags: [gate]' },
  })
})

test('a described folder is given with every hit in it', async () => {
  await mem.write('recipes/soup.md', 'Lentil soup with cumin.')
  await mem.write('shopping.md', 'Buy lentils.')
  expect(await mem.describeFolder('recipes', 'Dishes we cooked and liked')).toEqual([
    { path: 'recipes/', description: 'Dishes we cooked and liked' },
  ])
  const hits = await mem.search('lentil')
  expect(hits.find((hit) => hit.key === 'recipes/soup.md')?.folder).toBe(
    'Dishes we cooked and liked',
  )
  expect(hits.find((hit) => hit.key === 'shopping.md')?.folder).toBeUndefined()
  expect(await mem.describeFolder('recipes/', null)).toEqual([])
  expect((await mem.search('soup'))[0]?.folder).toBeUndefined()
  await expect(mem.describeFolder('../elsewhere', 'no')).rejects.toMatchObject({ status: 400 })
})

test('folder descriptions the daemon keeps hold again after the index is opened again', async () => {
  await mem.write('recipes/soup.md', 'Lentil soup with cumin.')
  for (const index of opened.splice(0)) await index.close()
  const team = { id: 'team', root, folders: { 'recipes/': 'Dishes we cooked and liked' } }
  const again = indexOf([team]).team(team)
  expect((await again.search('soup'))[0]?.folder).toBe('Dishes we cooked and liked')
})
