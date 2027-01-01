import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ContainedFileError, startFromRoots } from '../../src/runtime/safe-files.ts'
import { ContainerPaths } from '../../src/runtime/shell/container-paths.ts'
import { createSessionShellTools } from '../../src/runtime/shell/tooling.ts'
import { applyPatch, type PatchFiles } from '../../src/runtime/tools/apply-patch.ts'
import { deliverFileTool } from '../../src/runtime/tools/deliver-file.ts'
import { expectMode } from '../expect-mode.ts'
import { ownerHome } from '../fixtures/owner-home.ts'

// Not on Windows: the Docker sandbox is not offered there.
const posix = test.skipIf(process.platform === 'win32')

const containerPrefix = `bazilion-${'1'.repeat(12)}-`
const toolContext = {
  sessionManager: {
    getSessionId: () => 'test-session',
    getSessionFile: () => '/tmp/test-session.jsonl',
    getCwd: () => '/workspace',
  },
} as never

let root: string
let workspace: string
let inputs: string
let memory: string
let outside: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'bazilion-file-tools-')))
  workspace = join(root, 'team')
  inputs = join(root, 'agent', 'uploads')
  memory = join(root, 'memory', 'team')
  outside = join(root, 'outside')
  for (const dir of [workspace, memory, inputs, outside]) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(join(workspace, 'notes.txt'), 'first line\nsecond line\n')
  writeFileSync(join(memory, 'fact.md'), 'a fact\n')
  writeFileSync(join(inputs, 'upload.csv'), 'a,b\n')
  writeFileSync(join(outside, 'secret.txt'), 'host secret\n')
  symlinkSync(outside, join(workspace, 'escape'))
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

function dockerTools(): Map<string, ToolDefinition> {
  const tools = createSessionShellTools(
    workspace,
    { BAZILION_BASH_SANDBOX: 'docker' },
    { containerPrefix, inputsDir: inputs, memoryDir: memory },
  )
  return new Map(tools.fileTools.map((tool) => [tool.name, tool]))
}

async function run(tool: ToolDefinition | undefined, params: Record<string, unknown>) {
  if (!tool) throw new Error('no such tool')
  const result = await tool.execute('call', params as never, undefined, undefined, toolContext)
  return result.content.map((part) => ('text' in part ? part.text : '')).join('\n')
}

posix('Docker mode has the file tools on container paths, and apply_patch', () => {
  expect([...dockerTools().keys()].sort()).toEqual(
    ['apply_patch', 'edit', 'find', 'grep', 'ls', 'read', 'write'].sort(),
  )
  // On the host, Pi's own file tools stay, and apply_patch joins them.
  expect(createSessionShellTools(workspace, {}).fileTools.map((tool) => tool.name)).toEqual([
    'apply_patch',
  ])
})

posix('read, write and edit work on /workspace and /inputs as commands see them', async () => {
  const tools = dockerTools()
  expect(await run(tools.get('read'), { path: 'notes.txt' })).toContain('second line')
  expect(await run(tools.get('read'), { path: '/inputs/upload.csv' })).toContain('a,b')
  await run(tools.get('write'), { path: '/workspace/new/deep/file.txt', content: 'made\n' })
  expect(readFileSync(join(workspace, 'new', 'deep', 'file.txt'), 'utf8')).toBe('made\n')
  await run(tools.get('edit'), {
    path: 'notes.txt',
    edits: [{ oldText: 'second line', newText: 'changed line' }],
  })
  expect(readFileSync(join(workspace, 'notes.txt'), 'utf8')).toBe('first line\nchanged line\n')
})

posix('the file tools refuse read-only mounts, other paths and links that lead out', async () => {
  const tools = dockerTools()
  await expect(run(tools.get('write'), { path: '/memory/fact.md', content: 'x' })).rejects.toThrow(
    /read-only/,
  )
  await expect(run(tools.get('write'), { path: '/inputs/new.txt', content: 'x' })).rejects.toThrow(
    /read-only/,
  )
  await expect(run(tools.get('read'), { path: '/etc/passwd' })).rejects.toThrow(
    /outside what the file tools can reach/,
  )
  await expect(run(tools.get('read'), { path: 'escape/secret.txt' })).rejects.toThrow(
    /leads outside/,
  )
  await expect(
    run(tools.get('write'), { path: 'escape/planted.txt', content: 'x' }),
  ).rejects.toThrow(/leads outside/)
  expect(existsSync(join(outside, 'planted.txt'))).toBe(false)
  // A link inside the workspace that leads into the memory cannot be written through.
  symlinkSync(memory, join(workspace, 'mem-link'))
  await expect(run(tools.get('write'), { path: 'mem-link/fact.md', content: 'x' })).rejects.toThrow(
    /read-only/,
  )
  expect(readFileSync(join(memory, 'fact.md'), 'utf8')).toBe('a fact\n')
})

posix('grep, find and ls answer with container paths', async () => {
  const tools = dockerTools()
  const grep = await run(tools.get('grep'), { pattern: 'second', path: '/workspace' })
  expect(grep).toContain('notes.txt')
  expect(grep).not.toContain(root)
  const find = await run(tools.get('find'), { pattern: '*.md', path: '/memory' })
  expect(find).toContain('fact.md')
  expect(find).not.toContain(root)
  const ls = await run(tools.get('ls'), { path: '/workspace' })
  expect(ls).toContain('notes.txt')
  // The Team's memory is not in its workspace.
  expect(ls).not.toContain('memory')
  await expect(run(tools.get('grep'), { pattern: 'secret', path: 'escape' })).rejects.toThrow(
    /leads outside/,
  )
})

posix(
  'deliver_file in Docker mode delivers from /workspace and /inputs, and nothing a link or .. leads to',
  async () => {
    const tools = createSessionShellTools(
      workspace,
      { BAZILION_BASH_SANDBOX: 'docker' },
      { containerPrefix, inputsDir: inputs },
    )
    const sent: Array<{ name: string; data: string }> = []
    const incoming = join(workspace, '..', 'incoming')
    const deliver = deliverFileTool({ copy: tools.copyFile, dir: incoming }, async (file) => {
      sent.push({ name: file.name, data: readFileSync(file.file).toString('base64') })
      return { resultId: `result-${sent.length}` }
    })
    const delivered = (path: string) => deliver.invoke({ path }, { toolCallId: 'call' })
    // What a tool saved with the uploads is named at /inputs, as commands see it.
    mkdirSync(join(inputs, 'browser'))
    writeFileSync(join(inputs, 'browser', 'page.pdf'), '%PDF-1.7 page')
    symlinkSync(join(outside, 'secret.txt'), join(inputs, 'link.txt'))
    await delivered('/inputs/browser/page.pdf')
    await delivered('/workspace/notes.txt')
    await delivered('notes.txt')
    expect(sent.map((file) => [file.name, Buffer.from(file.data, 'base64').toString()])).toEqual([
      ['page.pdf', '%PDF-1.7 page'],
      ['notes.txt', 'first line\nsecond line\n'],
      ['notes.txt', 'first line\nsecond line\n'],
    ])
    await expect(delivered('/inputs/link.txt')).rejects.toThrow(/leads outside/)
    await expect(delivered('/inputs/../etc/passwd')).rejects.toThrow(/outside what the file tools/)
    await expect(delivered('escape/secret.txt')).rejects.toThrow(/leads outside/)
    await expect(delivered(join(inputs, 'browser', 'page.pdf'))).rejects.toThrow(
      /outside what the file tools/,
    )
    await expect(delivered('/inputs/none.pdf')).rejects.toThrow('deliver_file: no such file')
    expect(sent).toHaveLength(3)
  },
)

posix(
  'a file is copied whole for browser_upload, from what the file tools read and nothing else',
  async () => {
    const docker = createSessionShellTools(
      workspace,
      { BAZILION_BASH_SANDBOX: 'docker' },
      { containerPrefix, inputsDir: inputs },
    )
    const host = createSessionShellTools(workspace, {}, { inputsDir: inputs })
    // Longer than one read of the copy, and not a whole number of them.
    const long = Buffer.alloc(2 * 1024 * 1024 + 7, 'copy me ')
    writeFileSync(join(workspace, 'long.bin'), long)
    symlinkSync(join(outside, 'secret.txt'), join(inputs, 'link.txt'))
    const copies = join(root, 'copies')
    mkdirSync(copies)
    let made = 0
    const to = () => join(copies, String(made++))

    for (const [tools, named] of [
      [docker, ['/workspace/long.bin', 'long.bin', '/inputs/upload.csv']],
      [host, ['long.bin', join(workspace, 'long.bin'), join(inputs, 'upload.csv')]],
    ] as const) {
      const [absolute, relative, upload] = await Promise.all(
        named.map(async (path) => {
          const copy = to()
          return { copy, bytes: await tools.copyFile(path, copy) }
        }),
      )
      expect(absolute?.bytes).toBe(long.length)
      expect(readFileSync(absolute?.copy ?? '').equals(long)).toBe(true)
      expect(readFileSync(relative?.copy ?? '').equals(long)).toBe(true)
      expect(readFileSync(upload?.copy ?? '', 'utf8')).toBe('a,b\n')
      // The copy is its owner's alone, and never written over a file that is there.
      expectMode(absolute?.copy ?? '', 0o600)
      await expect(tools.copyFile(named[0], absolute?.copy ?? '')).rejects.toThrow(/EEXIST/)
      // And a file that was there is left as it was.
      expect(readFileSync(absolute?.copy ?? '').equals(long)).toBe(true)
    }

    const refused = to()
    await expect(docker.copyFile('/inputs/link.txt', refused)).rejects.toThrow(/leads outside/)
    await expect(docker.copyFile('escape/secret.txt', refused)).rejects.toThrow(/leads outside/)
    await expect(docker.copyFile('/etc/hosts', refused)).rejects.toThrow(
      /outside what the file tools/,
    )
    await expect(docker.copyFile(join(workspace, 'long.bin'), refused)).rejects.toThrow(
      /outside what the file tools/,
    )
    await expect(host.copyFile(join(inputs, 'link.txt'), refused)).rejects.toThrow(
      ContainedFileError,
    )
    await expect(host.copyFile('escape/secret.txt', refused)).rejects.toThrow(ContainedFileError)
    await expect(host.copyFile(join(outside, 'secret.txt'), refused)).rejects.toThrow(
      'is not in your workspace or uploads',
    )
    // A folder is not a file.
    mkdirSync(join(workspace, 'folder'))
    await expect(host.copyFile('folder', refused)).rejects.toThrow(ContainedFileError)
    // What was refused made no file.
    expect(existsSync(refused)).toBe(false)
  },
)

test('a copy does not hold up the process that makes it, and a stop ends it with nothing left', async () => {
  // A turn's worker hears its stop only between the things it does: a copy made in one go
  // would keep it deaf for as long as a video takes, and it would be ended by force.
  const host = createSessionShellTools(workspace, {}, { inputsDir: inputs })
  const film = Buffer.alloc(48 * 1024 * 1024, 'film ')
  writeFileSync(join(workspace, 'film.mp4'), film)
  const copies = join(root, 'film-copies')
  mkdirSync(copies)

  // Other work of the process is done while the file is copied.
  let turns = 0
  const ticking = setInterval(() => turns++, 0)
  const whole = join(copies, 'whole')
  let turnsWhenCopied = 0
  const bytes = await host.copyFile('film.mp4', whole).then((count) => {
    turnsWhenCopied = turns
    return count
  })
  clearInterval(ticking)
  expect(bytes).toBe(film.length)
  expect(readFileSync(whole).equals(film)).toBe(true)
  expect(turnsWhenCopied).toBeGreaterThan(0)

  // Stopped once the copy is on its way: it ends as stopped, and its half is not left.
  const stopping = new AbortController()
  const cut = join(copies, 'cut')
  const copying = host.copyFile('film.mp4', cut, stopping.signal)
  // Looked at in every turn of the process, which the copy leaves it: stopped at its first piece.
  let sizeWhenStopped = 0
  const watching = setInterval(() => {
    if (stopping.signal.aborted) return
    sizeWhenStopped = existsSync(cut) ? statSync(cut).size : 0
    if (sizeWhenStopped > 0) stopping.abort()
  }, 0)
  try {
    await expect(copying).rejects.toMatchObject({ name: 'AbortError' })
  } finally {
    clearInterval(watching)
  }
  expect(sizeWhenStopped).toBeGreaterThan(0)
  expect(sizeWhenStopped).toBeLessThan(film.length)
  expect(existsSync(cut)).toBe(false)
  // Stopped before it began: nothing is made.
  const never = join(copies, 'never')
  await expect(host.copyFile('film.mp4', never, stopping.signal)).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(existsSync(never)).toBe(false)
})

posix('apply_patch in Docker mode adds, changes, moves and deletes, all or nothing', async () => {
  const tools = dockerTools()
  writeFileSync(join(workspace, 'gone.txt'), 'bye\n')
  const result = await run(tools.get('apply_patch'), {
    input: [
      '*** Begin Patch',
      '*** Add File: docs/new.md',
      '+# New',
      '*** Update File: notes.txt',
      '*** Move to: renamed.txt',
      ' first line',
      '-second line',
      '+second, patched',
      '*** Delete File: gone.txt',
      '*** End Patch',
    ].join('\n'),
  })
  expect(result).toContain('A docs/new.md')
  expect(readFileSync(join(workspace, 'docs', 'new.md'), 'utf8')).toBe('# New\n')
  expect(readFileSync(join(workspace, 'renamed.txt'), 'utf8')).toBe('first line\nsecond, patched\n')
  expect(existsSync(join(workspace, 'notes.txt'))).toBe(false)
  expect(existsSync(join(workspace, 'gone.txt'))).toBe(false)

  // A hunk that does not fit, after one that does: nothing is written.
  await expect(
    run(tools.get('apply_patch'), {
      input: [
        '*** Begin Patch',
        '*** Add File: should-not-exist.txt',
        '+x',
        '*** Update File: renamed.txt',
        '-no such line',
        '+y',
        '*** End Patch',
      ].join('\n'),
    }),
  ).rejects.toThrow(/hunk 1 does not match/)
  expect(existsSync(join(workspace, 'should-not-exist.txt'))).toBe(false)
  // Nor through a read-only mount.
  await expect(
    run(tools.get('apply_patch'), {
      input: '*** Begin Patch\n*** Delete File: /memory/fact.md\n*** End Patch',
    }),
  ).rejects.toThrow(/read-only/)
  expect(existsSync(join(memory, 'fact.md'))).toBe(true)
})

function memoryFiles(initial: Record<string, string>): PatchFiles & { files: Map<string, string> } {
  const files = new Map(Object.entries(initial))
  return {
    files,
    resolve: (path) => path,
    exists: (path) => files.has(path),
    read: (path) => {
      const content = files.get(path)
      if (content === undefined) throw new Error(`missing ${path}`)
      return content
    },
    write: (path, content) => void files.set(path, content),
    remove: (path) => void files.delete(path),
  }
}

test('apply_patch on this computer takes a path from ~, as the other file tools do', async () => {
  ownerHome(root)
  const { fileTools } = createSessionShellTools(workspace, { BAZILION_BASH_SANDBOX: 'off' })
  await run(
    fileTools.find((tool) => tool.name === 'apply_patch'),
    { input: '*** Begin Patch\n*** Add File: ~/team/menu.md\n+# Menu\n*** End Patch' },
  )
  expect(readFileSync(join(workspace, 'menu.md'), 'utf8')).toBe('# Menu\n')
  expect(existsSync(join(workspace, '~'))).toBe(false)
})

test('apply_patch places hunks by an anchor line and at the end of the file', () => {
  const store = memoryFiles({
    'a.ts': 'function one() {\n  return 1\n}\nfunction two() {\n  return 1\n}\n',
  })
  applyPatch(
    [
      '*** Begin Patch',
      '*** Update File: a.ts',
      '@@ function two() {',
      '-  return 1',
      '+  return 2',
      '@@',
      ' }',
      '+// end',
      '*** End of File',
      '*** End Patch',
    ].join('\n'),
    store,
  )
  expect(store.files.get('a.ts')).toBe(
    'function one() {\n  return 1\n}\nfunction two() {\n  return 2\n}\n// end\n',
  )
})

test('apply_patch matches lines whose spacing differs, and keeps a missing final newline', () => {
  const store = memoryFiles({ 'b.txt': 'alpha  \n  beta\ngamma' })
  applyPatch(
    '*** Begin Patch\n*** Update File: b.txt\n alpha\n-beta\n+BETA\n gamma\n*** End Patch',
    store,
  )
  expect(store.files.get('b.txt')).toBe('alpha  \nBETA\ngamma')
})

test.each([
  ['no Begin line', '*** Update File: a\n-x\n+y\n*** End Patch', /must start with/],
  ['an unknown operation', '*** Begin Patch\n*** Rename File: a\n*** End Patch', /expected/],
  [
    'an added file over an existing one',
    '*** Begin Patch\n*** Add File: a\n+x\n*** End Patch',
    /already exists/,
  ],
  [
    'a missing file',
    '*** Begin Patch\n*** Update File: nope\n-x\n+y\n*** End Patch',
    /does not exist/,
  ],
  ['a bad hunk line', '*** Begin Patch\n*** Update File: a\nx\n*** End Patch', /starts with/],
])('apply_patch refuses %s and writes nothing', (_name, input, message) => {
  const store = memoryFiles({ a: 'x\n' })
  expect(() => applyPatch(input, store)).toThrow(message)
  expect([...store.files.entries()]).toEqual([['a', 'x\n']])
})

test('a file’s first bytes are read alone, and only from the Agent’s own folders', () => {
  const start = (path: string, bytes: number) =>
    startFromRoots(path, [workspace, inputs], workspace, bytes)
  expect(start('notes.txt', 5).toString()).toBe('first')
  // A file shorter than what was asked for: all of it.
  expect(start(join(inputs, 'upload.csv'), 12).toString()).toBe('a,b\n')
  expect(() => start(join(outside, 'secret.txt'), 4)).toThrow('not in your workspace or uploads')
  // Nor through a link that leads out of them.
  expect(() => start('escape/secret.txt', 4)).toThrow(ContainedFileError)
})

posix('a Docker turn’s file is read by its first bytes, or whole up to its reader’s limit', () => {
  const files = new ContainerPaths([
    { target: '/workspace', source: workspace, writable: true },
    { target: '/inputs', source: inputs, writable: false },
  ])
  expect(files.readStart('/workspace/notes.txt', 5).toString()).toBe('first')
  expect(files.readStart('/inputs/upload.csv', 12).toString()).toBe('a,b\n')
  expect(() => files.readStart('/workspace/escape/secret.txt', 4)).toThrow(
    '/workspace/escape/secret.txt leads outside /workspace, /inputs and /skills.',
  )
  // Past the limit its reader names, a file is refused there as it is on the host.
  expect(files.readFile('/workspace/notes.txt', 100).toString()).toBe('first line\nsecond line\n')
  expect(() => files.readFile('/workspace/notes.txt', 4)).toThrow(ContainedFileError)
})

test('a small file is read whole under a cap as large as a provider upload limit', async () => {
  const { mkdtempSync, writeFileSync, realpathSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { readContainedFile } = await import('../../src/runtime/safe-files.ts')
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bazilion-cap-')))
  try {
    writeFileSync(join(root, 'note.mp3'), 'ID3 small')
    // 5 GB, the largest upload a transcription provider takes: never allocated for 9 bytes.
    expect(readContainedFile(join(root, 'note.mp3'), root, 5_000_000_000).toString()).toBe(
      'ID3 small',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
