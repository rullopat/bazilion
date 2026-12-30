import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { MEMORY_MODELS_GONE_KEY, openConfig } from '../../src/core/repos/config.ts'
import { SERVICES } from '../../src/core/services.ts'
import { registerTeam } from '../../src/core/team/register.ts'
import { waitingAttention } from '../../src/lib/attention-waiting.ts'
import {
  closeMemory,
  memorySearchStatus,
  startMemory,
  teamMemory,
} from '../../src/lib/memory/service.ts'
import {
  chosenMethod,
  MEMORY_EMBEDDINGS,
  MEMORY_RERANKER,
  MEMORY_SEARCH,
} from '../../src/lib/memory/settings.ts'
import { moveTeamMemoriesHome, moveTeamMemory } from '../../src/lib/team-memory-home.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: 'test-only' }),
}))

const projects: string[] = []
beforeEach(() => {
  env = makeTestEnv()
  // Whatever this computer's environment says of memory search, a test's home is a new one.
  for (const name of [MEMORY_SEARCH, MEMORY_EMBEDDINGS, MEMORY_RERANKER, 'OPENAI_API_KEY']) {
    vi.stubEnv(name, undefined)
  }
})
afterEach(async () => {
  await closeMemory(env.db)
  env.cleanup()
  vi.unstubAllEnvs()
  for (const project of projects.splice(0)) rmSync(project, { recursive: true, force: true })
})

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bazilion-project-'))
  projects.push(dir)
  return dir
}

/** A Team as a home from before 0.92.0 has it: its memory in its own folder, none in the home. */
function teamOfBefore(id: string, link?: string) {
  const team = registerTeam(env.db, { id, ...(link ? { link } : {}) }, env.paths)
  rmSync(team.memoryPath, { recursive: true })
  const old = join(team.path, 'memory')
  mkdirSync(join(old, 'decisions'), { recursive: true })
  writeFileSync(join(old, 'dashboard.md'), '# Dashboard\n\nThe launch is on Friday.\n')
  writeFileSync(join(old, 'decisions', 'pricing.md'), '# Pricing\n\nTwo plans.\n')
  for (const index of ['.qmd-index.sqlite', '.qmd-index.sqlite-shm', '.qmd-index.sqlite-wal'])
    writeFileSync(join(old, index), 'an index')
  return { team, old }
}

/** What `dir` holds, folders and all, links not followed. */
function files(dir: string, prefix = ''): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const name = `${prefix}${entry.name}`
      return entry.isDirectory() ? [name, ...files(join(dir, entry.name), `${name}/`)] : [name]
    })
    .sort()
}

test('a Team folder of notes is moved into the home whole, and the index made again from them', async () => {
  const { team, old } = teamOfBefore('kept')
  moveTeamMemoriesHome(env.db, env.paths)
  expect(existsSync(old)).toBe(false)
  expect(team.memoryPath).toBe(join(env.paths.home, 'memory', 'kept'))
  expect(files(team.memoryPath)).toEqual(['dashboard.md', 'decisions', 'decisions/pricing.md'])
  const memory = teamMemory(env.db, env.paths, team)
  expect((await memory.search('Friday')).map((hit) => hit.key)).toEqual(['dashboard.md'])
  // A second start finds nothing to move.
  expect(moveTeamMemory(old, [team.memoryPath])).toBe('none')
})

test("a project's memory/ leaves the project, which keeps everything else", () => {
  const dir = project()
  writeFileSync(join(dir, 'app.txt'), 'the project\n')
  const { team } = teamOfBefore('linked', dir)
  moveTeamMemoriesHome(env.db, env.paths)
  expect(readdirSync(dir)).toEqual(['app.txt'])
  expect(readFileSync(join(team.memoryPath, 'decisions', 'pricing.md'), 'utf8')).toContain('Two')
})

test('a memory/ that holds other files too is left where it is: only its notes are copied', () => {
  const dir = project()
  const { team, old } = teamOfBefore('mixed', dir)
  writeFileSync(join(old, 'alloc.c'), 'int main(void) { return 0; }\n')
  writeFileSync(join(old, '.draft.md'), 'a dot file is no note\n')
  const outside = project()
  writeFileSync(join(outside, 'secret.md'), 'not a note of the Team\n')
  symlinkSync(outside, join(old, 'up'))
  symlinkSync(join(outside, 'secret.md'), join(old, 'secret.md'))
  expect(moveTeamMemory(old, [team.memoryPath])).toBe('copied')
  // Links are never followed nor copied; the index is Bazilion's and goes.
  expect(files(team.memoryPath)).toEqual(['dashboard.md', 'decisions', 'decisions/pricing.md'])
  expect(files(old)).toEqual([
    '.draft.md',
    'alloc.c',
    'dashboard.md',
    'decisions',
    'decisions/pricing.md',
    'secret.md',
    'up',
  ])
})

test('a note the home already holds with other text is kept beside it, never replaced', () => {
  const { team, old } = teamOfBefore('both')
  mkdirSync(join(team.memoryPath, 'decisions'), { recursive: true })
  writeFileSync(join(team.memoryPath, 'dashboard.md'), '# Dashboard\n\nWritten meanwhile.\n')
  writeFileSync(join(team.memoryPath, 'decisions', 'pricing.md'), '# Pricing\n\nTwo plans.\n')
  writeFileSync(join(team.memoryPath, 'dashboard (2).md'), 'taken too\n')
  expect(moveTeamMemory(old, [team.memoryPath])).toBe('moved')
  expect(existsSync(old)).toBe(false)
  expect(files(team.memoryPath)).toEqual([
    'dashboard (2).md',
    'dashboard (3).md',
    'dashboard.md',
    'decisions',
    'decisions/pricing.md',
  ])
  expect(readFileSync(join(team.memoryPath, 'dashboard.md'), 'utf8')).toContain('meanwhile')
  expect(readFileSync(join(team.memoryPath, 'dashboard (3).md'), 'utf8')).toContain('Friday')
})

test('a move a stop cut short goes on with the rest the next time', () => {
  const { team, old } = teamOfBefore('cut')
  // What a copy across file systems had done when the stop came: one note, and part of another.
  mkdirSync(team.memoryPath, { recursive: true })
  writeFileSync(
    join(team.memoryPath, 'dashboard.md'),
    readFileSync(join(old, 'dashboard.md'), 'utf8'),
  )
  writeFileSync(join(team.memoryPath, '.moving-0b5c1f2e-6a1d-4c35-9f62-3f1d2c7a9e10'), '# Pri')
  moveTeamMemoriesHome(env.db, env.paths)
  expect(existsSync(old)).toBe(false)
  expect(files(team.memoryPath)).toEqual(['dashboard.md', 'decisions', 'decisions/pricing.md'])
})

test('a Team whose project is not there now is moved at a later start, once it is', () => {
  const dir = project()
  const { team } = teamOfBefore('away', dir)
  const away = `${dir}.away`
  renameSync(dir, away)
  moveTeamMemoriesHome(env.db, env.paths)
  expect(existsSync(team.memoryPath)).toBe(false)
  renameSync(away, dir)
  moveTeamMemoriesHome(env.db, env.paths)
  expect(readdirSync(dir)).toEqual([])
  expect(files(team.memoryPath)).toEqual(['dashboard.md', 'decisions', 'decisions/pricing.md'])
})

test("the move is made once: a Team linked later keeps its project's own memory/", () => {
  moveTeamMemoriesHome(env.db, env.paths)
  const dir = project()
  mkdirSync(join(dir, 'memory', 'incidents'), { recursive: true })
  writeFileSync(join(dir, 'memory', 'onboarding.md'), '# Onboarding\n')
  writeFileSync(join(dir, 'memory', 'incidents', '2026.md'), '# 2026\n')
  const team = registerTeam(env.db, { id: 'handbook', link: dir }, env.paths)
  moveTeamMemoriesHome(env.db, env.paths)
  expect(files(join(dir, 'memory'))).toEqual(['incidents', 'incidents/2026.md', 'onboarding.md'])
  expect(files(team.memoryPath)).toEqual([])
})

test('a folder left where it was is copied from once: a note deleted or changed since stays so', () => {
  const dir = project()
  const { team, old } = teamOfBefore('kept-there', dir)
  writeFileSync(join(old, '.DS_Store'), 'Finder')
  moveTeamMemoriesHome(env.db, env.paths)
  rmSync(join(team.memoryPath, 'decisions', 'pricing.md'))
  writeFileSync(join(team.memoryPath, 'dashboard.md'), '# Dashboard\n\nMoved to Monday.\n')
  moveTeamMemoriesHome(env.db, env.paths)
  moveTeamMemoriesHome(env.db, env.paths)
  expect(files(team.memoryPath)).toEqual(['dashboard.md', 'decisions'])
  expect(readFileSync(join(team.memoryPath, 'dashboard.md'), 'utf8')).toContain('Monday')
})

test('Teams linked to one project each get the notes they shared', () => {
  const dir = project()
  const { team: frontend } = teamOfBefore('frontend', dir)
  const backend = registerTeam(env.db, { id: 'backend', link: dir }, env.paths)
  rmSync(backend.memoryPath, { recursive: true })
  moveTeamMemoriesHome(env.db, env.paths)
  expect(readdirSync(dir)).toEqual([])
  for (const team of [frontend, backend])
    expect(files(team.memoryPath)).toEqual(['dashboard.md', 'decisions', 'decisions/pricing.md'])
})

test('a Team without memory in its folder has nothing to move', () => {
  const plain = registerTeam(env.db, { id: 'plain' }, env.paths)
  expect(moveTeamMemory(join(plain.path, 'memory'), [plain.memoryPath])).toBe('none')
  expect(() => moveTeamMemoriesHome(env.db, env.paths)).not.toThrow()
})

test("a start indexes every Team's memory in the home's index, and removes the index each had", async () => {
  const { team } = teamOfBefore('indexed')
  moveTeamMemoriesHome(env.db, env.paths)
  // As 0.93.0 left it: the Team's own index in its memory folder.
  const old = ['.qmd-index.sqlite', '.qmd-index.sqlite-wal'].map((name) =>
    join(team.memoryPath, name),
  )
  for (const file of old) writeFileSync(file, 'an index')
  await startMemory(env.db, env.paths)
  for (const file of old) expect(existsSync(file)).toBe(false)
  expect(existsSync(join(env.paths.memoryDir, '.search.sqlite'))).toBe(true)
  const memory = teamMemory(env.db, env.paths, team)
  expect((await memory.search('plans')).map((hit) => hit.key)).toEqual(['decisions/pricing.md'])
})

/** What 0.94.0 to 0.100.0 kept for the search: an index of the home, its lock, and the models. */
function searchOfBefore(models: string[]) {
  mkdirSync(env.paths.memoryDir, { recursive: true })
  for (const name of ['.index.sqlite', '.index.sqlite-shm', '.index.sqlite-wal'])
    writeFileSync(join(env.paths.memoryDir, name), 'an index')
  mkdirSync(join(env.paths.memoryDir, '.qmd-embed.lock.sqlite'))
  mkdirSync(env.paths.modelsDir, { recursive: true })
  for (const name of models) writeFileSync(join(env.paths.modelsDir, name), 'a model')
}

const memoryNotices = () =>
  waitingAttention(env.db).filter((item) => item.kind === 'memory_search_changed')

test('an update takes the index and the models of the releases before, and nothing else', async () => {
  const { team } = teamOfBefore('updated')
  moveTeamMemoriesHome(env.db, env.paths)
  searchOfBefore([
    'embeddinggemma-300M-Q8_0.gguf',
    'qwen3-reranker-0.6b-q8_0.gguf',
    // A download a stop cut short.
    'qmd-query-expansion-1.7B-q4_k_m.gguf.part',
  ])
  writeFileSync(join(env.paths.home, 'marker.txt'), "the owner's own\n")
  const before = files(team.memoryPath)
  await startMemory(env.db, env.paths)
  // The new index (with what SQLite keeps beside it) and the Teams' notes: nothing of before.
  expect(
    readdirSync(env.paths.memoryDir)
      .filter((name) => !name.startsWith('.search.sqlite'))
      .sort(),
  ).toEqual(['test-team', 'updated'])
  expect(existsSync(join(env.paths.memoryDir, '.search.sqlite'))).toBe(true)
  expect(existsSync(env.paths.modelsDir)).toBe(false)
  expect(files(team.memoryPath)).toEqual(before)
  expect(readFileSync(join(env.paths.home, 'marker.txt'), 'utf8')).toBe("the owner's own\n")
  // The notes are found again.
  const memory = teamMemory(env.db, env.paths, team)
  expect((await memory.search('Friday')).map((hit) => hit.key)).toEqual(['dashboard.md'])
})

test('a file the owner put beside the models stays, with its folder', async () => {
  searchOfBefore(['embeddinggemma-300M-Q8_0.gguf', 'my-own.gguf', 'toString'])
  await startMemory(env.db, env.paths)
  expect(readdirSync(env.paths.modelsDir).sort()).toEqual(['my-own.gguf', 'toString'])
})

test('a home that searched by meaning is told its search changed, until a model is chosen', async () => {
  searchOfBefore(['embeddinggemma-300M-Q8_0.gguf'])
  await startMemory(env.db, env.paths)
  const status = await memorySearchStatus(env.db, env.paths)
  expect(status).toMatchObject({
    chosen: 'meaning',
    inUse: 'keywords',
    missing: [{ kind: 'embeddings', why: 'an embedding model is not chosen' }],
  })
  expect(memoryNotices()).toMatchObject([
    {
      key: 'memory_search_changed',
      severity: 'warning',
      title: 'Agents find notes by their words now',
      href: '/config?open=memory-search',
      acknowledgeable: false,
    },
  ])
  // It is kept with the home's settings, so a later start says it still.
  await closeMemory(env.db)
  expect(Number(openConfig(env.db).get(MEMORY_MODELS_GONE_KEY))).toBeGreaterThan(0)
  expect(memoryNotices()).toHaveLength(1)
})

test('the notice ends when the owner names a model, and does not come back without one', async () => {
  searchOfBefore(['embeddinggemma-300M-Q8_0.gguf'])
  await startMemory(env.db, env.paths)
  expect(memoryNotices()).toHaveLength(1)
  // A local server needs no key: its model is one the search can use.
  openConfig(env.db).set(MEMORY_EMBEDDINGS, 'ollama:nomic-embed-text')
  expect(memoryNotices()).toEqual([])
  expect((await memorySearchStatus(env.db, env.paths)).missing).toEqual([])
  // The setting cleared again is a choice of this release, not what the update did.
  openConfig(env.db).remove(MEMORY_EMBEDDINGS)
  expect((await memorySearchStatus(env.db, env.paths)).missing).toHaveLength(1)
  expect(memoryNotices()).toEqual([])
})

test('the notice ends when the owner chooses to find notes by their words', async () => {
  searchOfBefore(['embeddinggemma-300M-Q8_0.gguf'])
  await startMemory(env.db, env.paths)
  openConfig(env.db).set(MEMORY_SEARCH, 'keywords')
  expect(memoryNotices()).toEqual([])
  expect(await memorySearchStatus(env.db, env.paths)).toMatchObject({
    chosen: 'keywords',
    inUse: 'keywords',
    missing: [],
  })
})

test("a home that reranked with a provider's embedding model is told it is not reranked now", async () => {
  searchOfBefore(['qwen3-reranker-0.6b-q8_0.gguf', 'qmd-query-expansion-1.7B-q4_k_m.gguf'])
  openConfig(env.db).set(MEMORY_SEARCH, 'reranked')
  openConfig(env.db).set(MEMORY_EMBEDDINGS, 'ollama:nomic-embed-text')
  await startMemory(env.db, env.paths)
  expect(memoryNotices()).toMatchObject([{ title: 'Memory search is not reranked now' }])
  expect(await memorySearchStatus(env.db, env.paths)).toMatchObject({
    chosen: 'reranked',
    inUse: 'meaning',
    embeddings: 'ollama:nomic-embed-text',
    missing: [{ kind: 'reranking', why: 'a reranker is not chosen' }],
  })
})

test('a home whose model never arrived is told nothing: the update took nothing from it', async () => {
  // By meaning was chosen, and the download was cut short each time: notes were found by words.
  searchOfBefore(['embeddinggemma-300M-Q8_0.gguf.part'])
  await startMemory(env.db, env.paths)
  expect(existsSync(env.paths.modelsDir)).toBe(false)
  expect(memoryNotices()).toEqual([])
  // Setup says what the chosen search needs, as it does in a new home.
  expect((await memorySearchStatus(env.db, env.paths)).missing).toMatchObject([
    { kind: 'embeddings' },
  ])
})

test('a home that chose to rerank and never had the reranker is told nothing', async () => {
  // With a provider's embedding model, and the reranker never arrived: nothing was taken.
  searchOfBefore(['qmd-query-expansion-1.7B-q4_k_m.gguf'])
  openConfig(env.db).set(MEMORY_SEARCH, 'reranked')
  openConfig(env.db).set(MEMORY_EMBEDDINGS, 'ollama:nomic-embed-text')
  await startMemory(env.db, env.paths)
  expect(memoryNotices()).toEqual([])
})

test('a home that found notes by their words, or a new one, is told nothing', async () => {
  searchOfBefore(['embeddinggemma-300M-Q8_0.gguf'])
  openConfig(env.db).set(MEMORY_SEARCH, 'keywords')
  await startMemory(env.db, env.paths)
  expect(memoryNotices()).toEqual([])
  await closeMemory(env.db)
  env.cleanup()
  // A new home: by meaning is chosen and no model is, with nothing of an earlier release.
  env = makeTestEnv()
  await startMemory(env.db, env.paths)
  expect((await memorySearchStatus(env.db, env.paths)).missing).toHaveLength(1)
  expect(memoryNotices()).toEqual([])
})

test("at the daemon's stop the home's memory closes, and nothing opens it again", async () => {
  const { team } = teamOfBefore('stopping')
  moveTeamMemoriesHome(env.db, env.paths)
  await startMemory(env.db, env.paths)
  const memory = teamMemory(env.db, env.paths, team)
  await closeMemory(env.db)
  // Setup asking how the search is going, or a turn still ending, while the daemon stops.
  await expect(memory.search('plans')).rejects.toMatchObject({
    status: 409,
    message: 'Bazilion is stopping',
  })
  await expect(memorySearchStatus(env.db, env.paths)).rejects.toMatchObject({
    status: 409,
    message: 'Bazilion is stopping',
  })
})

test('a home searches by meaning until the owner chooses otherwise, and stores nothing for it', () => {
  const field = SERVICES.flatMap((service) => service.fields).find(
    (setting) => setting.envVar === MEMORY_SEARCH,
  )
  expect(chosenMethod(env.db)).toBe('meaning')
  expect(field?.input).toMatchObject({ type: 'choice', default: chosenMethod(env.db) })
  expect(openConfig(env.db).get(MEMORY_SEARCH)).toBeUndefined()
})

test('what the chosen search still needs is said, with the reason a named model cannot be used', async () => {
  const missing = async () => (await memorySearchStatus(env.db, env.paths)).missing
  expect(await missing()).toEqual([{ kind: 'embeddings', why: 'an embedding model is not chosen' }])
  // A provider that is reached with a key, and has none.
  openConfig(env.db).set(MEMORY_EMBEDDINGS, 'openai:text-embedding-3-small')
  expect(await missing()).toEqual([
    {
      kind: 'embeddings',
      named: 'openai:text-embedding-3-small',
      why: 'OpenAI is not connected: it has no key',
    },
  ])
  vi.stubEnv('OPENAI_API_KEY', 'sk-test')
  expect(await missing()).toEqual([])
  // A reranker is asked for only by the search that uses one.
  openConfig(env.db).set(MEMORY_SEARCH, 'reranked')
  expect(await missing()).toEqual([{ kind: 'reranking', why: 'a reranker is not chosen' }])
  openConfig(env.db).set(MEMORY_RERANKER, 'openai:anything')
  expect(await missing()).toMatchObject([
    { kind: 'reranking', named: 'openai:anything', why: expect.stringContaining('multi-gufo') },
  ])
  openConfig(env.db).set(MEMORY_RERANKER, 'llamacpp:bge-reranker-v2-m3')
  expect(await memorySearchStatus(env.db, env.paths)).toMatchObject({
    chosen: 'reranked',
    inUse: 'reranked',
    embeddings: 'openai:text-embedding-3-small',
    reranker: 'llamacpp:bge-reranker-v2-m3',
    missing: [],
    offered: { embeddings: [], rerankers: [] },
  })
})
