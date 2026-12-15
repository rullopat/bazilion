// Memory searched by meaning with a provider's embedding model, here a stand-in for one: another
// model with vectors of another size takes the place of the first, and a provider that stops
// answering leaves the notes found by their words.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createStore, type QMDStore } from '@tobilu/qmd'
import { afterEach, beforeEach, expect, test } from 'vitest'
import {
  type MemoryIndex,
  type MemoryIndexOptions,
  openMemoryIndex,
} from '../../src/runtime/memory/qmd.ts'

let home: string
let root: string
let server: Server
let base: string
/** The size of the vectors the stand-in answers with. */
let size: number
/** Whether the stand-in fails every request. */
let down: boolean
/** How long the stand-in takes to answer, in milliseconds. */
let delay: number
/** How many requests the stand-in answered. */
let requests: number
const opened: MemoryIndex[] = []

/** A vector of the text's words, each counted in a place of its own. */
function vector(text: string): number[] {
  const out = new Array<number>(size).fill(0)
  for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    let hash = 0
    for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) % size
    out[hash] = (out[hash] ?? 0) + 1
  }
  out[0] = (out[0] ?? 0) + 0.01
  return out
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'bazilion-mem-remote-'))
  root = join(home, 'team')
  mkdirSync(root)
  size = 16
  down = false
  delay = 0
  requests = 0
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => {
      body += chunk
    })
    request.on('end', async () => {
      if (delay > 0) await new Promise((done) => setTimeout(done, delay))
      if (down) {
        response.writeHead(503).end('{"error":"unavailable"}')
        return
      }
      requests += 1
      const asked = JSON.parse(body) as { model: string; input: string[] }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({
          model: asked.model,
          data: asked.input.map((text, index) => ({ index, embedding: vector(text) })),
        }),
      )
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
})

afterEach(async () => {
  for (const index of opened.splice(0)) await index.close()
  await new Promise((done) => server.close(done))
  rmSync(home, { recursive: true, force: true })
})

/** The home's index with the stand-in's `model` for embeddings. */
function indexWith(
  model: string,
  failures: Error[] = [],
  storeFactory?: MemoryIndexOptions['createStore'],
): MemoryIndex {
  const index = openMemoryIndex({
    dbPath: join(home, '.index.sqlite'),
    teams: [{ id: 'team', root }],
    method: 'meaning',
    models: { embed: `${base}#${model}` },
    onMeaningFailed: (error) => failures.push(error),
    ...(storeFactory ? { createStore: storeFactory } : {}),
  })
  opened.push(index)
  return index
}

test('another embedding model, with vectors of another size, embeds every note again', async () => {
  const first = indexWith('first-model')
  const memory = first.team({ id: 'team', root })
  await memory.write('trip.md', 'We take the night train to the coast.')
  await memory.write('car.md', 'The tyres were changed in March.')
  await first.embed()
  expect((await first.status()).waiting).toBe(0)
  await first.close()

  // The owner names another model: its vectors are twice the size.
  size = 32
  const failures: Error[] = []
  const second = indexWith('second-model', failures)
  const again = second.team({ id: 'team', root })
  // Before they are embedded again the notes are found by their words.
  expect((await again.search('night train')).map((hit) => hit.key)).toEqual(['trip.md'])
  await second.embed()
  expect((await second.status()).waiting).toBe(0)
  expect((await again.search('night train')).map((hit) => hit.key)).toContain('trip.md')
})

test('another embedding model of the same size leaves no vector of the first behind', async () => {
  let qmd: QMDStore | undefined
  const first = indexWith('first-model', [], async (options) => {
    qmd = await createStore(options)
    return qmd
  })
  const memory = first.team({ id: 'team', root })
  await memory.write('trip.md', 'We take the night train to the coast.')
  await first.embed()
  // A note the first model cut into more pieces than the second does keeps the pieces past the
  // second's: here one more, with its vector, as such a note leaves it.
  const db = (qmd as QMDStore).internal.db
  db.exec(`INSERT INTO content_vectors (hash, seq, pos, model, embed_fingerprint, total_chunks, embedded_at)
    SELECT hash, seq + 1, pos, model, embed_fingerprint, total_chunks, embedded_at FROM content_vectors`)
  db.exec(`INSERT INTO vector_rows (hash, seq, collection_id)
    SELECT hash, seq + 1, collection_id FROM vector_rows`)
  db.exec(`INSERT INTO vectors_by_collection (rowid, collection_id, embedding)
    SELECT next.id, row.collection_id, vector.embedding FROM vector_rows row
    JOIN vectors_by_collection vector ON vector.rowid = row.id
    JOIN vector_rows next ON next.hash = row.hash AND next.seq = row.seq + 1
      AND next.collection_id = row.collection_id`)
  await first.close()

  const failures: Error[] = []
  const second = indexWith('second-model', failures)
  const again = second.team({ id: 'team', root })
  // While the first's vectors are there, qmd refuses to search by meaning: words find it.
  expect((await again.search('night train')).map((hit) => hit.key)).toEqual(['trip.md'])
  expect(failures.map((failure) => failure.message)).toEqual([
    expect.stringContaining('Vector space mismatch'),
  ])
  await second.embed()
  expect((await again.search('coast')).map((hit) => hit.key)).toEqual(['trip.md'])
  // Searched by meaning again: no other failure.
  expect(failures).toHaveLength(1)
  // The vectors are this model's now: a run with nothing new embeds nothing again.
  const before = requests
  await second.embed()
  expect(requests).toBe(before)
  await second.close()
  const after = new DatabaseSync(join(home, '.index.sqlite'), { readOnly: true })
  const models = after.prepare('SELECT DISTINCT model FROM content_vectors').all()
  after.close()
  expect(models).toHaveLength(1)
})

test('an embedding run that a close stops says the index was closed', async () => {
  const index = indexWith('the-model')
  const memory = index.team({ id: 'team', root })
  await memory.write('trip.md', 'We take the night train to the coast.')
  delay = 200
  const embedding = index.embed()
  await new Promise((done) => setTimeout(done, 50))
  await index.close()
  await expect(embedding).rejects.toThrow('the memory index was closed')
})

test('a run stopped between two batches of notes says so too, and the rest wait', async () => {
  // More notes than qmd embeds in one batch: it stops before the second without an error.
  for (let note = 0; note < 70; note++) {
    writeFileSync(join(root, `note-${note}.md`), `Note ${note} about the garden and the coast.`)
  }
  const index = indexWith('the-model')
  await index.team({ id: 'team', root }).init()
  let closing: Promise<void> | undefined
  const embedding = index.embed({
    onProgress: () => {
      closing ??= index.close()
    },
  })
  await expect(embedding).rejects.toThrow('the memory index was closed')
  await closing
  const reopened = indexWith('the-model')
  expect((await reopened.status()).waiting).toBeGreaterThan(0)
})

test('a provider that stops answering leaves the notes found by their words, said once', async () => {
  const failures: Error[] = []
  const index = indexWith('the-model', failures)
  const memory = index.team({ id: 'team', root })
  await memory.write('trip.md', 'We take the night train to the coast.')
  await index.embed()
  down = true
  expect((await memory.search('night train')).map((hit) => hit.key)).toEqual(['trip.md'])
  expect((await memory.search('night train')).map((hit) => hit.key)).toEqual(['trip.md'])
  expect(failures).toHaveLength(1)
  // A note written meanwhile is found by its words too; embedding it waits for the provider.
  await memory.write('car.md', 'The tyres were changed in March.')
  expect((await memory.search('tyres')).map((hit) => hit.key)).toEqual(['car.md'])
  await expect(index.embed()).rejects.toThrow()
})

test('a closed index refuses what is asked after, and lets what was asked before end', async () => {
  const index = indexWith('the-model')
  const memory = index.team({ id: 'team', root })
  await memory.write('trip.md', 'We take the night train to the coast.')
  const searching = memory.search('night train')
  const closing = index.close()
  expect((await searching).map((hit) => hit.key)).toEqual(['trip.md'])
  await closing
  await expect(memory.search('night train')).rejects.toThrow('the memory index was closed')
})
