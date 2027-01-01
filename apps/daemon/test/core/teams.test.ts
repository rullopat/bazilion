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
import { archiveAgent } from '../../src/core/agent/archive.ts'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as agentRepo from '../../src/core/repos/agents.ts'
import * as messageRepo from '../../src/core/repos/messages.ts'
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

/** A Team with Agents of its own, one of them archived, and a neighbour in another Team. */
function teamWithAgents() {
  createProfile(env.db, env.paths, { id: 'base', defaultModel: 'anthropic:claude-opus-4-6' })
  const team = registerTeam(env.db, { id: 'launch', name: 'Launch' }, env.paths)
  const spawn = (name: string, teamId = team.id) =>
    spawnAgent(env.db, env.paths, { profileId: 'base', teamId, name })
  const mira = spawn('Mira')
  const dev = spawn('Dev')
  const quill = spawn('Quill')
  archiveAgent(env.db, quill.id)
  const neighbour = spawn('Otto', env.teamId)
  return { team, mira, dev, quill, neighbour }
}

test('a Team that has Agents is not deleted unless they are named, and says who they are', () => {
  const { team, mira, dev, quill } = teamWithAgents()
  expect(() => deleteTeam(env.db, env.paths, team.id)).toThrow(
    /Launch still has 3 Agents: Mira, Dev and Quill\. Delete them with the Team/,
  )
  expect(teamRepo.get(env.db, team.id, env.paths)).not.toBeNull()
  for (const agent of [mira, dev, quill]) {
    expect(agentRepo.get(env.db, agent.id)).not.toBeNull()
    expect(existsSync(agent.dir)).toBe(true)
  }
})

test('a Team is deleted with the Agents named: their rows, their folders and their mail', () => {
  const { team, mira, dev, quill, neighbour } = teamWithAgents()
  writeFileSync(join(team.path, 'work.txt'), 'the work\n')
  writeFileSync(join(team.memoryPath, 'note.md'), 'a note\n')
  messageRepo.send(env.db, { from: neighbour.id, to: mira.id, payload: '{"text":"hi"}' })
  messageRepo.send(env.db, { from: mira.id, to: neighbour.id, payload: '{"text":"hello"}' })
  messageRepo.send(env.db, { from: dev.id, to: mira.id, payload: '{"text":"done"}' })

  // The archived one is the Team's too, and is named with the others.
  deleteTeam(env.db, env.paths, team.id, { agents: [quill.id, mira.id, dev.id] })

  expect(teamRepo.get(env.db, team.id, env.paths)).toBeNull()
  for (const agent of [mira, dev, quill]) {
    expect(agentRepo.get(env.db, agent.id)).toBeNull()
    expect(existsSync(agent.dir)).toBe(false)
  }
  expect(existsSync(team.path)).toBe(false)
  expect(existsSync(team.memoryPath)).toBe(false)
  // Nothing is left set aside beside what went.
  expect(readdirSync(env.paths.agentsDir)).toEqual([neighbour.id])
  expect(readdirSync(env.paths.teamsDir)).toEqual([env.teamId])
  // The other Team and its Agent stay, without the mail of those that went.
  expect(agentRepo.get(env.db, neighbour.id)).not.toBeNull()
  expect(existsSync(neighbour.dir)).toBe(true)
  expect(messageRepo.listInbox(env.db, neighbour.id)).toEqual([])
})

test('a Team whose Agents are not the ones named stays whole', () => {
  const { team, mira, dev, quill, neighbour } = teamWithAgents()
  const whole = () => {
    expect(teamRepo.get(env.db, team.id, env.paths)).not.toBeNull()
    for (const agent of [mira, dev, quill, neighbour]) {
      expect(agentRepo.get(env.db, agent.id)).not.toBeNull()
      expect(existsSync(agent.dir)).toBe(true)
    }
  }
  const refused = /The Agents of Launch are no longer the ones named/
  // One that joined since the owner looked.
  expect(() => deleteTeam(env.db, env.paths, team.id, { agents: [mira.id, dev.id] })).toThrow(
    refused,
  )
  whole()
  // One that is another Team's.
  expect(() =>
    deleteTeam(env.db, env.paths, team.id, { agents: [mira.id, dev.id, quill.id, neighbour.id] }),
  ).toThrow(refused)
  whole()
  expect(() =>
    deleteTeam(env.db, env.paths, team.id, { agents: [mira.id, dev.id, neighbour.id] }),
  ).toThrow(refused)
  whole()
  // None named for a Team that has one.
  expect(() => deleteTeam(env.db, env.paths, env.teamId, { agents: [] })).toThrow(
    /The Agents of test are no longer the ones named/,
  )
  whole()
})

test('a Team without Agents is deleted with none named, or with an empty list', () => {
  registerTeam(env.db, { id: 'one' }, env.paths)
  registerTeam(env.db, { id: 'two' }, env.paths)
  deleteTeam(env.db, env.paths, 'one')
  deleteTeam(env.db, env.paths, 'two', { agents: [] })
  expect(teamRepo.get(env.db, 'one', env.paths)).toBeNull()
  expect(teamRepo.get(env.db, 'two', env.paths)).toBeNull()
})

// Folders cannot refuse a renaming to root, nor take the right away by their mode on Windows.
test.skipIf(process.getuid?.() === 0 || process.platform === 'win32')(
  'a delete that cannot set the Team aside puts its Agents back, folders and rows',
  () => {
    const { team, mira, dev, quill } = teamWithAgents()
    writeFileSync(join(mira.dir, 'SOUL.md'), 'Mira, as she is\n')
    chmodSync(env.paths.memoryDir, 0o555)
    try {
      expect(() =>
        deleteTeam(env.db, env.paths, team.id, { agents: [mira.id, dev.id, quill.id] }),
      ).toThrow()
    } finally {
      chmodSync(env.paths.memoryDir, 0o755)
    }
    expect(teamRepo.get(env.db, team.id, env.paths)).not.toBeNull()
    for (const agent of [mira, dev, quill]) {
      expect(agentRepo.get(env.db, agent.id)).not.toBeNull()
      expect(existsSync(agent.dir)).toBe(true)
    }
    expect(readFileSync(join(mira.dir, 'SOUL.md'), 'utf8')).toBe('Mira, as she is\n')
    expect(readdirSync(env.paths.agentsDir).some((name) => name.includes('.deleting-'))).toBe(false)
    expect(existsSync(team.path)).toBe(true)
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
