import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { extractAgentId } from './helpers.ts'
import { startTestServer, type TestServer } from './server-fixture.ts'

// An Agent's SOUL.md, ROLE.md and IDENTITY.md from the CLI, as the web UI's Soul and identity has
// them, and its card.

let server: TestServer
let scratch: string
beforeAll(async () => {
  server = await startTestServer()
  scratch = mkdtempSync(join(tmpdir(), 'bazilion-agent-file-'))
})
afterAll(() => {
  server.stop()
  rmSync(scratch, { recursive: true, force: true })
})

/** An editor that runs `script` on the file it is given ($1). */
function editor(name: string, script: string): string {
  const path = join(scratch, name)
  writeFileSync(path, `#!/bin/sh\n${script}\n`)
  chmodSync(path, 0o755)
  return path
}

// Not on Windows: the editor it opens is a shell script.
test.skipIf(process.platform === 'win32')(
  "an Agent's SOUL.md and IDENTITY.md are shown, set and edited, never over the Agent's own write",
  async () => {
    await server.cli(['agent-template', 'create', 'p', '--model', 'm'])
    const added = await server.cli(['agent', 'spawn', '--template', 'p', '--name', 'Ana'])
    expect(added.exitCode, added.stderr).toBe(0)
    const dir = join(server.home, 'agents', extractAgentId(added.stdout))
    const onDisk = (file: string) => readFileSync(join(dir, file), 'utf8')

    const soul = await server.cli(['agent', 'file', 'show', 'Ana'])
    expect(soul.exitCode, soul.stderr).toBe(0)
    expect(soul.stdout).toBe(onDisk('SOUL.md'))

    const identity = '- **Name:** Ana\n- **Creature:** a night owl\n- **Emoji:** 🦉\n'
    const set = await server.cli(['agent', 'file', 'set', 'Ana', 'IDENTITY.md', '--text', identity])
    expect(set.exitCode, set.stderr).toBe(0)
    expect(onDisk('IDENTITY.md')).toBe(identity)
    expect((await server.cli(['agent', 'file', 'show', 'Ana', 'IDENTITY.md'])).stdout).toBe(
      identity,
    )

    // The Agent writes these files: what it wrote cannot drive the terminal, unless asked for raw.
    writeFileSync(join(dir, 'SOUL.md'), 'Plain \u001b[31mred\u001b[0m.\n')
    expect((await server.cli(['agent', 'file', 'show', 'Ana'])).stdout).not.toContain('\u001b')
    expect((await server.cli(['agent', 'file', 'show', 'Ana', '--raw'])).stdout).toBe(
      'Plain \u001b[31mred\u001b[0m.\n',
    )

    const appends = editor('appends', `printf 'Answer in short sentences.\\n' >> "$1"`)
    const edited = await server.cli(['agent', 'file', 'edit', 'Ana'], { EDITOR: appends })
    expect(edited.exitCode, edited.stderr).toBe(0)
    expect(onDisk('SOUL.md')).toBe('Plain \u001b[31mred\u001b[0m.\nAnswer in short sentences.\n')

    // The Agent rewrites SOUL.md while the editor is open: the edit is refused, its text kept.
    const racing = editor(
      'racing',
      `printf 'Written by Ana.\\n' > '${join(dir, 'SOUL.md')}'\nprintf 'Mine.\\n' >> "$1"`,
    )
    const refused = await server.cli(['agent', 'file', 'edit', 'Ana', 'SOUL.md'], {
      EDITOR: racing,
    })
    expect(refused.exitCode).not.toBe(0)
    expect(refused.stderr).toContain('SOUL.md changed since you opened it')
    expect(onDisk('SOUL.md')).toBe('Written by Ana.\n')

    const other = await server.cli(['agent', 'file', 'show', 'Ana', 'BOOTSTRAP.md'])
    expect(other.exitCode).toBe(2)
    expect(other.stderr).toContain('Its files: SOUL.md, ROLE.md, IDENTITY.md')
  },
)

test('ROLE.md is set like the others, and the card shows what teammates and other Teams read', async () => {
  await server.cli(['agent-template', 'create', 'p', '--model', 'm'])
  const added = await server.cli(['agent', 'spawn', '--template', 'p', '--name', 'Rita'])
  expect(added.exitCode, added.stderr).toBe(0)
  const dir = join(server.home, 'agents', extractAgentId(added.stdout))
  expect(readFileSync(join(dir, 'ROLE.md'), 'utf8')).toBe('')
  const role =
    '# Your role\n\nPlans the weekly menu.\n\n## How you work\n\n- Vegetarian on Mondays.\n'
  const set = await server.cli(['agent', 'file', 'set', 'Rita', 'ROLE.md', '--text', role])
  expect(set.exitCode, set.stderr).toBe(0)
  expect(readFileSync(join(dir, 'ROLE.md'), 'utf8')).toBe(role)
  expect((await server.cli(['agent', 'file', 'show', 'Rita', 'ROLE.md'])).stdout).toBe(role)

  const card = await server.cli(['agent', 'card', 'Rita'])
  expect(card.exitCode, card.stderr).toBe(0)
  const [teammates, others] = card.stdout.split('Agents of other Teams read:')
  expect(teammates).toContain('Vegetarian on Mondays.')
  expect(others).toContain('Plans the weekly menu.')
  expect(others).not.toContain('Vegetarian')
  expect(card.stdout).not.toContain('SOUL')
})
