import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { registerTeam } from '../../src/core/team/register.ts'
import { moveTeamMemoriesHome, moveTeamMemory } from '../../src/lib/team-memory-home.ts'
import { qmdBackend } from '../../src/runtime/memory/qmd.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
const projects: string[] = []
beforeEach(() => {
  env = makeTestEnv()
})
afterEach(() => {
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
  const memory = qmdBackend(team.memoryPath)
  await memory.init()
  expect((await memory.search('Friday')).map((hit) => hit.key)).toEqual(['dashboard.md'])
  // A second start finds nothing to move.
  expect(moveTeamMemory(old, team.memoryPath)).toBe('none')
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
  expect(moveTeamMemory(old, team.memoryPath)).toBe('copied')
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
  expect(moveTeamMemory(old, team.memoryPath)).toBe('moved')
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

test('a Team without memory in its folder, or whose project is not there, has nothing to move', () => {
  const dir = project()
  const linked = registerTeam(env.db, { id: 'away', link: dir }, env.paths)
  rmSync(dir, { recursive: true })
  expect(moveTeamMemory(join(linked.path, 'memory'), linked.memoryPath)).toBe('none')
  const plain = registerTeam(env.db, { id: 'plain' }, env.paths)
  expect(moveTeamMemory(join(plain.path, 'memory'), plain.memoryPath)).toBe('none')
  expect(() => moveTeamMemoriesHome(env.db, env.paths)).not.toThrow()
})
