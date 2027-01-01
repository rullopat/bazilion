// What a running turn has on its way and no saved message holds yet (BAZ-160): what a reader
// that joins the turn is given after the conversation as it is saved.

import type { ProviderMessage, SessionEvent } from '@bazilion/api-types'
import { expect, test } from 'vitest'
import { liveTail } from '../../src/runtime/pi/live-tail.ts'

const delta = (text: string): SessionEvent => ({ type: 'assistant_delta', delta: text })
const call = (id: string): SessionEvent => ({
  type: 'tool_call',
  id,
  name: 'bash',
  arguments: '{}',
})
const printed = (id: string, output: string): SessionEvent => ({
  type: 'tool_progress',
  id,
  name: 'bash',
  output,
})
const told = (id: string, content: string): SessionEvent => ({
  type: 'told',
  id,
  message: { role: 'user', content } satisfies ProviderMessage,
})

/** A tail that has followed `events`. */
function after(...events: SessionEvent[]) {
  const tail = liveTail()
  for (const event of events) tail.see(event)
  return tail
}

test('nothing is on its way before the turn says anything', () => {
  expect(liveTail().events()).toEqual([])
})

test('the reply being written is on its way as far as it is written, until its message ends', () => {
  const tail = after(delta('Look'), delta('ing at'), delta(' it.'))
  expect(tail.events()).toEqual([delta('Looking at it.')])

  // Saved: a reader has it with the conversation, and the next reply starts from nothing.
  tail.see({ type: 'assistant_message', text: 'Looking at it.' })
  expect(tail.events()).toEqual([])
  tail.see(delta('Then'))
  expect(tail.events()).toEqual([delta('Then')])
})

test('a reply that fails, is made again or ends in a step is not on its way any more', () => {
  // Refused by the provider: what it wrote is not the turn's.
  const failed = after(delta('Half a rep'))
  failed.see({ type: 'error', error: 'overloaded' })
  expect(failed.events()).toEqual([])

  // Made again by itself: the reply starts from its first word.
  const again = after(delta('Half a rep'))
  again.replyStarts()
  again.see(delta('The whole reply'))
  expect(again.events()).toEqual([delta('The whole reply')])

  // Its steps come with the end of the reply that made them, after its text.
  const stepped = after(delta('I will run it.'), call('call-1'))
  expect(stepped.events()).toEqual([])
})

test('a step that runs shows what it has printed last, until its result or its error', () => {
  const tail = after(call('call-1'), call('call-2'))
  // Nothing printed yet: the calls themselves are saved with the reply that made them.
  expect(tail.events()).toEqual([])

  tail.see(printed('call-1', 'one\n'))
  tail.see(printed('call-1', 'one\ntwo\n'))
  tail.see(printed('call-2', 'other\n'))
  expect(tail.events()).toEqual([printed('call-1', 'one\ntwo\n'), printed('call-2', 'other\n')])

  // Ended, its result takes the place of what it had printed.
  const result: SessionEvent = { type: 'tool_result', id: 'call-1', name: 'bash', result: 'done' }
  tail.see(result)
  expect(tail.events()).toEqual([result, printed('call-2', 'other\n')])
  const error: SessionEvent = { type: 'tool_error', id: 'call-2', name: 'bash', error: 'exit 1' }
  tail.see(error)
  expect(tail.events()).toEqual([result, error])
})

test('a step that ended beside others shows as ended until its result is saved', () => {
  // Pi saves the results of calls made side by side once the last of them has ended: a reader
  // that joins meanwhile is told which have, and does not see them run on.
  const tail = after(call('call-1'), call('call-2'), printed('call-2', 'still going'))
  const result: SessionEvent = { type: 'tool_result', id: 'call-1', name: 'bash', result: 'done' }
  tail.see(result)
  expect(tail.events()).toEqual([result, printed('call-2', 'still going')])
  const other: SessionEvent = { type: 'tool_result', id: 'call-2', name: 'bash', result: 'too' }
  tail.see(other)
  // Saved, both are in the conversation a reader is given: on their way no more.
  tail.resultSaved('call-1')
  expect(tail.events()).toEqual([other])
  tail.resultSaved('call-2')
  expect(tail.events()).toEqual([])
  // Saved before it was seen to end, or twice: nothing to forget.
  tail.resultSaved('call-9')
  expect(tail.events()).toEqual([])
})

test('a reader that holds no saved message is given the call of each step that runs too', () => {
  const tail = after(call('call-1'), call('call-2'), printed('call-2', 'half'))
  expect(tail.events({ calls: true })).toEqual([
    call('call-1'),
    call('call-2'),
    printed('call-2', 'half'),
  ])
  // Not of one that has ended: its result says what it was.
  const result: SessionEvent = { type: 'tool_result', id: 'call-1', name: 'bash', result: 'done' }
  tail.see(result)
  expect(tail.events({ calls: true })).toEqual([result, call('call-2'), printed('call-2', 'half')])
  // A reader that holds the saved messages has the calls with the reply that made them.
  expect(tail.events()).toEqual([result, printed('call-2', 'half')])
})

test('output that comes for a step that does not run is not kept', () => {
  const tail = after(call('call-1'))
  // Of a step nobody called, and of one that has ended: paced output can come after its result.
  tail.see(printed('call-9', 'whose?'))
  tail.see(printed('call-1', 'half'))
  const result: SessionEvent = { type: 'tool_result', id: 'call-1', name: 'bash', result: 'whole' }
  tail.see(result)
  tail.see(printed('call-1', 'half, late'))
  expect(tail.events()).toEqual([result])
  tail.resultSaved('call-1')
  expect(tail.events()).toEqual([])
  // A result of a step nobody called is nobody's.
  tail.see({ type: 'tool_result', id: 'call-9', name: 'bash', result: 'whose?' })
  expect(tail.events()).toEqual([])
})

test('what the owner told the turn waits in the tail until the Agent has read it, oldest first', () => {
  const tail = after(told('told-1', 'Also mention blue.'), told('told-2', 'And say when.'))
  expect(tail.events()).toEqual([
    told('told-1', 'Also mention blue.'),
    told('told-2', 'And say when.'),
  ])

  // The turn's own message, which was told to nobody: nothing changes.
  tail.see({ type: 'user_message', text: 'Do the two steps.' })
  expect(tail.events()).toHaveLength(2)
  tail.see({ type: 'user_message', text: 'Also mention blue.', told: 'told-1' })
  expect(tail.events()).toEqual([told('told-2', 'And say when.')])
  tail.see({ type: 'user_message', text: 'And say when.', told: 'told-2' })
  expect(tail.events()).toEqual([])
})

test('a summary being made is on its way while it runs, however it ends', () => {
  for (const end of ['done', 'failed'] as const) {
    const tail = after({ type: 'compaction', state: 'running' })
    expect(tail.events()).toEqual([{ type: 'compaction', state: 'running' }])
    tail.see({ type: 'compaction', state: end })
    expect(tail.events()).toEqual([])
  }
})

test('what is on its way is given in the order a reader draws it: what waits, the steps, the summary, the reply', () => {
  const tail = after(
    delta('Before the step.'),
    call('call-1'),
    printed('call-1', 'half'),
    { type: 'compaction', state: 'running' },
    told('told-1', 'Also mention blue.'),
    // What has no place in the tail leaves it as it is.
    { type: 'file', result: { resultId: 'result-1' }, name: 'a.txt', mimeType: 'text/plain' },
    delta('After'),
    delta(' it.'),
  )
  expect(tail.events()).toEqual([
    told('told-1', 'Also mention blue.'),
    printed('call-1', 'half'),
    { type: 'compaction', state: 'running' },
    delta('After it.'),
  ])
  // Asking changes nothing: every reader that joins is given the same.
  expect(tail.events()).toEqual(tail.events())
})

test('what the model is at is on its way until its reply has ended (BAZ-164)', () => {
  const asked: SessionEvent = { type: 'model', step: { at: 'asked', model: { model: 'small' } } }
  const reading: SessionEvent = {
    type: 'model',
    step: { at: 'reading', total: 9000, cached: 1000, read: 5000, ms: 2000 },
  }
  // A reader that joins while the model reads is told so: only the latest of what it is at.
  const tail = after(asked, reading)
  expect(tail.events()).toEqual([reading])
  // Writing: the step, then the words so far.
  tail.see({ type: 'model', step: { at: 'writing' } })
  tail.see(delta('Look'))
  expect(tail.events()).toEqual([{ type: 'model', step: { at: 'writing' } }, delta('Look')])
  // The reply ended in a saved message, a call or a failure: the model is at nothing.
  tail.see({ type: 'assistant_message', text: 'Look' })
  expect(tail.events()).toEqual([])
  const called = after(asked, { type: 'model', step: { at: 'calling', tool: 'bash' } }, call('a'))
  expect(called.events()).toEqual([])
  expect(called.events({ calls: true })).toEqual([call('a')])
  const failed = after(asked)
  failed.see({ type: 'error', error: 'overloaded' })
  expect(failed.events()).toEqual([])
})
