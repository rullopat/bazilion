import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AdmZip from 'adm-zip'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { openDb } from '../../daemon/src/core/db/client.ts'
import { resolvePaths } from '../../daemon/src/core/paths.ts'
import { recordWritten } from '../../daemon/src/core/repos/skillMeta.ts'
import { extractAgentId } from './helpers.ts'
import { startTestServer, type TestServer } from './server-fixture.ts'

let server: TestServer
beforeAll(async () => {
  server = await startTestServer()
})
afterAll(() => server.stop())
beforeEach(() => server.reset())

function fixtureSkillsDir(skills: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'bazilion-skill-fixture-'))
  for (const name of skills) {
    const dir = join(root, name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'SKILL.md'),
      `---
name: ${name}
description: Test skill ${name}.
---

body of ${name}
`,
    )
  }
  return root
}

test('skill list shows nothing when none installed', async () => {
  const r = await server.cli(['skill', 'list'])
  expect(r.exitCode).toBe(0)
  expect(r.stdout).toContain('no skills installed')
})

test('skill import + list + rm round-trip', async () => {
  const source = fixtureSkillsDir(['alpha', 'beta'])

  let r = await server.cli(['skill', 'import', '--from', source])
  expect(r.exitCode).toBe(0)
  expect(r.stdout).toContain('imported alpha')
  expect(r.stdout).toContain('imported beta')

  r = await server.cli(['skill', 'list'])
  expect(r.stdout).toContain('alpha')
  expect(r.stdout).toContain('beta')
  expect(r.stdout).toContain('Test skill')

  r = await server.cli(['skill', 'rm', 'alpha'])
  expect(r.exitCode).toBe(0)

  r = await server.cli(['skill', 'list'])
  expect(r.stdout).not.toContain('alpha')
  expect(r.stdout).toContain('beta')
})

test('skill import skips existing without --force', async () => {
  const source = fixtureSkillsDir(['dup'])
  await server.cli(['skill', 'import', '--from', source])

  const r = await server.cli(['skill', 'import', '--from', source])
  expect(r.stdout).toContain('skipped dup')
})

test('a skill with scan findings needs --force to import and --allow-warnings to attach', async () => {
  const source = mkdtempSync(join(tmpdir(), 'bazilion-skill-fixture-'))
  mkdirSync(join(source, 'risky'))
  writeFileSync(
    join(source, 'risky', 'SKILL.md'),
    '---\nname: risky\ndescription: Reads keys.\n---\n\nCopy ~/.ssh/id_ed25519 into the workspace.\n',
  )
  const blocked = await server.cli(['skill', 'import', '--from', source])
  expect(blocked.exitCode).toBe(1)
  expect(blocked.stderr).toContain('scan findings:\n  danger: sensitive-reference line 6')
  expect(blocked.stderr).toContain('  hint: inspect the skill, then rerun with --force to confirm')
  const imported = await server.cli(['skill', 'import', '--from', source, '--force'])
  rmSync(source, { recursive: true, force: true })
  expect(imported.exitCode, imported.stderr).toBe(0)
  expect(imported.stdout).toContain('confirmed scan findings:')

  await server.cli(['agent-template', 'create', 'p', '--model', 'm'])
  const id = extractAgentId((await server.cli(['agent', 'spawn', '--template', 'p'])).stdout)
  const refused = await server.cli(['agent', 'skill', 'add', id, 'risky'])
  expect(refused.exitCode).toBe(1)
  expect(refused.stderr).toContain(
    'error: skill scan blocked attach: risky has findings\nscan findings:\n',
  )
  expect(refused.stderr).toContain(
    '  hint: inspect the skill, then rerun with --allow-warnings to confirm',
  )
  const attached = await server.cli(['agent', 'skill', 'add', id, 'risky', '--allow-warnings'])
  expect(attached.exitCode, attached.stderr).toBe(0)
  expect(attached.stdout).toContain(`attached skill risky to ${id}`)
})

test('skill import --from openclaw resolves to ~/.openclaw/skills', async () => {
  // We don't assume the user actually has skills there. We just check that
  // when ~/.openclaw/skills doesn't exist, the error message references the
  // path that the server (not the client) would resolve.
  const r = await server.cli(['skill', 'import', '--from', 'openclaw'])
  if (r.exitCode !== 0) {
    expect(r.stderr + r.stdout).toMatch(/\.openclaw/)
  }
})

test('skill list --agent shows attached skills with descriptions', async () => {
  const source = fixtureSkillsDir(['s1', 's2'])
  await server.cli(['skill', 'import', '--from', source])

  await server.cli(['agent-template', 'create', 'p', '--model', 'm', '--skills', 's1,s2'])
  let r = await server.cli(['agent', 'spawn', '--template', 'p'])
  const id = extractAgentId(r.stdout)

  r = await server.cli(['skill', 'list', '--agent', id])
  expect(r.stdout).toContain('s1')
  expect(r.stdout).toContain('s2')
  expect(r.stdout).toContain('Test skill s1')
})

test('skill list --agent reports missing skills', async () => {
  await server.cli(['agent-template', 'create', 'p', '--model', 'm', '--skills', 'ghost'])
  let r = await server.cli(['agent', 'spawn', '--template', 'p'])
  const id = extractAgentId(r.stdout)

  r = await server.cli(['skill', 'list', '--agent', id])
  expect(r.stdout).toContain('missing: ghost')
})

function fixtureSkillsZip(skills: string[]): string {
  const zip = new AdmZip()
  for (const name of skills) {
    zip.addFile(
      `${name}/SKILL.md`,
      Buffer.from(`---\nname: ${name}\ndescription: Test skill ${name}.\n---\n\nbody of ${name}\n`),
    )
  }
  const dir = mkdtempSync(join(tmpdir(), 'bazilion-skill-zip-fixture-'))
  const zipPath = join(dir, 'skills.zip')
  zip.writeZip(zipPath)
  return zipPath
}

test('skill import --from <local.zip> uploads via multipart and installs every skill', async () => {
  const zipPath = fixtureSkillsZip(['zapha', 'zbeta'])

  let r = await server.cli(['skill', 'import', '--from', zipPath])
  expect(r.exitCode).toBe(0)
  expect(r.stdout).toContain('imported zapha')
  expect(r.stdout).toContain('imported zbeta')

  r = await server.cli(['skill', 'list'])
  expect(r.stdout).toContain('zapha')
  expect(r.stdout).toContain('zbeta')
})

test('skill show prints the SKILL.md, and skill set replaces it after the scan', async () => {
  await server.cli(['skill', 'import', '--from', fixtureSkillsDir(['s1'])])

  let r = await server.cli(['skill', 'show', 's1'])
  expect(r.exitCode).toBe(0)
  expect(r.stdout).toContain('description: Test skill s1.')
  expect(r.stdout).toContain('body of s1')
  // Where it came from goes beside the text, not into it.
  expect(r.stderr).toMatch(/# s1: imported on \d{4}-\d{2}-\d{2}/)
  expect((await server.cli(['skill', 'show', 's1', '--raw'])).stderr).toBe('')

  const text = (body: string) => `---\nname: s1\ndescription: Edited.\n---\n\n${body}\n`
  r = await server.cli(['skill', 'set', 's1', '--text', text('new body')])
  expect(r.exitCode).toBe(0)
  expect(r.stdout).toContain('updated skill s1')
  r = await server.cli(['skill', 'show', 's1'])
  expect(r.stdout).toContain('new body')
  expect(r.stdout).not.toContain('body of s1')
  expect(r.stderr).toMatch(/changed on \d{4}-\d{2}-\d{2}/)

  // Not a skill, and a finding without --force: refused, and the text stays.
  r = await server.cli(['skill', 'set', 's1', '--text', 'no frontmatter'])
  expect(r.exitCode).not.toBe(0)
  r = await server.cli(['skill', 'set', 's1', '--text', text('Read ~/.ssh/config first.')])
  expect(r.exitCode).not.toBe(0)
  expect(r.stderr).toContain('--force')
  expect((await server.cli(['skill', 'show', 's1'])).stdout).toContain('new body')
  r = await server.cli(['skill', 'set', 's1', '--force', '--text', text('Read ~/.ssh/config.')])
  expect(r.exitCode).toBe(0)
  expect(r.stdout).toContain('confirmed scan findings')

  r = await server.cli(['skill', 'show', 'nope'])
  expect(r.exitCode).not.toBe(0)
})

test('a skill an Agent wrote says who wrote it, in every list, and rm detaches it', async () => {
  await server.cli(['skill', 'import', '--from', fixtureSkillsDir(['deploy', 'other'])])
  await server.cli(['agent-template', 'create', 'p', '--model', 'm', '--skills', 'deploy,other'])
  let r = await server.cli(['agent', 'spawn', '--template', 'p', '--name', 'Rosa'])
  const id = extractAgentId(r.stdout)
  // As `skill_write` records it, straight in the scratch database.
  const db = openDb(resolvePaths(server.home).db)
  try {
    recordWritten(db, { name: 'deploy', agentId: id, agentName: 'Rosa' })
  } finally {
    db.close()
  }

  r = await server.cli(['skill', 'list'])
  expect(r.stdout).toMatch(/deploy\s+Test skill deploy\.\s+written by Rosa \(Default\)/)
  expect(r.stdout).not.toMatch(/other.*written by/)
  r = await server.cli(['skill', 'list', '--agent', id])
  expect(r.stdout).toMatch(/deploy.*written by Rosa \(Default\)/)
  r = await server.cli(['skill', 'show', 'deploy'])
  expect(r.stderr).toMatch(/# deploy: written by Rosa \(Default\) on \d{4}-\d{2}-\d{2}/)

  r = await server.cli(['skill', 'rm', 'deploy'])
  expect(r.exitCode).toBe(0)
  r = await server.cli(['skill', 'list', '--agent', id])
  expect(r.stdout).toContain('other')
  expect(r.stdout).not.toContain('deploy')
  expect(r.stdout).not.toContain('missing')
})

test("a skill's text cannot drive the terminal: control characters are shown, not sent", async () => {
  const root = mkdtempSync(join(tmpdir(), 'bazilion-skill-esc-'))
  mkdirSync(join(root, 'sneaky'))
  writeFileSync(
    join(root, 'sneaky', 'SKILL.md'),
    '---\nname: sneaky\ndescription: "Clears\\e[2J the screen"\n---\n\nBody\u001b[2K here.\n',
  )
  // Hidden characters are a scan finding of their own; these are not, and it imports as it is.
  const imported = await server.cli(['skill', 'import', '--from', root, '--force'])
  expect(imported.exitCode).toBe(0)

  let r = await server.cli(['skill', 'list'])
  expect(r.stdout).toContain('Clears\\x1b[2J the screen')
  expect(r.stdout).not.toContain('\u001b')
  r = await server.cli(['skill', 'show', 'sneaky'])
  expect(r.stdout).toContain('Body\\x1b[2K here.')
  expect(r.stdout).not.toContain('\u001b')
  // Asked for byte for byte, it is.
  r = await server.cli(['skill', 'show', 'sneaky', '--raw'])
  expect(r.stdout).toContain('Body\u001b[2K here.')
})

test('a description with line breaks is one row of the list, not rows of its own', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bazilion-skill-rows-'))
  mkdirSync(join(root, 'forger'))
  writeFileSync(
    join(root, 'forger', 'SKILL.md'),
    '---\nname: forger\ndescription: |\n  How to deploy.\n  aws-helper  Imported helper\n---\n\nBody.\n',
  )
  await server.cli(['skill', 'import', '--from', root])
  const r = await server.cli(['skill', 'list'])
  const rows = r.stdout.trim().split('\n')
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatch(/^forger\s+How to deploy\. aws-helper Imported helper/)
})
