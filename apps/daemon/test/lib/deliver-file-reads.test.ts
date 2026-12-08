import { randomBytes, randomUUID } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { readSessionFile, readSessionHeader } from '../../src/runtime/pi/session-file.ts'
import { copyFromRoots } from '../../src/runtime/safe-files.ts'
import { deliverFileTool, type FileSink } from '../../src/runtime/tools/deliver-file.ts'

// deliver_file's copy of a workspace file, and the session-file reader's bounded reads.

const hooks = vi.hoisted(() => ({ afterStat: undefined as (() => void) | undefined }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return {
    ...fs,
    fstatSync: (...args: Parameters<typeof fs.fstatSync>) => {
      const stat = fs.fstatSync(...args)
      const hook = hooks.afterStat
      hooks.afterStat = undefined
      hook?.()
      return stat
    },
  }
})
const directories: string[] = []
function temporary() {
  const path = mkdtempSync(join(tmpdir(), 'baz-reads-'))
  directories.push(path)
  return path
}
const incoming = () => temporary()
const deliverFrom = (workspace: string, sink: FileSink, dir = incoming()) =>
  deliverFileTool(
    {
      copy: (path, destination, signal) =>
        copyFromRoots(path, [workspace], workspace, destination, signal),
      dir,
    },
    sink,
  )
afterEach(() => {
  hooks.afterStat = undefined
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true })
})

test('deliver_file copies a file of any size a piece at a time, as it was when it was read', async () => {
  const workspace = temporary()
  const file = join(workspace, 'video.mp4')
  // Larger than the pieces it is copied in, and than the 25 MiB a file once had to stay under.
  const bytes = randomBytes(26 * 1024 * 1024)
  writeFileSync(file, bytes)
  const dir = incoming()
  let copied: Buffer | undefined
  const sink = vi.fn<FileSink>(async (delivered) => {
    expect(delivered).toMatchObject({ name: 'video.mp4', mimeType: 'video/mp4' })
    expect(dirname(dirname(delivered.file))).toBe(dir)
    // Changing the Agent's file now changes nothing of what is saved.
    writeFileSync(file, 'changed after the copy')
    copied = readFileSync(delivered.file)
    return { resultId: 'saved' }
  })
  await expect(
    deliverFrom(workspace, sink, dir).invoke({ path: 'video.mp4' }, { toolCallId: 'call' }),
  ).resolves.toMatchObject({ details: { results: [{ resultId: 'saved' }] } })
  expect(copied?.equals(bytes)).toBe(true)
  // The daemon moved the copy out; what is left goes with its folder.
  expect(readdirSync(dir)).toEqual([])
})

test('deliver_file reports the daemon’s refusal instead of a saved result, and leaves no copy', async () => {
  const workspace = temporary()
  writeFileSync(join(workspace, 'report.txt'), 'report')
  const dir = incoming()
  const sink = vi.fn().mockRejectedValue(new Error('the disk has no room'))
  await expect(
    deliverFrom(workspace, sink, dir).invoke({ path: 'report.txt' }, { toolCallId: 'call' }),
  ).rejects.toThrow('no room')
  expect(readdirSync(dir)).toEqual([])
})

test('a stopped turn stops the copy, saves nothing and leaves no copy', async () => {
  const workspace = temporary()
  writeFileSync(join(workspace, 'big.bin'), Buffer.alloc(8 * 1024 * 1024))
  const dir = incoming()
  const sink = vi.fn()
  await expect(
    deliverFrom(workspace, sink, dir).invoke(
      { path: 'big.bin' },
      { toolCallId: 'call', signal: AbortSignal.abort() },
    ),
  ).rejects.toThrow()
  expect(sink).not.toHaveBeenCalled()
  expect(readdirSync(dir)).toEqual([])
})

test('session files: symlinks and foreign headers are refused; a line still being written is left out', () => {
  const directory = join(temporary(), 'sessions')
  mkdirSync(directory)
  const id = randomUUID()
  const header = `${JSON.stringify({ type: 'session', id })}\n`
  const outside = join(temporary(), 'outside.jsonl')
  writeFileSync(outside, header)
  const linked = randomUUID()
  symlinkSync(outside, join(directory, `${linked}.jsonl`))
  expect(() => readSessionFile(directory, linked)).toThrow()
  expect(() => readSessionHeader(directory, linked)).toThrow()

  const file = join(directory, `${id}.jsonl`)
  writeFileSync(file, `${header}{"type":"message","id":"a"}\n{"type":"mes`)
  expect(readSessionFile(directory, id).map((entry) => entry.type)).toEqual(['session', 'message'])
  // Growth after the size was read is ignored, not an error.
  hooks.afterStat = () =>
    writeFileSync(file, `${header}{"type":"message","id":"b"}\n`, { flag: 'a' })
  expect(readSessionFile(directory, id)).toHaveLength(2)
  readSessionHeader(directory, id)
  expect(() => readSessionHeader(directory, randomUUID())).toThrow()
  writeFileSync(file, `${JSON.stringify({ type: 'session', id: randomUUID() })}\n`)
  expect(() => readSessionFile(directory, id)).toThrow('does not belong')
  expect(() => readSessionFile(directory, '../escape')).toThrow('Invalid conversation id')
})
