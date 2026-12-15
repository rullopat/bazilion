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
import { afterEach, beforeEach, expect, test } from 'vitest'
import { openConfig } from '../../src/core/repos/config.ts'
import { SERVICES } from '../../src/core/services.ts'
import { registerTeam } from '../../src/core/team/register.ts'
import {
  closeMemory,
  memorySearchStatus,
  startMemory,
  teamMemory,
} from '../../src/lib/memory/service.ts'
import { chosenMethod, MEMORY_SEARCH } from '../../src/lib/memory/settings.ts'
import { moveTeamMemoriesHome, moveTeamMemory } from '../../src/lib/team-memory-home.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
const projects: string[] = []
beforeEach(() => {
  env = makeTestEnv()
})
afterEach(async () => {
  await closeMemory(env.db)
  env.cleanup()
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
  expect(existsSync(join(env.paths.memoryDir, '.index.sqlite'))).toBe(true)
  const memory = teamMemory(env.db, env.paths, team)
  expect((await memory.search('plans')).map((hit) => hit.key)).toEqual(['decisions/pricing.md'])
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
  const before = process.env[MEMORY_SEARCH]
  delete process.env[MEMORY_SEARCH]
  try {
    expect(chosenMethod(env.db)).toBe('meaning')
    expect(field?.input).toMatchObject({ type: 'choice', default: chosenMethod(env.db) })
    expect(openConfig(env.db).get(MEMORY_SEARCH)).toBeUndefined()
  } finally {
    if (before === undefined) delete process.env[MEMORY_SEARCH]
    else process.env[MEMORY_SEARCH] = before
  }
})

test('what this computer has for the models is said for a search by meaning only', async () => {
  // By their words, as the tests run: nothing to ask of the computer.
  expect(await memorySearchStatus(env.db, env.paths)).not.toHaveProperty('graphicsProcessor')
  const before = process.env[MEMORY_SEARCH]
  process.env[MEMORY_SEARCH] = 'meaning'
  try {
    const { graphicsProcessor } = await memorySearchStatus(env.db, env.paths)
    expect(graphicsProcessor === false || typeof graphicsProcessor === 'string').toBe(true)
  } finally {
    if (before === undefined) delete process.env[MEMORY_SEARCH]
    else process.env[MEMORY_SEARCH] = before
  }
})
