// Which providers' models are at work (lib/model-work.ts): what a summary made ahead of time
// asks before it starts on a server of the owner's, and hears to give way.

import { afterEach, expect, test, vi } from 'vitest'
import {
  _resetModelWorkForTest,
  modelWorkStarts,
  onModelWork,
  providerAtWork,
  providerOf,
} from '../../src/lib/model-work.ts'

afterEach(() => _resetModelWorkForTest())

test('a provider is at work while something that names one of its models runs', () => {
  expect(providerAtWork('lmstudio')).toBe(false)
  // A turn's own model, then the fallback it moved to: each its own piece of work.
  const own = modelWorkStarts(['anthropic:claude-sonnet-5-5'])
  const fallback = modelWorkStarts(['lmstudio:test'])
  const helper = modelWorkStarts(['lmstudio:another'])
  expect(providerAtWork('anthropic')).toBe(true)
  expect(providerAtWork('lmstudio')).toBe(true)
  fallback()
  // The helper still runs there.
  expect(providerAtWork('lmstudio')).toBe(true)
  helper()
  // Ended twice, it ends nothing else.
  helper()
  expect(providerAtWork('lmstudio')).toBe(false)
  own()
  expect(providerAtWork('anthropic')).toBe(false)
})

test('a name that is no model’s counts for nothing', () => {
  expect(providerOf('lmstudio:test')).toBe('lmstudio')
  expect(providerOf('no provider')).toBeNull()
  expect(providerOf(null)).toBeNull()
  const ends = modelWorkStarts([null, undefined, 'no provider'])
  expect(providerAtWork('no provider')).toBe(false)
  ends()
})

test('whoever listens hears work start, with its providers, and a listener that fails stops nobody', () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const heard: string[][] = []
    const failing = onModelWork(() => {
      throw new Error('its own trouble')
    })
    const stop = onModelWork((providers) => heard.push([...providers]))
    const ends = modelWorkStarts(['openai:gpt-5.5', 'lmstudio:test'])
    expect(heard).toEqual([['openai', 'lmstudio']])
    // The work started all the same.
    expect(providerAtWork('lmstudio')).toBe(true)
    expect(warned).toHaveBeenCalledOnce()
    // Its end is nothing to hear.
    ends()
    expect(heard).toHaveLength(1)
    stop()
    failing()
    modelWorkStarts(['lmstudio:test'])()
    expect(heard).toHaveLength(1)
  } finally {
    warned.mockRestore()
  }
})
