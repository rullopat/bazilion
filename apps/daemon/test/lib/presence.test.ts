// Whether someone is looking at Bazilion: a page says so, and is believed for a while.
import { PRESENCE_REPEAT_MS } from '@bazilion/api-types'
import { afterEach, expect, test } from 'vitest'
import {
  lastSeenLooking,
  notePresence,
  onPresenceChange,
  resetPresence,
  someoneLooking,
} from '../../src/lib/presence.ts'

afterEach(() => resetPresence())

test('a page that has the focus counts until it says otherwise', () => {
  expect(someoneLooking(0)).toBe(false)
  notePresence('phone', true, 0)
  expect(someoneLooking(1)).toBe(true)
  notePresence('phone', false, 2)
  expect(someoneLooking(3)).toBe(false)
})

test('a page that goes silent stops counting after two missed repeats, not one', () => {
  notePresence('laptop', true, 0)
  // One repeat lost on the way is not a closed lid.
  expect(someoneLooking(PRESENCE_REPEAT_MS * 2)).toBe(true)
  expect(someoneLooking(PRESENCE_REPEAT_MS * 2.5)).toBe(false)
  // And it is forgotten: a later look does not bring it back.
  expect(someoneLooking(1)).toBe(false)
})

test('each browser speaks for itself: one that looks away leaves the other looking', () => {
  notePresence('laptop', true, 0)
  notePresence('phone', true, 0)
  notePresence('laptop', false, 1)
  expect(someoneLooking(2)).toBe(true)
  notePresence('phone', false, 3)
  expect(someoneLooking(4)).toBe(false)
  // Said again, it counts from then.
  notePresence('phone', true, PRESENCE_REPEAT_MS * 10)
  expect(someoneLooking(PRESENCE_REPEAT_MS * 11)).toBe(true)
})

test('a page was last known to look when it said so, or said it stopped just then', () => {
  expect(lastSeenLooking()).toBe(0)
  notePresence('phone', true, 100)
  expect(lastSeenLooking()).toBe(100)
  // It had the focus until it said otherwise.
  notePresence('phone', false, 250)
  expect(lastSeenLooking()).toBe(250)
  // A page that was not looking says nothing about what was on a screen.
  notePresence('laptop', false, 900)
  notePresence('phone', false, 950)
  expect(lastSeenLooking()).toBe(250)
})

test('listeners hear every word of a page, and one that fails does not silence the rest', () => {
  const heard: number[] = []
  const stopFailing = onPresenceChange(() => {
    throw new Error('a listener that fails')
  })
  const stop = onPresenceChange((now) => heard.push(now))
  try {
    notePresence('phone', true, 10)
    notePresence('phone', false, 20)
    expect(heard).toEqual([10, 20])
    expect(someoneLooking(21)).toBe(false)
  } finally {
    stop()
    stopFailing()
  }
  notePresence('phone', true, 30)
  expect(heard).toEqual([10, 20])
})

test('listeners hear when the last page stops being believed', async () => {
  const heard: number[] = []
  const stop = onPresenceChange((now) => heard.push(now))
  try {
    // Said long enough ago that it is believed for a few more milliseconds only.
    const now = Date.now()
    notePresence('phone', true, now - PRESENCE_REPEAT_MS * 2.5 + 30)
    expect(heard).toHaveLength(1)
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(heard).toHaveLength(2)
    expect(someoneLooking()).toBe(false)
  } finally {
    stop()
  }
})
