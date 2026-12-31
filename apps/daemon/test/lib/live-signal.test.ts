// "Something the live feed shows may have changed": whatever raises it is in the middle of its
// own work (a write just made, a turn that ends), which no listener may stop.

import { afterEach, expect, test, vi } from 'vitest'
import { onLiveChange, signalLiveChange } from '../../src/lib/live-signal.ts'

afterEach(() => vi.restoreAllMocks())

test('every listener hears a change, until it stops listening', () => {
  const first = vi.fn()
  const second = vi.fn()
  const stopFirst = onLiveChange(first)
  const stopSecond = onLiveChange(second)
  signalLiveChange()
  stopFirst()
  signalLiveChange()
  stopSecond()
  signalLiveChange()
  expect(first).toHaveBeenCalledTimes(1)
  expect(second).toHaveBeenCalledTimes(2)
})

test('a listener that fails stops neither whoever raised the signal nor the listeners after it', () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const heard = vi.fn()
  const stops = [
    onLiveChange(() => {
      throw new Error('the database is closed')
    }),
    onLiveChange(heard),
  ]
  try {
    expect(() => signalLiveChange()).not.toThrow()
    expect(heard).toHaveBeenCalledTimes(1)
    expect(warned).toHaveBeenCalledTimes(1)
    expect(warned.mock.calls[0]?.[0]).toContain('the database is closed')
  } finally {
    for (const stop of stops) stop()
  }
})
