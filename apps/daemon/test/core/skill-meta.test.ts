import { beforeEach, describe, expect, test } from 'vitest'
import { type BazilionDb, initSchema, openInMemoryDb, skillMetaRepo } from '../../src/core/index.ts'

let db: BazilionDb
beforeEach(() => {
  db = openInMemoryDb('')
  initSchema(db)
})

/** What a skill nobody wrote here has for its author. */
const NO_AUTHOR = { writtenBy: null, writtenByName: null, writtenAt: null, changedAt: null }

describe('skillMetaRepo', () => {
  test('get returns null when no row exists', () => {
    expect(skillMetaRepo.get(db, 'missing')).toBe(null)
  })

  test('upsert creates a row with defaults', () => {
    const m = skillMetaRepo.upsert(db, { name: 'alpha' })
    expect(m).toEqual({ name: 'alpha', source: null, importedAt: null, ...NO_AUTHOR })
    expect(skillMetaRepo.get(db, 'alpha')).toEqual(m)
  })

  test('upsert updates source + importedAt without clobbering the name', () => {
    skillMetaRepo.upsert(db, { name: 'alpha' })
    const m = skillMetaRepo.upsert(db, { name: 'alpha', source: 'openclaw', importedAt: 123 })
    expect(m).toEqual({ name: 'alpha', source: 'openclaw', importedAt: 123, ...NO_AUTHOR })
  })

  test('a skill an Agent wrote keeps its first date, and says who and when it changed', () => {
    skillMetaRepo.recordWritten(db, { name: 'deploy', agentId: 'a1', agentName: 'Rosa', at: 10 })
    skillMetaRepo.recordWritten(db, { name: 'deploy', agentId: 'a1', agentName: 'Rosie', at: 20 })
    expect(skillMetaRepo.get(db, 'deploy')).toEqual({
      name: 'deploy',
      source: null,
      importedAt: null,
      writtenBy: 'a1',
      writtenByName: 'Rosie',
      writtenAt: 10,
      changedAt: 20,
    })
    // The owner's edit changes its date, not its author.
    skillMetaRepo.recordChanged(db, 'deploy', 30)
    expect(skillMetaRepo.get(db, 'deploy')).toMatchObject({ writtenBy: 'a1', changedAt: 30 })
    expect(skillMetaRepo.writtenNames(db)).toEqual(new Set(['deploy']))
  })

  test('an import over a skill an Agent wrote makes it an imported skill', () => {
    skillMetaRepo.recordWritten(db, { name: 'deploy', agentId: 'a1', agentName: 'Rosa', at: 10 })
    skillMetaRepo.upsert(db, { name: 'deploy', source: 'folder', importedAt: 40 })
    expect(skillMetaRepo.get(db, 'deploy')).toEqual({
      name: 'deploy',
      source: 'folder',
      importedAt: 40,
      ...NO_AUTHOR,
    })
    expect(skillMetaRepo.writtenNames(db).size).toBe(0)
  })

  test('a row a gone import left behind becomes the skill an Agent writes under that name', () => {
    skillMetaRepo.upsert(db, { name: 'deploy', source: 'folder', importedAt: 1 })
    skillMetaRepo.recordWritten(db, { name: 'deploy', agentId: 'a1', agentName: 'Rosa', at: 10 })
    expect(skillMetaRepo.get(db, 'deploy')).toEqual({
      name: 'deploy',
      source: null,
      importedAt: null,
      writtenBy: 'a1',
      writtenByName: 'Rosa',
      writtenAt: 10,
      changedAt: 10,
    })
    // Another Agent's skill of that name later (the first was deleted): its own first date.
    skillMetaRepo.recordWritten(db, { name: 'deploy', agentId: 'a2', agentName: 'Ugo', at: 20 })
    expect(skillMetaRepo.get(db, 'deploy')).toMatchObject({ writtenBy: 'a2', writtenAt: 20 })
  })

  test('an edit of an imported skill records when, and no author', () => {
    skillMetaRepo.upsert(db, { name: 'alpha', source: 'folder', importedAt: 1 })
    skillMetaRepo.recordChanged(db, 'alpha', 5)
    expect(skillMetaRepo.get(db, 'alpha')).toMatchObject({
      source: 'folder',
      writtenBy: null,
      changedAt: 5,
    })
  })

  test('remove drops the row', () => {
    skillMetaRepo.upsert(db, { name: 'tmp' })
    skillMetaRepo.remove(db, 'tmp')
    expect(skillMetaRepo.get(db, 'tmp')).toBe(null)
  })
})
