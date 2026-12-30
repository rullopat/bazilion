// The file the memory index keeps: SQLite as Node has it, with its full-text search (FTS5) for
// words and each piece's vector as a blob, compared in the daemon. Everything in it is made from
// the notes, which stay the only truth: a file that is not this index, or an earlier form of it,
// is removed and made again.

import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type { MemoryWhere } from '@bazilion/api-types'
import type { FieldValue, NoteFields } from './front-matter.ts'
import type { Piece } from './pieces.ts'
import { wordsText } from './words.ts'

/** Changes whenever what the tables hold of a note changes: every note is then indexed again. */
const FORM = '1'

const SCHEMA = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE notes (
  id INTEGER PRIMARY KEY,
  team TEXT NOT NULL,
  key TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime REAL NOT NULL,
  ctime REAL NOT NULL,
  hash TEXT NOT NULL,
  UNIQUE (team, key)
) STRICT;
CREATE TABLE pieces (
  id INTEGER PRIMARY KEY,
  note INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  first_line INTEGER NOT NULL,
  last_line INTEGER NOT NULL,
  heading TEXT NOT NULL,
  text TEXT NOT NULL,
  hash TEXT NOT NULL
) STRICT;
CREATE INDEX pieces_note ON pieces(note);
CREATE INDEX pieces_hash ON pieces(hash);
CREATE TABLE vectors (hash TEXT PRIMARY KEY, vector BLOB NOT NULL) STRICT, WITHOUT ROWID;
CREATE TABLE fields (
  note INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  text TEXT,
  number REAL,
  flag INTEGER
) STRICT;
CREATE INDEX fields_note ON fields(note, name);
CREATE VIRTUAL TABLE words USING fts5(key, title, body, tokenize='porter unicode61');
`

/** A note as the index keeps it. */
export interface NoteRow {
  id: number
  key: string
  size: number
  mtime: number
  ctime: number
  hash: string
}

/** A piece with the note it is of. */
export interface PieceRow {
  id: number
  note: number
  key: string
  firstLine: number
  lastLine: number
  heading: string
  text: string
  hash: string
}

export const hashOf = (text: string) => createHash('sha256').update(text).digest('hex')

/** A vector as its bytes, and back; kept at length 1, so that a product of two is their cosine. */
export function vectorBytes(vector: Float32Array): Uint8Array {
  let sum = 0
  for (const value of vector) sum += value * value
  const length = Math.sqrt(sum)
  const unit = length > 0 ? vector.map((value) => value / length) : vector
  return new Uint8Array(unit.buffer, unit.byteOffset, unit.byteLength)
}

function removeFiles(path: string): void {
  for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(`${path}${suffix}`, { force: true })
}

/** Whether the file holds this index in its current form. */
function isCurrent(db: DatabaseSync): boolean {
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'form'").get() as
      | { value: string }
      | undefined
    return row?.value === FORM
  } catch {
    return false
  }
}

function holdsNothing(db: DatabaseSync): boolean {
  const row = db.prepare('SELECT count(*) AS tables FROM sqlite_master').get() as { tables: number }
  return row.tables === 0
}

function connect(path: string): DatabaseSync {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = NORMAL')
  db.exec('PRAGMA foreign_keys = ON')
  return db
}

export class IndexStore {
  readonly db: DatabaseSync
  private readonly statements = new Map<string, ReturnType<DatabaseSync['prepare']>>()

  constructor(path: string) {
    let db: DatabaseSync | undefined
    let fresh = false
    try {
      db = connect(path)
      fresh = holdsNothing(db)
    } catch {
      // Not a database at all.
      db?.close()
      db = undefined
    }
    if (!db || (!fresh && !isCurrent(db))) {
      db?.close()
      removeFiles(path)
      db = connect(path)
      fresh = true
    }
    if (fresh) {
      db.exec('BEGIN')
      db.exec(SCHEMA)
      db.prepare("INSERT INTO meta (key, value) VALUES ('form', ?)").run(FORM)
      db.exec('COMMIT')
    }
    this.db = db
  }

  private statement(sql: string) {
    let prepared = this.statements.get(sql)
    if (!prepared) {
      prepared = this.db.prepare(sql)
      this.statements.set(sql, prepared)
    }
    return prepared
  }

  all<Row>(sql: string, ...values: SQLInputValue[]): Row[] {
    return this.statement(sql).all(...values) as Row[]
  }

  get<Row>(sql: string, ...values: SQLInputValue[]): Row | undefined {
    return this.statement(sql).get(...values) as Row | undefined
  }

  run(sql: string, ...values: SQLInputValue[]): { changes: number; id: number } {
    const { changes, lastInsertRowid } = this.statement(sql).run(...values)
    return { changes: Number(changes), id: Number(lastInsertRowid) }
  }

  /** `work` as one change: all of it, or none when it fails. */
  write<T>(work: () => T): T {
    if (this.db.isTransaction) return work()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  meta(key: string): string | undefined {
    return this.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)?.value
  }

  setMeta(key: string, value: string): void {
    this.run(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      key,
      value,
    )
  }

  notes(team: string): NoteRow[] {
    return this.all<NoteRow>(
      'SELECT id, key, size, mtime, ctime, hash FROM notes WHERE team = ?',
      team,
    )
  }

  /** Keeps what a note's file says of itself, when its text is the one indexed. */
  seen(id: number, file: { size: number; mtime: number; ctime: number }): void {
    this.run(
      'UPDATE notes SET size = ?, mtime = ?, ctime = ?  WHERE id = ?',
      file.size,
      file.mtime,
      file.ctime,
      id,
    )
  }

  /** Puts a note in the index as it is now, in place of what was there under its key. */
  put(
    team: string,
    note: {
      key: string
      size: number
      mtime: number
      ctime: number
      text: string
      title: string
      fields: Readonly<NoteFields>
      pieces: readonly (Piece & { hash: string })[]
    },
  ): void {
    const hash = hashOf(note.text)
    const known = this.get<{ id: number }>(
      'SELECT id FROM notes WHERE team = ? AND key = ?',
      team,
      note.key,
    )
    let id: number
    if (known) {
      id = known.id
      this.run(
        'UPDATE notes SET size = ?, mtime = ?, ctime = ?, hash = ? WHERE id = ?',
        note.size,
        note.mtime,
        note.ctime,
        hash,
        id,
      )
      this.run('DELETE FROM pieces WHERE note = ?', id)
      this.run('DELETE FROM fields WHERE note = ?', id)
      this.run('DELETE FROM words WHERE rowid = ?', id)
    } else {
      id = this.run(
        'INSERT INTO notes (team, key, size, mtime, ctime, hash) VALUES (?, ?, ?, ?, ?, ?)',
        team,
        note.key,
        note.size,
        note.mtime,
        note.ctime,
        hash,
      ).id
    }
    this.run(
      'INSERT INTO words (rowid, key, title, body) VALUES (?, ?, ?, ?)',
      id,
      // A key's ending is every note's: it would make `md` a word of them all.
      wordsText(note.key.replace(/\.md$/i, '')),
      wordsText(note.title),
      wordsText(note.text),
    )
    for (const piece of note.pieces) {
      this.run(
        'INSERT INTO pieces (note, first_line, last_line, heading, text, hash) VALUES (?, ?, ?, ?, ?, ?)',
        id,
        piece.firstLine,
        piece.lastLine,
        piece.heading,
        piece.text,
        piece.hash,
      )
    }
    for (const [name, value] of Object.entries(note.fields)) {
      for (const each of Array.isArray(value) ? value : [value as FieldValue]) {
        this.run(
          'INSERT INTO fields (note, name, text, number, flag) VALUES (?, ?, ?, ?, ?)',
          id,
          name,
          typeof each === 'string' ? each : null,
          typeof each === 'number' ? each : null,
          typeof each === 'boolean' ? Number(each) : null,
        )
      }
    }
  }

  remove(id: number): void {
    this.run('DELETE FROM words WHERE rowid = ?', id)
    this.run('DELETE FROM notes WHERE id = ?', id)
  }

  removeTeam(team: string): void {
    this.write(() => {
      for (const note of this.notes(team)) this.remove(note.id)
      this.dropUnusedVectors()
    })
  }

  /** Vectors of pieces that are no longer any note's. */
  dropUnusedVectors(): void {
    this.run('DELETE FROM vectors WHERE hash NOT IN (SELECT hash FROM pieces)')
  }

  dropVectors(): void {
    this.run('DELETE FROM vectors')
  }

  /** Pieces without a vector, each text once however many notes hold it. */
  waitingPieces(limit: number): { hash: string; note: number; heading: string; text: string }[] {
    return this.all(
      `SELECT p.hash, min(p.note) AS note, p.heading, p.text FROM pieces p
       WHERE NOT EXISTS (SELECT 1 FROM vectors v WHERE v.hash = p.hash)
       GROUP BY p.hash ORDER BY min(p.id) LIMIT ?`,
      limit,
    )
  }

  counts(): { notes: number; waiting: number; pieces: number; embedded: number } {
    const row = this.get<{ notes: number; waiting: number; pieces: number; embedded: number }>(
      `SELECT
         (SELECT count(*) FROM notes) AS notes,
         (SELECT count(DISTINCT p.note) FROM pieces p
           WHERE NOT EXISTS (SELECT 1 FROM vectors v WHERE v.hash = p.hash)) AS waiting,
         (SELECT count(DISTINCT hash) FROM pieces) AS pieces,
         (SELECT count(*) FROM vectors) AS embedded`,
    )
    return row ?? { notes: 0, waiting: 0, pieces: 0, embedded: 0 }
  }

  setVector(hash: string, vector: Float32Array): void {
    this.run(
      'INSERT INTO vectors (hash, vector) VALUES (?, ?) ON CONFLICT (hash) DO UPDATE SET vector = excluded.vector',
      hash,
      vectorBytes(vector),
    )
  }

  /** Every embedded piece of a Team: its id, its note and its vector's bytes. */
  vectors(team: string): { id: number; note: number; vector: Uint8Array }[] {
    return this.all(
      `SELECT p.id, p.note, v.vector FROM pieces p
       JOIN notes n ON n.id = p.note
       JOIN vectors v ON v.hash = p.hash
       WHERE n.team = ? ORDER BY p.id`,
      team,
    )
  }

  piece(id: number): PieceRow | undefined {
    return this.get<PieceRow>(
      `SELECT p.id, p.note, n.key, p.first_line AS firstLine, p.last_line AS lastLine,
              p.heading, p.text, p.hash
       FROM pieces p JOIN notes n ON n.id = p.note WHERE p.id = ?`,
      id,
    )
  }

  /** A note's pieces, from its top. */
  pieces(note: number): PieceRow[] {
    return this.all<PieceRow>(
      `SELECT p.id, p.note, n.key, p.first_line AS firstLine, p.last_line AS lastLine,
              p.heading, p.text, p.hash
       FROM pieces p JOIN notes n ON n.id = p.note WHERE p.note = ? ORDER BY p.first_line`,
      note,
    )
  }

  /** The ids of a Team's notes that a full-text question finds, all of them. */
  matching(team: string, match: string): Set<number> {
    const rows = this.all<{ id: number }>(
      `WITH found AS MATERIALIZED (SELECT rowid FROM words WHERE words MATCH ?)
       SELECT n.id FROM found JOIN notes n ON n.id = found.rowid WHERE n.team = ?`,
      match,
      team,
    )
    return new Set(rows.map((row) => row.id))
  }

  /**
   * The notes of a Team that a full-text question finds, best first, each with its BM25 (lower
   * is better, as SQLite gives it). A key counts for more than the text and a title for most.
   */
  byWords(
    team: string,
    match: string,
    where: Filter | undefined,
    limit: number,
  ): { id: number; key: string; bm25: number }[] {
    // The matches are found first and then narrowed: asked together, SQLite may leave the
    // full-text index and read every note.
    return this.all(
      `WITH found AS MATERIALIZED (
         SELECT rowid, bm25(words, 1.5, 4.0, 1.0) AS bm25 FROM words WHERE words MATCH ?
       )
       SELECT n.id, n.key, found.bm25 FROM found JOIN notes n ON n.id = found.rowid
       WHERE n.team = ?${where ? ` AND ${where.sql}` : ''}
       ORDER BY found.bm25, n.key LIMIT ?`,
      match,
      team,
      ...(where?.values ?? []),
      limit,
    )
  }

  /** The ids of a Team's notes that have the fields asked for. */
  having(team: string, where: Filter): Set<number> {
    const rows = this.all<{ id: number }>(
      `SELECT n.id FROM notes n WHERE n.team = ? AND ${where.sql}`,
      team,
      ...where.values,
    )
    return new Set(rows.map((row) => row.id))
  }

  /** How many notes a Team has in the index. */
  count(team: string): number {
    return (
      this.get<{ notes: number }>('SELECT count(*) AS notes FROM notes WHERE team = ?', team)
        ?.notes ?? 0
    )
  }

  note(id: number): { key: string } | undefined {
    return this.get('SELECT key FROM notes WHERE id = ?', id)
  }

  close(): void {
    this.statements.clear()
    this.db.close()
  }
}

/** Front-matter fields a note must have, as a condition on `notes n`. */
export interface Filter {
  sql: string
  values: SQLInputValue[]
}

/**
 * Every field must hold: a field with one value has it, a field with a list has one of them. A
 * list field of a note matches when it holds the value. A text and a number are different
 * values (`"2"` and `2`): a list may name both.
 */
export function filterOf(where: MemoryWhere | undefined): Filter | undefined {
  const conditions = Object.entries(where ?? {})
  if (conditions.length === 0) return undefined
  const values: SQLInputValue[] = []
  const sql = conditions.map(([name, wanted]) => {
    const any = (Array.isArray(wanted) ? wanted : [wanted]).map((value) => {
      if (typeof value === 'string') {
        values.push(value)
        return 'f.text = ?'
      }
      if (typeof value === 'number') {
        values.push(value)
        return 'f.number = ?'
      }
      values.push(Number(value))
      return 'f.flag = ?'
    })
    // The name goes before its values, in the order the question marks stand.
    values.splice(values.length - any.length, 0, name)
    return `EXISTS (SELECT 1 FROM fields f WHERE f.note = n.id AND f.name = ? AND (${any.join(' OR ') || '0'}))`
  })
  return { sql: sql.join(' AND '), values }
}
