import { existsSync, lstatSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { startTestServer, type TestServer } from './server-fixture.ts'

let server: TestServer
beforeAll(async () => {
  server = await startTestServer()
})
afterAll(() => server.stop())
beforeEach(() => server.reset())

test('team add + list + rm (slug-only, real dir under teams/)', async () => {
  let r = await server.cli(['team', 'add', 'shared1'])
  expect(r.exitCode).toBe(0)
  expect(r.stdout).toContain('registered team shared1')

  // Real dir created at ~/.bazilion/teams/shared1/
  const slot = join(server.home, 'teams', 'shared1')
  expect(existsSync(slot)).toBe(true)
  expect(lstatSync(slot).isSymbolicLink()).toBe(false)
  const memory = join(server.home, 'memory', 'shared1')
  expect(existsSync(memory)).toBe(true)

  r = await server.cli(['team', 'list'])
  expect(r.stdout).toContain('shared1')
  expect(r.stdout).toContain(slot)

  r = await server.cli(['team', 'rm', 'shared1', '--yes'])
  expect(r.exitCode).toBe(0)
  // Its memory goes with it.
  expect(existsSync(memory)).toBe(false)

  r = await server.cli(['team', 'list'])
  // Auto-seeded 'default' team from the fixture stays; only the removed one is gone.
  expect(r.stdout).not.toContain('shared1')
  expect(r.stdout).toContain('default')
})

test('team rm deletes a Team that has Agents only with --with-agents, and then all of them', async () => {
  expect(
    (await server.cli(['agent-template', 'create', 'p', '--model', 'anthropic:claude-opus-4-6']))
      .exitCode,
  ).toBe(0)
  await server.cli(['team', 'add', 'launch', '--name', 'Launch'])
  await server.cli(['team', 'add', 'other'])
  const ids: string[] = []
  for (const [name, team] of [
    ['Mira', 'launch'],
    ['Dev', 'launch'],
    ['Quill', 'launch'],
    ['Otto', 'other'],
  ]) {
    const spawned = await server.cli([
      'agent',
      'spawn',
      '--template',
      'p',
      '--name',
      name ?? '',
      '--team',
      team ?? '',
    ])
    expect(spawned.exitCode, spawned.stderr).toBe(0)
    ids.push(/[0-9a-f]{8}-[0-9a-f-]{27}/.exec(spawned.stdout)?.[0] ?? '')
  }
  const [mira, dev, quill, otto] = ids as [string, string, string, string]
  // An archived Agent is the Team's too.
  expect((await server.cli(['agent', 'archive', quill])).exitCode).toBe(0)
  const folders = [mira, dev, quill].map((id) => join(server.home, 'agents', id))
  for (const folder of folders) expect(existsSync(folder)).toBe(true)

  // Without the flag nothing goes, and the refusal says who is in it and how to go on.
  let r = await server.cli(['team', 'rm', 'launch', '--yes'])
  expect(r.exitCode).toBe(2)
  expect(r.stderr).toContain(
    'Team launch still has 3 Agents: Mira, Dev, Quill. To delete them with the Team: bazilion team rm launch --with-agents',
  )
  expect((await server.cli(['team', 'list'])).stdout).toContain('launch')
  for (const folder of folders) expect(existsSync(folder)).toBe(true)

  // It asks first, and there is no terminal here to ask.
  r = await server.cli(['team', 'rm', 'launch', '--with-agents'])
  expect(r.exitCode).toBe(2)
  expect(r.stderr).toContain('pass --yes')
  for (const folder of folders) expect(existsSync(folder)).toBe(true)

  r = await server.cli(['team', 'rm', 'launch', '--with-agents', '--yes'])
  expect(r.exitCode, r.stderr).toBe(0)
  expect(r.stdout).toContain('removed team launch and its 3 Agents')
  expect((await server.cli(['team', 'list'])).stdout).not.toContain('launch')
  for (const folder of folders) expect(existsSync(folder)).toBe(false)
  expect(existsSync(join(server.home, 'teams', 'launch'))).toBe(false)
  expect(existsSync(join(server.home, 'memory', 'launch'))).toBe(false)
  // The other Team and its Agent are as they were.
  const left = await server.cli(['agent', 'list', '--all'])
  expect(left.stdout).toContain('Otto')
  for (const name of ['Mira', 'Dev', 'Quill']) expect(left.stdout).not.toContain(name)
  expect(existsSync(join(server.home, 'agents', otto))).toBe(true)

  // The flag on a Team without Agents changes nothing about deleting it.
  r = await server.cli(['agent', 'rm', otto, '--yes'])
  expect(r.exitCode, r.stderr).toBe(0)
  r = await server.cli(['team', 'rm', 'other', '--with-agents', '--yes'])
  expect(r.exitCode, r.stderr).toBe(0)
  expect(r.stdout).toContain('removed team other')
  expect(r.stdout).not.toContain('Agent')
})

test('team edit renames a Team; its slug stays, and a name another Team has is refused', async () => {
  expect((await server.cli(['team', 'add', 'launch', '--name', 'Launch'])).exitCode).toBe(0)
  let r = await server.cli(['team', 'edit', 'launch', '--name', 'Launch crew'])
  expect(r.exitCode, r.stderr).toBe(0)
  expect(r.stdout).toContain('updated team launch (Launch crew)')
  // The list says each Team's name beside its slug.
  r = await server.cli(['team', 'list'])
  expect(r.stdout).toMatch(/launch\s+Launch crew\s/)

  r = await server.cli(['team', 'edit', 'launch', '--name', 'DEFAULT'])
  expect(r.exitCode).not.toBe(0)
  expect(r.stderr).toContain('A Team is already named DEFAULT')
  r = await server.cli(['team', 'edit', 'launch'])
  expect(r.exitCode).not.toBe(0)
  expect(r.stderr).toContain('specify --name')
  r = await server.cli(['team', 'edit', 'launch', '--slug', 'other'])
  expect(r.exitCode).not.toBe(0)
  // A new Team cannot take a name another has either.
  r = await server.cli(['team', 'add', 'second', '--name', 'launch crew'])
  expect(r.exitCode).not.toBe(0)
  expect(r.stderr).toContain('A Team is already named launch crew')
})

test('team-template import says what is wrong with a malformed file, and imports nothing', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'bazilion-cli-template-'))
  const cases: Array<[string, string]> = [
    ['not json {', 'the file is not JSON'],
    [JSON.stringify({ id: 'crew', slots: [null] }), 'slot 0 must be an object'],
    [
      JSON.stringify({ id: 'crew', slots: [{ agentName: 'Lead' }] }),
      'slot 0 needs "agentTemplate"',
    ],
    [JSON.stringify({ id: 'crew', aboutYou: 7 }), '"aboutYou" must be text or null'],
    [JSON.stringify([{ id: 'crew' }]), 'the JSON is not a Team template'],
  ]
  for (const [index, [text, said]] of cases.entries()) {
    const file = join(folder, `bad-${index}.json`)
    writeFileSync(file, text)
    const r = await server.cli(['team-template', 'import', file])
    expect(r.exitCode, text).not.toBe(0)
    expect(r.stderr, text).toContain(said)
    expect(r.stderr, text).not.toContain('TypeError')
  }
  expect((await server.cli(['team-template', 'list'])).stdout).not.toContain('crew')
})

test('team-template spawn --name names the Team it makes, and only one it makes', async () => {
  await server.cli(['agent-template', 'create', 'lead', '--model', 'lmstudio:test-model'])
  const file = join(mkdtempSync(join(tmpdir(), 'bazilion-cli-template-')), 'crew.json')
  writeFileSync(
    file,
    JSON.stringify({
      id: 'crew',
      name: 'Crew',
      slots: [{ agentTemplate: 'lead', agentName: 'Lead' }],
      edges: [],
    }),
  )
  expect((await server.cli(['team-template', 'import', file])).exitCode).toBe(0)
  let r = await server.cli([
    'team-template',
    'spawn',
    'crew',
    'night-shift',
    '--name',
    'Night shift',
  ])
  expect(r.exitCode, r.stderr).toBe(0)
  expect((await server.cli(['team', 'list'])).stdout).toMatch(/night-shift\s+Night shift\s/)
  r = await server.cli(['team-template', 'spawn', 'crew', 'night-shift', '--name', 'Other'])
  expect(r.exitCode).not.toBe(0)
  expect(r.stderr).toContain('a name is given only to a Team this makes')
})

test('team add --link materializes the slot as a symlink', async () => {
  const target = mkdtempSync(join(tmpdir(), 'bazilion-cli-link-'))
  const r = await server.cli(['team', 'add', 'linked', '--link', target])
  expect(r.exitCode).toBe(0)
  const slot = join(server.home, 'teams', 'linked')
  expect(lstatSync(slot).isSymbolicLink()).toBe(true)
})

test('team add --link fails when target does not exist', async () => {
  const r = await server.cli([
    'team',
    'add',
    'ghost',
    '--link',
    '/tmp/bazilion-test-no-such-path-xyz',
  ])
  expect(r.exitCode).not.toBe(0)
  expect(r.stderr + r.stdout).toContain('does not exist')
})

test('team about-you set + show + clear round-trip', async () => {
  let r = await server.cli(['team', 'about-you', 'show', 'default'])
  expect(r.exitCode).toBe(0)
  // A Team's USER.md starts empty: the operator or its Agents write it.
  expect(r.stdout.trim()).toBe('')

  r = await server.cli(['team', 'about-you', 'set', 'default', '--text', 'call me Lena'])
  expect(r.exitCode).toBe(0)

  r = await server.cli(['team', 'about-you', 'show', 'default'])
  expect(r.stdout).toContain('call me Lena')

  r = await server.cli(['team', 'about-you', 'clear', 'default'])
  expect(r.exitCode).toBe(0)

  r = await server.cli(['team', 'about-you', 'show', 'default'])
  expect(r.stdout.trim()).toBe('')
})

test("about-you set + show + clear round-trip, apart from a Team's own notes", async () => {
  let r = await server.cli(['about-you', 'show'])
  expect(r.exitCode).toBe(0)
  expect(r.stdout.trim()).toBe('')

  r = await server.cli(['about-you', 'set', '--text', 'I am Lena'])
  expect(r.exitCode).toBe(0)
  expect(r.stdout).toContain('updated About you (9 bytes)')
  await server.cli(['team', 'about-you', 'set', 'default', '--text', 'the editor here'])

  expect((await server.cli(['about-you', 'show'])).stdout).toBe('I am Lena\n')
  expect((await server.cli(['team', 'about-you', 'show', 'default'])).stdout).toBe(
    'the editor here\n',
  )

  r = await server.cli(['about-you', 'set'])
  expect(r.exitCode).not.toBe(0)
  expect(r.stderr).toContain('--file, --from-stdin, or --text')

  expect((await server.cli(['about-you', 'clear'])).exitCode).toBe(0)
  expect((await server.cli(['about-you', 'show'])).stdout.trim()).toBe('')
  expect((await server.cli(['team', 'about-you', 'show', 'default'])).stdout).toBe(
    'the editor here\n',
  )
})

test('team about-you says whether a Team reads About you, and turns it off and on', async () => {
  let r = await server.cli(['team', 'about-you', 'read', 'default'])
  expect(r.stdout).toContain('default reads About you')
  expect((await server.cli(['team', 'list'])).stdout).not.toContain('does not read About you')

  r = await server.cli(['team', 'about-you', 'read', 'default', 'off'])
  expect(r.exitCode).toBe(0)
  expect(r.stdout).toContain('default does not read About you')
  expect((await server.cli(['team', 'about-you', 'read', 'default'])).stdout).toContain(
    'does not read',
  )
  expect((await server.cli(['team', 'list'])).stdout).toContain('(does not read About you)')

  r = await server.cli(['team', 'about-you', 'read', 'default', 'maybe'])
  expect(r.exitCode).not.toBe(0)
  expect(r.stderr).toContain('say on or off')
  r = await server.cli(['team', 'about-you', 'read', 'ghost', 'on'])
  expect(r.exitCode).not.toBe(0)

  r = await server.cli(['team', 'about-you', 'read', 'default', 'on'])
  expect(r.stdout).toContain('default reads About you')
})

test("About you and a Team's notes cannot drive the terminal; --raw prints them as they are", async () => {
  // As an Agent could write them: a control sequence in the text.
  await server.cli(['about-you', 'set', '--text', 'I am Lena.\u001b[2K'])
  await server.cli(['team', 'about-you', 'set', 'default', '--text', 'The editor.\u001b[2K'])
  for (const show of [
    ['about-you', 'show'],
    ['team', 'about-you', 'show', 'default'],
  ]) {
    const safe = await server.cli(show)
    expect(safe.stdout, show.join(' ')).toContain('\\x1b[2K')
    expect(safe.stdout, show.join(' ')).not.toContain('\u001b')
    const raw = await server.cli([...show, '--raw'])
    expect(raw.stdout, show.join(' ')).toContain('\u001b[2K')
  }
  // Byte for byte: nothing is added to what was set.
  await server.cli(['about-you', 'set', '--text', 'no newline at the end'])
  expect((await server.cli(['about-you', 'show', '--raw'])).stdout).toBe('no newline at the end')
  expect((await server.cli(['about-you', 'show'])).stdout).toBe('no newline at the end\n')
})
