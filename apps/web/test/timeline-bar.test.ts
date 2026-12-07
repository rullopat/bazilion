import { expect, test } from 'vitest'
import { gone, markAt, scrolledTo } from '../src/lib/timeline-bar.ts'

// A view of 600 on a conversation of 6,000, beside a rail of 500: the handle is the view's share
// of the rail, 50.
const plain = { rail: 500, handle: 50, total: 6_000, view: 600 }

test('the handle at the top of the rail is the top of the conversation, at its bottom the end', () => {
  expect(scrolledTo({ ...plain, top: 0 })).toBe(0)
  expect(scrolledTo({ ...plain, top: 450 })).toBe(5_400)
  expect(scrolledTo({ ...plain, top: 225 })).toBe(2_700)
})

test('a handle dragged past an end of the rail stays at that end', () => {
  expect(scrolledTo({ ...plain, top: -80 })).toBe(0)
  expect(scrolledTo({ ...plain, top: 900 })).toBe(5_400)
})

test('a handle kept longer than the share of the view still reaches both ends', () => {
  // A conversation of 100,000: the share would be 3 of the rail, the handle is kept at 24.
  const long = { rail: 500, handle: 24, total: 100_000, view: 600 }
  expect(scrolledTo({ ...long, top: 0 })).toBe(0)
  expect(scrolledTo({ ...long, top: 476 })).toBe(99_400)
  // What is in view is under the handle all the way: its share of the rail stands inside it.
  for (const top of [0, 100, 238, 400, 476]) {
    const scrolled = scrolledTo({ ...long, top }) ?? Number.NaN
    const from = (scrolled / long.total) * long.rail
    const to = ((scrolled + long.view) / long.total) * long.rail
    expect(from).toBeGreaterThanOrEqual(top - 1e-9)
    expect(to).toBeLessThanOrEqual(top + long.handle + 1e-9)
  }
})

test('a rail its handle fills has no way to go: the conversation is left where it is', () => {
  expect(scrolledTo({ rail: 24, handle: 24, total: 6_000, view: 600, top: 10 })).toBe(null)
  expect(scrolledTo({ rail: 500, handle: 500, total: 600, view: 600, top: 10 })).toBe(null)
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
