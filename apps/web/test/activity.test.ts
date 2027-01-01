import type { AgentActivity } from '@bazilion/api-types'
import { expect, test } from 'vitest'
import { filterDestinations } from '../src/components/JumpPalette.tsx'
import {
  agentState,
  shortTime,
  teamLine,
  teamSummary,
  turnsEndedBetween,
  waitedOn,
} from '../src/lib/activity.tsx'

const idle: AgentActivity = {
  agentId: 'a1',
  teamId: 'launch',
  working: false,
  now: null,
  summarizing: false,
  questions: 0,
  approvals: 0,
  queuePaused: false,
  followUps: 0,
  jobs: 0,
  helpers: 0,
  lastActivityAt: 1_000,
  results: 2,
  lastResultAt: 900,
}

test("an Agent's line says what needs the operator first, then the work, then what is new", () => {
  expect(agentState(undefined, undefined)).toEqual({ kind: 'idle', text: 'Idle' })
  expect(agentState({ ...idle, lastActivityAt: null }, undefined).text).toBe('No conversation yet')
  expect(agentState({ ...idle, working: true, questions: 1 }, undefined)).toEqual({
    kind: 'needs',
    text: 'Waiting for you: a question',
  })
  expect(agentState({ ...idle, working: true, approvals: 2 }, undefined).text).toBe(
    'Waiting for you: 2 commands to approve',
  )
  expect(
    agentState(
      { ...idle, working: true, now: { at: 'tool', tool: 'write', target: 'site/theme.js' } },
      undefined,
    ),
  ).toEqual({ kind: 'working', text: 'Working: writing theme.js' })
  expect(
    agentState(
      { ...idle, working: true, now: { at: 'tool', tool: 'send_message', target: 'a2' } },
      undefined,
      (id) => (id === 'a2' ? 'Pixel' : undefined),
    ).text,
  ).toBe('Working: messaging Pixel')
  expect(agentState({ ...idle, working: true }, undefined).text).toBe('Working')
  expect(agentState({ ...idle, queuePaused: true }, undefined).kind).toBe('paused')
})

test('a working Agent’s line says what its model is at (BAZ-164)', () => {
  const at = (now: AgentActivity['now']) =>
    agentState({ ...idle, working: true, now }, undefined, (id) =>
      id === 'a2' ? 'Pixel' : undefined,
    ).text
  const model = { provider: 'llama-swap', model: 'small' }
  expect(at({ at: 'asked', model, waited: 0 })).toBe('Working: waiting for small')
  expect(at({ at: 'asked', model, waited: 12 })).toBe('Working: waiting for small, 12 s')
  expect(at({ at: 'loading', model: 'small-q4', stage: 'Loading weights', waited: 45 })).toBe(
    'Working: loading small-q4: loading weights, 45 s',
  )
  expect(at({ at: 'reading', total: 213_000, cached: 195_000, read: 204_000, ms: 3_000 })).toBe(
    'Working: reading 18k tokens, 50%, about 3 s left',
  )
  expect(at({ at: 'thinking' })).toBe('Working: thinking')
  expect(at({ at: 'writing' })).toBe('Working: writing its reply')
  expect(at({ at: 'again', attempt: 1, of: 2 })).toBe(
    'Working: asking again after a failure (1 of 2)',
  )
  expect(at({ at: 'summary' })).toBe('Working: summarizing the conversation')
  // A call being written: a script and a command are written, any other reads as what it does.
  expect(at({ at: 'calling', tool: 'codemode' })).toBe('Working: writing a script')
  expect(at({ at: 'calling', tool: 'codemode', target: 'Compare the three offers' })).toBe(
    'Working: writing the script “Compare the three offers”',
  )
  expect(at({ at: 'calling', tool: 'bash', target: 'pnpm test' })).toBe(
    'Working: writing a command',
  )
  expect(at({ at: 'calling', tool: 'write', target: 'site/theme.js' })).toBe(
    'Working: writing theme.js',
  )
  expect(at({ at: 'calling', tool: 'send_message', target: 'a2' })).toBe('Working: messaging Pixel')
})

test('a running script is named by what it is for, with the call it is making (BAZ-164)', () => {
  const at = (now: AgentActivity['now']) =>
    agentState({ ...idle, working: true, now }, undefined, (id) =>
      id === 'a2' ? 'Pixel' : undefined,
    ).text
  expect(at({ at: 'tool', tool: 'codemode', target: null })).toBe('Working: running a script')
  expect(at({ at: 'tool', tool: 'codemode', target: 'Compare the three offers' })).toBe(
    'Working: running the script “Compare the three offers”',
  )
  expect(
    at({
      at: 'tool',
      tool: 'codemode',
      target: 'Compare the three offers',
      inside: { tool: 'web_fetch', target: 'https://example.com/offers/spring' },
    }),
  ).toBe('Working: running the script “Compare the three offers”, reading example.com')
  expect(
    at({
      at: 'tool',
      tool: 'codemode',
      target: null,
      inside: { tool: 'send_message', target: 'a2' },
    }),
  ).toBe('Working: running a script, messaging Pixel')
})

test('a call that asks a model of its own names it, and its load while it is loaded first (BAZ-164)', () => {
  const at = (now: AgentActivity['now']) =>
    agentState({ ...idle, working: true, now }, undefined).text
  expect(
    at({ at: 'tool', tool: 'image_generate', target: null, asks: { model: 'qwen-image-2' } }),
  ).toBe('Working: drawing an image with qwen-image-2')
  expect(
    at({
      at: 'tool',
      tool: 'image_generate',
      target: null,
      asks: { model: 'qwen-image-2', loading: { stage: 'Loading weights' } },
    }),
  ).toBe('Working: loading qwen-image-2: loading weights')
  expect(
    at({
      at: 'tool',
      tool: 'transcribe',
      target: 'calls/meeting.m4a',
      asks: { model: 'Whisper Large v3 Turbo', loading: {} },
    }),
  ).toBe('Working: loading Whisper Large v3 Turbo')
  expect(
    at({
      at: 'tool',
      tool: 'transcribe',
      target: 'calls/meeting.m4a',
      asks: { model: 'Whisper Large v3 Turbo' },
    }),
  ).toBe('Working: transcribing meeting.m4a with Whisper Large v3 Turbo')
})

test('an Agent whose conversation is being summarized ahead of time is at work on that', () => {
  // No turn runs, so there is no step to name: the line says what holds the Agent.
  expect(agentState({ ...idle, working: true, summarizing: true }, undefined)).toEqual({
    kind: 'working',
    text: 'Working: summarizing the conversation',
  })
  // What waits for the owner still comes first.
  expect(
    agentState({ ...idle, working: true, summarizing: true, questions: 1 }, undefined).kind,
  ).toBe('needs')
})

test('a page counts the wait for a model on from what the feed last said, by whole seconds', () => {
  const model = { provider: 'llama-swap', model: 'qwen4-35b' }
  const asked: AgentActivity = {
    ...idle,
    working: true,
    now: { at: 'asked', model, waited: 4 },
  }
  const line = (activity: AgentActivity) => agentState(activity, undefined).text
  expect(line(asked)).toBe('Working: waiting for qwen4-35b, 4 s')
  // Less than a second later it is the reading itself, so nothing reads it as a change.
  expect(waitedOn(asked, 0)).toBe(asked)
  expect(waitedOn(asked, 999)).toBe(asked)
  expect(line(waitedOn(asked, 1_000))).toBe('Working: waiting for qwen4-35b, 5 s')
  expect(line(waitedOn(asked, 57_400))).toBe('Working: waiting for qwen4-35b, 1 min 1 s')
  // A reading that came after the clock last moved has waited no longer than it says.
  expect(waitedOn(asked, -300)).toBe(asked)
  // A load is part of the same wait.
  const loading: AgentActivity = {
    ...idle,
    working: true,
    now: { at: 'loading', model: 'qwen4-35b', stage: 'Loading weights', waited: 9 },
  }
  expect(line(waitedOn(loading, 2_500))).toBe('Working: loading qwen4-35b: loading weights, 11 s')
  // Nothing else counts: a model that answers, a call that runs, an Agent at rest.
  const reading: AgentActivity = {
    ...idle,
    working: true,
    now: { at: 'reading', total: 9_000, cached: 1_000, read: 5_000, ms: 4_000 },
  }
  const calling: AgentActivity = {
    ...idle,
    working: true,
    now: { at: 'tool', tool: 'bash', target: 'pnpm test' },
  }
  for (const other of [reading, calling, idle, { ...asked, now: { at: 'asked', model } as const }])
    expect(waitedOn(other, 60_000)).toBe(other)
})

test('what is new is measured against what the operator last saw', () => {
  expect(agentState(idle, { at: 1_000, results: 2 }).kind).toBe('idle')
  expect(agentState(idle, { at: 1_000, results: 0 })).toEqual({
    kind: 'fresh',
    text: '2 new files',
  })
  expect(agentState(idle, { at: 500, results: 2 })).toEqual({ kind: 'fresh', text: 'New activity' })
  // Without a marker (the open conversation) nothing is new.
  expect(agentState(idle, undefined).kind).toBe('idle')
})

test("a Team's header counts who waits, who works and who has news", () => {
  expect(
    teamSummary([
      { kind: 'needs', text: '' },
      { kind: 'working', text: '' },
      { kind: 'working', text: '' },
      { kind: 'idle', text: '' },
    ]),
  ).toBe('1 waiting · 2 working')
  expect(teamSummary([{ kind: 'idle', text: '' }])).toBe('')
})

test("a Team's line in the list never says a bare number, shown or read aloud", () => {
  const idle = { kind: 'idle' as const, text: '' }
  expect(teamLine([idle, idle, idle, idle])).toEqual({ shown: '4 Agents', spoken: '4 Agents' })
  expect(teamLine([idle])).toEqual({ shown: '1 Agent', spoken: '1 Agent' })
  expect(teamLine([])).toEqual({ shown: '0 Agents', spoken: '0 Agents' })
  expect(teamLine([{ kind: 'needs', text: '' }, { kind: 'working', text: '' }, idle])).toEqual({
    shown: '1 waiting · 1 working',
    spoken: '3 Agents: 1 waiting, 1 working',
  })
})

test('a turn that ended between two readings of the feed is noticed, for its Agent', () => {
  expect(turnsEndedBetween([{ ...idle, working: true }], [idle])).toEqual(['a1'])
  // A turn shorter than the time between readings: the conversation moved on.
  expect(turnsEndedBetween([idle], [{ ...idle, lastActivityAt: 2_000 }])).toEqual(['a1'])
  expect(turnsEndedBetween([idle], [{ ...idle, results: 3 }])).toEqual(['a1'])
  expect(turnsEndedBetween([idle], [idle])).toEqual([])
  // Still working: not yet.
  expect(turnsEndedBetween([idle], [{ ...idle, working: true, lastActivityAt: 2_000 }])).toEqual([])
  // An Agent met for the first time ended nothing.
  expect(turnsEndedBetween([], [idle])).toEqual([])
  // Only the Agents whose turn ended are named.
  const other = { ...idle, agentId: 'a2' }
  expect(
    turnsEndedBetween([{ ...idle, working: true }, other], [idle, { ...other, working: true }]),
  ).toEqual(['a1'])
})

test('a time reads as a clock today and as a date before', () => {
  const now = new Date(2026, 10, 19, 15, 0).getTime()
  expect(shortTime(new Date(2026, 10, 19, 9, 5).getTime(), now)).toMatch(/9[:.]05/)
  expect(shortTime(new Date(2026, 10, 1, 9, 5).getTime(), now)).toMatch(/1/)
})

test('Jump to keeps the destinations that hold every word typed', () => {
  const all = [
    { label: 'Pixel', hint: 'Launch · Idle' },
    { label: 'Dev', hint: 'Launch · Working' },
    { label: 'Scout', hint: 'Research · Idle' },
  ]
  expect(filterDestinations(all, 'launch idle')).toEqual([all[0]])
  expect(filterDestinations(all, '  ')).toEqual(all)
  expect(filterDestinations(all, 'nobody')).toEqual([])
})
