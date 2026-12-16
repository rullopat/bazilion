import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  createReadStream,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs'
import { join } from 'node:path'
import type { AgentResult, ResultListResponse } from '@bazilion/api-types'
import type { BazilionDb } from '../db/client.ts'
import { isToolCallId } from '../tool-call-id.ts'

// Agent results: files an Agent delivered (deliver_file) or made (image_generate, video, sound,
// speech, canvas), kept as files of the home so that they survive the workspace and the Agent.
// The database holds what each is; its bytes are `results/<id>`, beside the database, and never
// change under that name. A result has no size limit: a file is saved by renaming it there.

const columns = `id, team_id AS teamId, agent_id AS agentId, session_id AS conversationId,
  tool_call_id AS toolCallId, source_index AS sourceIndex, name, mime_type AS mimeType,
  byte_length AS byteLength, sha256, image_model AS model, created_at AS createdAt`

/** Where a home keeps its results' bytes: `Paths.resultsDir`, beside the database. */
export function resultsDir(db: BazilionDb): string {
  return join(db.home, 'results')
}

/** The file that holds a result's bytes. */
export function resultFile(db: BazilionDb, id: string): string {
  return join(resultsDir(db), id)
}

export interface ResultOrigin {
  teamId: string
  agentId: string
  /** The conversation and tool call that produced the file. */
  conversationId: string
  toolCallId: string
  /** Position of an image among those one image_generate call returned; 0 otherwise. */
  sourceIndex?: number
  name: string
  mimeType: string
  /** The model that made it: a picture, a video, a sound, speech. */
  model?: string
}

export interface PublishResultInput extends ResultOrigin {
  bytes: Uint8Array
}

export function get(db: BazilionDb, id: string): AgentResult | null {
  return db.raw
    .query<AgentResult, [string]>(`SELECT ${columns} FROM agent_results WHERE id = ?`)
    .get(id)
}

function check(input: ResultOrigin): void {
  if (!isToolCallId(input.toolCallId)) throw new Error('Invalid result tool call')
  if (
    typeof input.name !== 'string' ||
    !input.name ||
    input.name.length > 255 ||
    /[/\\]/.test(input.name) ||
    [...input.name].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
    input.name === '.' ||
    input.name === '..'
  )
    throw new Error('Invalid result filename')
  if (typeof input.mimeType !== 'string' || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(input.mimeType))
    throw new Error('Invalid result media type')
}

/** The result one tool call already saved at this place, if any. */
function savedFor(db: BazilionDb, input: ResultOrigin): AgentResult | null {
  const existing = db.raw
    .query<{ id: string }, [string, string, string, number]>(
      `SELECT id FROM agent_results
       WHERE agent_id = ? AND session_id = ? AND tool_call_id = ? AND source_index = ?`,
    )
    .get(input.agentId, input.conversationId, input.toolCallId, input.sourceIndex ?? 0)
  return existing ? get(db, existing.id) : null
}

/**
 * Record a result whose bytes are already its file (`resultFile(db, id)`). When the same tool
 * call saved one meanwhile, that one is kept and this file removed.
 */
function record(
  db: BazilionDb,
  id: string,
  input: ResultOrigin,
  byteLength: number,
  sha256: string,
): AgentResult {
  try {
    return db.raw.transaction(() => {
      const existing = savedFor(db, input)
      if (existing) {
        rmSync(resultFile(db, id), { force: true })
        return existing
      }
      db.raw.run(
        `INSERT INTO agent_results
        (id, team_id, agent_id, session_id, tool_call_id, source_index, name, mime_type,
         byte_length, sha256, image_model, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.teamId,
          input.agentId,
          input.conversationId,
          input.toolCallId,
          input.sourceIndex ?? 0,
          input.name,
          input.mimeType,
          byteLength,
          sha256,
          input.model ?? null,
          Date.now(),
        ],
      )
      return get(db, id) as AgentResult
    })()
  } catch (error) {
    rmSync(resultFile(db, id), { force: true })
    throw error
  }
}

/** Write `bytes` as the file of result `id`: whole and on disk before it has that name. */
/**
 * Have the results folder's record of a file renamed into it on the disk, before the database
 * counts it as saved: after a power cut the result is there, or it was never saved.
 */
function syncFolder(dir: string): void {
  let folder: number | undefined
  try {
    folder = openSync(dir, 'r')
    fsyncSync(folder)
  } catch {
    // Not every file system syncs a folder.
  } finally {
    if (folder !== undefined) closeSync(folder)
  }
}

/** The bytes of a file another process wrote, on the disk before it becomes a result. */
function syncFile(path: string): void {
  // Windows flushes a file only through a handle that may write it.
  const fd = openSync(path, process.platform === 'win32' ? 'r+' : 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function writeResultFile(db: BazilionDb, id: string, bytes: Uint8Array): void {
  mkdirSync(resultsDir(db), { recursive: true, mode: 0o700 })
  const partial = `${resultFile(db, id)}.partial`
  const fd = openSync(partial, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
  try {
    let written = 0
    while (written < bytes.byteLength) {
      written += writeSync(fd, bytes, written, bytes.byteLength - written)
    }
    fsyncSync(fd)
  } catch (error) {
    closeSync(fd)
    rmSync(partial, { force: true })
    throw error
  }
  closeSync(fd)
  renameSync(partial, resultFile(db, id))
  syncFolder(resultsDir(db))
}

/** Save a file made in the daemon. Publishing the same tool call's file again returns the saved one. */
export function publish(db: BazilionDb, input: PublishResultInput): AgentResult {
  check(input)
  const existing = savedFor(db, input)
  if (existing) return existing
  const id = randomUUID()
  writeResultFile(db, id, input.bytes)
  return record(
    db,
    id,
    input,
    input.bytes.byteLength,
    createHash('sha256').update(input.bytes).digest('hex'),
  )
}

/**
 * Save the files one tool call made, all of them or none: a file whose row could not be written
 * takes the files saved before it along.
 */
export function publishAll(db: BazilionDb, inputs: readonly PublishResultInput[]): AgentResult[] {
  for (const input of inputs) check(input)
  const written: string[] = []
  try {
    return db.raw.transaction(() =>
      inputs.map((input) => {
        const saved = publish(db, input)
        written.push(saved.id)
        return saved
      }),
    )()
  } catch (error) {
    for (const id of written) if (!get(db, id)) rmSync(resultFile(db, id), { force: true })
    throw error
  }
}

/** The SHA-256 of a file, read a piece at a time. */
function digestOf(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(path)
      .on('data', (piece) => hash.update(piece))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')))
  })
}

/**
 * Save a file already copied whole for the result (a delivery the worker copied): it is moved
 * into the results, so it must be on the same file system (`Paths.resultsIncomingDir`). The same
 * tool call's file published again returns the saved one, and the copy is removed.
 */
export async function publishFile(
  db: BazilionDb,
  input: ResultOrigin & { file: string },
): Promise<AgentResult> {
  check(input)
  try {
    const existing = savedFor(db, input)
    if (existing) return existing
    const byteLength = statSync(input.file).size
    const sha256 = await digestOf(input.file)
    const id = randomUUID()
    mkdirSync(resultsDir(db), { recursive: true, mode: 0o700 })
    syncFile(input.file)
    renameSync(input.file, resultFile(db, id))
    syncFolder(resultsDir(db))
    return record(db, id, input, byteLength, sha256)
  } finally {
    rmSync(input.file, { force: true })
  }
}

/**
 * Write the bytes that results saved before 0.86.0 kept in the database into their files, and
 * drop them there (`agent_result_bytes`). Run when the daemon starts, before anything reads a
 * result; a start cut short goes on with the rest the next time. Once any moved, the database is
 * written again without the room they took: the pages they freed would otherwise keep them, in
 * the database and in every backup of it, deleted results too.
 */
export function moveSavedBytesOut(db: BazilionDb): number {
  const moved = moveEach(db)
  if (moved === 0) return moved
  try {
    db.raw.exec('VACUUM')
  } catch (error) {
    // It needs room for a second copy of the database. The results are in their files either way.
    console.error(
      `bazilion could not compact the database after moving saved files out of it: ${error instanceof Error ? error.message : error}`,
    )
  }
  return moved
}

function moveEach(db: BazilionDb): number {
  let moved = 0
  for (;;) {
    // One at a time: a home may hold a gigabyte of them.
    const row = db.raw
      .query<{ id: string; bytes: Uint8Array }, []>(
        'SELECT result_id AS id, bytes FROM agent_result_bytes LIMIT 1',
      )
      .get()
    if (!row) return moved
    rmSync(`${resultFile(db, row.id)}.partial`, { force: true })
    writeResultFile(db, row.id, row.bytes)
    db.raw.run('DELETE FROM agent_result_bytes WHERE result_id = ?', [row.id])
    moved += 1
  }
}

const RESULT_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.partial)?$/

/**
 * Remove the files of results that no longer exist: what a save cut short left, and the files of
 * a Team's results its removal did not reach. Only files named as results are touched. Run when
 * the daemon starts, after `moveSavedBytesOut`.
 */
export function removeFilesOfNoResult(db: BazilionDb): number {
  let names: string[]
  try {
    names = readdirSync(resultsDir(db))
  } catch {
    return 0
  }
  const known = new Set(
    db.raw
      .query<{ id: string }, []>('SELECT id FROM agent_results')
      .all()
      .map((row) => row.id),
  )
  let removed = 0
  for (const name of names) {
    const match = RESULT_FILE.exec(name)
    if (!match || (!match[1] && known.has(name))) continue
    rmSync(join(resultsDir(db), name), { force: true })
    removed += 1
  }
  return removed
}

/** Which results a list or an archive covers; an omitted field does not filter. */
export interface ResultFilter {
  teamId?: string
  agentId?: string
  /** The conversation the files were delivered in. */
  conversationId?: string
}

function whereClause(filter: ResultFilter): { sql: string; params: string[] } {
  const where: string[] = []
  const params: string[] = []
  for (const [column, value] of [
    ['team_id', filter.teamId],
    ['agent_id', filter.agentId],
    ['session_id', filter.conversationId],
  ] as const) {
    if (value === undefined) continue
    where.push(`${column} = ?`)
    params.push(value)
  }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params }
}

export function list(
  db: BazilionDb,
  opts: ResultFilter & { limit?: number; offset?: number } = {},
): ResultListResponse {
  const limit = Math.max(1, Math.min(100, Math.floor(opts.limit ?? 50)))
  const offset = Math.max(0, Math.floor(opts.offset ?? 0))
  const { sql: filter, params } = whereClause(opts)
  const total =
    db.raw
      .query<{ total: number }, string[]>(`SELECT count(*) AS total FROM agent_results ${filter}`)
      .get(...params)?.total ?? 0
  const results = db.raw
    .query<AgentResult, (string | number)[]>(
      `SELECT ${columns} FROM agent_results ${filter} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset)
  return { results, total, limit, offset }
}

/**
 * A saved file's bytes, whole, checked against the digest recorded when it was saved: for the
 * readers that need them in memory (a picture for the model, a Telegram upload, an archive).
 */
export function read(db: BazilionDb, id: string): Buffer {
  const row = db.raw
    .query<{ sha256: string }, [string]>('SELECT sha256 FROM agent_results WHERE id = ?')
    .get(id)
  if (!row) throw new Error('Result not found')
  let bytes: Buffer
  try {
    bytes = readFileSync(resultFile(db, id))
  } catch {
    throw new Error('Saved file is missing')
  }
  if (createHash('sha256').update(bytes).digest('hex') !== row.sha256)
    throw new Error('Saved file failed its integrity check')
  return bytes
}

/** How many results each Agent has saved and when the newest was saved. */
export function summaryByAgent(db: BazilionDb): Map<string, { count: number; lastAt: number }> {
  const rows = db.raw
    .query<{ agentId: string; count: number; lastAt: number }, []>(
      `SELECT agent_id AS agentId, count(*) AS count, max(created_at) AS lastAt
       FROM agent_results GROUP BY agent_id`,
    )
    .all()
  return new Map(rows.map((row) => [row.agentId, { count: row.count, lastAt: row.lastAt }]))
}

/**
 * The results an archive holds, oldest first, cut where their sizes pass `maxBytes`.
 * `truncated` says files were left out.
 */
export function listForArchive(db: BazilionDb, filter: ResultFilter): AgentResult[] {
  const { sql, params } = whereClause(filter)
  return db.raw
    .query<AgentResult, string[]>(
      // Oldest first; files saved in the same millisecond keep the order they were saved in.
      `SELECT ${columns} FROM agent_results ${sql} ORDER BY created_at, rowid`,
    )
    .all(...params)
}

export function remove(db: BazilionDb, id: string): boolean {
  if (db.raw.run('DELETE FROM agent_results WHERE id = ?', [id]).changes !== 1) return false
  removeFile(db, id)
  return true
}

/**
 * The backups of each home that are reading its result files, and the files of results removed
 * meanwhile: those wait until the last of them is done, so that an archive has the file of every
 * result its snapshot of the database holds. Files are never changed, only made and removed.
 */
const readers = new Map<string, { count: number; removed: Set<string> }>()

/** Keep the files of removed results until the returned function is called (a backup's end). */
export function keepFilesWhileRead(db: BazilionDb): () => void {
  const reading = readers.get(db.home) ?? { count: 0, removed: new Set<string>() }
  readers.set(db.home, reading)
  reading.count += 1
  let done = false
  return () => {
    if (done) return
    done = true
    reading.count -= 1
    if (reading.count > 0) return
    readers.delete(db.home)
    for (const id of reading.removed) rmSync(resultFile(db, id), { force: true })
  }
}

/** Remove the file of a result whose row is gone, at once or once no backup reads it. */
export function removeFile(db: BazilionDb, id: string): void {
  const reading = readers.get(db.home)
  if (reading) reading.removed.add(id)
  else rmSync(resultFile(db, id), { force: true })
}

/** The ids of a Team's results, whose files go once the Team is removed. */
export function idsOfTeam(db: BazilionDb, teamId: string): string[] {
  return db.raw
    .query<{ id: string }, [string]>('SELECT id FROM agent_results WHERE team_id = ?')
    .all(teamId)
    .map((row) => row.id)
}
