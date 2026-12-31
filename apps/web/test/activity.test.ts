import type { AgentActivity } from '@bazilion/api-types'
import { expect, test } from 'vitest'
import { filterDestinations } from '../src/components/JumpPalette.tsx'
import {
  agentState,
  shortTime,
  teamLine,
  teamSummary,
  turnsEndedBetween,
} from '../src/lib/activity.tsx'

const idle: AgentActivity = {
  agentId: 'a1',
  teamId: 'launch',
  working: false,
  step: null,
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
      { ...idle, working: true, step: { tool: 'write', target: 'site/theme.js' } },
      undefined,
    ),
  ).toEqual({ kind: 'working', text: 'Working: writing theme.js' })
  expect(
    agentState(
      { ...idle, working: true, step: { tool: 'send_message', target: 'a2' } },
      undefined,
      (id) => (id === 'a2' ? 'Pixel' : undefined),
    ).text,
  ).toBe('Working: messaging Pixel')
  expect(agentState({ ...idle, working: true }, undefined).text).toBe('Working')
  expect(agentState({ ...idle, queuePaused: true }, undefined).kind).toBe('paused')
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
