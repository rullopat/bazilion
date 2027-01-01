import { afterEach, expect, test, vi } from 'vitest'
import { translatePiEvent } from '../../daemon/src/runtime/pi/events.ts'
import { activityState, nowLine } from '../src/commands/activity.ts'
import { type PrintState, printEvent, unprintedProgress } from '../src/commands/agent-chat.ts'

const terminal = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
afterEach(() => {
  vi.restoreAllMocks()
  if (terminal) Object.defineProperty(process.stdout, 'isTTY', terminal)
  else Reflect.deleteProperty(process.stdout, 'isTTY')
})

test('live tool output prints each complete line once, even as the tail slides', () => {
  let printed = ''
  const lines: string[] = []
  for (const output of ['a\nb', 'a\nb\nc\n', 'b\nc\nd\ne\n', 'd\ne\nf']) {
    const next = unprintedProgress(printed, output)
    printed = next.complete
    lines.push(...next.fresh.split('\n').slice(0, -1))
  }
  expect(lines).toEqual(['a', 'b', 'c', 'd', 'e'])
})

test('every line of a long command prints once after its output outgrows the live tail', () => {
  // The daemon's tail of the cumulative output would otherwise start mid-line.
  let output = ''
  let printed = ''
  const expected: string[] = []
  const lines: string[] = []
  const update = () => {
    const [event] = translatePiEvent({
      type: 'tool_execution_update',
      toolCallId: 'call-1',
      toolName: 'bash',
      args: {},
      partialResult: { content: [{ type: 'text', text: output }] },
    } as Parameters<typeof translatePiEvent>[0])
    if (event?.type !== 'tool_progress') return
    const next = unprintedProgress(printed, event.output)
    printed = next.complete
    lines.push(...next.fresh.split('\n').slice(0, -1))
  }
  for (let i = 0; i < 1000; i++) {
    const line = `line ${i} ${'.'.repeat(i % 37)}`
    expected.push(line)
    output += `${line}\n`
    if (i % 7 === 6) update()
  }
  update()
  expect(output.length).toBeGreaterThan(3 * 8 * 1024)
  expect(lines).toEqual(expected)
})

test('tool output reaches the terminal without its control characters', () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const state: PrintState = { inDeltaStream: false, progress: new Map() }
  printEvent(
    { type: 'tool_progress', id: 'call-1', name: 'bash', output: '\u001b[2Jcleared\tok\r\n' },
    state,
  )
  printEvent(
    { type: 'tool_result', id: 'call-1', name: 'bash', result: '\u001b]0;title\u0007' },
    state,
  )
  printEvent({ type: 'tool_error', id: 'call-2', name: 'bash', error: 'failed\n\u009b31m' }, state)
  expect(log.mock.calls).toEqual([
    ['  | \\x1b[2Jcleared\tok\\x0d'],
    ['  [result: \\x1b]0;title\\x07]'],
    ['  [tool error: bash — failed\n\\x9b31m]'],
  ])
})

test('on a terminal, what the model is at is a line the next output is written over (BAZ-164)', () => {
  Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
  const written: string[] = []
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
    written.push(String(text))
    return true
  })
  vi.spyOn(console, 'log').mockImplementation((text) => {
    written.push(`${text}\n`)
  })
  const state: PrintState = { inDeltaStream: false, progress: new Map() }
  const model = { provider: 'llama-swap', model: 'small' }
  printEvent({ type: 'model', step: { at: 'asked', model } }, state)
  printEvent(
    {
      type: 'model',
      step: { at: 'reading', total: 9000, cached: 1000, read: 5000, ms: 2000 },
    },
    state,
  )
  // The words of a reply say for themselves that it is being written.
  printEvent({ type: 'model', step: { at: 'writing' } }, state)
  printEvent({ type: 'assistant_delta', delta: 'Done.' }, state)
  printEvent({ type: 'assistant_message', text: 'Done.' }, state)
  const clear = '\r\x1b[2K'
  expect(written).toEqual([
    '  … waiting for small',
    clear,
    '  … reading 8k tokens, 50%, about 2 s left',
    clear,
    'Done.',
    '\n',
  ])
  // A call being written, then the call: the line gives way to it.
  written.length = 0
  printEvent({ type: 'model', step: { at: 'calling', tool: 'write', target: 'notes.md' } }, state)
  printEvent({ type: 'tool_call', id: 'c', name: 'write', arguments: '{"path":"notes.md"}' }, state)
  printEvent({ type: 'model', step: { at: 'thinking' } }, state)
  printEvent({ type: 'tool_result', id: 'c', name: 'write', result: 'saved' }, state)
  expect(written).toEqual([
    '  … writing a call of write notes.md',
    clear,
    '  [tool: write {"path":"notes.md"}]\n',
    '  … thinking',
    clear,
    '  [result: saved]\n',
  ])
  // What a model or a tool is named never moves the cursor.
  written.length = 0
  printEvent({ type: 'model', step: { at: 'loading', model: 'small\u001b[2J' } }, state)
  expect(written).toEqual(['  … loading small\\x1b[2J'])
})

test('what is piped or kept in a file holds what the turn did, not what its model was at', () => {
  Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true })
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const state: PrintState = { inDeltaStream: false, progress: new Map() }
  printEvent({ type: 'model', step: { at: 'asked', model: { model: 'small' } } }, state)
  printEvent({ type: 'model', step: { at: 'thinking' } }, state)
  printEvent({ type: 'assistant_message', text: 'Done.' }, state)
  expect(write).not.toHaveBeenCalled()
  expect(log.mock.calls).toEqual([['Done.']])
})

test('`activity` says what a working Agent is at, a call by its tool’s name (BAZ-164)', () => {
  const model = { provider: 'llama-swap', model: 'small' }
  expect(nowLine({ at: 'asked', model, waited: 12 })).toBe('waiting for small, 12 s')
  expect(nowLine({ at: 'loading', model: 'small-q4', stage: 'Loading weights' })).toBe(
    'loading small-q4: loading weights',
  )
  expect(nowLine({ at: 'reading', total: 9000, cached: 1000, read: 5000, ms: 2000 })).toBe(
    'reading 8k tokens, 50%, about 2 s left',
  )
  expect(nowLine({ at: 'calling', tool: 'codemode', target: 'Compare the three offers' })).toBe(
    'writing a call of codemode Compare the three offers',
  )
  expect(nowLine({ at: 'tool', tool: 'bash', target: 'pnpm test' })).toBe('bash pnpm test')
  expect(nowLine({ at: 'tool', tool: 'browser_snapshot', target: null })).toBe('browser_snapshot')
  expect(
    nowLine({
      at: 'tool',
      tool: 'codemode',
      target: 'Compare the three offers',
      inside: { tool: 'web_fetch', target: 'https://example.com/a' },
    }),
  ).toBe('codemode Compare the three offers > web_fetch https://example.com/a')
  expect(
    nowLine({ at: 'tool', tool: 'image_generate', target: null, asks: { model: 'qwen-image-2' } }),
  ).toBe('image_generate with qwen-image-2')
  expect(
    nowLine({
      at: 'tool',
      tool: 'image_generate',
      target: null,
      asks: { model: 'qwen-image-2', loading: { stage: 'Loading weights' } },
    }),
  ).toBe('image_generate > loading qwen-image-2: loading weights')
  expect(nowLine({ at: 'summary' })).toBe('summarizing its conversation')
  const working = {
    agentId: 'a1',
    teamId: 't1',
    working: true,
    now: null,
    summarizing: false,
    questions: 0,
    approvals: 0,
    queuePaused: false,
    followUps: 0,
    jobs: 0,
    helpers: 0,
    lastActivityAt: null,
    results: 0,
    lastResultAt: null,
  }
  expect(activityState(working)).toBe('working')
  expect(activityState({ ...working, now: { at: 'thinking' } })).toBe('working: thinking')
  expect(activityState({ ...working, now: { at: 'thinking' }, questions: 1 })).toBe(
    'waiting for you: 1 question',
  )
})
