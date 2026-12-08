import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as results from '../../src/core/repos/results.ts'
import { makeTestEnv, type TestEnv } from './helpers.ts'

let env: TestEnv
let input: results.PublishResultInput
beforeEach(() => {
  env = makeTestEnv()
  createProfile(env.db, env.paths, { id: 'result-producer', defaultModel: 'lmstudio:test' })
  const agent = spawnAgent(env.db, env.paths, { profileId: 'result-producer', teamId: env.teamId })
  input = {
    teamId: env.teamId,
    agentId: agent.id,
    conversationId: 'session-1',
    toolCallId: 'call-1',
    name: 'report.txt',
    mimeType: 'text/plain',
    bytes: Buffer.from('Original report'),
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  env.cleanup()
})

describe('saved results', () => {
  test('a saved result keeps its original bytes; the same tool call returns it again', () => {
    const saved = results.publish(env.db, input)
    input.bytes.fill(0)
    expect(results.list(env.db).results.map((result) => result.id)).toEqual([saved.id])
    expect(results.read(env.db, saved.id).toString()).toBe('Original report')
    expect(results.get(env.db, saved.id)).toMatchObject({
      sha256: createHash('sha256').update('Original report').digest('hex'),
      sourceIndex: 0,
      model: null,
    })
    expect(results.publish(env.db, input).id).toBe(saved.id)
    const second = results.publish(env.db, { ...input, toolCallId: 'call_fixture|fc_fixture' })
    expect(second.id).not.toBe(saved.id)
    expect(results.list(env.db, { teamId: env.teamId, limit: 1 }).total).toBe(2)
    expect(results.list(env.db, { agentId: 'other' }).results).toEqual([])
    expect(results.list(env.db, { offset: 1 }).results).toHaveLength(1)
  })

  test('refuses malformed tool calls, unsafe names and media types', () => {
    for (const id of ['call|', 'call||item', 'call/item', 'a'.repeat(257), 'call|item\n'])
      expect(() => results.publish(env.db, { ...input, toolCallId: id })).toThrow('tool call')
    for (const name of ['../secret', 'a\\b', 'a\r\nb', '.', ''])
      expect(() => results.publish(env.db, { ...input, name })).toThrow('filename')
    expect(() => results.publish(env.db, { ...input, mimeType: 'text/html\r\nX: evil' })).toThrow(
      'media',
    )
    expect(existsSync(results.resultsDir(env.db))).toBe(false)
  })

  test("a result's bytes are a file of the home, beside the database, only its owner reads", () => {
    const saved = results.publish(env.db, input)
    const file = join(env.paths.resultsDir, saved.id)
    expect(results.resultFile(env.db, saved.id)).toBe(file)
    expect(readFileSync(file, 'utf8')).toBe('Original report')
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readdirSync(env.paths.resultsDir)).toEqual([saved.id])
  })

  test('deleting removes the result and its file for good', () => {
    const saved = results.publish(env.db, input)
    expect(results.remove(env.db, 'missing')).toBe(false)
    expect(results.remove(env.db, saved.id)).toBe(true)
    expect(results.get(env.db, saved.id)).toBeNull()
    expect(results.list(env.db).total).toBe(0)
    expect(existsSync(results.resultFile(env.db, saved.id))).toBe(false)
    expect(() => results.read(env.db, saved.id)).toThrow('not found')
  })

  test('detects a changed file before it is read whole, and a missing one', () => {
    const saved = results.publish(env.db, input)
    writeFileSync(results.resultFile(env.db, saved.id), Buffer.alloc(input.bytes.byteLength))
    expect(() => results.read(env.db, saved.id)).toThrow('integrity')
    rmSync(results.resultFile(env.db, saved.id))
    expect(() => results.read(env.db, saved.id)).toThrow('missing')
  })

  test('a result outlives its Agent; its Team takes it, and the files of no result go at start', () => {
    const saved = results.publish(env.db, input)
    env.db.raw.run('DELETE FROM agents WHERE id = ?', [input.agentId])
    expect(results.get(env.db, saved.id)?.agentId).toBe(input.agentId)
    expect(results.read(env.db, saved.id).toString()).toBe('Original report')
    env.db.raw.run('DELETE FROM teams WHERE id = ?', [env.teamId])
    expect(results.get(env.db, saved.id)).toBeNull()
    // What a save cut short leaves, and a file nobody named as a result: only the first goes.
    writeFileSync(join(results.resultsDir(env.db), `${randomUUID()}.partial`), 'half')
    writeFileSync(join(results.resultsDir(env.db), 'notes.txt'), 'not a result')
    mkdirSync(join(results.resultsDir(env.db), 'incoming'))
    expect(results.removeFilesOfNoResult(env.db)).toBe(2)
    expect(readdirSync(results.resultsDir(env.db)).sort()).toEqual(['incoming', 'notes.txt'])
  })

  test('a copy made for the result is moved in, and one of a tool call already saved is dropped', async () => {
    const incoming = join(env.paths.resultsIncomingDir, 'delivery')
    mkdirSync(incoming, { recursive: true })
    const copy = join(incoming, 'video.mp4')
    writeFileSync(copy, 'the delivered video')
    const { bytes: _bytes, ...origin } = input
    const saved = await results.publishFile(env.db, {
      ...origin,
      name: 'video.mp4',
      mimeType: 'video/mp4',
      file: copy,
    })
    expect(existsSync(copy)).toBe(false)
    expect(saved).toMatchObject({
      byteLength: 'the delivered video'.length,
      sha256: createHash('sha256').update('the delivered video').digest('hex'),
    })
    expect(results.read(env.db, saved.id).toString()).toBe('the delivered video')
    writeFileSync(copy, 'delivered again')
    const again = await results.publishFile(env.db, {
      ...origin,
      name: 'video.mp4',
      mimeType: 'video/mp4',
      file: copy,
    })
    expect(again.id).toBe(saved.id)
    expect(existsSync(copy)).toBe(false)
    expect(readdirSync(results.resultsDir(env.db)).sort()).toEqual(['incoming', saved.id].sort())
  })

  test('the bytes saved in the database before 0.86.0 are written into their files once', () => {
    const saved = results.publish(env.db, input)
    rmSync(results.resultFile(env.db, saved.id))
    env.db.raw.run('INSERT INTO agent_result_bytes (result_id, bytes) VALUES (?, ?)', [
      saved.id,
      Buffer.from('Original report'),
    ])
    // A start cut short left half a file: it is written again whole.
    writeFileSync(`${results.resultFile(env.db, saved.id)}.partial`, 'Orig')
    expect(results.moveSavedBytesOut(env.db)).toBe(1)
    expect(results.read(env.db, saved.id).toString()).toBe('Original report')
    expect(
      env.db.raw.query<{ n: number }, []>('SELECT count(*) AS n FROM agent_result_bytes').get()?.n,
    ).toBe(0)
    expect(results.moveSavedBytesOut(env.db)).toBe(0)
    expect(readdirSync(results.resultsDir(env.db))).toEqual([saved.id])
  })
})
