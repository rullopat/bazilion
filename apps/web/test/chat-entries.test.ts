import type { ChatFrame, ProviderMessage } from '@bazilion/api-types'
import { expect, test } from 'vitest'
import {
  applyEvent,
  groupEntries,
  pairSteps,
  projectMessages,
  type RenderEntry,
  readFrames,
  upsertToolProgress,
  waitsForModel,
} from '../src/components/chat/entries.ts'

test('live tool output sits under its call line and each update replaces the last', () => {
  const entries: RenderEntry[] = [
    {
      type: 'tool',
      items: [
        { kind: 'call', id: 'a', name: 'bash', body: '{"command":"make"}' },
        { kind: 'call', id: 'b', name: 'read', body: '{}' },
      ],
    },
  ]
  const first = upsertToolProgress(entries, { id: 'a', name: 'bash', output: 'step 1\n' })
  const second = upsertToolProgress(first, { id: 'a', name: 'bash', output: 'step 1\nstep 2\n' })
  expect(second).toEqual([
    {
      type: 'tool',
      items: [
        { kind: 'call', id: 'a', name: 'bash', body: '{"command":"make"}' },
        { kind: 'progress', id: 'a', name: 'bash', body: 'step 1\nstep 2\n' },
        { kind: 'call', id: 'b', name: 'read', body: '{}' },
      ],
    },
  ])
})

test('a live turn folds into text, one tool box and deliverables outside it', () => {
  let entries: RenderEntry[] = [{ type: 'user', content: 'build it' }]
  entries = applyEvent(entries, { type: 'assistant_delta', delta: 'Work' })
  entries = applyEvent(entries, { type: 'assistant_delta', delta: 'ing' })
  entries = applyEvent(entries, { type: 'tool_call', id: 't1', name: 'bash', arguments: '{}' })
  entries = applyEvent(entries, { type: 'tool_progress', id: 't1', name: 'bash', output: 'half' })
  entries = applyEvent(entries, {
    type: 'tool_result',
    id: 't1',
    name: 'bash',
    result: 'done',
    images: [{ data: 'AAAA', mimeType: 'image/png' }],
  })
  entries = applyEvent(entries, { type: 'error', error: 'boom' })
  expect(entries).toEqual([
    { type: 'user', content: 'build it' },
    { type: 'assistant', content: 'Working', at: expect.any(Number) },
    {
      type: 'tool',
      items: [
        { kind: 'call', id: 't1', name: 'bash', body: '{}' },
        { kind: 'result', id: 't1', name: 'bash', body: 'done' },
      ],
    },
    { type: 'images', images: [{ data: 'AAAA', mimeType: 'image/png' }] },
    { type: 'error', content: '[error] boom' },
  ])
})

test('saved history groups tool calls with their results and lifts saved files out', () => {
  const messages: ProviderMessage[] = [
    { role: 'user', content: 'report' },
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'c1', name: 'deliver_file', arguments: '{"path":"r.md"}' }],
    },
    {
      role: 'tool',
      content: 'saved r.md',
      toolCallId: 'c1',
      toolName: 'deliver_file',
      results: [{ resultId: 'result-1' } as never],
    },
    { role: 'tool', content: 'Error: missing', toolCallId: 'c2', toolName: 'read' },
    { role: 'assistant', content: 'Here it is.' },
  ]
  expect(projectMessages(messages)).toEqual([
    { type: 'user', content: 'report' },
    {
      type: 'tool',
      items: [
        { kind: 'call', id: 'c1', name: 'deliver_file', body: '{"path":"r.md"}' },
        { kind: 'result', id: 'c1', name: 'deliver_file', body: 'saved r.md' },
      ],
    },
    { type: 'result', resultId: 'result-1' },
    { type: 'tool', items: [{ kind: 'error', id: 'c2', name: 'read', body: 'Error: missing' }] },
    { type: 'assistant', content: 'Here it is.' },
  ])
})

test('the NDJSON reader yields frames split across chunks and skips broken lines', async () => {
  const done: ChatFrame = { kind: 'done', messages: [] }
  const text = `${JSON.stringify({ kind: 'fatal', error: 'x' })}\nnot json\n${JSON.stringify(done)}`
  const bytes = new TextEncoder().encode(text)
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice(0, 10))
      controller.enqueue(bytes.slice(10))
      controller.close()
    },
  })
  const frames: ChatFrame[] = []
  for await (const frame of readFrames(body)) frames.push(frame)
  expect(frames).toEqual([{ kind: 'fatal', error: 'x' }, done])
})

test('a frame in many pieces, a piece holding the ends of several, and a last line without its end', async () => {
  const long: ChatFrame = {
    kind: 'done',
    messages: [{ role: 'assistant', content: 'word '.repeat(5000) }],
  }
  const text = `${JSON.stringify(long)}\n${JSON.stringify({ kind: 'fatal', error: 'a' })}\n${JSON.stringify({ kind: 'fatal', error: 'b' })}`
  const bytes = new TextEncoder().encode(text)
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += 997) controller.enqueue(bytes.slice(at, at + 997))
      controller.close()
    },
  })
  const frames: ChatFrame[] = []
  for await (const frame of readFrames(body)) frames.push(frame)
  expect(frames).toEqual([long, { kind: 'fatal', error: 'a' }, { kind: 'fatal', error: 'b' }])
})

test('each tool call is paired with what came of it', () => {
  expect(
    pairSteps([
      { kind: 'call', id: 'a', name: 'bash', body: '{"command":"make"}' },
      { kind: 'progress', id: 'a', name: 'bash', body: 'half' },
      { kind: 'call', id: 'b', name: 'read', body: '{"path":"x"}' },
      { kind: 'result', id: 'a', name: 'bash', body: 'done' },
      { kind: 'error', id: 'b', name: 'read', body: 'no such file' },
      { kind: 'call', id: 'c', name: 'write', body: '{}' },
      // A history cut before the call still shows the result.
      { kind: 'result', id: 'z', name: 'grep', body: 'match' },
    ]),
  ).toEqual([
    { id: 'a', name: 'bash', args: '{"command":"make"}', status: 'done', output: 'done' },
    { id: 'b', name: 'read', args: '{"path":"x"}', status: 'failed', output: 'no such file' },
    { id: 'c', name: 'write', args: '{}', status: 'running', output: '' },
    { id: 'z', name: 'grep', args: '', status: 'done', output: 'match' },
  ])
})

test('tool boxes and the files they delivered form one block of work', () => {
  const blocks = groupEntries([
    { type: 'user', content: 'cover image please' },
    { type: 'assistant', content: 'Two variants.' },
    { type: 'tool', items: [{ kind: 'call', id: 'a', name: 'bash', body: '{}' }] },
    { type: 'tool', items: [{ kind: 'call', id: 'b', name: 'deliver_file', body: '{}' }] },
    { type: 'result', resultId: 'r1' },
    { type: 'result', resultId: 'r2' },
    { type: 'assistant', content: 'Both attached.' },
    { type: 'result', resultId: 'r3' },
  ])
  expect(blocks.map((block) => block.type)).toEqual(['entry', 'entry', 'work', 'entry', 'work'])
  expect(blocks[2]).toMatchObject({
    type: 'work',
    index: 2,
    items: [{ id: 'a' }, { id: 'b' }],
    resultIds: ['r1', 'r2'],
  })
  expect(blocks[4]).toMatchObject({ type: 'work', index: 7, items: [], resultIds: ['r3'] })
  expect(blocks[3]).toMatchObject({ type: 'entry', index: 6 })
})

test('a stopped reply says so, from the history and live', () => {
  const history: ProviderMessage[] = [
    { role: 'user', content: 'Write the release notes' },
    { role: 'assistant', content: '', stopped: 'cancelled' },
  ]
  expect(projectMessages(history)).toEqual([
    { type: 'user', content: 'Write the release notes' },
    { type: 'stopped', reason: 'cancelled' },
  ])
  expect(applyEvent([], { type: 'error', error: 'cancelled' })).toEqual([
    { type: 'stopped', reason: 'cancelled' },
  ])
  expect(applyEvent([], { type: 'error', error: 'rate limited' })).toEqual([
    { type: 'error', content: '[error] rate limited' },
  ])
})

test('a reply the provider refused says why, the same from the history and live', () => {
  const failure = {
    provider: 'ChatGPT',
    model: 'gpt-6.2-sol',
    reason: 'You have hit your ChatGPT usage limit.',
  }
  const history: ProviderMessage[] = [
    { role: 'user', content: 'Write the release notes' },
    { role: 'assistant', content: '', stopped: 'failed', failure },
  ]
  const saved = projectMessages(history)
  expect(saved).toEqual([
    { type: 'user', content: 'Write the release notes' },
    { type: 'stopped', reason: 'failed', failure },
  ])
  const live = applyEvent(projectMessages(history.slice(0, 1)), {
    type: 'error',
    error: 'ChatGPT (gpt-6.2-sol) did not reply: You have hit your ChatGPT usage limit.',
    failure,
  })
  expect(live).toEqual(saved)
})

const refusal = {
  provider: 'ChatGPT',
  model: 'gpt-6.2-sol',
  reason: 'The usage limit has been reached.',
}
const fireworks = { provider: 'Fireworks AI', model: 'auto' }
/** Entries without the times a live view stamps as text arrives. */
const untimed = (entries: RenderEntry[]) =>
  entries.map((entry) => {
    if (entry.type !== 'assistant') return entry
    const { at: _at, ...rest } = entry
    return rest
  })

test('the model that answered a reply, the same saved and live', () => {
  // As a reply through a name its server answers with one of several models (BAZ-158).
  const history: ProviderMessage[] = [
    { role: 'user', content: 'Draft the post' },
    { role: 'assistant', content: 'Here is a draft.', answeredBy: 'large-one' },
    { role: 'user', content: 'Shorter' },
    { role: 'assistant', content: 'Here.' },
  ]
  const saved = projectMessages(history)
  expect(saved).toEqual([
    { type: 'user', content: 'Draft the post' },
    { type: 'assistant', content: 'Here is a draft.', answered: 'large-one' },
    { type: 'user', content: 'Shorter' },
    { type: 'assistant', content: 'Here.' },
  ])
  let live = projectMessages(history.slice(0, 1))
  live = applyEvent(live, { type: 'assistant_delta', delta: 'Here is ' })
  // While it is written, nothing says who writes: the server names the model with the reply.
  expect(untimed(live).at(-1)).toEqual({ type: 'assistant', content: 'Here is ' })
  live = applyEvent(live, {
    type: 'assistant_message',
    text: 'Here is a draft.',
    answeredBy: 'large-one',
  })
  expect(untimed(live)).toEqual(saved.slice(0, 2))
  // Steps, then the turn's next reply, which the server names no model for.
  live = applyEvent(live, { type: 'tool_call', id: 't1', name: 'bash', arguments: '{}' })
  live = applyEvent(live, { type: 'assistant_message', text: 'Here.' })
  expect(untimed(live).filter((entry) => entry.type === 'assistant')).toEqual([
    { type: 'assistant', content: 'Here is a draft.', answered: 'large-one' },
    { type: 'assistant', content: 'Here.' },
  ])
  // A reply whose text another message replaces is named as that message is.
  const again = applyEvent(live.slice(0, 2), { type: 'assistant_message', text: 'A draft.' })
  expect(untimed(again).at(-1)).toEqual({ type: 'assistant', content: 'A draft.' })
})

test('the fallback that took a refused reply over, and what it wrote, the same saved and live', () => {
  const history: ProviderMessage[] = [
    { role: 'user', content: 'Draft the post' },
    { role: 'assistant', content: '', failure: refusal, takenOverBy: fireworks },
    { role: 'assistant', content: 'Here is a draft.', writtenBy: fireworks },
  ]
  const saved = projectMessages(history)
  expect(saved).toEqual([
    { type: 'user', content: 'Draft the post' },
    { type: 'fallback', failure: refusal, to: fireworks },
    { type: 'assistant', content: 'Here is a draft.', by: fireworks },
  ])
  let live = applyEvent(projectMessages(history.slice(0, 1)), {
    type: 'fallback',
    failure: refusal,
    to: fireworks,
  })
  live = applyEvent(live, { type: 'assistant_delta', delta: 'Here is ' })
  live = applyEvent(live, { type: 'assistant_message', text: 'Here is a draft.' })
  expect(untimed(live)).toEqual(saved)
  // The next turn is the Agent's own again: its reply carries no chip.
  const next = applyEvent([...live, { type: 'user', content: 'Thanks' }], {
    type: 'assistant_message',
    text: 'You are welcome.',
  })
  expect(next.at(-1)).toMatchObject({ type: 'assistant', content: 'You are welcome.' })
  expect(next.at(-1)).not.toHaveProperty('by')
})

test('pictures a text-only model was not given are said under the message, live and saved', () => {
  const model = { provider: 'Ollama', model: 'qwen3' }
  const images = [{ data: 'AAAA', mimeType: 'image/png' }]
  const saved = projectMessages([
    { role: 'user', content: 'What is this?', images, picturesUnread: model },
  ])
  const live = applyEvent([{ type: 'user', content: 'What is this?', images }], {
    type: 'pictures_unread',
    model,
  })
  expect(live).toEqual(saved)
  expect(saved.at(-1)).toEqual({ type: 'pictures_unread', model })
})

test('when the fallback fails at once, one block says both failures, saved and live', () => {
  const fallbackFailure = {
    provider: 'Fireworks AI',
    model: 'auto',
    reason: 'No credential for this model.',
  }
  const history: ProviderMessage[] = [
    { role: 'user', content: 'Draft the post' },
    { role: 'assistant', content: '', failure: refusal, takenOverBy: fireworks },
    {
      role: 'assistant',
      content: '',
      stopped: 'failed',
      failure: fallbackFailure,
      writtenBy: fireworks,
    },
  ]
  const saved = projectMessages(history)
  expect(saved).toEqual([
    { type: 'user', content: 'Draft the post' },
    { type: 'stopped', reason: 'failed', failure: fallbackFailure, before: refusal },
  ])
  const live = applyEvent(
    applyEvent(projectMessages(history.slice(0, 1)), {
      type: 'fallback',
      failure: refusal,
      to: fireworks,
    }),
    { type: 'error', error: 'Fireworks AI (auto) did not reply', failure: fallbackFailure },
  )
  expect(live).toEqual(saved)
})

test('a fallback that worked before it failed keeps its note above its work', () => {
  const fallbackFailure = { provider: 'Fireworks AI', model: 'auto', reason: 'Overloaded.' }
  const history: ProviderMessage[] = [
    { role: 'user', content: 'Draft the post' },
    { role: 'assistant', content: '', failure: refusal, takenOverBy: fireworks },
    {
      role: 'assistant',
      content: 'Reading the notes.',
      writtenBy: fireworks,
      toolCalls: [{ id: 't1', name: 'read', arguments: '{"path":"notes.md"}' }],
    },
    { role: 'tool', toolCallId: 't1', toolName: 'read', content: 'notes' },
    {
      role: 'assistant',
      content: '',
      stopped: 'failed',
      failure: fallbackFailure,
      writtenBy: fireworks,
    },
  ]
  expect(projectMessages(history).map((entry) => entry.type)).toEqual([
    'user',
    'fallback',
    'assistant',
    'tool',
    'stopped',
  ])
  expect(projectMessages(history).at(-1)).toEqual({
    type: 'stopped',
    reason: 'failed',
    failure: fallbackFailure,
    before: refusal,
  })
})

test('a compaction stands where its summary starts, and one that kept nothing at the end', () => {
  const mark = (index: number) => ({ index, summary: `up to ${index}`, tokensBefore: 9_000, at: 1 })
  const messages: ProviderMessage[] = [
    { role: 'user', content: 'first' },
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 't1', name: 'bash', arguments: '{}' }],
    },
    { role: 'tool', content: 'ok', toolCallId: 't1', toolName: 'bash' },
    { role: 'assistant', content: 'done' },
    { role: 'user', content: 'second' },
  ]
  expect(projectMessages(messages, [mark(3), mark(5)]).map((entry) => entry.type)).toEqual([
    'user',
    'tool',
    'compacted',
    'assistant',
    'user',
    'compacted',
  ])
  // A divider inside a run of work ends its tool box: steps never straddle it.
  const split = projectMessages(messages, [mark(2)])
  expect(split.map((entry) => entry.type)).toEqual([
    'user',
    'tool',
    'compacted',
    'tool',
    'assistant',
    'user',
  ])
})

test('a compaction during the turn shows while it runs and is replaced by how it ended', () => {
  const running = applyEvent([], { type: 'compaction', state: 'running' })
  expect(running).toEqual([{ type: 'compacting', state: 'running' }])
  expect(applyEvent(running, { type: 'compaction', state: 'done' })).toEqual([
    { type: 'compacting', state: 'done' },
  ])
  expect(applyEvent(running, { type: 'compaction', state: 'failed', error: 'no summary' })).toEqual(
    [{ type: 'compacting', state: 'failed', error: 'no summary' }],
  )
})

test('a tool call that was refused is a failed step, whatever its text says', () => {
  const [box] = projectMessages([
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 's', name: 'send_message', arguments: '' }],
    },
    {
      role: 'tool',
      content: 'Tool call "send_message" was not executed: the response hit the output token limit',
      toolCallId: 's',
      toolName: 'send_message',
      isError: true,
    },
  ])
  expect(box?.type === 'tool' && pairSteps(box.items).map((step) => step.status)).toEqual([
    'failed',
  ])
})

test('a script lists the calls it made before what it returned, live and saved (BAZ-100)', () => {
  const calls = [
    { name: 'mcp__docs__lookup', status: 'ok' as const },
    { name: 'bash', status: 'error' as const },
  ]
  let entries: RenderEntry[] = []
  entries = applyEvent(entries, { type: 'tool_call', id: 's1', name: 'codemode', arguments: '{}' })
  entries = applyEvent(entries, {
    type: 'tool_result',
    id: 's1',
    name: 'codemode',
    result: 'out',
    calls,
  })
  const live = entries.find((entry) => entry.type === 'tool')
  expect(live?.type === 'tool' && live.items[1]?.body).toBe('✓ mcp__docs__lookup\n✗ bash\n\nout')

  const saved = projectMessages([
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 's1', name: 'codemode', arguments: '{}' }],
    },
    { role: 'tool', content: 'out', toolCallId: 's1', toolName: 'codemode', calls },
  ])
  const box = saved.find((entry) => entry.type === 'tool')
  expect(box?.type === 'tool' && box.items[1]?.body).toBe('✓ mcp__docs__lookup\n✗ bash\n\nout')
})

test('a script’s step keeps its calls by themselves, while it runs and once it has ended (BAZ-164)', () => {
  const running = [
    { name: 'web_fetch', status: 'running' as const, target: 'https://example.com/a' },
  ]
  const made = [
    { name: 'web_fetch', status: 'ok' as const, target: 'https://example.com/a' },
    { name: 'memory_search', status: 'ok' as const, target: 'offers' },
  ]
  let entries: RenderEntry[] = []
  entries = applyEvent(entries, { type: 'tool_call', id: 's1', name: 'codemode', arguments: '{}' })
  entries = applyEvent(entries, {
    type: 'tool_progress',
    id: 's1',
    name: 'codemode',
    output: '… web_fetch https://example.com/a',
    calls: running,
  })
  const during = entries.find((entry) => entry.type === 'tool')
  expect(during?.type === 'tool' && pairSteps(during.items)).toMatchObject([
    { status: 'running', output: '… web_fetch https://example.com/a', calls: running },
  ])
  entries = applyEvent(entries, {
    type: 'tool_result',
    id: 's1',
    name: 'codemode',
    result: 'out',
    calls: made,
  })
  const after = entries.find((entry) => entry.type === 'tool')
  expect(after?.type === 'tool' && pairSteps(after.items)).toMatchObject([
    {
      status: 'done',
      output: '✓ web_fetch https://example.com/a\n✓ memory_search offers\n\nout',
      calls: made,
    },
  ])
  // Saved, the step holds the same.
  const saved = projectMessages([
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 's1', name: 'codemode', arguments: '{}' }],
    },
    { role: 'tool', content: 'out', toolCallId: 's1', toolName: 'codemode', calls: made },
  ])
  const box = saved.find((entry) => entry.type === 'tool')
  expect(box?.type === 'tool' && pairSteps(box.items)[0]?.calls).toEqual(made)
  // A step of another tool has none.
  const plain = applyEvent([], { type: 'tool_call', id: 'b', name: 'bash', arguments: '{}' })
  const bash = plain.find((entry) => entry.type === 'tool')
  expect(bash?.type === 'tool' && 'calls' in (pairSteps(bash.items)[0] ?? {})).toBe(false)
})

test('what the model is at changes nothing of the conversation (BAZ-164)', () => {
  const entries: RenderEntry[] = [{ type: 'user', content: 'hi' }]
  for (const step of [
    { at: 'asked', model: { model: 'small' } },
    { at: 'reading', total: 9000, cached: 1000, read: 5000, ms: 2000 },
    { at: 'thinking' },
    { at: 'writing' },
  ] as const)
    expect(applyEvent(entries, { type: 'model', step })).toBe(entries)
})

test('a page that joins a turn says what the model is at, unless its reply is being written (BAZ-164)', () => {
  // Nothing on its way, or only steps: the model is waited for.
  expect(waitsForModel([])).toBe(true)
  expect(waitsForModel([{ type: 'tool_progress', id: 'a', name: 'bash', output: 'one\n' }])).toBe(
    true,
  )
  // A reply in view needs no line.
  expect(waitsForModel([{ type: 'assistant_delta', delta: 'Looking' }])).toBe(false)
  expect(
    waitsForModel([
      { type: 'model', step: { at: 'writing' } },
      { type: 'assistant_delta', delta: 'Looking' },
    ]),
  ).toBe(false)
  // A call written after a few words shows nowhere until it is whole: the line says so.
  expect(
    waitsForModel([
      { type: 'model', step: { at: 'calling', tool: 'codemode' } },
      { type: 'assistant_delta', delta: 'I will compare them.' },
    ]),
  ).toBe(true)
  expect(
    waitsForModel([
      { type: 'model', step: { at: 'reading', total: 9, cached: 1, read: 4, ms: 2 } },
    ]),
  ).toBe(true)
})

test('saved messages keep the time they were written (BAZ-101)', () => {
  const entries = projectMessages([
    { role: 'user', content: 'hi', at: 1_000 },
    { role: 'assistant', content: 'hello', at: 2_000 },
  ])
  expect(entries).toEqual([
    { type: 'user', content: 'hi', at: 1_000 },
    { type: 'assistant', content: 'hello', at: 2_000 },
  ])
})

test('steps are as old as the message that asked for them, saved and while more of them come in', () => {
  const kept: ProviderMessage[] = [
    // What a summary kept can start with the Agent at work: no words of its own, only a call.
    {
      role: 'assistant',
      content: '',
      at: 5_000,
      toolCalls: [{ id: 'r', name: 'read', arguments: '{}' }],
    },
    { role: 'tool', content: 'ok', toolCallId: 'r', toolName: 'read', at: 5_200 },
    { role: 'assistant', content: 'No theme handling yet.', at: 6_000 },
  ]
  const entries = projectMessages(kept)
  expect(entries[0]).toMatchObject({ type: 'tool', at: 5_000 })
  // The block they are drawn as says so too: the line of a day can stand above it.
  expect(groupEntries(entries)[0]).toMatchObject({ type: 'work', index: 0, at: 5_000 })
  // Output and steps that join the box later leave its time as it is.
  const running = upsertToolProgress(entries, { id: 'r', name: 'read', output: 'reading' })
  expect(running[0]).toMatchObject({ type: 'tool', at: 5_000 })
  const more = applyEvent(entries.slice(0, 1), {
    type: 'tool_call',
    id: 's',
    name: 'bash',
    arguments: '{}',
  })
  expect(more[0]).toMatchObject({ type: 'tool', at: 5_000 })
  // A message from before times were kept has none, and neither have its steps.
  const untimed = projectMessages(kept.map(({ at: _at, ...message }) => message))
  expect(untimed[0]).toEqual({
    type: 'tool',
    items: [
      { kind: 'call', id: 'r', name: 'read', body: '{}' },
      { kind: 'result', id: 'r', name: 'read', body: 'ok' },
    ],
  })
  expect(groupEntries(untimed)[0]).not.toHaveProperty('at')
})
