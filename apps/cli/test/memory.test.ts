import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { startTestServer, type TestServer } from './server-fixture.ts'

// The fixture seeds a `default` team on every reset — that's our scope.
const GROUP = 'default'

let server: TestServer
beforeAll(async () => {
  server = await startTestServer()
})
afterAll(() => server.stop())
beforeEach(() => server.reset())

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

test('memory status says how notes are found and what the search waits for', async () => {
  await server.cli(['memory', 'write', GROUP, 'one.md', 'one'])
  const r = await server.cli(['memory', 'status'])
  expect(r.exitCode, r.stderr).toBe(0)
  // The tests' daemons search by keywords and download nothing.
  expect(r.stdout).toContain('Notes are found by their words.')
  expect(r.stdout).toContain('Embedding model (EmbeddingGemma 300M): not needed')
  expect(r.stdout).toMatch(/\d+ notes?/)
})

test('memory remove-models removes, when asked, the models the search does not use', async () => {
  let r = await server.cli(['memory', 'remove-models', '--yes'])
  expect(r.exitCode, r.stderr).toBe(0)
  expect(r.stdout).toContain('every model here is in use')

  // A model kept from a search chosen before (by meaning, then by their words from the CLI's
  // environment): here, and not in use.
  const models = join(server.home, 'models')
  mkdirSync(models, { recursive: true })
  const file = join(models, 'embeddinggemma-300M-Q8_0.gguf')
  writeFileSync(file, Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(1024)]))
  r = await server.cli(['memory', 'status'])
  expect(r.stdout).toContain('Embedding model (EmbeddingGemma 300M): here (1.0 KiB) but not in use')

  r = await server.cli(['memory', 'remove-models', '--yes'])
  expect(r.exitCode, r.stderr).toBe(0)
  expect(existsSync(file)).toBe(false)
  expect(r.stdout).toContain('Embedding model (EmbeddingGemma 300M): not needed')
})
