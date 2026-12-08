import { expect, test } from 'vitest'
import { gone, markAt, perPixel } from '../src/lib/timeline-bar.ts'

// A view of 600 on a conversation of 6,000, beside a rail of 500: the handle is the view's share
// of the rail, 50.
const plain = { rail: 500, handle: 50, total: 6_000, view: 600 }

test('the handle goes along the rail as the view goes along the conversation', () => {
  const each = perPixel(plain) ?? Number.NaN
  expect(each).toBe(12)
  // At the top of the rail the top of the conversation, at its bottom the end.
  expect(0 * each).toBe(0)
  expect((plain.rail - plain.handle) * each).toBe(plain.total - plain.view)
})

test('a handle kept longer than the share of the view still reaches both ends', () => {
  // A conversation of 100,000: the share would be 3 of the rail, the handle is kept at 24.
  const long = { rail: 500, handle: 24, total: 100_000, view: 600 }
  const each = perPixel(long) ?? Number.NaN
  expect(476 * each).toBeCloseTo(99_400, 6)
  // What is in view is under the handle all the way: its share of the rail stands inside it.
  for (const top of [0, 100, 238, 400, 476]) {
    const scrolled = top * each
    const from = (scrolled / long.total) * long.rail
    const to = ((scrolled + long.view) / long.total) * long.rail
    expect(from).toBeGreaterThanOrEqual(top - 1e-9)
    expect(to).toBeLessThanOrEqual(top + long.handle + 1e-9)
  }
})

test('a rail its handle fills has no way to go: the conversation is left where it is', () => {
  expect(perPixel({ rail: 24, handle: 24, total: 6_000, view: 600 })).toBe(null)
  expect(perPixel({ rail: 20, handle: 24, total: 6_000, view: 600 })).toBe(null)
  // A conversation that fits its view goes nowhere, whatever the rail.
  expect(perPixel({ rail: 500, handle: 50, total: 500, view: 600 })).toBe(0)
})

test('how far the view has gone of its way: from the top to the end, and no further', () => {
  expect(gone(0, 6_000, 600)).toBe(0)
  expect(gone(2_700, 6_000, 600)).toBe(0.5)
  expect(gone(5_400, 6_000, 600)).toBe(1)
  // Pulled past an end, as a touch screen lets a view be.
  expect(gone(-40, 6_000, 600)).toBe(0)
  expect(gone(5_460, 6_000, 600)).toBe(1)
  // A conversation that fits its view has no way to go.
  expect(gone(0, 500, 600)).toBe(0)
})

test('the pointer is on the nearest mark within its reach, and beside the marks on none', () => {
  const tops = [10, 100, 108, 300]
  expect(markAt(tops, 10, 6)).toBe(0)
  expect(markAt(tops, 16, 6)).toBe(0)
  expect(markAt(tops, 17, 6)).toBe(null)
  expect(markAt(tops, 200, 6)).toBe(null)
  // Two marks close to each other: the nearer one.
  expect(markAt(tops, 103, 6)).toBe(1)
  expect(markAt(tops, 105, 6)).toBe(2)
  // Between two as near as each other, the upper one.
  expect(markAt(tops, 104, 6)).toBe(1)
  expect(markAt([], 10, 6)).toBe(null)
})
