import { expect, test } from 'vitest'
import {
  formatDuration,
  type ModelStep,
  modelStepLine,
  readingLeftMs,
  readingPercent,
  scriptTitle,
  stepTarget,
  targetOfArguments,
} from '../src/index.ts'

const line = (step: ModelStep & { waited?: number }) =>
  modelStepLine(step, (tool, target) => `calling ${tool}${target ? ` ${target}` : ''}`)

test('a model that is asked is waited for, by its name and for how long', () => {
  const model = { provider: 'llama-swap', model: 'small' }
  expect(line({ at: 'asked', model })).toBe('waiting for small')
  // The first second is not worth a number.
  expect(line({ at: 'asked', model, waited: 0 })).toBe('waiting for small')
  expect(line({ at: 'asked', model, waited: 12 })).toBe('waiting for small, 12 s')
  expect(line({ at: 'asked', model, waited: 125 })).toBe('waiting for small, 2 min 5 s')
  expect(line({ at: 'asked', model: { provider: 'ChatGPT' } })).toBe('waiting for ChatGPT')
  expect(line({ at: 'asked', model: {} })).toBe('waiting for the model')
})

test('a load says its stage in the server’s words, or else how much of it is done', () => {
  expect(line({ at: 'loading', model: 'small-q4' })).toBe('loading small-q4')
  expect(line({ at: 'loading', model: 'small-q4', share: 0.42 })).toBe('loading small-q4, 42%')
  // A stage says more than the share a server gives beside it.
  expect(
    line({ at: 'loading', model: 'small-q4', stage: 'Loading weights', share: 0.05, waited: 31 }),
  ).toBe('loading small-q4: loading weights, 31 s')
  expect(line({ at: 'loading', model: 'small-q4', share: 7 })).toBe('loading small-q4, 100%')
})

test('a reading counts what is read anew, and says how long the rest takes', () => {
  const reading = { at: 'reading', total: 213_000, cached: 195_000, read: 204_000, ms: 3_000 }
  expect(readingPercent(reading as never)).toBe(50)
  expect(readingLeftMs(reading as never)).toBe(3_000)
  expect(line(reading as never)).toBe('reading 18k tokens, 50%, about 3 s left')
  // Nothing cached: everything is read.
  expect(line({ at: 'reading', total: 4096, cached: 0, read: 1024, ms: 850 })).toBe(
    'reading 4.1k tokens, 25%, about 3 s left',
  )
  // Before the first tokens are read there is no pace to go by.
  expect(line({ at: 'reading', total: 4096, cached: 1024, read: 1024, ms: 0 })).toBe(
    'reading 3.1k tokens, 0%',
  )
  // Read to the end: nothing is left.
  expect(line({ at: 'reading', total: 4096, cached: 1024, read: 4096, ms: 900 })).toBe(
    'reading 3.1k tokens, 100%',
  )
  // A server that counts past the end, or back, stays within what there is to read.
  expect(readingPercent({ at: 'reading', total: 100, cached: 20, read: 400, ms: 1 })).toBe(100)
  expect(readingPercent({ at: 'reading', total: 100, cached: 20, read: 5, ms: 1 })).toBe(0)
  // Everything was at hand: there is nothing to say a share of.
  expect(readingPercent({ at: 'reading', total: 100, cached: 100, read: 100, ms: 1 })).toBeNull()
  expect(line({ at: 'reading', total: 100, cached: 100, read: 100, ms: 1 })).toBe('reading')
  expect(line({ at: 'reading', total: 600_000, cached: 0, read: 60_000, ms: 20_000 })).toBe(
    'reading 600k tokens, 10%, about 3 min left',
  )
})

test('thinking, writing, a call and another try each have their words', () => {
  expect(line({ at: 'thinking' })).toBe('thinking')
  expect(line({ at: 'writing' })).toBe('writing its reply')
  expect(line({ at: 'calling', tool: 'write', target: 'notes.md' })).toBe('calling write notes.md')
  expect(line({ at: 'calling', tool: 'bash' })).toBe('calling bash')
  expect(line({ at: 'again', attempt: 1, of: 2 })).toBe('asking again after a failure (1 of 2)')
})

test('a length of time is written the one way', () => {
  expect(formatDuration(820)).toBe('820 ms')
  expect(formatDuration(3_100)).toBe('3.1 s')
  expect(formatDuration(14_000)).toBe('14 s')
  expect(formatDuration(125_000)).toBe('2 min 5 s')
  expect(formatDuration(180_000)).toBe('3 min')
  expect(formatDuration(-5)).toBe('0 ms')
})

test('a script says what it is for in its first line', () => {
  expect(scriptTitle('// Compare the three offers\nreturn 1')).toBe('Compare the three offers')
  expect(scriptTitle('//Compare the three offers\r\nreturn 1')).toBe('Compare the three offers')
  expect(scriptTitle('\n\n  // Find the invoices of March\nreturn 1')).toBe(
    'Find the invoices of March',
  )
  expect(scriptTitle('/* Count the open tasks */\nreturn 1')).toBe('Count the open tasks')
  // The options line is Pi's, and comes first: the line after it is the script's own.
  expect(
    scriptTitle('// @options: {"timeout_ms": 60000}\n// Fetch every page of the list\nreturn 1'),
  ).toBe('Fetch every page of the list')
  expect(scriptTitle('// @options: {"timeout_ms": 60000}\nreturn 1')).toBeNull()
  // Code first: a comment further down is about the code.
  expect(scriptTitle('const a = 1\n// then add one\nreturn a + 1')).toBeNull()
  expect(scriptTitle('return 1')).toBeNull()
  expect(scriptTitle('//\nreturn 1')).toBeNull()
  expect(scriptTitle('')).toBeNull()
  expect(scriptTitle(`// ${'x'.repeat(400)}\nreturn 1`)).toHaveLength(160)
})

test('a script still being written says nothing until its first line is whole', () => {
  expect(scriptTitle('// Compare the thr', { writing: true })).toBeNull()
  expect(scriptTitle('// Compare the three offers\n', { writing: true })).toBe(
    'Compare the three offers',
  )
  expect(scriptTitle('// @options: {"timeout_ms": 60000}\n// Fetch', { writing: true })).toBeNull()
  expect(scriptTitle('const a', { writing: true })).toBeNull()
  expect(scriptTitle('const a = 1\n', { writing: true })).toBeNull()
})

test('what a call works on is read from its arguments, whole or cut short', () => {
  expect(targetOfArguments({ path: 'site/index.html', content: 'x' })).toBe('site/index.html')
  expect(targetOfArguments({ content: 'x' })).toBeNull()
  expect(targetOfArguments(null)).toBeNull()
  expect(stepTarget('{"path":"site/index.html","content":"x"}')).toBe('site/index.html')
  expect(stepTarget('{"url":"https://example.com/a","headers":{"accept":"text/h...')).toBe(
    'https://example.com/a',
  )
  expect(stepTarget('{"query":"offers for the spring c...')).toBe('offers for the spring c…')
  expect(stepTarget('{"query":"caf\\u00e9 \\"menus\\" in t...')).toBe('café "menus" in t…')
  expect(stepTarget('{"limit":5,"quer...')).toBeNull()
})
