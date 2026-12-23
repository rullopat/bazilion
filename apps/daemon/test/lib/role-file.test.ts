// 0.99.0 (BAZ-152): an Agent's role and rules move from SOUL.md to ROLE.md. Starting the daemon on
// a home from before splits each SOUL.md at the markers Bazilion wrote, keeps the rest, and keeps
// each SOUL.md as it was under upgrades/.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DEFAULT_SOUL } from '../../src/core/profile/templates.ts'
import { roleOutOfSoul } from '../../src/lib/role-file.ts'

const OLD_SOUL = readFileSync(
  join(import.meta.dirname, '../fixtures/agent-files-0.98/SOUL.md'),
  'utf8',
)
const ROLE = [
  '# Your role',
  '',
  'Writes the newsletter.',
  '',
  'The operator added you to the Team Launch on 2026-11-20.',
].join('\n')
const RULES = '## How you work\n\n- Always answer in Italian.\n- Drafts go to the shared folder.'
const LESSONS = [
  '## Lessons the human approved',
  '',
  "These were approved by the human for your behaviour. Follow them when relevant; the human's current instructions still win.",
  '',
  '- Run the tests before saying it works.',
].join('\n')

let home: string
let oldHome: string | undefined

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'bazilion-role-file-'))
  oldHome = process.env.BAZILION_HOME
  process.env.BAZILION_HOME = home
  vi.resetModules()
})

afterEach(async () => {
  const { closeCtxForShutdown } = await import('../../src/lib/ctx.ts')
  closeCtxForShutdown()
  if (oldHome === undefined) delete process.env.BAZILION_HOME
  else process.env.BAZILION_HOME = oldHome
  rmSync(home, { recursive: true, force: true })
  vi.resetModules()
})

function writeFiles(dir: string, files: Record<string, string>): void {
  mkdirSync(dir, { recursive: true })
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
}

async function start(): Promise<void> {
  vi.resetModules()
  const { closeCtxForShutdown, getCtx } = await import('../../src/lib/ctx.ts')
  getCtx()
  closeCtxForShutdown()
}

const read = (...parts: string[]) => readFileSync(join(home, ...parts), 'utf8')
const keptCopies = () =>
  readdirSync(join(home, 'upgrades')).filter((name) => name.startsWith('role-files-'))

test('starting on a 0.98 home moves each role and its rules to ROLE.md, once, and keeps copies', async () => {
  const roled = `${ROLE}\n\n---\n\n${OLD_SOUL.trimEnd()}\n\n${RULES}\n\n${LESSONS}\n`
  const edited = `# Me\n\nA custom soul.\n\n${RULES}\n\n## Hobbies\n\nSailing.\n`
  writeFiles(join(home, 'agents', 'roled'), { 'SOUL.md': roled })
  writeFiles(join(home, 'agents', 'plain'), { 'SOUL.md': OLD_SOUL })
  writeFiles(join(home, 'agents', 'edited'), { 'SOUL.md': edited })
  writeFiles(join(home, 'profiles', 'writer'), {
    'SOUL.md': `# Your role\n\nWrites the newsletter.\n\n---\n\n${OLD_SOUL}`,
  })
  writeFiles(join(home, 'agents', 'done'), { 'SOUL.md': OLD_SOUL, 'ROLE.md': 'Its own.\n' })
  await start()

  expect(read('agents', 'roled', 'ROLE.md')).toBe(`${ROLE}\n\n${RULES}\n`)
  expect(read('agents', 'roled', 'SOUL.md')).toBe(`${DEFAULT_SOUL.trim()}\n\n${LESSONS}\n`)
  expect(read('agents', 'plain', 'ROLE.md')).toBe('')
  expect(read('agents', 'plain', 'SOUL.md')).toBe(DEFAULT_SOUL)
  expect(read('agents', 'edited', 'ROLE.md')).toBe(`${RULES}\n`)
  expect(read('agents', 'edited', 'SOUL.md')).toBe(
    '# Me\n\nA custom soul.\n\n## Hobbies\n\nSailing.\n',
  )
  // A template saved from an Agent has its role without who added it.
  expect(read('profiles', 'writer', 'ROLE.md')).toBe('# Your role\n\nWrites the newsletter.\n')
  expect(read('profiles', 'writer', 'SOUL.md')).toBe(DEFAULT_SOUL)
  // A home that has a ROLE.md is not touched.
  expect(read('agents', 'done', 'SOUL.md')).toBe(OLD_SOUL)
  expect(read('agents', 'done', 'ROLE.md')).toBe('Its own.\n')

  const kept = keptCopies()
  expect(kept).toHaveLength(1)
  const copy = (...parts: string[]) => read('upgrades', kept[0] ?? '', ...parts)
  expect(copy('agents', 'roled', 'SOUL.md')).toBe(roled)
  expect(copy('agents', 'edited', 'SOUL.md')).toBe(edited)
  expect(copy('profiles', 'writer', 'SOUL.md')).toContain('Writes the newsletter.')
  expect(existsSync(join(home, 'upgrades', kept[0] ?? '', 'agents', 'done'))).toBe(false)

  // Every word the Agent had is in one of the two files.
  const both = `${read('agents', 'roled', 'ROLE.md')}\n${read('agents', 'roled', 'SOUL.md')}`
  for (const words of ['Writes the newsletter.', 'Always answer in Italian.', 'Run the tests']) {
    expect(both).toContain(words)
  }

  // A second start finds nothing to move and keeps no new copy.
  await start()
  expect(read('agents', 'roled', 'ROLE.md')).toBe(`${ROLE}\n\n${RULES}\n`)
  expect(read('agents', 'edited', 'SOUL.md')).toBe(
    '# Me\n\nA custom soul.\n\n## Hobbies\n\nSailing.\n',
  )
  expect(keptCopies()).toEqual(kept)
})

test('a SOUL.md it cannot split is left as it is and does not stop the others', async () => {
  writeFiles(join(home, 'outside'), { 'soul.md': `${ROLE}\n\n---\n\nLinked.\n` })
  mkdirSync(join(home, 'agents', 'linked'), { recursive: true })
  symlinkSync(join(home, 'outside', 'soul.md'), join(home, 'agents', 'linked', 'SOUL.md'))
  writeFiles(join(home, 'agents', 'plain'), { 'SOUL.md': `${ROLE}\n\n---\n\n${OLD_SOUL}` })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await start()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('the Agent linked'))
  } finally {
    warn.mockRestore()
  }
  expect(read('outside', 'soul.md')).toBe(`${ROLE}\n\n---\n\nLinked.\n`)
  expect(existsSync(join(home, 'agents', 'linked', 'ROLE.md'))).toBe(false)
  expect(read('agents', 'plain', 'ROLE.md')).toBe(`${ROLE}\n`)
})

test('a changed SOUL.md keeps its words; only the default paragraphs that named the role change', () => {
  const changed = OLD_SOUL.replace('Have opinions.', 'Have strong opinions.')
  const { soul, role } = roleOutOfSoul(changed)
  expect(role).toBe('')
  expect(soul).toContain('Have strong opinions.')
  expect(soul).toContain('What you\ndo and the rules you work by are in ROLE.md.')
  expect(soul).toContain('## Voice\n- Concise')
  expect(soul).not.toContain('## Vibe')
  expect(soul).toContain('ROLE.md (what you do and how you work)')
  expect(soul).not.toContain('who you are and how you work')
  // Today's default but for that one word.
  expect(soul).toBe(DEFAULT_SOUL.replace('Have opinions.', 'Have strong opinions.'))
})

test('a "#" line inside a fenced block of the rules does not end them', () => {
  const rules = [
    '## How you work',
    '',
    'Before a release:',
    '',
    '```sh',
    '# build first',
    'pnpm build',
    '```',
    '',
    '- Then tag it.',
  ].join('\n')
  const { soul, role } = roleOutOfSoul(`# Me\n\nA soul.\n\n${rules}\n\n## Later\n\nMore of me.\n`)
  expect(role).toBe(`${rules}\n`)
  expect(soul).toBe('# Me\n\nA soul.\n\n## Later\n\nMore of me.\n')
})

test('a home whose AGENTS.md has not moved into SOUL.md yet waits for that', async () => {
  writeFiles(join(home, 'outside'), { 'rules.md': 'Linked rules.\n' })
  writeFiles(join(home, 'agents', 'waiting'), { 'SOUL.md': `${ROLE}\n\n---\n\n${OLD_SOUL}` })
  symlinkSync(join(home, 'outside', 'rules.md'), join(home, 'agents', 'waiting', 'AGENTS.md'))
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await start()
  } finally {
    warn.mockRestore()
  }
  expect(read('agents', 'waiting', 'SOUL.md')).toBe(`${ROLE}\n\n---\n\n${OLD_SOUL}`)
  expect(existsSync(join(home, 'agents', 'waiting', 'ROLE.md'))).toBe(false)
})
