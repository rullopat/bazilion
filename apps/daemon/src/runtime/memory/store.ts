// The file the memory index keeps: SQLite as Node has it, with its full-text search (FTS5) for
// words and each piece's vector as a blob, compared in the daemon. A piece has a vector for each
// embedding model that is asked (the chosen one and its fallback), kept apart by the name the
// settings give the model: two models' vectors are never compared. It holds two kinds of text,
// each asked for apart from the other: the notes of a Team, and what was said in the
// conversations of an Agent (every message its owner and the Agent wrote). Everything in it is
// made from the notes and the conversations, which stay the only truth: a file that is not this
// index, or an earlier form of it, is removed and made again.

import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type { MemoryWhere } from '@bazilion/api-types'
import type { FieldValue, NoteFields } from './front-matter.ts'
import type { Piece } from './pieces.ts'
import { wordsText } from './words.ts'

/** Changes whenever what the tables hold of a note changes: every note is then indexed again. */
const FORM = '2'

const SCHEMA = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE notes (
  id INTEGER PRIMARY KEY,
  -- A Team's note (0), or a message of an Agent's conversation (1): see said.
  said INTEGER NOT NULL,
  -- The Team's id, or the Agent's.
  whose TEXT NOT NULL,
  key TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime REAL NOT NULL,
  ctime REAL NOT NULL,
  hash TEXT NOT NULL,
  UNIQUE (said, whose, key)
) STRICT;
-- Where a message stands in its conversation.
CREATE TABLE said (
  note INTEGER PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
  conversation TEXT NOT NULL,
  number INTEGER NOT NULL,
  role TEXT NOT NULL,
  at REAL
) STRICT;
CREATE INDEX said_conversation ON said(conversation, number);
-- A conversation's file as it was when it was last read for the index.
CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  agent TEXT NOT NULL,
  file TEXT NOT NULL,
  size INTEGER NOT NULL,
  leaf TEXT,
  count INTEGER NOT NULL,
  upto INTEGER NOT NULL
) STRICT;
CREATE INDEX conversations_agent ON conversations(agent);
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
-- Its key is an index apart from the vectors: which pieces have none is asked after every
-- turn, and reads that index alone, not the vectors beside it.
CREATE TABLE vectors (
  model TEXT NOT NULL,
  hash TEXT NOT NULL,
  vector BLOB NOT NULL,
  PRIMARY KEY (model, hash)
) STRICT;
CREATE TABLE fields (
  note INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  text TEXT,
  number REAL,
  flag INTEGER
) STRICT;
CREATE INDEX fields_note ON fields(note, name);
CREATE VIRTUAL TABLE words USING fts5(key, title, body, tokenize='porter unicode61');
-- The words of what conversations said, apart from the notes': how much a word counts in a
-- search goes by the texts of its table, and a note is not found otherwise for what was said.
CREATE VIRTUAL TABLE said_words USING fts5(key, title, body, tokenize='porter unicode61');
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

/**
 * Whose texts are asked for: a Team's notes, or what was said in an Agent's conversations. A
 * question asked of one never finds the other's.
 */
export interface Scope {
  said: boolean
  /** The Team's id, or the Agent's. */
  id: string
}
export const notesOf = (teamId: string): Scope => ({ said: false, id: teamId })
export const saidBy = (agentId: string): Scope => ({ said: true, id: agentId })

/** The full-text table that holds a scope's words: the two kinds of text never share one. */
const wordsOf = (scope: Pick<Scope, 'said'>): 'words' | 'said_words' =>
  scope.said ? 'said_words' : 'words'

/** A message of a conversation as the index keeps it. */
export interface SaidRow {
  /** The row of `notes` that holds its text. */
  note: number
  conversation: string
  /** Its number in the conversation, from 1. */
  number: number
  role: string
  at: number | null
  hash: string
}

/** A conversation's file as it was when it was last read for the index. */
export interface ConversationRow {
  id: string
  agent: string
  /** Which file it was: a conversation's file is replaced by another now and then. */
  file: string
  /** How much of it was read. */
  size: number
  /** Its last entry then, which the next one continues. */
  leaf: string | null
  /** How many messages it had then: the next one's number follows. */
  count: number
  /**
   * How many of its messages a summary stands for. Its Agent still reads the ones after them
   * while it is in that conversation, and is not shown those as found.
   */
  upto: number
}

/** What the index keeps of an embedding model beside its vectors, under `<what>:<model>`. */
const MODEL_META = ['identity', 'size'] as const
type ModelMeta = (typeof MODEL_META)[number]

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

  notes(scope: Scope): NoteRow[] {
    return this.all<NoteRow>(
      'SELECT id, key, size, mtime, ctime, hash FROM notes WHERE said = ? AND whose = ?',
      Number(scope.said),
      scope.id,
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

  /**
   * Puts a note in the index as it is now, in place of what was there under its key, and says
   * which row holds it.
   */
  put(
    scope: Scope,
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
  ): number {
    const hash = hashOf(note.text)
    const known = this.get<{ id: number }>(
      'SELECT id FROM notes WHERE said = ? AND whose = ? AND key = ?',
      Number(scope.said),
      scope.id,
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
      this.run(`DELETE FROM ${wordsOf(scope)} WHERE rowid = ?`, id)
    } else {
      id = this.run(
        'INSERT INTO notes (said, whose, key, size, mtime, ctime, hash) VALUES (?, ?, ?, ?, ?, ?, ?)',
        Number(scope.said),
        scope.id,
        note.key,
        note.size,
        note.mtime,
        note.ctime,
        hash,
      ).id
    }
    this.run(
      `INSERT INTO ${wordsOf(scope)} (rowid, key, title, body) VALUES (?, ?, ?, ?)`,
      id,
      // A key's ending is every note's: it would make `md` a word of them all. A message's key
      // is where it stands in its conversation, which is no word of it.
      scope.said ? '' : wordsText(note.key.replace(/\.md$/i, '')),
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
    return id
  }

  remove(id: number): void {
    // A row's words are in one of the two tables: its id is in no other row of either.
    this.run('DELETE FROM words WHERE rowid = ?', id)
    this.run('DELETE FROM said_words WHERE rowid = ?', id)
    this.run('DELETE FROM notes WHERE id = ?', id)
  }

  /** Everything of a Team's notes, or of what an Agent's conversations said. */
  removeAll(scope: Scope): void {
    this.write(() => {
      for (const note of this.notes(scope)) this.remove(note.id)
      if (scope.said) this.run('DELETE FROM conversations WHERE agent = ?', scope.id)
      this.dropUnusedVectors()
    })
  }

  /** Where a message stands in its conversation: kept beside the row that holds its text. */
  setSaid(note: number, said: Omit<SaidRow, 'note' | 'hash'>): void {
    this.run(
      `INSERT INTO said (note, conversation, number, role, at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (note) DO UPDATE SET conversation = excluded.conversation,
         number = excluded.number, role = excluded.role, at = excluded.at`,
      note,
      said.conversation,
      said.number,
      said.role,
      said.at,
    )
  }

  /** The messages the index holds of a conversation, in their order. */
  saidIn(conversation: string): SaidRow[] {
    return this.all<SaidRow>(
      `SELECT s.note, s.conversation, s.number, s.role, s.at, n.hash
       FROM said s JOIN notes n ON n.id = s.note WHERE s.conversation = ? ORDER BY s.number`,
      conversation,
    )
  }

  said(note: number): SaidRow | undefined {
    return this.get<SaidRow>(
      `SELECT s.note, s.conversation, s.number, s.role, s.at, n.hash
       FROM said s JOIN notes n ON n.id = s.note WHERE s.note = ?`,
      note,
    )
  }

  conversation(id: string): ConversationRow | undefined {
    return this.get<ConversationRow>(
      'SELECT id, agent, file, size, leaf, count, upto FROM conversations WHERE id = ?',
      id,
    )
  }

  /** Every conversation the index has read, of one Agent or of all. */
  conversations(agent?: string): ConversationRow[] {
    return agent === undefined
      ? this.all<ConversationRow>(
          'SELECT id, agent, file, size, leaf, count, upto FROM conversations',
        )
      : this.all<ConversationRow>(
          'SELECT id, agent, file, size, leaf, count, upto FROM conversations WHERE agent = ?',
          agent,
        )
  }

  setConversation(row: ConversationRow): void {
    this.run(
      `INSERT INTO conversations (id, agent, file, size, leaf, count, upto)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET agent = excluded.agent, file = excluded.file,
         size = excluded.size, leaf = excluded.leaf, count = excluded.count,
         upto = excluded.upto`,
      row.id,
      row.agent,
      row.file,
      row.size,
      row.leaf,
      row.count,
      row.upto,
    )
  }

  /** A conversation leaves the index: its messages, and what was known of its file. */
  removeConversation(id: string): void {
    for (const { note } of this.saidIn(id)) this.remove(note)
    this.run('DELETE FROM conversations WHERE id = ?', id)
  }

  /** Vectors of pieces that are no longer any note's, of every model. */
  dropUnusedVectors(): void {
    this.run('DELETE FROM vectors WHERE hash NOT IN (SELECT hash FROM pieces)')
  }

  /** Every vector a model made. */
  dropVectors(model: string): void {
    this.run('DELETE FROM vectors WHERE model = ?', model)
  }

  /** What is kept of models that are no longer asked goes: their vectors, and what was known of them. */
  keepModels(models: readonly string[]): void {
    const kept = new Set(models)
    const held = this.all<{ model: string }>('SELECT DISTINCT model FROM vectors')
    for (const { model } of held) if (!kept.has(model)) this.dropVectors(model)
    for (const what of MODEL_META) {
      const known = this.all<{ key: string }>('SELECT key FROM meta WHERE key LIKE ?', `${what}:%`)
      for (const { key } of known) {
        if (!kept.has(key.slice(what.length + 1))) this.run('DELETE FROM meta WHERE key = ?', key)
      }
    }
  }

  /** What is known of a model's vectors: `identity`, which says whose they are, and their `size`. */
  modelMeta(model: string, what: ModelMeta): string | undefined {
    return this.meta(`${what}:${model}`)
  }

  setModelMeta(model: string, what: ModelMeta, value: string): void {
    this.setMeta(`${what}:${model}`, value)
  }

  /**
   * Pieces without a vector of a model, each text once however many notes hold it. `said` says
   * whether the model reads what conversations said: without it, only pieces of notes. The
   * notes' pieces come first: a note is written to be found, and conversations are many.
   */
  waitingPieces(
    model: string,
    limit: number,
    said: boolean,
  ): { hash: string; note: number; heading: string; text: string }[] {
    return this.all(
      `SELECT p.hash, min(p.note) AS note, p.heading, p.text FROM pieces p
       JOIN notes n ON n.id = p.note
       WHERE n.said <= ?
         AND NOT EXISTS (SELECT 1 FROM vectors v WHERE v.model = ? AND v.hash = p.hash)
       GROUP BY p.hash ORDER BY min(n.said), min(p.id) LIMIT ?`,
      Number(said),
      model,
      limit,
    )
  }

  /**
   * How many notes there are, how many messages of how many conversations, and how many
   * different pieces they are cut into: the notes alone, and with what conversations said.
   */
  counts(): {
    notes: number
    messages: number
    conversations: number
    pieces: number
    piecesWithSaid: number
  } {
    const row = this.get<ReturnType<IndexStore['counts']>>(
      `SELECT
         (SELECT count(*) FROM notes WHERE said = 0) AS notes,
         (SELECT count(*) FROM said) AS messages,
         (SELECT count(DISTINCT conversation) FROM said) AS conversations,
         (SELECT count(DISTINCT p.hash) FROM pieces p JOIN notes n ON n.id = p.note
           WHERE n.said = 0) AS pieces,
         (SELECT count(DISTINCT hash) FROM pieces) AS piecesWithSaid`,
    )
    return row ?? { notes: 0, messages: 0, conversations: 0, pieces: 0, piecesWithSaid: 0 }
  }

  /**
   * A model's vectors: how many notes still wait for one, how many messages of conversations
   * do, and how many pieces have theirs.
   */
  embedded(model: string): { waiting: number; saidWaiting: number; embedded: number } {
    const waiting = (said: number) =>
      `(SELECT count(DISTINCT p.note) FROM pieces p JOIN notes n ON n.id = p.note
         WHERE n.said = ${said}
           AND NOT EXISTS (SELECT 1 FROM vectors v WHERE v.model = ? AND v.hash = p.hash))`
    const row = this.get<{ waiting: number; saidWaiting: number; embedded: number }>(
      `SELECT ${waiting(0)} AS waiting, ${waiting(1)} AS saidWaiting,
         (SELECT count(*) FROM vectors WHERE model = ?) AS embedded`,
      model,
      model,
      model,
    )
    return row ?? { waiting: 0, saidWaiting: 0, embedded: 0 }
  }

  setVector(model: string, hash: string, vector: Float32Array): void {
    this.run(
      'INSERT INTO vectors (model, hash, vector) VALUES (?, ?, ?) ON CONFLICT (model, hash) DO UPDATE SET vector = excluded.vector',
      model,
      hash,
      vectorBytes(vector),
    )
  }

  /** Whose texts hold any of these pieces: the Teams and the Agents they are of. */
  holders(hashes: readonly string[]): Scope[] {
    if (hashes.length === 0) return []
    return this.all<{ said: number; whose: string }>(
      `SELECT DISTINCT n.said, n.whose FROM pieces p JOIN notes n ON n.id = p.note
       WHERE p.hash IN (${hashes.map(() => '?').join(', ')})`,
      ...hashes,
    ).map((row) => ({ said: row.said === 1, id: row.whose }))
  }

  /** Every piece of a scope a model has embedded: its id, its note and its vector's bytes. */
  vectors(model: string, scope: Scope): { id: number; note: number; vector: Uint8Array }[] {
    return this.all(
      `SELECT p.id, p.note, v.vector FROM pieces p
       JOIN notes n ON n.id = p.note
       JOIN vectors v ON v.model = ? AND v.hash = p.hash
       WHERE n.said = ? AND n.whose = ? ORDER BY p.id`,
      model,
      Number(scope.said),
      scope.id,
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

  /** The ids of a scope's notes that a full-text question finds, all of them. */
  matching(scope: Scope, match: string): Set<number> {
    const rows = this.all<{ id: number }>(
      `WITH found AS MATERIALIZED (
         SELECT rowid FROM ${wordsOf(scope)} WHERE ${wordsOf(scope)} MATCH ?
       )
       SELECT n.id FROM found JOIN notes n ON n.id = found.rowid
       WHERE n.said = ? AND n.whose = ?`,
      match,
      Number(scope.said),
      scope.id,
    )
    return new Set(rows.map((row) => row.id))
  }

  /**
   * The notes of a scope that a full-text question finds, best first, each with its BM25 (lower
   * is better, as SQLite gives it). A key counts for more than the text and a title for most.
   */
  byWords(
    scope: Scope,
    match: string,
    where: Filter | undefined,
    limit: number,
  ): { id: number; key: string; bm25: number }[] {
    // The matches are found first and then narrowed: asked together, SQLite may leave the
    // full-text index and read every note.
    return this.all(
      `WITH found AS MATERIALIZED (
         SELECT rowid, bm25(${wordsOf(scope)}, 1.5, 4.0, 1.0) AS bm25
         FROM ${wordsOf(scope)} WHERE ${wordsOf(scope)} MATCH ?
       )
       SELECT n.id, n.key, found.bm25 FROM found JOIN notes n ON n.id = found.rowid
       WHERE n.said = ? AND n.whose = ?${where ? ` AND ${where.sql}` : ''}
       ORDER BY found.bm25, n.key LIMIT ?`,
      match,
      Number(scope.said),
      scope.id,
      ...(where?.values ?? []),
      limit,
    )
  }

  /** The ids of a scope's notes that have the fields asked for. */
  having(scope: Scope, where: Filter): Set<number> {
    const rows = this.all<{ id: number }>(
      `SELECT n.id FROM notes n WHERE n.said = ? AND n.whose = ? AND ${where.sql}`,
      Number(scope.said),
      scope.id,
      ...where.values,
    )
    return new Set(rows.map((row) => row.id))
  }

  /** How many notes a scope has in the index. */
  count(scope: Scope): number {
    return (
      this.get<{ notes: number }>(
        'SELECT count(*) AS notes FROM notes WHERE said = ? AND whose = ?',
        Number(scope.said),
        scope.id,
      )?.notes ?? 0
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
