import { createHash } from 'node:crypto'
import { afterEach, beforeEach, expect, test } from 'vitest'
import * as aboutYouRepo from '../../src/core/repos/aboutYou.ts'
import * as teamRepo from '../../src/core/repos/teams.ts'
import { registerTeam } from '../../src/core/team/register.ts'
import {
  createDbUserMdHost,
  createTeamUserMdHost,
  USER_MD_MAX_BYTES,
} from '../../src/lib/user-md-host.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

function etag(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 16)
}

let env: TestEnv
beforeEach(() => {
  env = makeTestEnv()
})
afterEach(() => env.cleanup())

const notes = (teamId = env.teamId) => teamRepo.get(env.db, teamId, env.paths)?.userMd

test('both parts of a fresh home are empty, each with a stable etag', async () => {
  const host = createDbUserMdHost(env.db, env.paths)
  expect(await host.get(env.teamId)).toEqual({ part: 'shared', content: '', etag: etag('') })
  expect(await host.get(env.teamId, 'team')).toEqual({ part: 'team', content: '', etag: etag('') })
})

test('a write without a part goes to About you, which every Team reads', async () => {
  const host = createDbUserMdHost(env.db, env.paths)
  const other = registerTeam(env.db, { id: 'other', name: 'Other' }, env.paths)
  const { etag: ifMatch } = await host.get(env.teamId)
  const written = await host.write(env.teamId, 'first entry', ifMatch)
  expect(written).toEqual({
    part: 'shared',
    etag: etag('first entry'),
    totalBytes: Buffer.byteLength('first entry', 'utf8'),
  })
  expect(aboutYouRepo.get(env.db).text).toBe('first entry')
  expect(notes()).toBe('')
  // The Agents of another Team read the same text.
  expect((await host.get(other.id)).content).toBe('first entry')
})

test("a write to the team part goes to that Team's notes alone", async () => {
  const host = createDbUserMdHost(env.db, env.paths)
  const other = registerTeam(env.db, { id: 'other', name: 'Other' }, env.paths)
  await host.write(env.teamId, 'the editor here', etag(''), 'team')
  expect(notes()).toBe('the editor here')
  expect(notes(other.id)).toBe('')
  expect(aboutYouRepo.get(env.db).text).toBe('')
})

test('write fails (etag mismatch) when content moved on between get and write', async () => {
  const host = createDbUserMdHost(env.db, env.paths)
  const other = registerTeam(env.db, { id: 'other', name: 'Other' }, env.paths)
  const { etag: staleEtag } = await host.get(env.teamId) // = etag('')
  // An Agent of another Team writes first.
  await host.write(other.id, 'someone else got here', staleEtag)
  // Original caller tries to write with the now-stale etag — daemon impl
  // throws synchronously; the interface allows either sync or async.
  expect(() => host.write(env.teamId, 'my version', staleEtag)).toThrow(/etag mismatch/i)
  expect(aboutYouRepo.get(env.db).text).toBe('someone else got here')
})

test('each part has the byte cap to itself (nothing is kept on overflow)', async () => {
  const host = createDbUserMdHost(env.db, env.paths)
  const full = 'x'.repeat(USER_MD_MAX_BYTES)
  await host.write(env.teamId, full, etag(''), 'shared')
  await host.write(env.teamId, full, etag(''), 'team')
  const big = `${full}x`
  expect(() => host.write(env.teamId, big, etag(full), 'shared')).toThrow(/cap/i)
  expect(() => host.write(env.teamId, big, etag(full), 'team')).toThrow(/cap/i)
  expect(aboutYouRepo.get(env.db).text).toBe(full)
  expect(notes()).toBe(full)
})

test('throws on unknown teamId', () => {
  const host = createDbUserMdHost(env.db, env.paths)
  expect(() => host.get('does-not-exist')).toThrow(/team not found/)
  expect(() => host.write('does-not-exist', 'x', 'anything')).toThrow(/team not found/)
})

test('write replaces (not appends) — full overwrite is the contract', async () => {
  const host = createDbUserMdHost(env.db, env.paths)
  const first = await host.write(env.teamId, 'A', etag(''))
  await host.write(env.teamId, 'B', first.etag)
  expect(aboutYouRepo.get(env.db).text).toBe('B')
})

test('a Team that does not read About you has its notes only', async () => {
  const host = createDbUserMdHost(env.db, env.paths)
  aboutYouRepo.set(env.db, 'Everywhere')
  teamRepo.setUserMd(env.db, env.teamId, 'Here')
  teamRepo.setReadsAboutYou(env.db, env.teamId, false)
  // A call that names no part means the notes: Agents from before the two parts say none.
  expect(await host.get(env.teamId)).toEqual({ part: 'team', content: 'Here', etag: etag('Here') })
  await host.write(env.teamId, 'Here too', etag('Here'))
  expect(notes()).toBe('Here too')
  // The shared part is neither read nor written from there.
  expect(() => host.get(env.teamId, 'shared')).toThrow(/does not read the shared USER\.md/)
  expect(() => host.write(env.teamId, 'x', etag('Everywhere'), 'shared')).toThrow(
    /does not read the shared USER\.md/,
  )
  expect(aboutYouRepo.get(env.db).text).toBe('Everywhere')
})

test("a turn's host answers for the Agent's own Team, whichever Team a call names", async () => {
  const other = registerTeam(env.db, { id: 'other', name: 'Other' }, env.paths)
  aboutYouRepo.set(env.db, 'Everywhere')
  teamRepo.setUserMd(env.db, env.teamId, 'Mine')
  teamRepo.setUserMd(env.db, other.id, 'Theirs')
  teamRepo.setReadsAboutYou(env.db, env.teamId, false)
  const host = createTeamUserMdHost(env.db, env.paths, env.teamId)
  // Naming a Team that reads About you does not open it, nor that Team's notes.
  expect((await host.get(other.id)).content).toBe('Mine')
  expect((await host.get(other.id, 'team')).content).toBe('Mine')
  expect(() => host.get(other.id, 'shared')).toThrow(/does not read the shared USER\.md/)
  await host.write(other.id, 'Mine too', etag('Mine'), 'team')
  expect(notes()).toBe('Mine too')
  expect(notes(other.id)).toBe('Theirs')
})
