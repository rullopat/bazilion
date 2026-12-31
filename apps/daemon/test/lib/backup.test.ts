import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { readHomeSchema, type SchemaObject } from '../../src/core/db/schema.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as results from '../../src/core/repos/results.ts'
import * as runningTurns from '../../src/core/repos/runningTurns.ts'
import * as waitingAsks from '../../src/core/repos/waitingAsks.ts'
import { createBackupSnapshot } from '../../src/lib/backup.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
beforeEach(() => {
  env = makeTestEnv()
})
afterEach(() => {
  vi.unstubAllEnvs()
  env.cleanup()
})

test('a snapshot that cannot start does not hold up the backups after it', async () => {
  // The temporary folder is TEMP's on Windows, TMPDIR's elsewhere.
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, join(env.home, 'missing'))
  await expect(createBackupSnapshot(env.db)).rejects.toThrow(/ENOENT/)
  vi.unstubAllEnvs()

  const snapshot = await createBackupSnapshot(env.db)
  expect(existsSync(snapshot.database)).toBe(true)
  snapshot.cleanup()
  expect(existsSync(snapshot.directory)).toBe(false)
})

test('a result removed while a backup is taken keeps its file until the backup is done', async () => {
  createProfile(env.db, env.paths, { id: 'producer', defaultModel: 'lmstudio:test' })
  const agent = spawnAgent(env.db, env.paths, { profileId: 'producer', teamId: env.teamId })
  const resultId = results.publish(env.db, {
    teamId: env.teamId,
    agentId: agent.id,
    conversationId: 'session',
    toolCallId: 'call',
    name: 'report.txt',
    mimeType: 'text/plain',
    bytes: Buffer.from('immutable'),
  }).id
  const file = results.resultFile(env.db, resultId)
  const snapshot = await createBackupSnapshot(env.db)
  const another = await createBackupSnapshot(env.db)
  try {
    results.remove(env.db, resultId)
    expect(results.get(env.db, resultId)).toBeNull()
    const restored = new DatabaseSync(snapshot.database, { readOnly: true })
    try {
      const version = Number(restored.prepare('PRAGMA user_version').get()?.user_version)
      const read = (query: string) => restored.prepare(query).all() as SchemaObject[]
      // The snapshot keeps the schema version, so a restore knows which release wrote it.
      expect(readHomeSchema(read, version)).toMatchObject({ kind: 'known', stamped: true })
      const row = restored.prepare('SELECT name FROM agent_results WHERE id = ?').get(resultId)
      expect(row?.name).toBe('report.txt')
    } finally {
      restored.close()
    }
    // The archive reads the file from the home after the snapshot: it is still there.
    expect(readFileSync(file, 'utf8')).toBe('immutable')
    snapshot.cleanup()
    expect(existsSync(file)).toBe(true)
  } finally {
    snapshot.cleanup()
    another.cleanup()
  }
  // Once no backup reads the files, it goes.
  expect(existsSync(file)).toBe(false)
})

test('a backup holds no work in progress: a home restored from it goes on with no turn and asks nothing', async () => {
  createProfile(env.db, env.paths, { id: 'worker', defaultModel: 'lmstudio:test' })
  const agent = spawnAgent(env.db, env.paths, { profileId: 'worker', teamId: env.teamId })
  runningTurns.start(env.db, {
    id: 'turn-1',
    agentId: agent.id,
    conversationId: 'conversation-1',
    kept: { origin: 'http', approvals: 'interactive' },
    resumed: false,
  })
  waitingAsks.save(env.db, 'approval', { id: 'ask-1', agentId: agent.id, createdAt: 1_000 })
  waitingAsks.save(env.db, 'question', { id: 'ask-2', agentId: agent.id, createdAt: 2_000 })

  const snapshot = await createBackupSnapshot(env.db)
  try {
    const restored = new DatabaseSync(snapshot.database, { readOnly: true })
    try {
      const count = (table: string) =>
        Number(restored.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n)
      expect(count('running_turns')).toBe(0)
      expect(count('waiting_asks')).toBe(0)
      // Everything else of the home is there.
      expect(count('agents')).toBe(1)
      expect(restored.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
    } finally {
      restored.close()
    }
    // The file alone is the snapshot: nothing of it waits in a journal beside it.
    expect(existsSync(`${snapshot.database}-wal`)).toBe(false)
  } finally {
    snapshot.cleanup()
  }
  // The running daemon keeps its own.
  expect(runningTurns.list(env.db)).toHaveLength(1)
  expect(waitingAsks.list(env.db, 'approval')).toHaveLength(1)
  expect(waitingAsks.list(env.db, 'question')).toHaveLength(1)
})
