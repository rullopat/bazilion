// The model files of memory search by meaning: downloaded from a stand-in for Hugging Face, gone
// on from where a download stopped, refused when what comes is not a model, removed when the
// search no longer needs them.

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { MemoryModel, MemoryModelRole } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test } from 'vitest'
import {
  downloadUrl,
  modelFile,
  modelStates,
  neededModels,
  removeUnusedModels,
  syncModels,
} from '../../src/lib/memory/models.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

/** A model file as GGUF starts one, then bytes enough to come in several pieces. */
const MODEL = Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(256 * 1024, 7)])

let env: TestEnv
let server: Server
let base: string
let ranges: (string | undefined)[]
let body: Buffer

beforeEach(async () => {
  env = makeTestEnv()
  ranges = []
  body = MODEL
  server = createServer((request, response) => {
    ranges.push(request.headers.range)
    const from = Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? '')?.[1] ?? 0)
    if (from >= body.length) {
      response.writeHead(416).end()
      return
    }
    response.writeHead(from > 0 ? 206 : 200, { 'content-length': body.length - from })
    response.end(body.subarray(from))
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterEach(async () => {
  // Nothing more is needed: a download still on its way stops.
  syncModels(env.paths, [], () => {})
  await new Promise((done) => server.close(done))
  env.cleanup()
})

const source = (role: MemoryModelRole) => `${base}/${role}.gguf`

/** The model's state once it is no longer on its way, within a bound. */
async function settled(role: MemoryModelRole): Promise<MemoryModel> {
  const until = Date.now() + 10_000
  for (;;) {
    const model = modelStates(env.paths).find((state) => state.role === role) as MemoryModel
    if (model.state !== 'waiting' && model.state !== 'downloading') return model
    if (Date.now() > until) throw new Error(`still ${model.state}`)
    await new Promise((done) => setTimeout(done, 20))
  }
}

test('each search needs its models, and a provider’s embedding model replaces the first', () => {
  expect(neededModels('keywords', false)).toEqual([])
  expect(neededModels('meaning', false)).toEqual(['embed'])
  expect(neededModels('meaning', true)).toEqual([])
  expect(neededModels('reranked', false)).toEqual(['embed', 'rerank', 'generate'])
  expect(neededModels('reranked', true)).toEqual(['rerank', 'generate'])
  expect(downloadUrl('embed')).toBe(
    'https://huggingface.co/ggml-org/embeddinggemma-300M-GGUF/resolve/main/embeddinggemma-300M-Q8_0.gguf',
  )
})

test('a needed model is downloaded; one no longer needed stays until it is removed', async () => {
  let ready = 0
  syncModels(env.paths, ['embed'], () => ready++, { source })
  expect(await settled('embed')).toMatchObject({ state: 'ready', bytes: MODEL.length })
  expect(readFileSync(modelFile(env.paths, 'embed')).equals(MODEL)).toBe(true)
  expect(existsSync(`${modelFile(env.paths, 'embed')}.part`)).toBe(false)
  expect(ready).toBe(1)
  expect(modelStates(env.paths).find((model) => model.role === 'rerank')).toMatchObject({
    state: 'absent',
    needed: false,
  })

  // Another search that does not need it (reranking turned off, a provider's model named): kept.
  syncModels(env.paths, [], () => {}, { source })
  expect(modelStates(env.paths).find((model) => model.role === 'embed')).toMatchObject({
    state: 'ready',
    needed: false,
  })
  // Until the owner removes what is not used.
  expect(removeUnusedModels(env.paths)).toEqual(['embed'])
  expect(existsSync(modelFile(env.paths, 'embed'))).toBe(false)
  expect(modelStates(env.paths).find((model) => model.role === 'embed')?.state).toBe('absent')
})

test('By their words removes every model, and a download no longer needed stops', async () => {
  syncModels(env.paths, ['embed'], () => {}, { source })
  expect(await settled('embed')).toMatchObject({ state: 'ready' })
  // A download on its way when the search no longer needs it: what came goes with it.
  mkdirSync(env.paths.modelsDir, { recursive: true })
  writeFileSync(`${modelFile(env.paths, 'rerank')}.part`, MODEL.subarray(0, 100))
  syncModels(env.paths, [], () => {}, { removeOthers: true, source })
  expect(existsSync(modelFile(env.paths, 'embed'))).toBe(false)
  expect(existsSync(`${modelFile(env.paths, 'rerank')}.part`)).toBe(false)
})

test('a download goes on from what an earlier one left', async () => {
  const file = modelFile(env.paths, 'embed')
  syncModels(env.paths, [], () => {}, { source })
  mkdirSync(env.paths.modelsDir, { recursive: true })
  writeFileSync(`${file}.part`, MODEL.subarray(0, 1000))
  syncModels(env.paths, ['embed'], () => {}, { source })
  expect(await settled('embed')).toMatchObject({ state: 'ready' })
  expect(ranges).toEqual(['bytes=1000-'])
  expect(readFileSync(file).equals(MODEL)).toBe(true)
})

test('what is not a model file is not kept, and Try again downloads it again', async () => {
  body = Buffer.from('<html>Not found</html>')
  syncModels(env.paths, ['embed'], () => {}, { source })
  expect(await settled('embed')).toMatchObject({
    state: 'failed',
    error: 'what came is not a model file',
  })
  const file = modelFile(env.paths, 'embed')
  expect(existsSync(file) || existsSync(`${file}.part`)).toBe(false)

  body = MODEL
  syncModels(env.paths, ['embed'], () => {}, { source })
  expect(await settled('embed')).toMatchObject({ state: 'ready' })
  expect(statSync(file).size).toBe(MODEL.length)
})

test('a resumed download the source cannot go on with starts again next time', async () => {
  const file = modelFile(env.paths, 'embed')
  mkdirSync(env.paths.modelsDir, { recursive: true })
  writeFileSync(`${file}.part`, Buffer.alloc(MODEL.length + 10))
  syncModels(env.paths, ['embed'], () => {}, { source })
  expect((await settled('embed')).state).toBe('failed')
  expect(existsSync(`${file}.part`)).toBe(false)
  syncModels(env.paths, ['embed'], () => {}, { source })
  expect(await settled('embed')).toMatchObject({ state: 'ready' })
})

test('a file that cannot be written fails the download and leaves the daemon running', async () => {
  // Where the partial file goes is a folder: opening it for writing fails, as a full or
  // read-only disk does.
  mkdirSync(`${modelFile(env.paths, 'embed')}.part`, { recursive: true })
  syncModels(env.paths, ['embed'], () => {}, { source })
  const model = await settled('embed')
  expect(model.state).toBe('failed')
  expect(model.error).toMatch(/EISDIR|directory/)
  rmSync(`${modelFile(env.paths, 'embed')}.part`, { recursive: true })
})
