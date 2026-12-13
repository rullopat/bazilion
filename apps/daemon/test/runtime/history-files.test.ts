import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { type AgentFilePlaces, namedFileFinder } from '../../src/runtime/agent-files.ts'
import { piMessagesToProviderView } from '../../src/runtime/pi/events.ts'

// BAZ-129: the history shows the files the owner sent as files, and gives a reply the Agent's
// files it names, so that the chat links them to the viewer.

let root: string
let places: AgentFilePlaces
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bz-history-files-'))
  places = {
    workspace: join(root, 'workspace'),
    memory: join(root, 'memory'),
    uploads: join(root, 'uploads'),
  }
  mkdirSync(join(places.workspace, 'out'), { recursive: true })
  mkdirSync(places.uploads)
  writeFileSync(join(places.workspace, 'out', 'q3.csv'), 'a,b\n1,2')
  writeFileSync(join(places.uploads, '1a2b3c4d-brief.pdf'), '%PDF-1.7')
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const user = (text: string) =>
  ({ role: 'user', content: [{ type: 'text', text }], timestamp: 1 }) as unknown as AgentMessage
const reply = (text: string) =>
  ({
    role: 'assistant',
    content: [{ type: 'text', text }],
    stopReason: 'stop',
    timestamp: 2,
  }) as unknown as AgentMessage

test("the files the owner sent are files of the message, and the notes leave the owner's words", () => {
  const sent = user(
    [
      'Summarise this.',
      [
        `[file saved to /inputs/1a2b3c4d-brief.pdf (application/pdf, 8 B) — open it with your tools]`,
        `[file saved to /inputs/0f0f0f0f-gone.txt (text/plain, 3 B) — open it with your tools]`,
      ].join('\n'),
    ].join('\n\n'),
  )
  const [shown] = piMessagesToProviderView([sent], [], undefined, namedFileFinder(places))
  expect(shown).toMatchObject({
    role: 'user',
    content: 'Summarise this.',
    files: [
      {
        path: '/inputs/1a2b3c4d-brief.pdf',
        name: 'brief.pdf',
        mimeType: 'application/pdf',
        byteLength: 8,
      },
      // Removed since: still the owner's file, without a size.
      { path: '/inputs/0f0f0f0f-gone.txt', name: 'gone.txt', mimeType: 'text/plain' },
    ],
  })
  expect(shown?.files?.[1]).not.toHaveProperty('byteLength')
  // Without a finder (a search, recall), the same files, as they were noted.
  expect(piMessagesToProviderView([sent])[0]?.files).toHaveLength(2)
})

test('a reply is given the files of the Agent it names, and none it does not have', () => {
  const [shown] = piMessagesToProviderView(
    [reply('Done: `out/q3.csv` holds the numbers. I could not write missing.md or ../escape.txt.')],
    [],
    undefined,
    namedFileFinder(places),
  )
  expect(shown?.named).toEqual([
    { path: 'out/q3.csv', name: 'q3.csv', byteLength: 7, mimeType: 'text/csv' },
  ])
  expect(
    piMessagesToProviderView(
      [reply('Nothing to show.')],
      [],
      undefined,
      namedFileFinder(places),
    )[0],
  ).not.toHaveProperty('named')
  expect(piMessagesToProviderView([reply('`out/q3.csv`')])[0]).not.toHaveProperty('named')
})
