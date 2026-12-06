import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { openDb } from '../../src/core/db/client.ts'

/**
 * Another process with a write of its own on the database (argv 1): it says `held` once it has
 * the write, keeps it until the file of argv 2 is there and a little longer, then commits.
 */
const OTHER_WRITER = `
const { DatabaseSync } = require('node:sqlite')
const { existsSync } = require('node:fs')
const [path, go] = process.argv.slice(1)
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const db = new DatabaseSync(path, { timeout: 5000 })
db.exec('BEGIN IMMEDIATE')
db.exec("INSERT INTO notes (body) VALUES ('theirs')")
process.stdout.write('held\\n')
while (!existsSync(go)) pause(5)
pause(200)
db.exec('COMMIT')
db.close()
`

test('a transaction that reads before it writes waits for the write of another connection', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bazilion-db-transaction-'))
  const db = openDb(join(dir, 'test.db'))
  try {
    db.raw.exec('CREATE TABLE notes (body TEXT NOT NULL)')
    const go = join(dir, 'go')
    const other = spawn(process.execPath, ['-e', OTHER_WRITER, join(dir, 'test.db'), go], {
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const ended = new Promise<number | null>((resolve) => other.once('close', resolve))
    await new Promise<void>((resolve) => other.stdout.once('data', () => resolve()))
    // From here the other connection still has its write for a while, whatever this one's pace.
    writeFileSync(go, '')
    // Begun as a read, the transaction would see no row, and SQLite would refuse its write at
    // once, without waiting: it has read what the other connection is about to change.
    const seen = db.raw.transaction(() => {
      const count = db.raw.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM notes').get()?.n
      db.raw.run("INSERT INTO notes (body) VALUES ('ours')")
      return count
    })()
    expect(seen).toBe(1)
    expect(await ended).toBe(0)
    const notes = db.raw.query<{ body: string }, []>('SELECT body FROM notes ORDER BY rowid').all()
    expect(notes.map((note) => note.body)).toEqual(['theirs', 'ours'])
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
