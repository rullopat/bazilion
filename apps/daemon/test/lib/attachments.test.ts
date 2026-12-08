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
import { afterEach, beforeEach, expect, test } from 'vitest'
import { saveInputFiles } from '../../src/lib/attachments.ts'
import { createSessionShellTools } from '../../src/runtime/shell/tooling.ts'
import { deliverFileTool, type FileSink } from '../../src/runtime/tools/deliver-file.ts'

let root: string
let dir: string
let outsideDir: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bz-attach-'))
  dir = join(root, 'workspace')
  outsideDir = join(root, 'outside')
  mkdirSync(dir)
  mkdirSync(outsideDir)
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const b64 = (s: string) => Buffer.from(s).toString('base64')

/** deliver_file as a turn on the host has it: the Team workspace and the Agent's uploads. */
function deliverFrom(workspace: string, sink: Sink, uploads = join(root, 'agent', 'uploads')) {
  const incoming = join(root, 'incoming')
  mkdirSync(incoming, { recursive: true })
  const tools = createSessionShellTools(workspace, {}, { inputsDir: uploads })
  // The copy is gone once the sink has saved it: what it held is read while it is there.
  return deliverFileTool({ copy: tools.copyFile, dir: incoming }, async (file, toolCallId) =>
    sink(
      {
        name: file.name,
        mimeType: file.mimeType,
        data: readFileSync(file.file).toString('base64'),
      },
      toolCallId,
    ),
  )
}
type Sink = (
  file: { name: string; mimeType: string; data: string },
  toolCallId: string,
) => ReturnType<FileSink>

test('saveInputFiles writes uploads + returns a path reference note', () => {
  const note = saveInputFiles(dir, [
    { name: 'report.txt', mimeType: 'text/plain', data: b64('hello doc') },
  ])
  expect(note).toMatch(/\[file saved to .*uploads.*report\.txt \(text\/plain, \d+ B\)/)
  // the referenced path actually exists with the right bytes
  const path = note.match(/saved to (\S+)/)?.[1] ?? ''
  expect(existsSync(path)).toBe(true)
  expect(readFileSync(path, 'utf8')).toBe('hello doc')
})

test('saveInputFiles can expose a Docker mount path without changing private storage', () => {
  const note = saveInputFiles(
    dir,
    [{ name: 'brief.pdf', mimeType: 'application/pdf', data: b64('pdf bytes') }],
    { referenceDir: '/inputs' },
  )

  expect(note).toMatch(/saved to \/inputs\/[a-f0-9]{8}-brief\.pdf/)
  const stored = join(dir, 'uploads', note.match(/([a-f0-9]{8}-brief\.pdf)/)?.[1] ?? '')
  expect(readFileSync(stored, 'utf8')).toBe('pdf bytes')
})

test('saveInputFiles returns empty string when there are no files', () => {
  expect(saveInputFiles(dir, undefined)).toBe('')
  expect(saveInputFiles(dir, [])).toBe('')
})

test('saveInputFiles refuses a symlinked private uploads directory', () => {
  symlinkSync(outsideDir, join(dir, 'uploads'), 'dir')
  expect(() =>
    saveInputFiles(dir, [
      { name: 'secret.txt', mimeType: 'text/plain', data: b64('must stay private') },
    ]),
  ).toThrow(/expected a real directory/)
  expect(readdirSync(outsideDir)).toEqual([])
})

test('saveInputFiles skips oversized files with a note instead of storing', () => {
  const huge = b64('x'.repeat(26 * 1024 * 1024))
  const note = saveInputFiles(dir, [
    { name: 'big.bin', mimeType: 'application/octet-stream', data: huge },
  ])
  expect(note).toMatch(/skipped: too large/)
})

test('deliverFileTool reads a workspace file and emits it via the sink', async () => {
  writeFileSync(join(dir, 'out.csv'), 'a,b,c\n1,2,3')
  const sent: Array<{ name: string; mimeType: string; data: string }> = []
  const tool = deliverFrom(dir, async (f) => {
    sent.push(f)
    return { resultId: 'fixture-result' }
  })
  const res = await tool.invoke({ path: 'out.csv' }, { toolCallId: 'call' })
  expect(res).toMatchObject({ details: { results: [{ resultId: 'fixture-result' }] } })
  expect(sent).toHaveLength(1)
  expect(sent[0]?.name).toBe('out.csv')
  expect(sent[0]?.mimeType).toBe('text/csv')
  expect(Buffer.from(sent[0]?.data ?? '', 'base64').toString('utf8')).toBe('a,b,c\n1,2,3')
})

test('deliverFileTool throws on a missing file', async () => {
  const tool = deliverFrom(dir, async () => ({ resultId: 'fixture-result' }))
  await expect(tool.invoke({ path: 'nope.txt' }, { toolCallId: 'call' })).rejects.toThrow(
    /no such file/,
  )
})

test('deliverFileTool takes the absolute path of a workspace file, as the file tools do', async () => {
  const path = join(dir, 'inside.txt')
  writeFileSync(path, 'inside')
  const sent: Array<{ name: string; data: string }> = []
  const tool = deliverFrom(dir, async (file) => {
    sent.push(file)
    return { resultId: 'fixture-result' }
  })

  await tool.invoke({ path }, { toolCallId: 'call' })
  expect(sent.map((file) => [file.name, Buffer.from(file.data, 'base64').toString()])).toEqual([
    ['inside.txt', 'inside'],
  ])
  await expect(
    tool.invoke({ path: join(outsideDir, 'secret.txt') }, { toolCallId: 'call' }),
  ).rejects.toThrow(/not in your workspace or uploads/)
})

test('deliverFileTool delivers what the tools saved in the uploads, and nothing a link or .. leads to', async () => {
  // The path a browser PDF, a download, a long web_fetch page or an MCP file is given at.
  const uploads = join(root, 'agent', 'uploads')
  mkdirSync(join(uploads, 'browser'), { recursive: true })
  writeFileSync(join(uploads, 'browser', 'page.pdf'), '%PDF-1.7 page')
  writeFileSync(join(outsideDir, 'secret.txt'), 'outside')
  symlinkSync(join(outsideDir, 'secret.txt'), join(uploads, 'link.txt'))
  const sent: Array<{ name: string; mimeType: string; data: string }> = []
  const tool = deliverFrom(dir, async (file) => {
    sent.push(file)
    return { resultId: 'fixture-result' }
  })

  await expect(
    tool.invoke({ path: join(uploads, 'browser', 'page.pdf') }, { toolCallId: 'call' }),
  ).resolves.toMatchObject({ details: { results: [{ resultId: 'fixture-result' }] } })
  expect(sent[0]?.name).toBe('page.pdf')
  expect(sent[0]?.mimeType).toBe('application/pdf')
  expect(Buffer.from(sent[0]?.data ?? '', 'base64').toString()).toBe('%PDF-1.7 page')

  await expect(
    tool.invoke({ path: join(uploads, 'link.txt') }, { toolCallId: 'call' }),
  ).rejects.toThrow(/must stay within your workspace or uploads/)
  await expect(
    tool.invoke(
      { path: join(uploads, '..', '..', 'outside', 'secret.txt') },
      { toolCallId: 'call' },
    ),
  ).rejects.toThrow(/not in your workspace or uploads/)
  expect(sent).toHaveLength(1)
})

test('deliverFileTool rejects lexical traversal outside the workspace', async () => {
  writeFileSync(join(outsideDir, 'secret.txt'), 'outside')
  const sent: unknown[] = []
  const tool = deliverFrom(dir, async (file) => {
    sent.push(file)
    return { resultId: 'fixture-result' }
  })

  await expect(
    tool.invoke({ path: '../outside/secret.txt' }, { toolCallId: 'call' }),
  ).rejects.toThrow(/not in your workspace or uploads/)
  expect(sent).toEqual([])
})

test('deliverFileTool rejects a file symlink that escapes the workspace', async () => {
  const outside = join(outsideDir, 'secret.txt')
  writeFileSync(outside, 'outside')
  symlinkSync(outside, join(dir, 'secret-link.txt'))
  const sent: unknown[] = []
  const tool = deliverFrom(dir, async (file) => {
    sent.push(file)
    return { resultId: 'fixture-result' }
  })

  await expect(tool.invoke({ path: 'secret-link.txt' }, { toolCallId: 'call' })).rejects.toThrow(
    /must stay within your workspace or uploads/,
  )
  expect(sent).toEqual([])
})

test('deliverFileTool rejects an intermediate directory symlink that escapes', async () => {
  writeFileSync(join(outsideDir, 'secret.txt'), 'outside')
  symlinkSync(outsideDir, join(dir, 'escape'), 'dir')
  const sent: unknown[] = []
  const tool = deliverFrom(dir, async (file) => {
    sent.push(file)
    return { resultId: 'fixture-result' }
  })

  await expect(tool.invoke({ path: 'escape/secret.txt' }, { toolCallId: 'call' })).rejects.toThrow(
    /must stay within your workspace or uploads/,
  )
  expect(sent).toEqual([])
})

test('deliverFileTool allows an internal symlink to a regular workspace file', async () => {
  writeFileSync(join(dir, 'report.md'), '# Safe report')
  symlinkSync('report.md', join(dir, 'latest.md'))
  const sent: Array<{ name: string; mimeType: string; data: string }> = []
  const tool = deliverFrom(dir, async (file) => {
    sent.push(file)
    return { resultId: 'fixture-result' }
  })

  await expect(tool.invoke({ path: 'latest.md' }, { toolCallId: 'call' })).resolves.toMatchObject({
    details: { results: [{ resultId: 'fixture-result' }] },
  })
  expect(Buffer.from(sent[0]?.data ?? '', 'base64').toString('utf8')).toBe('# Safe report')
})

test('deliverFileTool supports a workspace root that is itself a registered symlink', async () => {
  const linkedWorkspace = join(root, 'workspace-link')
  symlinkSync(dir, linkedWorkspace, 'dir')
  writeFileSync(join(dir, 'report.txt'), 'linked team')
  const sent: Array<{ name: string; mimeType: string; data: string }> = []
  const tool = deliverFrom(linkedWorkspace, async (file) => {
    sent.push(file)
    return { resultId: 'fixture-result' }
  })

  await expect(tool.invoke({ path: 'report.txt' }, { toolCallId: 'call' })).resolves.toMatchObject({
    details: { results: [{ resultId: 'fixture-result' }] },
  })
  expect(Buffer.from(sent[0]?.data ?? '', 'base64').toString('utf8')).toBe('linked team')
})

test('deliverFileTool rejects directories because only regular files may be delivered', async () => {
  mkdirSync(join(dir, 'folder'))
  const sent: unknown[] = []
  const tool = deliverFrom(dir, async (file) => {
    sent.push(file)
    return { resultId: 'fixture-result' }
  })

  await expect(tool.invoke({ path: 'folder' }, { toolCallId: 'call' })).rejects.toThrow(
    /not a regular file/,
  )
  expect(sent).toEqual([])
})
