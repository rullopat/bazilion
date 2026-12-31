import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { startTestServer, type TestServer } from './server-fixture.ts'

// The fixture seeds a `default` team on every reset — that's our scope.
const GROUP = 'default'

/** Words that say the same thing: the stand-in embedding model gives them one place. */
const MEANS: Record<string, string> = { automobile: 'car', railway: 'train' }
const SIZE = 64

/**
 * A local model server's embeddings, as memory search asks for them; `down` makes it refuse.
 * `models` are the ones that were asked.
 */
const embeddings = { asked: 0, down: false, models: new Set<string>() }
let models: Server
let server: TestServer
beforeAll(async () => {
  models = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => {
      body += chunk
    })
    request.on('end', () => {
      if (request.url !== '/v1/embeddings' || embeddings.down) {
        response.writeHead(embeddings.down ? 503 : 404).end('{"error":"not now"}')
        return
      }
      embeddings.asked += 1
      const asked = JSON.parse(body) as { model: string; input: string[] }
      embeddings.models.add(asked.model)
      const data = asked.input.map((text, index) => {
        const embedding = new Array<number>(SIZE).fill(0)
        for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
          let place = 0
          for (const char of MEANS[word] ?? word) place = (place * 31 + char.charCodeAt(0)) % SIZE
          embedding[place] = (embedding[place] ?? 0) + 1
        }
        return { index, embedding }
      })
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ model: asked.model, data }))
    })
  })
  await new Promise<void>((done) => models.listen(0, '127.0.0.1', done))
  const { port } = models.address() as AddressInfo
  server = await startTestServer({ LMSTUDIO_URL: `http://127.0.0.1:${port}/v1` })
})
afterAll(async () => {
  await server.stop()
  await new Promise((done) => models.close(done))
})
beforeEach(() => {
  server.reset()
  embeddings.asked = 0
  embeddings.down = false
  embeddings.models.clear()
})

test('memory write + read round-trip', async () => {
  let r = await server.cli(['memory', 'write', GROUP, 'colors.md', 'My favorite color is blue.'])
  expect(r.exitCode).toBe(0)
  expect(r.stdout).toContain('wrote colors.md')

  r = await server.cli(['memory', 'show', GROUP, 'colors.md'])
  expect(r.exitCode).toBe(0)
  expect(r.stdout).toContain('My favorite color is blue')
})

test('memory search finds written entries', async () => {
  await server.cli(['memory', 'write', GROUP, 'a.md', 'I like pasta'])
  await server.cli(['memory', 'write', GROUP, 'b.md', 'I like pizza'])
  await server.cli(['memory', 'write', GROUP, 'c.md', 'I like cars'])

  const r = await server.cli(['memory', 'search', GROUP, 'pizza'])
  expect(r.exitCode).toBe(0)
  expect(r.stdout).toContain('b.md')
  expect(r.stdout).not.toContain('a.md')
})

test('memory list shows all entries', async () => {
  await server.cli(['memory', 'write', GROUP, 'one.md', 'one'])
  await server.cli(['memory', 'write', GROUP, 'two.md', 'two'])

  const r = await server.cli(['memory', 'list', GROUP])
  expect(r.stdout).toContain('one.md')
  expect(r.stdout).toContain('two.md')
})

test('memory rm deletes the entry', async () => {
  await server.cli(['memory', 'write', GROUP, 'tmp.md', 'temporary'])
  await server.cli(['memory', 'rm', GROUP, 'tmp.md', '--yes'])
  const r = await server.cli(['memory', 'show', GROUP, 'tmp.md'])
  expect(r.exitCode).not.toBe(0)
  expect(r.stderr + r.stdout).toContain('not found')
})

test('memory persists across CLI invocations under the team dir', async () => {
  await server.cli(['memory', 'write', GROUP, 'persist.md', 'survives restart'])
  // New CLI invocation = new subprocess; state lives server-side.
  const r = await server.cli(['memory', 'show', GROUP, 'persist.md'])
  expect(r.stdout).toContain('survives restart')
})

test('memory is shared across every agent in the team', async () => {
  // Spawn two agents both implicitly placed in `default`. They must see
  // the same entry — the whole point of moving memory to the team level.
  await server.cli(['agent-template', 'create', 'p', '--model', 'm'])
  await server.cli(['agent', 'spawn', '--template', 'p'])
  await server.cli(['agent', 'spawn', '--template', 'p'])

  await server.cli(['memory', 'write', GROUP, 'shared.md', 'visible to all'])
  const r = await server.cli(['memory', 'show', GROUP, 'shared.md'])
  expect(r.stdout).toContain('visible to all')
})

test('memory search keeps to notes whose front matter matches --where, and says the line', async () => {
  const note = (status: string) =>
    `---\nstatus: ${status}\npriority: ${status === 'open' ? 2 : 1}\n---\n\nRepaint the fence.`
  // After --, a note that starts with --- is the note, not a flag.
  await server.cli(['memory', 'write', GROUP, 'open.md', '--', note('open')])
  await server.cli(['memory', 'write', GROUP, 'done.md', '--', note('done')])

  let r = await server.cli(['memory', 'search', GROUP, 'fence', '--where', 'status=open'])
  expect(r.exitCode, r.stderr).toBe(0)
  expect(r.stdout).toContain('open.md:6\tRepaint the fence.')
  expect(r.stdout).not.toContain('done.md')

  // A number, which the front matter may hold as a number or as text.
  r = await server.cli(['memory', 'search', GROUP, 'fence', '--where', 'priority=2'])
  expect(r.exitCode, r.stderr).toBe(0)
  expect(r.stdout).toContain('open.md')
  expect(r.stdout).not.toContain('done.md')

  r = await server.cli([
    'memory',
    'search',
    GROUP,
    'fence',
    '--where',
    'status=open',
    '--where',
    'status=done',
  ])
  expect(r.stdout).toContain('open.md')
  expect(r.stdout).toContain('done.md')

  r = await server.cli(['memory', 'search', GROUP, 'fence', '--where', 'status'])
  expect(r.exitCode).not.toBe(0)
  expect(r.stderr + r.stdout).toContain('where must be field=value')
})

test('memory folder describes a folder, and its search hits say what it holds', async () => {
  await server.cli(['memory', 'write', GROUP, 'recipes/soup.md', 'Lentil soup with cumin.'])
  let r = await server.cli(['memory', 'folder', 'set', GROUP, 'recipes', 'Dishes we liked'])
  expect(r.exitCode, r.stderr).toBe(0)
  expect(r.stdout).toContain('recipes/\tDishes we liked')

  r = await server.cli(['memory', 'search', GROUP, 'lentil'])
  expect(r.stdout).toContain('(folder: Dishes we liked)')

  r = await server.cli(['memory', 'folder', 'list', GROUP])
  expect(r.stdout).toContain('recipes/\tDishes we liked')

  r = await server.cli(['memory', 'folder', 'remove', GROUP, 'recipes/'])
  expect(r.stdout).toContain('(no folder is described)')
  r = await server.cli(['memory', 'search', GROUP, 'lentil'])
  expect(r.stdout).not.toContain('folder:')
})

test('memory status says how notes are found and what the chosen search still needs', async () => {
  await server.cli(['memory', 'write', GROUP, 'one.md', 'one'])
  const r = await server.cli(['memory', 'status'])
  expect(r.exitCode, r.stderr).toBe(0)
  // A new home: by meaning is chosen, and no provider's embedding model is.
  expect(r.stdout).toContain('Notes are found by their words.')
  expect(r.stdout).toContain('Chosen: by meaning.')
  expect(r.stdout).toContain('Missing: an embedding model is not chosen.')
  // No connected provider says it has one: the providers that do are named.
  expect(r.stdout).toMatch(/^ {2}Providers that have one: OpenAI, .*llama-swap$/m)
  expect(r.stdout).toContain(
    'Choose one with `bazilion config set BAZILION_MEMORY_EMBEDDINGS <provider:model>`.',
  )
  expect(r.stdout).toMatch(/^1 note$/m)
  expect(embeddings.asked).toBe(0)
})

/** Waits until the daemon has embedded every note, and gives what `memory status` then says. */
async function embedded(): Promise<string> {
  let said = ''
  await vi.waitFor(
    async () => {
      said = (await server.cli(['memory', 'status'])).stdout
      expect(said).toMatch(/^\d+ notes?$/m)
    },
    { timeout: 20_000, interval: 250 },
  )
  return said
}

test('with an embedding model chosen, notes are embedded and found by what they mean', async () => {
  await server.cli(['memory', 'write', GROUP, 'car.md', 'The car needs new tyres before winter.'])
  await server.cli(['memory', 'write', GROUP, 'trip.md', 'We take the night train to the coast.'])
  let r = await server.cli(['memory', 'search', GROUP, 'automobile'])
  expect(r.stdout).not.toContain('car.md')

  r = await server.cli(['config', 'set', 'BAZILION_MEMORY_EMBEDDINGS', 'lmstudio:stand-in'])
  expect(r.exitCode, r.stderr).toBe(0)
  const said = await embedded()
  expect(said).toContain('Notes are found by meaning.')
  expect(said).toContain('Embedding model: lmstudio:stand-in')
  expect(said).not.toContain('Missing')
  r = await server.cli(['memory', 'search', GROUP, 'automobile'])
  expect(r.stdout.indexOf('car.md')).toBeGreaterThanOrEqual(0)
  expect(r.stdout.indexOf('car.md')).toBeLessThan(
    r.stdout.includes('trip.md') ? r.stdout.indexOf('trip.md') : Number.POSITIVE_INFINITY,
  )
  // A model no provider of that kind has is refused where it is set.
  r = await server.cli(['config', 'set', 'BAZILION_MEMORY_EMBEDDINGS', 'anthropic:anything'])
  expect(r.exitCode).not.toBe(0)
  expect(r.stderr).toContain('must be an embedding model as provider:model')
})

test('an embedding fallback embeds the notes too, and memory status names it', async () => {
  // A text no test before embedded: the same text keeps the vector a model made of it.
  await server.cli(['memory', 'write', GROUP, 'car.md', 'The car has a spare wheel in the boot.'])
  for (const [name, model] of [
    ['BAZILION_MEMORY_EMBEDDINGS', 'lmstudio:stand-in'],
    ['BAZILION_MEMORY_EMBEDDINGS_FALLBACK', 'lmstudio:behind'],
  ] as const) {
    const set = await server.cli(['config', 'set', name, model])
    expect(set.exitCode, set.stderr).toBe(0)
  }
  // Every note has a vector of each model before the status says nothing waits.
  const said = await embedded()
  expect(said).toContain(
    'Embedding model: lmstudio:stand-in, then lmstudio:behind when it cannot answer',
  )
  expect([...embeddings.models].sort()).toEqual(['behind', 'stand-in'])
  expect((await server.cli(['memory', 'search', GROUP, 'automobile'])).stdout).toContain('car.md')

  // What such a setting takes is said with the other settings.
  const listed = await server.cli(['config', 'list'])
  expect(listed.stdout).toMatch(
    /BAZILION_MEMORY_EMBEDDINGS_FALLBACK: a model as provider:model, of OpenAI, .*llama-swap$/m,
  )
  // A fallback is checked as the model is.
  const refused = await server.cli([
    'config',
    'set',
    'BAZILION_MEMORY_EMBEDDINGS_FALLBACK',
    'anthropic:anything',
  ])
  expect(refused.exitCode).not.toBe(0)
  expect(refused.stderr).toContain('must be an embedding model as provider:model')
})

test('an embedding run that failed is said, and memory embed tries it again', async () => {
  embeddings.down = true
  await server.cli(['config', 'set', 'BAZILION_MEMORY_EMBEDDINGS', 'lmstudio:stand-in'])
  // A text no test before embedded: the same text keeps the vector it has.
  await server.cli([
    'memory',
    'write',
    GROUP,
    'car.md',
    'The old car failed its inspection in June.',
  ])
  let said = ''
  await vi.waitFor(
    async () => {
      said = (await server.cli(['memory', 'status'])).stdout
      expect(said).toContain('Embedding failed: ')
    },
    { timeout: 20_000, interval: 250 },
  )
  expect(said).toContain('the embedding model lmstudio:stand-in answered 503')
  expect(said).toContain('1 note, 1 waiting to be embedded')
  expect(said).toContain('Try again with `bazilion memory embed`')
  // Meanwhile the note is found by its words.
  expect((await server.cli(['memory', 'search', GROUP, 'inspection'])).stdout).toContain('car.md')

  embeddings.down = false
  const r = await server.cli(['memory', 'embed'])
  expect(r.exitCode, r.stderr).toBe(0)
  said = await embedded()
  expect(said).not.toContain('Embedding failed')
  expect((await server.cli(['memory', 'search', GROUP, 'automobile'])).stdout).toContain('car.md')
})
