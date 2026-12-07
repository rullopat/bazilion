// When a reader follows the end of a conversation: they are in its reach, or on their way down;
// they leave it by going up out of its reach.

import { expect, test } from 'vitest'
import { followsAfterMove, isAtEnd, topAfterMove, wentUp } from '../src/lib/transcript-scroll.ts'

/** A view 600 high over a transcript, scrolled to `top`: its end is at `height - 600`. */
const log = (height: number, top: number) =>
  ({ scrollHeight: height, clientHeight: 600, scrollTop: top }) as HTMLElement

test('arriving at the end, a reader follows it, whatever they did before', () => {
  expect(isAtEnd(log(2_000, 1_400))).toBe(true)
  expect(followsAfterMove(log(2_000, 1_400), 900, false)).toBe(true)
  // A few lines short of it is there too, coming down.
  expect(followsAfterMove(log(2_000, 1_380), 1_300, false)).toBe(true)
})

test('going up out of reach of the end is leaving it', () => {
  expect(followsAfterMove(log(2_000, 1_200), 1_400, true)).toBe(false)
  expect(followsAfterMove(log(2_000, 300), 1_200, false)).toBe(false)
})

test('a few lines up, still in reach of the end, a reader has not left it', () => {
  // A hand that brushed the trackpad is not a reader who went away: what comes in an hour
  // later is still followed. It is a move up all the same, which nothing undoes while it lasts.
  expect(followsAfterMove(log(2_000, 1_390), 1_400, true)).toBe(true)
  expect(wentUp(log(2_000, 1_390), 1_400)).toBe(true)
  expect(wentUp(log(2_000, 1_400), 1_400)).toBe(false)
  expect(wentUp(log(2_000, 1_450), 1_400)).toBe(false)
})

test('a view that went up with the end itself has left nothing', () => {
  // What was below it is gone (a card closed, a note taken away): the end is 100 higher.
  expect(followsAfterMove(log(1_900, 1_300), 1_400, true)).toBe(true)
  expect(followsAfterMove(log(1_900, 1_300), 1_400, false)).toBe(true)
})

test('put at the end, and already short of it because more came in: still following', () => {
  // The transcript was put at what was its end (1,400); 200 more were laid out below before
  // the move was heard of.
  expect(followsAfterMove(log(2_200, 1_400), 1_400, true)).toBe(true)
  expect(followsAfterMove(log(2_200, 1_400), 1_150, true)).toBe(true)
})

test('on the way down a reader keeps what they had: following, or not', () => {
  // The way down was pressed: followed from then on, also before the end is reached.
  expect(followsAfterMove(log(5_000, 2_000), 1_000, true)).toBe(true)
  // Reading on downwards, short of the end: not following because of that.
  expect(followsAfterMove(log(5_000, 2_000), 1_000, false)).toBe(false)
})

test('a step up of less than a pixel is no move, and the next one adds to it', () => {
  // Half a pixel: where a browser puts a view, not a reader going up.
  expect(followsAfterMove(log(2_000, 1_399.5), 1_400, true)).toBe(true)
  expect(topAfterMove(log(2_000, 1_399.5), 1_400)).toBe(1_400)
  expect(followsAfterMove(log(2_000, 1_399), 1_400, true)).toBe(true)
  expect(topAfterMove(log(2_000, 1_399), 1_400)).toBe(1_400)
  expect(wentUp(log(2_000, 1_399), 1_400)).toBe(false)
  // A third half: a pixel and a half from where they were, and that is a move up.
  expect(wentUp(log(2_000, 1_398.5), 1_400)).toBe(true)
  expect(topAfterMove(log(2_000, 1_398.5), 1_400)).toBe(1_398.5)
})

test('a view pulled past the end and let go has not gone up', () => {
  // Pulled 60 past the end, as a phone lets a reader do: where it is taken to be is the end.
  expect(followsAfterMove(log(2_000, 1_460), 1_400, true)).toBe(true)
  expect(topAfterMove(log(2_000, 1_460), 1_400)).toBe(1_400)
  // Coming back, with 100 more laid out below meanwhile: above where it was pulled to, and
  // not above the end it was at.
  expect(followsAfterMove(log(2_100, 1_430), 1_400, true)).toBe(true)
  expect(topAfterMove(log(2_100, 1_430), 1_400)).toBe(1_430)
})

test('a move down is where the transcript is from then on', () => {
  expect(topAfterMove(log(5_000, 2_000), 1_000)).toBe(2_000)
  expect(topAfterMove(log(5_000, 800), 1_000)).toBe(800)
})
