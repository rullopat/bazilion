// The command line 1.0 keeps: a flag a command does not take is refused, what deletes for good
// asks first, and the commands renamed before the freeze do what their names say.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { runCli } from './helpers.ts'
import { startTestServer, type TestServer } from './server-fixture.ts'

let server: TestServer
let scratch: string
beforeAll(async () => {
  server = await startTestServer()
  scratch = mkdtempSync(join(tmpdir(), 'bazilion-command-line-'))
})
afterAll(async () => {
  await server.stop()
  rmSync(scratch, { recursive: true, force: true })
})
beforeEach(() => server.reset())

/** The CLI with something on its standard input, as a script or a pipe gives it. */
const piped = (args: string[], input: string) =>
  runCli(args, server.home, { BAZILION_SERVER: server.url, BAZILION_TOKEN: server.token }, input)

test('a flag the command does not take is refused, with exit status 2', async () => {
  const typo = await server.cli(['schedule', 'add', 'x', '--message', 'm', '--no-notfy'])
  expect(typo.exitCode).toBe(2)
  expect(typo.stderr).toContain('bazilion schedule add has no --no-notfy flag')
  // `agent list` has no --json: it used to print its table.
  const json = await server.cli(['agent', 'list', '--json'])
  expect(json.exitCode).toBe(2)
  expect(json.stdout).toBe('')
  // An unknown command and a missing argument are mistakes of the command line too.
  expect((await server.cli(['agent', 'nonsense'])).exitCode).toBe(2)
  expect((await server.cli(['agent', 'show'])).exitCode).toBe(2)
  // What the command does take passes: a negated switch, an alias.
  expect((await server.cli(['team', 'add', 'quiet', '--no-about-you'])).exitCode).toBe(0)
  expect((await server.cli(['agent', 'list', '-l'])).exitCode).toBe(0)
  // A word that starts with `-` is taken for a flag; after `--` it is taken as it is.
  expect((await server.cli(['memory', 'write', 'default', 'n.md', '-dash'])).exitCode).toBe(2)
  expect((await server.cli(['memory', 'write', 'default', 'n.md', '--', '-dash'])).exitCode).toBe(0)
  expect((await server.cli(['memory', 'show', 'default', 'n.md'])).stdout).toContain('-dash')
})

test('a delete asks a terminal only: without one it needs --yes, and reads no answer', async () => {
  await server.cli(['memory', 'write', 'default', 'a.md', 'one'])
  // A "y" on a pipe is not an answer: a pipe that never closes would leave it waiting.
  for (const input of ['', 'y\n']) {
    const refused = await piped(['memory', 'rm', 'default', 'a.md'], input)
    expect(refused.exitCode).toBe(2)
    expect(refused.stderr).toContain('pass --yes')
  }
  expect((await server.cli(['memory', 'show', 'default', 'a.md'])).stdout).toContain('one')
  expect((await server.cli(['memory', 'rm', 'default', 'a.md', '--yes'])).exitCode).toBe(0)
  expect((await server.cli(['memory', 'show', 'default', 'a.md'])).exitCode).not.toBe(0)
})

test('words beyond the arguments, and a flag without its value, are refused', async () => {
  const words = await server.cli(['memory', 'write', 'default', 'k.md', 'We', 'launch'])
  expect(words.exitCode).toBe(2)
  expect(words.stderr).toContain('put text with spaces in quotes')
  expect((await server.cli(['memory', 'show', 'default', 'k.md'])).exitCode).not.toBe(0)
  // `--token --disabled` once stored "--disabled" as the token.
  const value = await server.cli([
    'mcp',
    'add',
    'docs',
    '--transport',
    'http',
    '--url',
    'https://mcp.example.com/mcp',
    '--token',
    '--disabled',
  ])
  expect(value.exitCode).toBe(2)
  expect(value.stderr).toContain('--token needs a value')
  expect((await server.cli(['mcp', 'show', 'docs'])).exitCode).not.toBe(0)
  expect((await server.cli(['agent', 'list', '--team'])).exitCode).toBe(2)
  // A negative number is a word: after `--`, or as a flag's value.
  const negative = await server.cli(['config', 'set', 'BAZILION_TELEGRAM_CHAT_ID', '-100123'])
  expect(negative.stderr).toContain('put `--` before a word that starts with -')
  // The commands that take a list take every word of it.
  expect((await server.cli(['team', 'order', 'default'])).exitCode).toBe(0)
})

test("an Agent template's files are shown, set and set from a file", async () => {
  await server.cli(['agent-template', 'create', 'writer', '--model', 'lmstudio:test-model'])
  const soul = await server.cli(['agent-template', 'file', 'show', 'writer'])
  expect(soul.exitCode, soul.stderr).toBe(0)
  expect(soul.stdout.length).toBeGreaterThan(0)
  const set = await server.cli([
    'agent-template',
    'file',
    'set',
    'writer',
    'IDENTITY.md',
    '--text',
    '# Writer\n',
  ])
  expect(set.exitCode, set.stderr).toBe(0)
  expect(
    (await server.cli(['agent-template', 'file', 'show', 'writer', 'IDENTITY.md'])).stdout,
  ).toBe('# Writer\n')
  const path = join(scratch, 'SOUL.md')
  writeFileSync(path, 'You write plainly.\n')
  expect(
    (await server.cli(['agent-template', 'file', 'set', 'writer', 'SOUL.md', '--file', path]))
      .exitCode,
  ).toBe(0)
  expect((await server.cli(['agent-template', 'file', 'show', 'writer'])).stdout).toBe(
    'You write plainly.\n',
  )
  const other = await server.cli(['agent-template', 'file', 'show', 'writer', 'NOTES.md'])
  expect(other.exitCode).toBe(2)
  // Its settings change with `edit`, as an Agent's do.
  expect(
    (await server.cli(['agent-template', 'edit', 'writer', '--name', 'Writer'])).exitCode,
  ).toBe(0)
  expect((await server.cli(['agent-template', 'show', 'writer'])).stdout).toContain('Writer')
})

test('an MCP server takes each argument as it is, a value asked for, and is found by its name', async () => {
  const added = await piped(
    [
      'mcp',
      'add',
      'files',
      '--command',
      'npx',
      '--arg',
      '-y',
      '--arg',
      '/a folder/with spaces',
      '--env',
      'FILES_TOKEN',
      '--disabled',
    ],
    'tok-SECRET\n',
  )
  expect(added.exitCode, added.stderr).toBe(0)
  expect(added.stdout).not.toContain('tok-SECRET')
  const shown = JSON.parse((await server.cli(['mcp', 'show', 'files', '--json'])).stdout)
  expect(shown.args).toEqual(['-y', '/a folder/with spaces'])
  expect(shown.envNames).toEqual(['FILES_TOKEN'])
  const text = await server.cli(['mcp', 'show', 'files'])
  expect(text.stdout).toContain('command:    npx -y /a folder/with spaces')
  expect((await server.cli(['mcp', 'rm', 'files', '--yes'])).exitCode).toBe(0)
  expect((await server.cli(['mcp', 'show', 'files'])).exitCode).not.toBe(0)
})

test('login asks for the token, and logout forgets the remote', async () => {
  const before = readFileSync(join(server.home, 'auth.json'), 'utf8')
  const login = await piped(
    ['login', '--server', 'http://127.0.0.1:9', '--skip-verify'],
    'a-device-token\n',
  )
  expect(login.exitCode, login.stderr).toBe(0)
  expect(JSON.parse(readFileSync(join(server.home, 'auth.json'), 'utf8')).remote).toEqual({
    server: 'http://127.0.0.1:9',
    token: 'a-device-token',
  })
  expect((await server.cli(['logout'])).stdout).toContain('forgot the remote')
  expect(readFileSync(join(server.home, 'auth.json'), 'utf8')).toBe(before)
})

test('update --json answers only with --check', async () => {
  const result = await server.cli(['update', '--json'])
  expect(result.exitCode).toBe(2)
  expect(result.stderr).toContain('--json goes with --check')
})
