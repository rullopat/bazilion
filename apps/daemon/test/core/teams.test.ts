import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import * as teamRepo from '../../src/core/repos/teams.ts'
import { deleteTeam } from '../../src/core/team/delete.ts'
import { registerTeam } from '../../src/core/team/register.ts'
import { removeTeamsDir } from '../../src/core/team/slot.ts'
import { makeTestEnv, type TestEnv } from './helpers.ts'

let env: TestEnv
beforeEach(() => {
  env = makeTestEnv()
})
afterEach(() => env.cleanup())

test('registerTeam creates a real directory under teams/<slug>/', () => {
  const g = registerTeam(env.db, { id: 'g1' }, env.paths)
  expect(g.id).toBe('g1')
  expect(g.path).toBe(env.paths.teamDir('g1'))
  // A new Team's USER.md is empty until the operator or its Agents write it.
  expect(g.userMd).toBe('')
  expect(teamRepo.get(env.db, 'g1', env.paths)?.userMd).toBe('')
  expect(existsSync(g.path)).toBe(true)
  expect(lstatSync(g.path).isSymbolicLink()).toBe(false)
  // Its memory is in the home, not in its folder.
  expect(g.memoryPath).toBe(join(env.paths.home, 'memory', 'g1'))
  expect(existsSync(g.memoryPath)).toBe(true)
  expect(existsSync(join(g.path, 'memory'))).toBe(false)
  // +1 over the auto-seeded test-team from makeTestEnv.
  expect(teamRepo.list(env.db, env.paths).length).toBe(2)
})

test('registerTeam with --link materializes the slot as a symlink', () => {
  const target = mkdtempSync(join(tmpdir(), 'bazilion-link-'))
  const g = registerTeam(env.db, { id: 'linked', link: target }, env.paths)
  expect(g.path).toBe(env.paths.teamDir('linked'))
  expect(lstatSync(g.path).isSymbolicLink()).toBe(true)
  // Nothing of Bazilion's is put in the project: the Team's memory is in the home.
  expect(readdirSync(target)).toEqual([])
  expect(existsSync(g.memoryPath)).toBe(true)
})

test('registerTeam --link fails when target does not exist', () => {
  expect(() =>
    registerTeam(env.db, { id: 'broken', link: '/tmp/no-such-bazilion-target-x9' }, env.paths),
  ).toThrow(/does not exist/)
})

test('registerTeam refuses duplicate slug', () => {
  registerTeam(env.db, { id: 'first' }, env.paths)
  expect(() => registerTeam(env.db, { id: 'first' }, env.paths)).toThrow(/already registered/)
})

test('registerTeam refuses if the on-disk slot already exists', () => {
  // Materialize the slot before the registry call — should bail out cleanly.
  const slot = env.paths.teamDir('preexisting')
  symlinkSync(env.home, slot, 'junction')
  expect(() => registerTeam(env.db, { id: 'preexisting' }, env.paths)).toThrow(/slot already/)
})

test("removing the home's Teams leaves each linked project as it was", () => {
  const target = mkdtempSync(join(tmpdir(), 'bazilion-link-'))
  writeFileSync(join(target, 'app.txt'), 'the project\n')
  registerTeam(env.db, { id: 'linked', link: target }, env.paths)
  const own = registerTeam(env.db, { id: 'own' }, env.paths)
  writeFileSync(join(own.path, 'work.txt'), 'the work\n')
  removeTeamsDir(env.paths.teamsDir)
  expect(existsSync(env.paths.teamsDir)).toBe(false)
  expect(readdirSync(target)).toEqual(['app.txt'])
})

test('a new Team never starts with the memory another one left, and a deleted one takes its own', () => {
  const left = env.paths.teamMemoryDir('again')
  mkdirSync(left, { recursive: true })
  writeFileSync(join(left, 'old.md'), 'not yours\n')
  expect(() => registerTeam(env.db, { id: 'again' }, env.paths)).toThrow(/memory already on disk/)
  expect(existsSync(env.paths.teamDir('again'))).toBe(false)

  const target = mkdtempSync(join(tmpdir(), 'bazilion-link-'))
  const g = registerTeam(env.db, { id: 'gone', link: target }, env.paths)
  writeFileSync(join(g.memoryPath, 'note.md'), 'a note\n')
  writeFileSync(join(target, 'app.txt'), 'the project\n')
  deleteTeam(env.db, env.paths, 'gone')
  expect(existsSync(g.memoryPath)).toBe(false)
  expect(existsSync(g.path)).toBe(false)
  // The project it was linked to is left as it was.
  expect(readdirSync(target)).toEqual(['app.txt'])
})

// Folders cannot refuse a renaming to root, nor take the right away by their mode on Windows.
test.skipIf(process.getuid?.() === 0 || process.platform === 'win32')(
  'a delete that cannot set the memory aside leaves the Team as it was, folder and all',
  () => {
    const g = registerTeam(env.db, { id: 'stuck' }, env.paths)
    writeFileSync(join(g.path, 'work.txt'), 'the work\n')
    chmodSync(env.paths.memoryDir, 0o555)
    try {
      expect(() => deleteTeam(env.db, env.paths, 'stuck')).toThrow()
    } finally {
      chmodSync(env.paths.memoryDir, 0o755)
    }
    expect(teamRepo.get(env.db, 'stuck', env.paths)).not.toBeNull()
    expect(readFileSync(join(g.path, 'work.txt'), 'utf8')).toBe('the work\n')
    expect(existsSync(g.memoryPath)).toBe(true)
  },
)

test('registerTeam rejects invalid slug', () => {
  expect(() => registerTeam(env.db, { id: 'Bad Id' }, env.paths)).toThrow(/invalid slug/)
})

test('setUserMd updates the stored value, read back via get', () => {
  const g = registerTeam(env.db, { id: 'with-user-md' }, env.paths)
  teamRepo.setUserMd(env.db, g.id, 'hi, call me Lena')
  const reloaded = teamRepo.get(env.db, g.id, env.paths)
  expect(reloaded?.userMd).toBe('hi, call me Lena')
})
