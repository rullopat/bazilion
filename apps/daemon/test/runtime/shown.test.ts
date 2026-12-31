// The messages a reader says it shows, and a message of the owner's as a reader is told of it
// while its turn runs (BAZ-159, BAZ-160). What a turn's last frame is cut to is tested with the
// conversation's parts, in `test/routes/conversation-history.test.ts`.

import type { AgentFile, ChatFrame } from '@bazilion/api-types'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import { expect, test } from 'vitest'
import { afterKnown, shownToClient, userMessageShown } from '../../src/runtime/pi/shown.ts'

test('what a reader says it shows is believed only as a whole count of one or more, with the time of its last message or none', () => {
  expect(shownToClient({ count: 3, at: 1_700_000_000_000 })).toEqual({
    count: 3,
    at: 1_700_000_000_000,
  })
  // It could not say when its last message was written.
  expect(shownToClient({ count: 1, at: null })).toEqual({ count: 1, at: null })
  // Nothing else of what it sent is kept.
  expect(shownToClient({ count: 2, at: 5, extra: 'x' })).toEqual({ count: 2, at: 5 })

  for (const not of [
    undefined,
    null,
    'count=3',
    3,
    [],
    {},
    // A reader that shows nothing names no messages.
    { count: 0, at: 5 },
    { count: -1, at: 5 },
    { count: 1.5, at: 5 },
    { count: Number.NaN, at: 5 },
    { count: '3', at: 5 },
    // The time is a number, or said to be unknown: never left out, never text.
    { count: 3 },
    { count: 3, at: '5' },
    { at: 5 },
  ]) {
    expect(shownToClient(not), JSON.stringify(not)).toBeNull()
  }
})

test('a reader that shows every message is sent none again, and one that names more than there are is given the conversation', () => {
  const messages = [
    { role: 'user' as const, content: 'One', at: 1_000 },
    { role: 'assistant' as const, content: 'Two', at: 2_000 },
  ]
  const done: ChatFrame = { kind: 'done', messages }
  // Its last message is the conversation's last: the turn added nothing it lacks.
  expect(afterKnown(done, { count: 2, at: 2_000 })).toEqual({ kind: 'done', messages: [], from: 2 })
  // More than the conversation holds (it was cut meanwhile): whole, as it opens.
  expect(afterKnown(done, { count: 5, at: 2_000 })).toBe(done)
  // A conversation that says it has no earlier part opens whole, and says nothing of parts.
  expect(afterKnown({ ...done, earlier: [] }, { count: 2, at: 9 })).toEqual(done)
})

const options = {
  secrets: ['s3cret-value'],
  imageUrl: (ref: string) => `/pictures/${ref}`,
  files: (named: string): AgentFile | null =>
    named === 'uploads/1a2b3c4d-figures.csv'
      ? { path: named, name: 'figures.csv', byteLength: 14, mimeType: 'text/csv' }
      : null,
}

const NOTE =
  '[file saved to uploads/1a2b3c4d-figures.csv (text/csv, 14 B) — open it with your tools]'

/** A message of the owner's with a file and a picture, as a turn hands it to the Agent. */
const message = {
  role: 'user',
  content: [
    { type: 'text', text: `Use these figures.\n\n${NOTE}` },
    { type: 'image', data: 'AAAA', mimeType: 'image/png' },
    { type: 'image', data: 'BBBB', mimeType: 'image/jpeg' },
  ],
  timestamp: 1_700_000_000_000,
} as AgentMessage

/** The message as a reader draws it, whatever its pictures are yet. */
const shownAs = {
  role: 'user',
  // Without the note meant for the Agent: the file shows as a file.
  content: 'Use these figures.',
  at: 1_700_000_000_000,
  files: [
    {
      path: 'uploads/1a2b3c4d-figures.csv',
      note: NOTE,
      name: 'figures.csv',
      mimeType: 'text/csv',
      byteLength: 14,
    },
  ],
}

test('a message told to a working Agent reads as the conversation will show it, its pictures by their type alone until it is saved', () => {
  expect(userMessageShown(message, options)).toEqual({
    ...shownAs,
    // Nowhere to be read yet, and never their bytes: a reader draws that there are two.
    images: [{ mimeType: 'image/png' }, { mimeType: 'image/jpeg' }],
  })
})

test('once it is saved, its pictures are where the daemon serves them, by the entry it was saved as', () => {
  expect(userMessageShown(message, { ...options, entryId: 'entry-7' })).toEqual({
    ...shownAs,
    images: [
      { url: '/pictures/entry-7.0', mimeType: 'image/png' },
      { url: '/pictures/entry-7.1', mimeType: 'image/jpeg' },
    ],
  })
})

test('a message of words alone says nothing of pictures or files, saved or not', () => {
  const words = { role: 'user', content: 'Also mention blue.', timestamp: 5 } as AgentMessage
  const shown = { role: 'user', content: 'Also mention blue.', at: 5 }
  expect(userMessageShown(words, options)).toEqual(shown)
  expect(userMessageShown(words, { ...options, entryId: 'entry-8' })).toEqual(shown)
})
