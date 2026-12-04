import type {
  ModelRequestItem,
  ModelRequestSummary,
  RequestStart,
  ServiceCard,
  ServiceFieldState,
} from '@bazilion/api-types'
import { expect, test } from 'vitest'
import {
  cacheLine,
  characters,
  duration,
  groupItems,
  imageCount,
  keptLabel,
  pathLabel,
  percent,
  promptOf,
  readable,
  readPointer,
  recordsRequests,
  replyState,
  requestsPath,
  startBroken,
  startLabel,
  totals,
  wordDiff,
  words,
} from '../src/lib/model-requests.ts'

function summary(patch: Partial<ModelRequestSummary> = {}): ModelRequestSummary {
  return {
    n: 1,
    sentAt: 1_000,
    provider: 'lmstudio',
    model: 'paper-coder-32b',
    api: 'openai-completions',
    chars: { tools: 30_000, system: 8_000, messages: 2_000, settings: 100 },
    tools: 24,
    messages: 3,
    start: { kind: 'first' },
    reply: {
      endedAt: 4_100,
      firstTokenMs: 800,
      usage: { input: 1_310, output: 512, cacheRead: 46_900, cacheWrite: 0 },
      stopReason: 'stop',
      error: null,
      status: 200,
    },
    ...patch,
  }
}

test('the address of a conversation’s requests escapes both ids', () => {
  expect(requestsPath('a b', 'c/d')).toBe('/api/agents/a%20b/conversations/c%2Fd/requests')
})

test('Developer tools are on as the daemon reads the setting, its environment included', () => {
  const field = (effective: string): ServiceFieldState => ({
    envVar: 'BAZILION_RECORD_REQUESTS',
    kind: 'config',
    label: 'Record requests to the model',
    input: { type: 'switch', on: 'true', off: 'false', default: false },
    set: false,
    effective,
  })
  const cards = (effective: string): ServiceCard[] => [
    { id: 'updates', displayName: 'Updates', fields: [] },
    { id: 'developer', displayName: 'Developer tools', fields: [field(effective)] },
  ]
  expect(recordsRequests(cards('true'))).toBe(true)
  expect(recordsRequests(cards('false'))).toBe(false)
  // A daemon without the setting records nothing.
  expect(recordsRequests([{ id: 'updates', displayName: 'Updates', fields: [] }])).toBe(false)
})

test('a prompt is what the cache gave and what was processed, written to the cache included', () => {
  expect(promptOf({ input: 100, output: 5, cacheRead: 900, cacheWrite: 50 })).toEqual({
    cached: 900,
    processed: 150,
    total: 1_050,
  })
  expect(promptOf(null)).toBeNull()
  expect(cacheLine({ cached: 0, processed: 1200, total: 1200 })).toBe('none from the cache')
  expect(cacheLine({ cached: 1200, processed: 0, total: 1200 })).toBe('all from the cache')
  expect(cacheLine({ cached: 46_900, processed: 1_310, total: 48_210 })).toBe('97% from the cache')
  // Never all or nothing when it is not.
  expect(percent(0.999)).toBe('99%')
  expect(percent(0.001)).toBe('1%')
  expect(percent(0)).toBe('0%')
  expect(percent(1)).toBe('100%')
})

test('a start is said in words, with where it changed and how much came before', () => {
  expect(startLabel({ kind: 'first' })).toBe('First request')
  expect(startLabel({ kind: 'kept' })).toBe('Same start')
  expect(startLabel({ kind: 'model', previous: 'openai:gpt-5' })).toBe('Another model')
  const changed: RequestStart = {
    kind: 'changed',
    part: 'tools',
    path: ['schedule_add', 'description'],
    keptShare: 0.61,
  }
  expect(startLabel(changed)).toBe('Changed at tools › schedule_add › description')
  expect(keptLabel(changed)).toBe('61% kept')
  expect(keptLabel({ kind: 'kept' })).toBeNull()
  // The part is said once, whether the path starts with it or not.
  expect(pathLabel('tools', ['tools', 'schedule_add'])).toBe('tools › schedule_add')
  expect(pathLabel('system', ['0', 'text'])).toBe('system prompt › 0 › text')
  expect(startBroken(changed)).toBe(true)
  expect(startBroken({ kind: 'model', previous: 'x' })).toBe(true)
  expect(startBroken({ kind: 'kept' })).toBe(false)
  expect(startBroken({ kind: 'first' })).toBe(false)
})

test('times and sizes read short', () => {
  expect(duration(820)).toBe('820 ms')
  expect(duration(3_100)).toBe('3.1 s')
  expect(duration(3_000)).toBe('3 s')
  expect(duration(14_200)).toBe('14 s')
  expect(duration(125_000)).toBe('2 min 5 s')
  expect(duration(120_000)).toBe('2 min')
  expect(characters(1)).toBe('1 character')
  expect(characters(812)).toBe('812 characters')
  expect(characters(12_340)).toBe('12k characters')
})

test('a request without a reply waits for it only while its turn runs; an error says so', () => {
  expect(replyState(summary(), false)).toEqual({ kind: 'ok', stopReason: 'stop' })
  expect(replyState(summary({ reply: null }), true)).toEqual({ kind: 'waiting' })
  expect(replyState(summary({ reply: null }), false)).toEqual({ kind: 'none' })
  const failed = summary({
    reply: {
      endedAt: 2_000,
      firstTokenMs: null,
      usage: null,
      stopReason: 'error',
      error: 'rate limited',
      status: 429,
    },
  })
  expect(replyState(failed, false)).toEqual({ kind: 'error', text: 'HTTP 429: rate limited' })
})

test('the requests together add up their prompts and count the starts that changed', () => {
  const sum = totals([
    summary(),
    summary({
      n: 2,
      start: { kind: 'changed', part: 'tools', path: ['a'], keptShare: 0 },
      reply: null,
    }),
    summary({ n: 3, start: { kind: 'kept' } }),
  ])
  expect(sum.prompt).toEqual({ cached: 93_800, processed: 2_620, total: 96_420 })
  expect(sum.broken).toBe(1)
})

test('items are grouped by part (tools, system prompt, messages, settings), with their sizes', () => {
  const item = (
    part: ModelRequestItem['part'],
    label: string,
    status: ModelRequestItem['status'],
  ) => ({ part, label, pointer: `/${label}`, chars: 10, status }) satisfies ModelRequestItem
  const groups = groupItems([
    item('messages', '0 · user', 'same'),
    item('settings', 'max_tokens', 'same'),
    item('tools', 'read', 'same'),
    item('messages', '1 · assistant', 'added'),
    item('system', 'System prompt', 'changed'),
    item('tools', 'write', 'changed'),
  ])
  expect(groups.map((group) => group.title)).toEqual([
    'Tools (2)',
    'System prompt',
    'Messages (2)',
    'Settings',
  ])
  expect(groups[0]).toMatchObject({ chars: 20, changed: 1, added: 0 })
  expect(groups[2]).toMatchObject({ chars: 20, changed: 0, added: 1 })
  // A part with nothing in it is left out.
  expect(groupItems([item('messages', '0 · user', 'added')]).map((group) => group.part)).toEqual([
    'messages',
  ])
})

test('a JSON Pointer reads its value, escapes included, and says when nothing is there', () => {
  const body = { tools: [{ name: 'a/b', 'x~y': 1 }], messages: [] }
  expect(readPointer(body, '')).toEqual({ found: true, value: body })
  expect(readPointer(body, '/tools/0/name')).toEqual({ found: true, value: 'a/b' })
  expect(readPointer(body, '/tools/0/x~0y')).toEqual({ found: true, value: 1 })
  expect(readPointer({ 'a/b': 2 }, '/a~1b')).toEqual({ found: true, value: 2 })
  expect(readPointer(body, '/tools/1')).toEqual({ found: false, value: undefined })
  expect(readPointer(body, '/tools/01')).toEqual({ found: false, value: undefined })
  expect(readPointer(body, '/nothing')).toEqual({ found: false, value: undefined })
  expect(readPointer(body, 'tools')).toEqual({ found: false, value: undefined })
  // Text reads as itself; anything else as indented JSON.
  expect(readable('line one\nline two')).toBe('line one\nline two')
  expect(readable({ a: 1 })).toBe('{\n  "a": 1\n}')
  expect(readable(undefined)).toBe('')
})

test('images are counted as each provider writes them', () => {
  expect(
    imageCount({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'hi' },
            { type: 'image', source: {} },
          ],
        },
        { role: 'user', content: [{ type: 'image_url', image_url: { url: '[image/png, 2 MB]' } }] },
        { role: 'user', content: [{ type: 'input_image', image_url: '[image]' }] },
        { role: 'user', parts: [{ inlineData: { mimeType: 'image/png', data: '…' } }] },
        // Bedrock, as the sheet is sent it: its bytes are a note.
        {
          role: 'user',
          content: [
            { text: 'look' },
            { image: { format: 'png', source: { bytes: '[png, 2,048 bytes, left out]' } } },
          ],
        },
      ],
    }),
  ).toBe(5)
  expect(imageCount({ messages: [{ role: 'user', content: 'no images' }] })).toBe(0)
  // A file that is not a picture is not one of them.
  expect(
    imageCount({
      messages: [{ content: [{ document: { format: 'pdf', name: 'a', source: { bytes: '…' } } }] }],
    }),
  ).toBe(0)
})

test('a change is what two values share at their start and at their end, and what lies between', () => {
  expect(
    wordDiff(
      'Create a schedule. The time now is 14:03 UTC.',
      'Create a schedule. Times are in UTC.',
    ),
  ).toEqual([
    { kind: 'same', text: 'Create a schedule. ' },
    { kind: 'removed', text: 'The time now is 14:03' },
    { kind: 'added', text: 'Times are in' },
    { kind: 'same', text: ' UTC.' },
  ])
  // A time in a tool's description (issue #178): the word that changed, and no more.
  expect(wordDiff('It is now 2026-12-04 12:00.', 'It is now 2026-12-04 12:05.')).toEqual([
    { kind: 'same', text: 'It is now 2026-12-04 12:' },
    { kind: 'removed', text: '00' },
    { kind: 'added', text: '05' },
    { kind: 'same', text: '.' },
  ])
  expect(wordDiff('', 'new')).toEqual([{ kind: 'added', text: 'new' }])
  expect(wordDiff('old', '')).toEqual([{ kind: 'removed', text: 'old' }])
  expect(wordDiff('same', 'same')).toEqual([{ kind: 'same', text: 'same' }])
  // What both share is said once, at the start or at the end, never twice.
  expect(wordDiff('a a', 'a')).toEqual([
    { kind: 'same', text: 'a' },
    { kind: 'removed', text: ' a' },
  ])
  expect(wordDiff('a b', 'a b b')).toEqual([
    { kind: 'same', text: 'a b' },
    { kind: 'added', text: ' b' },
  ])

  // Random texts over a few words: both come back whole, with at most one stretch out and one
  // in, which differ at their first word and at their last.
  let seed = 7
  const random = (below: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
    return seed % below
  }
  const vocabulary = ['a', 'b', 'c', 'd', ' ', '.']
  const text = () =>
    Array.from({ length: random(24) }, () => vocabulary[random(vocabulary.length)]).join('')
  for (let run = 0; run < 400; run++) {
    const before = text()
    const after = text()
    const diff = wordDiff(before, after)
    const without = (kind: 'removed' | 'added') =>
      diff
        .filter((part) => part.kind !== kind)
        .map((part) => part.text)
        .join('')
    expect(without('added')).toBe(before)
    expect(without('removed')).toBe(after)
    expect(diff.filter((part) => part.kind === 'removed').length).toBeLessThanOrEqual(1)
    expect(diff.filter((part) => part.kind === 'added').length).toBeLessThanOrEqual(1)
    const out = words(diff.find((part) => part.kind === 'removed')?.text ?? '')
    const into = words(diff.find((part) => part.kind === 'added')?.text ?? '')
    if (out.length > 0 && into.length > 0) {
      expect(out[0]).not.toBe(into[0])
      expect(out.at(-1)).not.toBe(into.at(-1))
    }
  }
})

test('long values are compared in one pass, however much of them changed', () => {
  const long = (count: number, word: string) =>
    Array.from({ length: count }, (_, index) => `${word}${index % 97}`).join(' ')
  const text = long(20_000, 'word')
  const other = long(30_000, 'other')
  const started = performance.now()
  // One word changed in a long text.
  expect(
    wordDiff(text, text.replace('word50 ', 'changed ')).filter((part) => part.kind !== 'same'),
  ).toEqual([
    { kind: 'removed', text: 'word50' },
    { kind: 'added', text: 'changed' },
  ])
  // A long text that became a short one, and two long ones that differ everywhere: the cases
  // that took seconds to compare word by word.
  expect(wordDiff(text, 'five words of it now').map((part) => part.kind)).toEqual([
    'removed',
    'added',
  ])
  expect(wordDiff(long(30_000, 'word'), other)).toEqual([
    { kind: 'removed', text: long(30_000, 'word') },
    { kind: 'added', text: other },
  ])
  expect(performance.now() - started).toBeLessThan(1_000)
})
